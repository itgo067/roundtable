import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@chat/db';
import type { ApprovalKind, Evidence, TaskContract } from '../types';
import type { FactoryPlan } from './planner';
import type { ModelChoice } from './models';
import type { BudgetSnapshot } from './budget';

/**
 * The run's whole state (design §2, «Puntos de control»): plan, DAG, task
 * statuses, evidence, models, approvals and budget. It is the single thing
 * the orchestrator mutates, persists after every transition (one JSON row
 * per run, `ImagineFactoryState`) and sends with every `imagine.factory.*`
 * event, so a client that re-attaches redraws the same thing and a run
 * survives an API restart: on resume, finished tasks are kept as they are and
 * only the ones that were in flight run again (their files are in the git
 * checkpoint the runtime commits per task).
 */

export type TaskStatus =
  | 'pending'
  | 'running'
  | 'verifying'
  | 'done'
  | 'failed'
  | 'blocked'
  | 'awaiting_approval'
  | 'skipped'
  | 'cancelled';

export interface TaskState {
  contract: TaskContract;
  status: TaskStatus;
  /** Times the runner started this task. */
  attempts: number;
  /** Correction round of its lineage (0 = planned task). */
  round: number;
  /** The task this one corrects or re-verifies. */
  correctionOf?: string;
  /** Set on a failed task replaced by its correction / re-verification. */
  supersededBy?: string;
  model?: ModelChoice;
  /** The independent verifier of its review / screenshot criteria. */
  verifier?: ModelChoice;
  evidence: Evidence[];
  checkpoint?: string;
  summary?: string;
  /** Why it failed or is blocked, in one human line. */
  error?: string;
  usage: { steps: number; inputTokens: number; outputTokens: number };
  startedAt?: number;
  endedAt?: number;
}

export type RunStatus =
  | 'planning'
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'budget_exhausted';

export const FINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set([
  'done',
  'failed',
  'cancelled',
  'budget_exhausted',
]);

export interface ApprovalState {
  id: string;
  kind: ApprovalKind;
  taskId: string;
  summary: string;
  command?: string;
  status: 'pending' | 'approved' | 'declined';
  at: number;
  decidedAt?: number;
}

export interface GateState {
  /** open: verification still running; passed: delivery may start; failed: out of rounds. */
  status: 'open' | 'passed' | 'failed';
  /** Highest correction round used by a verification task. */
  rounds: number;
}

export interface FactoryState {
  v: 1;
  runId: string;
  userId: string;
  projectDir: string;
  request: string;
  kind: string | null;
  status: RunStatus;
  plan: FactoryPlan | null;
  tasks: Record<string, TaskState>;
  /** Task ids in creation order (planned first, then corrections). */
  order: string[];
  gate: GateState;
  approvals: ApprovalState[];
  budget: BudgetSnapshot;
  /** Why the run ended (failure, budget, cancellation), in one human line. */
  message?: string;
  /**
   * The app's port in the person's computer (the last server an agent
   * started with `proc_start`), for the live preview after a reload.
   */
  preview?: { port: number };
  startedAt: number;
  updatedAt: number;
  /** Bumped on every persisted change. */
  revision: number;
}

/** Stable id of an approval request (the same request maps to the same id). */
export function approvalId(kind: ApprovalKind, taskId: string, what: string): string {
  const h = createHash('sha256').update(`${kind}\u0000${taskId}\u0000${what}`).digest('hex');
  return `${taskId}:${kind}:${h.slice(0, 10)}`;
}

/**
 * After a restart: tasks that were in flight go back to pending (they run
 * again from their last checkpoint); a run caught mid-flight is resumable.
 * Finished tasks and their evidence are untouched, so no work is repeated.
 */
export function recoverState(state: FactoryState): FactoryState {
  const out = structuredClone(state);
  for (const t of Object.values(out.tasks))
    if (t.status === 'running' || t.status === 'verifying') {
      t.status = 'pending';
      delete t.startedAt;
    }
  return out;
}

export interface StateStore {
  load(runId: string, userId: string): Promise<FactoryState | null>;
  save(state: FactoryState): Promise<void>;
}

/** In-process store (tests, and a fallback when there is no database). */
export class MemoryStateStore implements StateStore {
  readonly rows = new Map<string, FactoryState>();
  async load(runId: string, userId: string): Promise<FactoryState | null> {
    const s = this.rows.get(runId);
    return s && s.userId === userId ? structuredClone(s) : null;
  }
  async save(state: FactoryState): Promise<void> {
    this.rows.set(state.runId, structuredClone(state));
  }
}

type FactoryStateDb = Pick<PrismaClient, 'imagineFactoryState'>;

/**
 * Postgres store: one `ImagineFactoryState` row per `ImagineRun` (create-only
 * migration `20261114050000_imagine_factory_state`), scoped by owner.
 */
export function prismaStateStore(db: FactoryStateDb): StateStore {
  return {
    async load(runId, userId) {
      const row = await db.imagineFactoryState.findFirst({ where: { runId, userId } });
      return row ? (row.state as unknown as FactoryState) : null;
    },
    async save(state) {
      const json = state as unknown as Prisma.InputJsonValue;
      await db.imagineFactoryState.upsert({
        where: { runId: state.runId },
        create: {
          runId: state.runId,
          userId: state.userId,
          status: state.status,
          revision: state.revision,
          state: json,
        },
        update: { status: state.status, revision: state.revision, state: json },
      });
    },
  };
}
