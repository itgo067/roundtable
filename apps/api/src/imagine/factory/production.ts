import { prisma } from '../../lib/db';
import { computerClient } from '../../lib/computer/provider';
import { wakeComputer } from '../../lib/computer/service';
import type { ComputerClient } from '../../lib/computer/client';
import { FactoryOrchestrator, type OrchestratorDeps } from './orchestrator/scheduler';
import { prismaStateStore } from './orchestrator/state';
import { userModelPool } from './orchestrator/pool';
import { ladderStats, prismaLadderLog } from './orchestrator/ladder-log';
import type { FactoryEmit } from './events';
import { createAgentRunner, type AgentRunnerOptions } from './runtime/runner';
import { createCliRunner, dispatchRunner } from './runtime/cli-runner';
import { agentClisEnabled, agentForRole, detectAgents } from './runtime/cli-agents';
import { poolModelResolver } from './runtime/model';
import { screenshotLoader } from './runtime/screenshots';
import { FACTORY_ROOT, isValidSlug, projectDirFor } from './runtime/paths';
import { PROC_DIR } from './runtime/project-ops';
import { createRoleInstructions } from './roles';
import { detectFactoryKind, kindForPlanner } from './kinds';

/**
 * The factory wired for production (phase 3): the person's own model pool,
 * their computer (cloud, self-host or desktop: whatever `computerClient()`
 * returns, the orchestrator never knows which), the persisted state store and
 * the screenshot reader for the visual verifier.
 *
 * Role instructions (phase 2, roles/instructions.ts) are the default
 * `instructions`; a caller may pass its own.
 */

export class FactoryUnavailableError extends Error {
  constructor(readonly code: 'NO_COMPUTER') {
    super('No computer is available for the factory on this instance');
    this.name = 'FactoryUnavailableError';
  }
}

/** A stable, valid project folder name for an Imagine project id. */
export function factorySlugFor(projectId: string, preferred?: string | null): string {
  if (preferred && isValidSlug(preferred)) return preferred;
  const tail =
    projectId
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(-16) || 'project';
  return `p-${tail}`;
}

export interface FactoryDepsInput {
  userId: string;
  request: string;
  emit: FactoryEmit;
  instructions?: AgentRunnerOptions['instructions'];
  logger?: AgentRunnerOptions['logger'];
  /** Tests: a computer client instead of the configured one. */
  computer?: ComputerClient | null;
}

/**
 * The agent CLIs a run may use: on in the person's Providers (and on this
 * instance), installed and signed in on their computer. Never throws: no
 * agents means our models.
 */
export async function availableAgents(computer: ComputerClient, userId: string): Promise<string[]> {
  if (!agentClisEnabled()) return [];
  const prefs = await prisma.factoryAgentPrefs.findUnique({ where: { userId } }).catch(() => null);
  if (!prefs?.enabled.length) return [];
  try {
    const st = await computer.state(userId);
    if (st.state !== 'running') await wakeComputer(userId);
    const detected = await detectAgents(computer, userId);
    return detected.filter((a) => a.signedIn && prefs.enabled.includes(a.id)).map((a) => a.id);
  } catch {
    return [];
  }
}

export async function createFactoryDeps(input: FactoryDepsInput): Promise<OrchestratorDeps> {
  const computer = input.computer === undefined ? computerClient() : input.computer;
  if (!computer) throw new FactoryUnavailableError('NO_COMPUTER');
  const pool = await userModelPool(
    input.userId,
    input.request,
    await ladderStats(prisma, input.userId)
  );
  const instructions =
    input.instructions ?? createRoleInstructions({ kind: detectFactoryKind(input.request) });
  const loop = createAgentRunner({
    resolveModel: poolModelResolver(pool),
    wake: (userId) => wakeComputer(userId),
    instructions,
    ...(input.logger ? { logger: input.logger } : {}),
  });
  // «Usa tu agente»: the agents the person turned on in Providers that are
  // signed in on their computer right now (each CLI asked); the orchestrator
  // gives them the roles that build and the review. Anything else: our models.
  const available = await availableAgents(computer, input.userId);
  const runner =
    available.length > 0
      ? dispatchRunner(
          loop,
          createCliRunner({
            wake: (userId) => wakeComputer(userId),
            instructions,
            ...(input.logger ? { logger: input.logger } : {}),
          })
        )
      : loop;
  return {
    runner,
    ...(available.length > 0 ? { agentFor: agentForRole(available) } : {}),
    pool,
    structured: (ref) => pool.structured(ref),
    store: prismaStateStore(prisma),
    ladderLog: prismaLadderLog(prisma),
    computer,
    emit: input.emit,
    loadImage: screenshotLoader(computer, input.userId),
  };
}

/**
 * Stops the servers other factory projects left running in the person's
 * computer (their `proc_start` pid files): they hold the same ports (web
 * 5173, API 3000), so a new run's checks would reach the old app. Seen live:
 * a backend «passed» against a previous project's API. Best effort.
 */
export async function stopOtherFactoryProjects(
  computer: ComputerClient,
  userId: string,
  keepDir: string
): Promise<void> {
  const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  const command = [
    'n=0',
    `for f in ${FACTORY_ROOT}/*/${PROC_DIR}/*.pid; do`,
    '  [ -e "$f" ] || continue',
    `  case "$f" in ${q(keepDir)}/*) continue ;; esac`,
    '  p=$(cat "$f" 2>/dev/null)',
    '  if [ -n "$p" ]; then kill -TERM -- -"$p" 2>/dev/null || kill -TERM "$p" 2>/dev/null; fi',
    '  rm -f "$f"; n=$((n+1)); pids="$pids $p"',
    'done',
    'if [ "$n" -gt 0 ]; then sleep 2; for p in $pids; do kill -KILL -- -"$p" 2>/dev/null; done; fi',
    'echo "$n"',
  ].join('\n');
  await computer.exec(userId, {
    command,
    cwd: '/home/dev',
    timeoutMs: 30_000,
    maxOutputBytes: 4_096,
  });
}

/** Starts a new factory run for an Imagine project. */
export async function createFactoryRun(args: {
  runId: string;
  userId: string;
  request: string;
  slug: string;
  deps: OrchestratorDeps;
}): Promise<FactoryOrchestrator> {
  const kind = detectFactoryKind(args.request);
  await stopOtherFactoryProjects(args.deps.computer, args.userId, projectDirFor(args.slug)).catch(
    () => {}
  );
  return FactoryOrchestrator.create(
    {
      runId: args.runId,
      userId: args.userId,
      projectDir: projectDirFor(args.slug),
      request: args.request,
      // The kind steers the planner (default team, stack, criteria templates)
      // and the role instructions; null lets the planner decide.
      kind: kind?.id ?? null,
      ...(kind ? { kindNote: kindForPlanner(kind) } : {}),
    },
    args.deps
  );
}

// --- runs held in this process (approvals, pause, stop) -----------------------

export interface LiveFactoryRun {
  userId: string;
  runId: string;
  conversationId: string;
  orchestrator: FactoryOrchestrator;
  abort: AbortController;
  /** True while `run()` is executing (false while waiting for an approval). */
  active: boolean;
  /** The run's saved reply (continuations update it instead of adding one). */
  messageId?: string;
}

const factoryRuns = new Map<string, LiveFactoryRun>();

export function holdFactoryRun(run: LiveFactoryRun): void {
  factoryRuns.set(run.conversationId, run);
}

export function releaseFactoryRun(conversationId: string): void {
  factoryRuns.delete(conversationId);
}

/** The person's own factory run of a mesa, or null. */
export function factoryRunOf(conversationId: string, userId: string): LiveFactoryRun | null {
  const run = factoryRuns.get(conversationId);
  return run && run.userId === userId ? run : null;
}

export function userHasActiveFactoryRun(userId: string): boolean {
  for (const run of factoryRuns.values()) if (run.userId === userId && run.active) return true;
  return false;
}
