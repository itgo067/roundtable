import { PORTS } from '../roles/conventions';
import type { ComputerClient } from '../../../lib/computer/client';
import type {
  AgentRunner,
  ApprovalRequest,
  RoleId,
  RunContext,
  TaskContract,
  TaskResult,
} from '../types';
import type { FactoryEmit, FactoryEventType } from '../events';
import { ROLE_REGISTRY, isGateRole } from './roles';
import {
  Budget,
  budgetForModel,
  budgetMessage,
  factoryPrice,
  type BudgetLimits,
  type PriceFn,
} from './budget';
import type { ModelRef, StructuredCall } from './calls';
import { PlanError, planProject, taskBudget } from './planner';
import { QUOTA_PREFIX } from '../runtime/runner';
import {
  NoModelError,
  agentStart,
  assignModels,
  buildersOf,
  chooseIndependent,
  ladderOf,
  routeTaskFor,
  sameModel,
  verifierModel,
  type ModelChoice,
  type ModelPool,
} from './models';
import { nextStep, type ClimbReason, type Ladder } from './ladder';
import type { LadderLog } from './ladder-log';
import { AGENT_PROVIDER } from '../runtime/cli-agents';
import { evaluateTask, structuredJudge, type Judge } from './evaluator';
import {
  FINAL_RUN_STATUSES,
  approvalId,
  recoverState,
  type ApprovalState,
  type FactoryState,
  type StateStore,
  type TaskState,
  type TaskStatus,
} from './state';

/**
 * The scheduler (design §2, «Scheduler» + «Puntos de control» + «Permisos»):
 * plans the run, then executes the task DAG through an `AgentRunner`:
 *   - ready tasks (dependencies done) run in parallel, at most `concurrency`;
 *   - a finished task goes through the evaluator; failing evidence gives a
 *     correction task to the owner of the failure, up to N rounds;
 *   - a task whose dependency failed for good is `blocked`;
 *   - delivery waits for the quality gate (every verification task passed);
 *   - publish / deploy / destructive steps wait for the person's approval:
 *     the run ENDS waiting (`awaiting_approval`) instead of acting;
 *   - `AbortSignal` cancels, `pause()` / `resume()` hold new starts,
 *     the budget is a hard stop;
 *   - the state is persisted after every transition and sent with every
 *     event, so a run resumes after a restart without repeating finished work.
 * It only knows the `AgentRunner` interface, never the runtime's internals.
 */

export const DEFAULT_CONCURRENCY = 3;

export interface OrchestratorDeps {
  runner: AgentRunner;
  pool: ModelPool;
  /** Structured calls on a given model (planner and default verifier). */
  structured: (model: ModelRef) => StructuredCall;
  store: StateStore;
  computer: ComputerClient;
  emit: FactoryEmit;
  /** Independent verifier of review / screenshot evidence (default: structured calls). */
  judge?: Judge;
  /** Reads a capture from the person's computer for the visual verifier. */
  loadImage?: (path: string) => Promise<{ mimeType: string; base64: string } | null>;
  concurrency?: number;
  now?: () => number;
  price?: PriceFn;
  /** «Usa tu agente»: the agent CLI the person chose for a role (null: Roundtable models). */
  agentFor?: (role: RoleId) => ModelRef | null;
  /** The model ladder's memory: learned start per role, and every attempt (ladder-log.ts). */
  ladderLog?: LadderLog;
}

export interface FactoryRunInput {
  runId: string;
  userId: string;
  projectDir: string;
  request: string;
  kind: string | null;
  kindNote?: string;
  limits?: Partial<BudgetLimits>;
}

const SATISFIED: ReadonlySet<TaskStatus> = new Set(['done', 'skipped']);

/** A fresh state for a new run (nothing planned yet). */
export function initialState(input: FactoryRunInput, now: number): FactoryState {
  const budget = new Budget(input.limits ?? {});
  return {
    v: 1,
    runId: input.runId,
    userId: input.userId,
    projectDir: input.projectDir,
    request: input.request,
    kind: input.kind,
    status: 'planning',
    plan: null,
    tasks: {},
    order: [],
    gate: { status: 'open', rounds: 0 },
    approvals: [],
    budget: budget.snapshot(),
    startedAt: now,
    updatedAt: now,
    revision: 0,
  };
}

export class FactoryOrchestrator {
  state: FactoryState;
  private readonly deps: OrchestratorDeps;
  private readonly budget: Budget;
  private readonly now: () => number;
  private readonly kindNote?: string;
  private saving: Promise<void> = Promise.resolve();
  private saveError: unknown = null;
  private paused = false;
  /** Why the run must stop now (infrastructure a correction cannot fix). */
  private halt: string | null = null;
  private wake: (() => void) | null = null;
  private readonly controllers = new Map<string, AbortController>();

  constructor(state: FactoryState, deps: OrchestratorDeps, opts: { kindNote?: string } = {}) {
    this.state = state;
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.budget = new Budget(state.budget.limits, state.budget.usage, {
      now: this.now,
      ...(deps.price ? { price: deps.price } : {}),
    });
    this.paused = state.status === 'paused';
    if (opts.kindNote) this.kindNote = opts.kindNote;
  }

  /** A new run. Call `run()` to plan and execute it. */
  static create(input: FactoryRunInput, deps: OrchestratorDeps): FactoryOrchestrator {
    const state = initialState(input, (deps.now ?? Date.now)());
    return new FactoryOrchestrator(state, deps, input.kindNote ? { kindNote: input.kindNote } : {});
  }

  /** A persisted run (after a restart, or to continue after an approval). */
  static async load(
    runId: string,
    userId: string,
    deps: OrchestratorDeps
  ): Promise<FactoryOrchestrator | null> {
    const saved = await deps.store.load(runId, userId);
    return saved ? new FactoryOrchestrator(recoverState(saved), deps) : null;
  }

  // --- control ---------------------------------------------------------------

  /** Holds new task starts (running tasks finish). */
  pause(): void {
    if (this.paused || FINAL_RUN_STATUSES.has(this.state.status)) return;
    this.paused = true;
    this.state.status = 'paused';
    this.commit('imagine.factory.paused');
    this.poke();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (this.state.status === 'paused') this.state.status = 'running';
    this.commit('imagine.factory.resumed');
    this.poke();
  }

  /**
   * The person's answer to an approval. Approved: the task runs on the next
   * `run()`; declined: it is skipped (nothing is published / deployed).
   */
  async decide(id: string, approved: boolean): Promise<boolean> {
    const a = this.state.approvals.find((x) => x.id === id);
    if (!a || a.status !== 'pending') return false;
    a.status = approved ? 'approved' : 'declined';
    a.decidedAt = this.now();
    const t = this.state.tasks[a.taskId];
    if (t && t.status === 'awaiting_approval') {
      if (approved) t.status = 'pending';
      else {
        t.status = 'skipped';
        t.summary = 'No aprobado: no se hizo.';
      }
    }
    this.commit('imagine.factory.approval', { approval: { ...a } });
    this.poke();
    await this.flush();
    return true;
  }

  /** Waits until every queued save reached the store; a failed save is not silenced. */
  async flush(): Promise<void> {
    await this.saving;
    if (this.saveError) {
      const err = this.saveError;
      this.saveError = null;
      throw err;
    }
  }

  /**
   * More budget for a run that ran out (the person chose to continue): the
   * next `run()` picks up where it stopped.
   */
  raiseLimits(limits: Partial<BudgetLimits>): void {
    this.budget.setLimits(limits);
    if (this.state.status === 'budget_exhausted' && !this.budget.exhausted()) {
      this.state.status = 'running';
      delete this.state.message;
    }
    this.commit('imagine.factory.state');
  }

  // --- the run -----------------------------------------------------------------

  /** Plans (when needed) and executes until done, failed, stopped or waiting. */
  async run(signal: AbortSignal): Promise<FactoryState> {
    if (FINAL_RUN_STATUSES.has(this.state.status)) return this.state;
    const onAbort = () => this.poke();
    signal.addEventListener('abort', onAbort);
    try {
      this.budget.startClock();
      if (!this.state.plan) {
        const ok = await this.plan(signal);
        if (!ok) return this.state;
      }
      await this.loadLadders();
      if (!this.paused) this.state.status = 'running';
      this.commit('imagine.factory.state');
      await this.loop(signal);
      return this.state;
    } finally {
      this.budget.stopClock();
      signal.removeEventListener('abort', onAbort);
      this.state.budget = this.budget.snapshot();
      await this.flush();
    }
  }

  private async plan(signal: AbortSignal): Promise<boolean> {
    this.state.status = 'planning';
    this.commit('imagine.factory.planning');
    try {
      // The plan is the hardest call: capable models first, and the next
      // candidate when one fails (an empty answer, a provider error).
      const planners = (await this.deps.pool.candidates('reasoning', 'advanced')).slice(0, 3);
      if (planners.length === 0) throw new NoModelError('reasoning');
      let out: Awaited<ReturnType<typeof planProject>> | null = null;
      let lastErr: unknown = null;
      for (const planner of planners) {
        this.budget.countIteration();
        try {
          out = await planProject(
            {
              request: this.state.request,
              kind: this.state.kind,
              ...(this.kindNote ? { kindNote: this.kindNote } : {}),
              limits: this.budget.limits,
              signal,
            },
            this.deps.structured(planner)
          );
          break;
        } catch (err) {
          if (signal.aborted) throw err;
          lastErr = err;
        }
      }
      if (!out) throw lastErr ?? new NoModelError('reasoning');
      for (const u of out.usage) this.budget.charge(u, u);
      const offsets = await this.learnedOffsets();
      const models = await assignModels(
        out.plan.tasks,
        this.deps.pool,
        {},
        this.deps.agentFor,
        offsets
      );
      this.state.plan = out.plan;
      for (const t of out.plan.tasks) {
        // Realistic budgets for agent loops (planner's figure raised to the phase floor).
        t.budget = taskBudget(t);
        this.state.tasks[t.id] = {
          contract: t,
          status: 'pending',
          attempts: 0,
          round: 0,
          model: models[t.id]!,
          evidence: [],
          usage: { steps: 0, inputTokens: 0, outputTokens: 0 },
        };
        this.state.order.push(t.id);
      }
      this.commit('imagine.factory.plan', { repaired: out.repaired });
      return true;
    } catch (err) {
      if (signal.aborted) {
        this.finish('cancelled', 'Detenido.');
        return false;
      }
      const message =
        err instanceof PlanError || err instanceof NoModelError
          ? err.message
          : `No pude planificar el proyecto: ${err instanceof Error ? err.message : 'error'}.`;
      this.finish('failed', message);
      return false;
    }
  }

  private async loop(signal: AbortSignal): Promise<void> {
    const running = new Map<string, Promise<void>>();
    const concurrency = Math.max(1, this.deps.concurrency ?? DEFAULT_CONCURRENCY);
    let stop: 'cancelled' | 'budget' | 'halt' | null = null;
    this.halt = null;

    for (;;) {
      if (signal.aborted) stop = 'cancelled';
      else if (this.halt) stop = 'halt';
      else if (this.budget.exhausted()) stop = 'budget';
      if (stop) {
        for (const c of this.controllers.values()) c.abort();
        await Promise.allSettled(running.values());
        break;
      }

      this.propagate();
      if (!this.paused && this.state.gate.status !== 'failed') {
        for (const id of this.readyTasks()) {
          if (running.size >= concurrency) break;
          if (this.needsApproval(id)) continue;
          const p = this.execute(id, signal).finally(() => {
            running.delete(id);
            this.poke();
          });
          running.set(id, p);
        }
      }
      if (running.size === 0 && !this.paused) break;
      // Wake on a settled task, pause/resume, abort, or when the time budget
      // runs out mid-task (the hard stop must not wait for a slow task).
      const timeLeft = this.budget.left().minutes * 60_000;
      const timer = running.size > 0 ? setTimeout(() => this.poke(), timeLeft + 10) : null;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
      this.wake = null;
      if (timer) clearTimeout(timer);
    }

    // In-flight tasks of a stopped run go back to pending (resumable).
    for (const t of Object.values(this.state.tasks))
      if (t.status === 'running' || t.status === 'verifying') {
        t.status = stop === 'cancelled' ? 'cancelled' : 'pending';
        delete t.startedAt;
      }
    if (stop === 'cancelled') return this.finish('cancelled', 'Detenido.');
    if (stop === 'halt') return this.finish('failed', this.halt!);
    if (stop === 'budget')
      return this.finish('budget_exhausted', budgetMessage(this.budget.exhausted()!));
    this.propagate();
    this.conclude();
  }

  /**
   * Models that failed in this run (provider error, account out of credit,
   * quota): later tasks do not start on them, they go straight to another.
   */
  // --- the model ladder ----------------------------------------------------------

  /** Each role's ladder over the person's models (ladder.ts), for climbing. */
  private ladders = new Map<RoleId, Ladder>();

  /** A learning failure never stops a run: it then starts every class on its base. */
  private async learnedOffsets(): Promise<Partial<Record<RoleId, number>>> {
    try {
      return (await this.deps.ladderLog?.offsets(this.state.userId)) ?? {};
    } catch {
      return {};
    }
  }

  private async loadLadders(): Promise<void> {
    const roles = new Set(Object.values(this.state.tasks).map((t) => t.contract.role));
    for (const role of roles) {
      if (this.ladders.has(role)) continue;
      try {
        this.ladders.set(role, await ladderOf(this.deps.pool, role));
      } catch {
        // No ladder: corrections keep their model, as before the ladder.
      }
    }
  }

  private ladderFor(choice: ModelChoice, role: RoleId): Ladder | undefined {
    return choice.model.provider === AGENT_PROVIDER
      ? agentStart(choice.model, role).ladder
      : this.ladders.get(role);
  }

  /**
   * The next step up the role's ladder for a correction (never down within a
   * run). At the top, or off the ladder, it keeps the model it had.
   */
  private climb(choice: ModelChoice | undefined, role: RoleId, why: ClimbReason) {
    if (!choice) return choice;
    const ladder = this.ladderFor(choice, role);
    if (!ladder) return choice;
    const at =
      choice.step ??
      ladder.steps.findIndex(
        (s) => sameModel(s.model, choice.model) && s.model.effort === choice.model.effort
      );
    if (at < 0) return choice;
    const next = nextStep(ladder, at);
    if (next === null) return { ...choice, step: at, steps: ladder.steps.length };
    return {
      model: ladder.steps[next]!.model,
      step: next,
      steps: ladder.steps.length,
      climbed: why,
    } satisfies ModelChoice;
  }

  /** One attempt for the attempt log (never awaited: logging must not slow the run). */
  private logAttempt(
    t: TaskState,
    outcome: 'accepted' | 'rejected' | 'failed' | 'model_error'
  ): void {
    const log = this.deps.ladderLog;
    if (!log || !t.model) return;
    const m = t.model.model;
    try {
      log.record({
        userId: this.state.userId,
        runId: this.state.runId,
        taskId: t.contract.id,
        rootTaskId: this.rootId(t),
        role: t.contract.role,
        task: routeTaskFor(t.contract.role),
        step: t.model.step ?? null,
        steps: t.model.steps ?? null,
        provider: m.provider,
        modelId: m.modelId,
        effort: m.effort ?? null,
        climbed: t.model.climbed ?? null,
        outcome,
        inputTokens: t.usage.inputTokens,
        outputTokens: t.usage.outputTokens,
        costUsd:
          (this.deps.price ?? factoryPrice)(
            m.provider,
            m.modelId,
            t.usage.inputTokens,
            t.usage.outputTokens
          ) ?? null,
        durationMs: t.startedAt ? Math.max(0, this.now() - t.startedAt) : 0,
      });
    } catch {
      // The log is best effort.
    }
  }

  private failedModels = new Set<string>();
  /** Models of the task's tier this run has not tried for it yet (first one). */
  private triedModels = new Map<string, Set<string>>();
  private async otherModel(t: TaskState): Promise<ModelRef | null> {
    const key = modelKey;
    const tried = this.triedModels.get(t.contract.id) ?? new Set<string>();
    if (t.model) tried.add(key(t.model.model));
    this.triedModels.set(t.contract.id, tried);
    if (tried.size >= 3) return null;
    const role = ROLE_REGISTRY[t.contract.role];
    const candidates = await this.deps.pool.candidates(routeTaskFor(t.contract.role), role.tier);
    return candidates.find((m) => !tried.has(key(m))) ?? null;
  }

  /** The contract the runner gets: its token budget sized for the task's model price. */
  private contractForModel(t: TaskState): TaskContract {
    const m = t.model?.model;
    if (!m) return t.contract;
    const perM = (this.deps.price ?? factoryPrice)(m.provider, m.modelId, 1_000_000, 0);
    const budget = budgetForModel(t.contract.budget, perM);
    return budget === t.contract.budget ? t.contract : { ...t.contract, budget };
  }

  /** Resolves the scheduler's wait (task settled, pause/resume, abort). */
  private poke(): void {
    this.wake?.();
  }

  // --- DAG ---------------------------------------------------------------------

  private live(): TaskState[] {
    return this.state.order.map((id) => this.state.tasks[id]!).filter((t) => !t.supersededBy);
  }

  private gateTasks(): TaskState[] {
    return this.live().filter((t) => isGateRole(t.contract.role));
  }

  /** Marks blocked tasks and updates the quality gate. */
  private propagate(): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const t of this.live()) {
        if (t.status !== 'pending' && t.status !== 'awaiting_approval') continue;
        const bad = t.contract.dependsOn
          .map((d) => this.state.tasks[d])
          .find(
            (d) => d && ['failed', 'blocked', 'cancelled'].includes(d.status) && !d.supersededBy
          );
        if (bad) {
          t.status = 'blocked';
          t.error = `Bloqueada: «${bad.contract.title}» no se pudo completar.`;
          changed = true;
          this.commit('imagine.factory.task', { taskId: t.contract.id, status: t.status });
        }
      }
    }
    const gate = this.gateTasks();
    const rounds = gate.reduce((m, t) => Math.max(m, t.round), 0);
    const status: FactoryState['gate']['status'] = gate.some((t) =>
      ['failed', 'blocked', 'cancelled'].includes(t.status)
    )
      ? 'failed'
      : gate.every((t) => SATISFIED.has(t.status))
        ? 'passed'
        : 'open';
    if (status !== this.state.gate.status || rounds !== this.state.gate.rounds) {
      this.state.gate = { status, rounds };
      this.commit('imagine.factory.gate', { gate: { ...this.state.gate } });
    }
  }

  private readyTasks(): string[] {
    const gatePassed = this.state.gate.status === 'passed';
    return this.live()
      .filter((t) => t.status === 'pending')
      .filter((t) =>
        t.contract.dependsOn.every((d) => SATISFIED.has(this.state.tasks[d]?.status ?? 'failed'))
      )
      .filter((t) => gatePassed || ROLE_REGISTRY[t.contract.role].phase !== 'deliver')
      .map((t) => t.contract.id);
  }

  /** A planned approval not given yet: the task waits (and the run will end waiting). */
  private needsApproval(id: string): boolean {
    const kind = this.state.plan?.approvals[id] ?? this.inheritedApproval(id);
    if (!kind) return false;
    const t = this.state.tasks[id]!;
    const what = t.contract.title;
    const aid = approvalId(kind, id, what);
    const existing = this.state.approvals.find((a) => a.id === aid);
    if (existing?.status === 'approved') return false;
    if (existing?.status === 'declined') {
      t.status = 'skipped';
      this.commit('imagine.factory.task', { taskId: id, status: t.status });
      return true;
    }
    t.status = 'awaiting_approval';
    if (!existing) this.addApproval({ kind, taskId: id, summary: what });
    this.commit('imagine.factory.task', { taskId: id, status: t.status });
    return true;
  }

  /** A correction of a task that needed approval needs it too. */
  private inheritedApproval(id: string) {
    let t = this.state.tasks[id];
    while (t?.correctionOf) {
      const k = this.state.plan?.approvals[t.correctionOf];
      if (k) return k;
      t = this.state.tasks[t.correctionOf];
    }
    return undefined;
  }

  private addApproval(req: ApprovalRequest): ApprovalState {
    const a: ApprovalState = {
      id: approvalId(req.kind, req.taskId, req.command ?? req.summary),
      kind: req.kind,
      taskId: req.taskId,
      summary: req.summary,
      ...(req.command ? { command: req.command } : {}),
      status: 'pending',
      at: this.now(),
    };
    this.state.approvals.push(a);
    this.commit('imagine.factory.approval', { approval: { ...a } });
    return a;
  }

  // --- one task ------------------------------------------------------------------

  private context(t: TaskState, signal: AbortSignal): RunContext {
    const id = t.contract.id;
    return {
      userId: this.state.userId,
      projectDir: this.state.projectDir,
      computer: this.deps.computer,
      model: t.model!.model,
      signal,
      emit: (event) => {
        // The app's port: the latest server an agent started (kept for the live preview).
        const port = startedPort(event);
        // The web app's port wins over the API's (the live preview shows the app).
        const keep = this.state.preview?.port === PORTS.web && port !== PORTS.web;
        if (port !== null && !keep && this.state.preview?.port !== port) {
          this.state.preview = { port };
          this.commit('imagine.factory.agent', { taskId: id, event }, true);
          return;
        }
        this.commit('imagine.factory.agent', { taskId: id, event }, false);
      },
      approve: async (req) => {
        // A yes for this task and kind covers the step (the planned approval
        // of a release task covers its publish command).
        const yes = this.state.approvals.some(
          (x) => x.taskId === id && x.kind === req.kind && x.status === 'approved'
        );
        if (yes) return true;
        const aid = approvalId(req.kind, id, req.command ?? req.summary);
        if (!this.state.approvals.some((x) => x.id === aid))
          this.addApproval({ ...req, taskId: id });
        return false;
      },
      budgetLeft: () => this.budget.left(),
    };
  }

  private async execute(id: string, runSignal: AbortSignal): Promise<void> {
    const t = this.state.tasks[id]!;
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    runSignal.addEventListener('abort', onAbort);
    this.controllers.set(id, ctrl);
    if (t.model && this.failedModels.has(modelKey(t.model.model))) {
      const next = await this.otherModel(t);
      if (next) t.model = { model: next };
    }
    t.status = 'running';
    t.attempts += 1;
    t.startedAt = this.now();
    delete t.error;
    this.budget.countIteration();
    this.commit('imagine.factory.task', { taskId: id, status: t.status });

    try {
      let result: TaskResult;
      try {
        result = await this.deps.runner.run(this.contractForModel(t), this.context(t, ctrl.signal));
      } catch (err) {
        if (ctrl.signal.aborted) return;
        result = {
          taskId: id,
          status: 'failed',
          evidence: [],
          summary: `El agente falló: ${err instanceof Error ? err.message : 'error'}.`,
          usage: { steps: 0, inputTokens: 0, outputTokens: 0 },
        };
      }
      t.usage = {
        steps: t.usage.steps + result.usage.steps,
        inputTokens: t.usage.inputTokens + result.usage.inputTokens,
        outputTokens: t.usage.outputTokens + result.usage.outputTokens,
      };
      this.budget.charge(t.model!.model, result.usage);
      if (ctrl.signal.aborted) return;
      if (result.checkpoint) t.checkpoint = result.checkpoint;
      t.summary = result.summary;

      if (result.status === 'blocked') {
        const waiting = this.state.approvals.some((a) => a.taskId === id && a.status === 'pending');
        if (waiting) {
          t.status = 'awaiting_approval';
          t.evidence = result.evidence;
          this.commit('imagine.factory.task', { taskId: id, status: t.status });
          return;
        }
        // Blocked before doing anything (no computer, no model): corrections
        // cannot fix the infrastructure, so the run stops and says why.
        if (result.usage.steps === 0) {
          t.status = 'failed';
          t.evidence = result.evidence;
          this.commit('imagine.factory.task', { taskId: id, status: t.status });
          this.halt = result.summary || 'No se pudo empezar la tarea.';
          this.poke();
          return;
        }
      }
      // The model itself failed (provider error, its account out of credit, an
      // API it does not support), before or during a step: another model of
      // the role's tier takes over; corrections would only repeat the same
      // call. Quota (the provider account out of credit) also switches model. The
      // work so far stays in the computer and the next model continues it.
      const quota = result.status === 'failed' && result.summary.includes(QUOTA_PREFIX.trim());
      if (quota || (result.status === 'failed' && result.summary.includes('El modelo falló'))) {
        if (t.model) this.failedModels.add(modelKey(t.model.model));
        this.logAttempt(t, 'model_error');
        const next = await this.otherModel(t);
        if (next) {
          t.model = { model: next };
          t.status = 'pending';
          delete t.startedAt;
          this.commit('imagine.factory.task', {
            taskId: id,
            status: t.status,
            switchedModel: next,
          });
          return;
        }
        t.status = 'failed';
        t.evidence = result.evidence;
        this.commit('imagine.factory.task', { taskId: id, status: t.status });
        // No model left: say plainly what ran out and when it comes back.
        this.halt = quota
          ? `${quotaLine(result.summary)} Lo avanzado queda guardado en tu computadora.`
          : result.summary;
        this.poke();
        return;
      }
      if (result.status !== 'done') {
        t.evidence = result.evidence;
        const failing = result.evidence
          .filter((e) => !e.ok)
          .map((e) => ({ criterionId: e.criterionId, text: e.criterionId, detail: e.detail }));
        const why: ClimbReason =
          failing.length > 0
            ? 'checks'
            : /no respondió|model_stalled|se repite|sin avanzar/i.test(result.summary)
              ? 'stuck'
              : 'failed';
        return this.fail(t, result.summary || 'La tarea no se completó.', failing, why);
      }

      t.status = 'verifying';
      this.commit('imagine.factory.task', { taskId: id, status: t.status });
      const evaluation = await evaluateTask(t.contract, result, {
        judge: this.deps.judge ?? structuredJudge(this.deps.structured),
        verifierFor: async (kind) => {
          const choice = await verifierModel(this.deps.pool, kind, this.producersOf(t));
          if (choice) t.verifier = choice;
          return choice?.model ?? null;
        },
        ...(this.deps.loadImage ? { loadImage: this.deps.loadImage } : {}),
        onCall: () => this.budget.countIteration(),
        // Bounded review: the last allowed round fails only blockers.
        finalRound: t.round >= this.budget.limits.maxCorrectionRounds,
        now: this.now,
        signal: ctrl.signal,
      });
      for (const u of evaluation.usage) this.budget.charge(u, u);
      if (ctrl.signal.aborted) return;
      t.evidence = evaluation.evidence;
      this.commit('imagine.factory.evidence', {
        taskId: id,
        ok: evaluation.ok,
        failing: evaluation.failing,
      });
      if (!evaluation.ok) {
        const n = evaluation.failing.length;
        return this.fail(
          t,
          `${n} ${n === 1 ? 'criterio no cumple' : 'criterios no cumplen'}: ${evaluation.failing.map((f) => f.text).join('; ')}`,
          evaluation.failing,
          'review'
        );
      }
      t.status = 'done';
      t.endedAt = this.now();
      this.logAttempt(t, 'accepted');
      this.commit('imagine.factory.task', { taskId: id, status: t.status });
    } catch (err) {
      if (ctrl.signal.aborted) return;
      this.fail(t, `Error al evaluar: ${err instanceof Error ? err.message : 'error'}.`, []);
    } finally {
      runSignal.removeEventListener('abort', onAbort);
      this.controllers.delete(id);
    }
  }

  /** Models that produced the work a task's evidence speaks about. */
  private producersOf(t: TaskState): ModelRef[] {
    const out: ModelRef[] = [];
    if (t.model) out.push(t.model.model);
    if (ROLE_REGISTRY[t.contract.role].independent) {
      const byId = new Map(Object.values(this.state.tasks).map((x) => [x.contract.id, x.contract]));
      for (const b of buildersOf(t.contract, byId)) {
        const m = this.state.tasks[b]?.model?.model;
        if (m) out.push(m);
      }
    }
    return out;
  }

  // --- corrections -----------------------------------------------------------------

  private fail(
    t: TaskState,
    reason: string,
    failing: Array<{ criterionId: string; text: string; detail: string }>,
    why: ClimbReason = 'failed'
  ): void {
    t.status = 'failed';
    t.error = reason;
    t.endedAt = this.now();
    this.logAttempt(t, why === 'review' ? 'rejected' : 'failed');
    this.commit('imagine.factory.task', { taskId: t.contract.id, status: t.status });
    if (t.round >= this.budget.limits.maxCorrectionRounds) return;
    this.correct(t, reason, failing, why);
  }

  private nextId(base: string, suffix: string): string {
    let n = 1;
    while (this.state.tasks[`${base}.${suffix}${n}`]) n += 1;
    return `${base}.${suffix}${n}`;
  }

  private rootId(t: TaskState): string {
    let cur = t;
    while (cur.correctionOf && this.state.tasks[cur.correctionOf])
      cur = this.state.tasks[cur.correctionOf]!;
    return cur.contract.id;
  }

  private addTask(contract: TaskContract, from: TaskState, round: number): TaskState {
    const ts: TaskState = {
      contract,
      status: 'pending',
      attempts: 0,
      round,
      correctionOf: from.contract.id,
      ...(from.model ? { model: from.model } : {}),
      evidence: [],
      usage: { steps: 0, inputTokens: 0, outputTokens: 0 },
    };
    this.state.tasks[contract.id] = ts;
    this.state.order.push(contract.id);
    return ts;
  }

  /** Points every not-yet-started task that waited on `from` to `to`. */
  private rewire(from: string, to: string, except: ReadonlySet<string>): void {
    for (const t of Object.values(this.state.tasks)) {
      if (except.has(t.contract.id)) continue;
      if (t.status !== 'pending' && t.status !== 'awaiting_approval' && t.status !== 'blocked')
        continue;
      if (!t.contract.dependsOn.includes(from)) continue;
      t.contract = {
        ...t.contract,
        dependsOn: t.contract.dependsOn.map((d) => (d === from ? to : d)),
      };
      if (t.status === 'blocked') {
        t.status = 'pending';
        delete t.error;
      }
    }
  }

  /**
   * A correction to the owner of the failure (design §5 step 5). A builder's
   * failure goes back to its own role. A verifier's failure goes to the
   * builders of the work it verified, and the verification runs again (same
   * independent verifier) after their fixes.
   */
  private correct(
    t: TaskState,
    reason: string,
    failing: Array<{ criterionId: string; text: string; detail: string }>,
    why: ClimbReason
  ): void {
    const round = t.round + 1;
    const findings = [
      `Corrección (ronda ${round}): ${reason}`,
      ...failing.map((f) => `Falla «${f.text}»: ${f.detail}`),
    ];
    const added: string[] = [];

    if (!ROLE_REGISTRY[t.contract.role].independent) {
      const fix = this.addTask(
        {
          ...t.contract,
          id: this.nextId(this.rootId(t), 'fix'),
          title: `Corregir: ${this.state.tasks[this.rootId(t)]!.contract.title}`,
          inputs: [...t.contract.inputs, ...findings],
        },
        t,
        round
      );
      // The correction climbs one step of the role's model ladder.
      const up = this.climb(t.model, t.contract.role, why);
      if (up) fix.model = up;
      t.supersededBy = fix.contract.id;
      this.rewire(t.contract.id, fix.contract.id, new Set([fix.contract.id]));
      added.push(fix.contract.id);
    } else {
      const byId = new Map(Object.values(this.state.tasks).map((x) => [x.contract.id, x.contract]));
      const builders = buildersOf(t.contract, byId)
        .map((b) => this.state.tasks[b]!)
        .filter((b) => !b.supersededBy);
      const fixIds = new Map<string, string>();
      for (const b of builders) {
        const fix = this.addTask(
          {
            ...b.contract,
            id: this.nextId(this.rootId(b), 'fix'),
            title: `Corregir: ${this.state.tasks[this.rootId(b)]!.contract.title}`,
            dependsOn: [b.contract.id],
            inputs: [
              ...b.contract.inputs,
              `Lo encontró ${t.contract.role} al verificar «${t.contract.title}».`,
              ...findings,
            ],
          },
          b,
          round
        );
        // The verifier rejected the builder's work: the builder's fix climbs.
        const up = this.climb(b.model, b.contract.role, 'review');
        if (up) fix.model = up;
        fixIds.set(b.contract.id, fix.contract.id);
        added.push(fix.contract.id);
      }
      const rerun = this.addTask(
        {
          ...t.contract,
          id: this.nextId(this.rootId(t), 'r'),
          dependsOn: [
            ...new Set([
              ...t.contract.dependsOn.map((d) => fixIds.get(d) ?? d),
              ...fixIds.values(),
            ]),
          ],
        },
        t,
        round
      );
      // A fix that climbed onto the verifier's model: the re-verification
      // moves to the closest independent step of its own ladder.
      const fixModels = [...fixIds.values()]
        .map((id) => this.state.tasks[id]?.model?.model)
        .filter((m): m is ModelRef => !!m);
      if (rerun.model && fixModels.some((m) => sameModel(m, rerun.model!.model))) {
        const ladder = this.ladderFor(rerun.model, rerun.contract.role);
        const pick = ladder
          ? chooseIndependent(
              ladder.steps.map((x) => x.model),
              fixModels
            )
          : null;
        if (pick && pick.independence !== 'none') {
          const step = ladder!.steps.findIndex((x) => x.model === pick.model);
          rerun.model = { ...pick, step, steps: ladder!.steps.length };
        }
      }
      t.supersededBy = rerun.contract.id;
      const except = new Set([rerun.contract.id, ...fixIds.values()]);
      for (const [b, fix] of fixIds) this.rewire(b, fix, except);
      this.rewire(t.contract.id, rerun.contract.id, except);
      added.push(rerun.contract.id);
    }
    this.commit('imagine.factory.correction', { taskId: t.contract.id, added, round });
  }

  // --- ending -----------------------------------------------------------------------

  private conclude(): void {
    const live = this.live();
    const waiting = this.state.approvals.filter((a) => a.status === 'pending');
    if (this.paused) return;
    if (waiting.length > 0 && live.some((t) => t.status === 'awaiting_approval')) {
      this.budget.stopClock();
      this.state.status = 'awaiting_approval';
      this.state.message =
        waiting.length === 1
          ? `Necesito tu aprobación para continuar: ${waiting[0]!.summary}.`
          : `Necesito tu aprobación para ${waiting.length} pasos antes de continuar.`;
      this.commit('imagine.factory.waiting', { approvals: waiting.map((a) => ({ ...a })) });
      return;
    }
    if (live.every((t) => SATISFIED.has(t.status))) return this.finish('done');
    const failed = live.filter((t) => t.status === 'failed');
    const blocked = live.filter((t) => t.status === 'blocked');
    const names = failed.map((t) => `«${t.contract.title}»`).join(', ');
    this.finish(
      'failed',
      failed.length > 0
        ? `No se pudo completar ${names} tras ${this.budget.limits.maxCorrectionRounds} ${this.budget.limits.maxCorrectionRounds === 1 ? 'corrección' : 'correcciones'}${blocked.length > 0 ? `; ${blocked.length} ${blocked.length === 1 ? 'tarea quedó bloqueada' : 'tareas quedaron bloqueadas'}` : ''}.`
        : 'El equipo no pudo avanzar: quedaron tareas bloqueadas.'
    );
  }

  private finish(status: FactoryState['status'], message?: string): void {
    this.budget.stopClock();
    this.state.status = status;
    if (message) this.state.message = message;
    else delete this.state.message;
    const type: FactoryEventType =
      status === 'done'
        ? 'imagine.factory.done'
        : status === 'cancelled'
          ? 'imagine.factory.stopped'
          : status === 'budget_exhausted'
            ? 'imagine.factory.budget'
            : 'imagine.factory.failed';
    this.commit(type, message ? { message } : {});
  }

  // --- persistence + events ------------------------------------------------------------

  /**
   * Records a change: bumps the revision, snapshots the budget, queues the
   * save (in order) and emits the event with the whole state. `persist`
   * false skips the save (runtime chatter); the next transition saves.
   */
  private commit(
    type: FactoryEventType,
    extra: Record<string, unknown> = {},
    persist = true
  ): void {
    this.state.budget = this.budget.snapshot();
    this.state.updatedAt = this.now();
    this.state.revision += 1;
    const snapshot = structuredClone(this.state);
    if (persist) {
      this.saving = this.saving
        .then(() => this.deps.store.save(snapshot))
        .catch((err: unknown) => {
          this.saveError = err;
        });
    }
    this.deps.emit({ type, ...extra, state: snapshot });
  }
}

/** The port of a `proc_start` call in a runtime event, or null. */
const modelKey = (m: ModelRef) => `${m.provider}:${m.modelId}`;

/** The «what ran out and when it returns» line of a quota failure (the agent's own text may come first). */
export function quotaLine(summary: string): string {
  const line = summary.split('\n').find((l) => l.includes(QUOTA_PREFIX)) ?? summary.split('\n')[0]!;
  return line
    .slice(line.indexOf(QUOTA_PREFIX) >= 0 ? line.indexOf(QUOTA_PREFIX) + QUOTA_PREFIX.length : 0)
    .trim();
}

export function startedPort(event: { type: string; [key: string]: unknown }): number | null {
  if (event.type !== 'task.tool.call' || event.tool !== 'proc_start') return null;
  const input = event.input as { port?: unknown } | null | undefined;
  const port = typeof input?.port === 'number' ? input.port : Number(input?.port);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}
