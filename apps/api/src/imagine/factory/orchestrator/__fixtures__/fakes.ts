import type { TaskType } from '@chat/sdk';
import type { ComputerClient } from '../../../../lib/computer/client';
import type {
  AgentRunner,
  EvidenceKind,
  RoleId,
  RunContext,
  TaskContract,
  TaskResult,
} from '../../types';
import type { FactoryEvent } from '../../events';
import type { RawPlan } from '../planner';
import type { ModelRef, StructuredCall } from '../calls';
import type { ModelPool } from '../models';
import { MemoryStateStore } from '../state';
import { FactoryOrchestrator, type OrchestratorDeps } from '../scheduler';
import type { Judge } from '../evaluator';

/** Fakes for the orchestrator tests: no model, no computer, no database. */

/** A runnable spec per evidence kind (runtime/checks.ts), as the planner must write it. */
const SPEC: Record<EvidenceKind, string> = {
  command: ': `npm test` sale con 0',
  http: ': `GET :3000/api/health` responde 200',
  file: ': `README.md` existe',
  screenshot: ': captura de `:5173/` en móvil',
  review: '',
};

export function task(
  id: string,
  role: RoleId,
  dependsOn: string[] = [],
  evidence: EvidenceKind[] = ['command']
): TaskContract {
  return {
    id,
    role,
    title: `Tarea ${id}`,
    dependsOn,
    inputs: [],
    outputs: [`${id}.out`],
    acceptance: evidence.map((kind, i) => ({
      id: `${id}-c${i + 1}`,
      text: `${id} cumple ${i + 1}${SPEC[kind]}`,
      evidence: kind,
    })),
    budget: { maxSteps: 10, maxTokens: 10_000, maxMinutes: 5 },
  };
}

/** A raw plan (what the model returns) for these tasks; the team is derived. */
export function rawPlan(tasks: TaskContract[], extra: Partial<RawPlan> = {}): RawPlan {
  const roles = [...new Set(tasks.map((t) => t.role))];
  return {
    brief: { title: 'Proyecto', summary: 'Una app', audience: 'todos', goals: [], outOfScope: [] },
    team: roles.map((role) => ({ role, reason: `hace falta ${role}` })),
    tasks: tasks.map((t) => ({ ...t, approval: null })),
    ...extra,
  };
}

/** A structured call that answers the planner with `plans` in turn. */
export function plannerCall(...plans: RawPlan[]): StructuredCall & { calls: number } {
  const fn = (async () => {
    const plan = plans[Math.min(fn.calls, plans.length - 1)]!;
    fn.calls += 1;
    return {
      object: structuredClone(plan),
      usage: { provider: 'p1', modelId: 'm1', inputTokens: 100, outputTokens: 50 },
    };
  }) as unknown as StructuredCall & { calls: number };
  fn.calls = 0;
  return fn;
}

export function pool(
  byTask: Partial<Record<TaskType, ModelRef[]>> = {},
  fallback?: ModelRef[]
): ModelPool {
  const def = fallback ?? [
    { provider: 'p1', modelId: 'm1' },
    { provider: 'p2', modelId: 'm2' },
  ];
  return { candidates: async (t) => byTask[t] ?? def };
}

export const ok = (t: TaskContract, usage = 1_000): TaskResult => ({
  taskId: t.id,
  status: 'done',
  evidence: t.acceptance.map((c) => ({
    criterionId: c.id,
    ok: true,
    kind: c.evidence,
    detail: 'exit 0',
    ...(c.evidence === 'screenshot' ? { artifact: `/shots/${c.id}.png` } : {}),
    at: 1,
  })),
  checkpoint: `commit-${t.id}`,
  summary: `${t.id} listo`,
  usage: { steps: 2, inputTokens: usage / 2, outputTokens: usage / 2 },
});

export const failed = (t: TaskContract, why = 'test rojo'): TaskResult => ({
  taskId: t.id,
  status: 'failed',
  evidence: t.acceptance.map((c) => ({
    criterionId: c.id,
    ok: false,
    kind: c.evidence,
    detail: why,
    at: 1,
  })),
  summary: why,
  usage: { steps: 1, inputTokens: 100, outputTokens: 100 },
});

export type Behaviour = (
  t: TaskContract,
  ctx: RunContext,
  attempt: number
) => Promise<TaskResult> | TaskResult;

/** A runner that records calls and concurrency; behaviour per task id (default: ok). */
export class FakeRunner implements AgentRunner {
  calls: Array<{ id: string; model: ModelRef }> = [];
  active = 0;
  maxActive = 0;
  constructor(
    private readonly behaviours: Record<string, Behaviour> = {},
    private readonly delayMs = 5
  ) {}
  async run(t: TaskContract, ctx: RunContext): Promise<TaskResult> {
    const attempt = this.calls.filter((c) => c.id === t.id).length;
    this.calls.push({ id: t.id, model: ctx.model });
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, this.delayMs);
        ctx.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        });
      });
      const b = this.behaviours[t.id];
      return b ? await b(t, ctx, attempt) : ok(t);
    } finally {
      this.active -= 1;
    }
  }
  ran(id: string): number {
    return this.calls.filter((c) => c.id === id).length;
  }
}

export const passJudge: Judge = async (req, model) => ({
  verdicts: req.criteria.map((c) => ({ criterionId: c.id, ok: true, detail: 'se ve bien' })),
  usage: { ...model, inputTokens: 10, outputTokens: 10 },
});

export function setup(
  plan: RawPlan | RawPlan[],
  opts: Partial<OrchestratorDeps> & {
    runner?: AgentRunner;
    limits?: Record<string, number | null>;
  } = {}
) {
  const plans = Array.isArray(plan) ? plan : [plan];
  const planner = plannerCall(...plans);
  const store = (opts.store as MemoryStateStore | undefined) ?? new MemoryStateStore();
  const events: FactoryEvent[] = [];
  const runner = opts.runner ?? new FakeRunner();
  const deps: OrchestratorDeps = {
    runner,
    pool: opts.pool ?? pool(),
    structured: () => planner,
    store,
    computer: {} as ComputerClient,
    emit: (e) => events.push(e),
    judge: opts.judge ?? passJudge,
    // A heavy model ($2 per million tokens): token limits count tokens as they are.
    price: (_p, _m, i, o) => ((i + o) * 2) / 1_000_000,
    ...(opts.concurrency ? { concurrency: opts.concurrency } : {}),
    ...(opts.ladderLog ? { ladderLog: opts.ladderLog } : {}),
    ...(opts.agentFor ? { agentFor: opts.agentFor } : {}),
  };
  const orch = FactoryOrchestrator.create(
    {
      runId: 'run-1',
      userId: 'u1',
      projectDir: '/home/dev/imagine/demo/',
      request: 'Hazme una app',
      kind: 'web-app',
      ...(opts.limits ? { limits: opts.limits } : {}),
    },
    deps
  );
  return { orch, deps, store, events, planner, runner };
}

export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
