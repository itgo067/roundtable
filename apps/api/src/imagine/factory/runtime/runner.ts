import { compactHistory, contextPlan } from './compact';
import { isStepCount, streamText, type StopCondition, type ToolSet } from 'ai';
import type { ToolLogger } from '../../../tools/types';
import { roleSpec } from '../orchestrator/roles';
import type {
  AgentRunner,
  ApprovalRequest,
  Evidence,
  RoleSpec,
  RunContext,
  TaskContract,
  TaskResult,
} from '../types';
import { resolveChecks } from './checks';
import type { AcceptanceCheck, BudgetStop, RunEvent, RunModel } from './contracts';
import { collectEvidence } from './evidence';
import { FACTORY_DIR, isProjectDir, sq } from './paths';
import { createProjectOps, type ProjectOps } from './project-ops';
import { createFactoryTools, type Verdict } from './tools';

/**
 * The factory's AgentRunner (design §3): one task = one AI SDK tool loop in
 * the user's computer.
 *
 * 1. Wakes the computer if needed and makes sure the project dir exists.
 * 2. Runs `streamText` with the role's tools (runtime/tools.ts), stopping on
 *    the task's budget (steps, tokens, minutes) or the run's global budget
 *    (`ctx.budgetLeft()`), and on `ctx.signal`. Always streamed, so models
 *    that only take streamed calls (ChatGPT/Codex backend) work.
 * 3. Runs the acceptance checks ITSELF (runtime/evidence.ts): the status
 *    comes from the evidence, never from what the model says.
 * 4. Saves a git checkpoint of the project.
 *
 * Status: `done` when every runnable criterion passed (or there were none
 * and the loop ended cleanly); `failed` when a check failed, the model call
 * failed, or the budget ran out first; `blocked` when it cannot run (stopped
 * by `ctx.signal`, computer or model unavailable, no budget left at the
 * start) or an approval is pending (`ctx.approve` said «not yet»: the loop
 * stops at once, the work so far is checkpointed, no evidence is run; the
 * orchestrator re-runs the task once the person says yes).
 */

/** Summary prefix of a task stopped by quota (the provider account is out of credit or limits). */
/** A model call with no stream part for this long (and no tool running) is cut off. */
export const MODEL_STALL_MS = 3 * 60_000;

export const QUOTA_PREFIX = 'Sin cuota en el proveedor: ';
export interface AgentRunnerOptions {
  /**
   * The AI SDK model of `ctx.model` (`{ provider, modelId }`). Production:
   * `poolModelResolver(pool)` (model.ts). Null → the task is blocked.
   */
  resolveModel: (ref: RunContext['model'], ctx: RunContext) => Promise<RunModel | null>;
  /** Tests: how long a silent model call may wait (default MODEL_STALL_MS). */
  stallMs?: number;
  /** Role prompt for the task (phase 2). Appended to the runtime's base rules. */
  instructions?: (task: TaskContract, role: RoleSpec) => string | undefined;
  /** Wakes the user's computer (lib/computer/service `wakeComputer`). */
  wake?: (userId: string) => Promise<unknown>;
  /** Tools the runtime does not build (e.g. `web_search`), offered when the role lists them. */
  extraTools?: (task: TaskContract, ctx: RunContext) => ToolSet;
  logger?: ToolLogger;
  now?: () => number;
  /** Tests: the project ops (default: over `ctx.computer`). */
  ops?: (ctx: RunContext) => ProjectOps;
}

export const SUMMARY_MAX = 2_000;

export const RUNTIME_RULES = [
  "You are one member of a software team working inside the user's own Linux computer.",
  'Work only inside the project folder; every path you pass to a tool is relative to it.',
  'Use the tools to do the work: write files, run commands, start servers with proc_start (never with `&` in exec), check them with preview_fetch.',
  'Servers must listen on 0.0.0.0 and on the PORT you choose (HOST and PORT are set by proc_start).',
  'Install dependencies inside the project (npm/pnpm/pip in the project folder); never use sudo.',
  'Never deploy, publish, push, read secrets or delete outside the project: those ask the person and are usually not needed.',
  'When you are done, stop calling tools and answer with a short summary of what you did and anything left open. The runtime then verifies the acceptance criteria itself; claiming success does not count.',
].join('\n');

export function taskBrief(task: TaskContract, ctx: RunContext, maxSteps: number): string {
  const runnable = task.acceptance.some((a) => a.evidence !== 'review');
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- (none)');
  const criteria = task.acceptance.length
    ? task.acceptance.map((a) => `- [${a.id}] (${a.evidence}) ${a.text}`).join('\n')
    : '- (none)';
  return [
    `# Task ${task.id}: ${task.title}`,
    `Role: ${task.role}`,
    `Project folder: ${ctx.projectDir}`,
    '',
    '## Inputs',
    list(task.inputs),
    '',
    '## Deliverables',
    list(task.outputs),
    '',
    '## Acceptance criteria (verified by the runtime after you finish)',
    criteria,
    '',
    ...(runnable
      ? [
          'For criteria whose text has no runnable spec in backticks, call declare_checks before finishing (a command that exits 0, an HTTP request to your server, a file + pattern, or a screenshot of a port).',
          '',
        ]
      : []),
    `Budget: at most ${maxSteps} steps.`,
  ].join('\n');
}

type Usage =
  | {
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
      inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
    }
  | undefined;

/**
 * Input tokens weighted by what they cost: prompt-cache reads at 0.1, writes
 * at 1.25 (Anthropic's rates; others read cheaper too). A loop resends its
 * history every step, mostly from cache: counting it raw spent a task's
 * budget ~10× faster than its real cost.
 */
export function effectiveInputTokens(u: Usage): number {
  const input = u?.inputTokens ?? 0;
  const read = Math.min(input, u?.inputTokenDetails?.cacheReadTokens ?? 0);
  const write = Math.min(input - read, u?.inputTokenDetails?.cacheWriteTokens ?? 0);
  return Math.ceil(input - read - write + read * 0.1 + write * 1.25);
}
const tokensOf = (u: Usage) => effectiveInputTokens(u) + (u?.outputTokens ?? 0);

function clip(value: unknown, max = 2_000): unknown {
  try {
    const s = JSON.stringify(value);
    if (s === undefined || s.length <= max) return value;
    return `${s.slice(0, max)}…`;
  } catch {
    return String(value).slice(0, max);
  }
}

const isFailure = (output: unknown) =>
  !!output && typeof output === 'object' && 'error' in (output as Record<string, unknown>);

export function createAgentRunner(opts: AgentRunnerOptions): AgentRunner {
  const now = opts.now ?? Date.now;

  return {
    async run(task: TaskContract, ctx: RunContext): Promise<TaskResult> {
      const usage = { steps: 0, inputTokens: 0, outputTokens: 0 };
      const emit = (e: RunEvent) => {
        try {
          ctx.emit(e);
        } catch (err) {
          opts.logger?.warn({ err: String(err) }, 'factory: emit failed');
        }
      };
      const finish = (
        status: TaskResult['status'],
        summary: string,
        evidence: Evidence[] = [],
        checkpoint?: string
      ): TaskResult => {
        emit({ type: 'task.finished', taskId: task.id, status, usage: { ...usage } });
        return {
          taskId: task.id,
          status,
          evidence,
          ...(checkpoint ? { checkpoint } : {}),
          summary,
          usage: { ...usage },
        };
      };

      const modelId = `${ctx.model.provider}:${ctx.model.modelId}`;
      emit({ type: 'task.started', taskId: task.id, role: task.role, model: modelId });
      if (ctx.signal.aborted) return finish('blocked', 'Detenida antes de empezar.');
      if (!isProjectDir(ctx.projectDir)) {
        return finish('blocked', `Carpeta de proyecto no válida: ${ctx.projectDir}`);
      }

      // 1. The computer, awake, with the project dir in place.
      try {
        const state = await ctx.computer.state(ctx.userId);
        if (state.state !== 'running') {
          if (!opts.wake) return finish('blocked', 'La computadora está dormida.');
          await opts.wake(ctx.userId);
        }
        const mk = await ctx.computer.exec(
          ctx.userId,
          { command: `mkdir -p ${sq(`${ctx.projectDir}/${FACTORY_DIR}/proc`)}`, timeoutMs: 30_000 },
          ctx.signal
        );
        if (mk.exitCode !== 0) throw new Error(mk.stderr || 'mkdir failed');
      } catch (err) {
        if (ctx.signal.aborted) return finish('blocked', 'Detenida.');
        return finish(
          'blocked',
          `La computadora no está disponible: ${err instanceof Error ? err.message : String(err)}`
        );
      }

      // 2. Budget: the task's own, capped by what the run has left.
      const left = ctx.budgetLeft();
      const maxSteps = Math.max(0, Math.min(task.budget.maxSteps, left.steps));
      const maxTokens = Math.max(0, Math.min(task.budget.maxTokens, left.tokens));
      const maxMinutes = Math.max(0, Math.min(task.budget.maxMinutes, left.minutes));
      if (maxSteps < 1 || maxTokens < 1 || maxMinutes <= 0) {
        emit({ type: 'task.budget', taskId: task.id, reason: 'global' });
        return finish('blocked', 'No queda presupuesto para esta tarea.');
      }

      let model: RunModel | null = null;
      try {
        model = await opts.resolveModel(ctx.model, ctx);
      } catch (err) {
        opts.logger?.warn({ err: String(err), model: modelId }, 'factory: model not resolved');
      }
      if (!model) return finish('blocked', `El modelo ${modelId} no está disponible.`);

      const ops = opts.ops
        ? opts.ops(ctx)
        : createProjectOps({
            userId: ctx.userId,
            projectDir: ctx.projectDir,
            computer: ctx.computer,
            signal: ctx.signal,
          });
      let pending: ApprovalRequest | null = null;
      const declared = new Map<string, AcceptanceCheck>();
      const verdicts = new Map<string, Verdict>();
      const tools = createFactoryTools({
        ctx,
        task,
        ops,
        onApprovalPending: (req) => {
          pending ??= req;
        },
        onDeclareCheck: (id, check) => declared.set(id, check),
        onVerdict: (id, verdict) => verdicts.set(id, verdict),
        seeImages: model.vision === true,
        extra: opts.extraTools?.(task, ctx) ?? {},
        logger: opts.logger,
      });

      const loop = new AbortController();
      const onAbort = () => loop.abort(ctx.signal.reason);
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      let budgetStop: BudgetStop | null = null;
      const timer = setTimeout(() => {
        budgetStop = 'minutes';
        loop.abort(new Error('budget_minutes'));
      }, maxMinutes * 60_000);

      // A model that stops answering (no stream part for MODEL_STALL_MS while no
      // tool is running) is cut off and reported as a model failure, so the
      // orchestrator switches model instead of waiting for the task timer
      // (seen live: a call hung 26 minutes).
      let lastPartAt = Date.now();
      let toolsRunning = 0;
      let stalled = false;
      const stallWatch = setInterval(
        () => {
          if (toolsRunning > 0 || loop.signal.aborted) return;
          if (Date.now() - lastPartAt >= (opts.stallMs ?? MODEL_STALL_MS)) {
            stalled = true;
            loop.abort(new Error('model_stalled'));
          }
        },
        Math.min(5_000, opts.stallMs ?? MODEL_STALL_MS)
      );

      const overTokens: StopCondition<ToolSet> = ({ steps }) => {
        const used = steps.reduce((n, s) => n + tokensOf(s.usage), 0);
        if (used >= maxTokens) budgetStop = 'tokens';
        return used >= maxTokens;
      };
      const overGlobal: StopCondition<ToolSet> = () => {
        const l = ctx.budgetLeft();
        const out = l.steps <= 0 || l.tokens <= 0 || l.minutes <= 0;
        if (out) budgetStop = 'global';
        return out;
      };

      const awaitingApproval: StopCondition<ToolSet> = () => pending !== null;
      const role = roleSpec(task.role);
      const extra = opts.instructions?.(task, role);
      let finalText = '';
      let stepText = '';
      let modelError: unknown = null;
      let lastFinish: string | undefined;

      const context = contextPlan(
        model.languageModel as { provider?: unknown },
        model.id,
        model.providerOptions as Record<string, Record<string, unknown>> | undefined
      );
      try {
        const result = streamText({
          model: model.languageModel,
          instructions: extra ? `${RUNTIME_RULES}\n\n${extra}` : RUNTIME_RULES,
          messages: [{ role: 'user', content: taskBrief(task, ctx, maxSteps) }],
          tools,
          stopWhen: [isStepCount(maxSteps), overTokens, overGlobal, awaitingApproval],
          // Old long tool payloads become a short note (compact.ts) so the
          // history stops growing; Anthropic clears them on the server.
          ...(context.compactClientSide
            ? { prepareStep: ({ messages }) => ({ messages: compactHistory(messages) }) }
            : {}),
          abortSignal: loop.signal,
          ...(context.providerOptions
            ? {
                providerOptions: context.providerOptions as NonNullable<
                  Parameters<typeof streamText>[0]['providerOptions']
                >,
              }
            : {}),
          ...(model.maxOutputTokens !== undefined
            ? { maxOutputTokens: model.maxOutputTokens }
            : {}),
          ...(model.temperature !== undefined ? { temperature: model.temperature } : {}),
          onError: () => {},
        });
        for await (const part of result.stream) {
          lastPartAt = Date.now();
          if (part.type === 'tool-call') toolsRunning++;
          if ((part.type === 'tool-result' || part.type === 'tool-error') && toolsRunning > 0)
            toolsRunning--;
          switch (part.type) {
            case 'start-step':
              usage.steps++;
              stepText = '';
              emit({ type: 'task.step', taskId: task.id, step: usage.steps, maxSteps });
              break;
            case 'text-delta':
              stepText += part.text;
              break;
            case 'tool-call':
              emit({
                type: 'task.tool.call',
                taskId: task.id,
                tool: part.toolName,
                input: clip(part.input),
              });
              break;
            case 'tool-result':
              emit({
                type: 'task.tool.result',
                taskId: task.id,
                tool: part.toolName,
                ok: !isFailure(part.output),
                output: clip(part.output),
              });
              break;
            case 'tool-error':
              emit({
                type: 'task.tool.result',
                taskId: task.id,
                tool: part.toolName,
                ok: false,
                output: { error: String((part.error as Error)?.message ?? part.error) },
              });
              break;
            case 'finish-step': {
              const u = part.usage as Usage;
              usage.inputTokens += effectiveInputTokens(u);
              usage.outputTokens += u?.outputTokens ?? 0;
              lastFinish = part.finishReason;
              if (stepText.trim()) {
                finalText = stepText.trim();
                emit({ type: 'task.text', taskId: task.id, text: finalText.slice(0, SUMMARY_MAX) });
              }
              break;
            }
            case 'error':
              modelError = part.error;
              break;
            default:
              break;
          }
        }
      } catch (err) {
        if (!loop.signal.aborted) modelError = err;
      } finally {
        clearTimeout(timer);
        clearInterval(stallWatch);
        if (stalled && !ctx.signal.aborted)
          modelError = new Error(
            `no respondió en ${Math.round((opts.stallMs ?? MODEL_STALL_MS) / 60_000)} minutos`
          );
        ctx.signal.removeEventListener('abort', onAbort);
      }

      if (ctx.signal.aborted) return finish('blocked', 'Detenida.');

      if (pending) {
        // Not approved yet: nothing sensitive ran. Keep the work so far and stop.
        const p = pending as ApprovalRequest;
        const c = await ops
          .checkpoint(`factory(${task.role}): ${task.title} [${task.id}] (pausa)`)
          .catch(() => null);
        if (c?.commit) emit({ type: 'task.checkpoint', taskId: task.id, commit: c.commit });
        return finish(
          'blocked',
          `Esperando tu aprobación: ${p.summary}${p.command ? ` (${p.command})` : ''}.`,
          [],
          c?.commit ?? undefined
        );
      }
      // The step cap ends the loop while the model still wanted tools.
      if (!budgetStop && usage.steps >= maxSteps && lastFinish === 'tool-calls') {
        budgetStop = 'steps';
      }
      if (budgetStop) emit({ type: 'task.budget', taskId: task.id, reason: budgetStop });

      // 3–4. Evidence run by the runtime, checkpoint, status and summary.
      return closeTask({
        ops,
        task,
        ctx,
        role,
        declared,
        verdicts,
        emit,
        now,
        finish,
        finalText,
        modelError,
        budgetStop,
        logger: opts.logger,
      });
    },
  };
}

/** What a loop hands to `closeTask` once the agent is done. */
export interface CloseTaskInput {
  ops: ProjectOps;
  task: TaskContract;
  ctx: RunContext;
  role: RoleSpec;
  declared: Map<string, AcceptanceCheck>;
  verdicts: Map<string, Verdict>;
  emit: (e: RunEvent) => void;
  now: () => number;
  finish: (
    status: TaskResult['status'],
    summary: string,
    evidence?: Evidence[],
    checkpoint?: string
  ) => TaskResult;
  finalText: string;
  modelError: unknown;
  budgetStop: BudgetStop | null;
  logger?: ToolLogger;
}

/**
 * The end of every task, whoever did the work (our tool loop or an agent CLI,
 * cli-runner.ts): the runtime runs the acceptance checks itself, saves a git
 * checkpoint, and the status comes from the evidence, never from the agent.
 */
export async function closeTask(i: CloseTaskInput): Promise<TaskResult> {
  const { ops, task, ctx, role, declared, verdicts, emit, now, finish, finalText } = i;
  const { modelError, budgetStop } = i;
  const evidence = await collectEvidence(
    ops,
    task,
    resolveChecks(task, declared),
    (e) => emit({ type: 'task.evidence', taskId: task.id, evidence: e }),
    now
  );
  if (ctx.signal.aborted) return finish('blocked', 'Detenida.', evidence);
  // An independent verifier's own verdicts are its review evidence.
  if (role.independent) {
    for (const c of task.acceptance) {
      if (c.evidence !== 'review') continue;
      const e = verdictEvidence(c.id, task.role, verdicts.get(c.id), now());
      evidence.push(e);
      emit({ type: 'task.evidence', taskId: task.id, evidence: e });
    }
  }

  let checkpoint: string | undefined;
  try {
    const c = await ops.checkpoint(`factory(${task.role}): ${task.title} [${task.id}]`);
    if (c.commit) {
      checkpoint = c.commit;
      emit({ type: 'task.checkpoint', taskId: task.id, commit: c.commit });
    }
  } catch (err) {
    i.logger?.warn({ err: String(err), taskId: task.id }, 'factory: checkpoint failed');
  }

  const failed = evidence.filter((e) => !e.ok);
  const status: TaskResult['status'] =
    evidence.length > 0
      ? failed.length === 0
        ? 'done'
        : 'failed'
      : modelError || budgetStop
        ? 'failed'
        : 'done';

  const notes: string[] = [];
  if (budgetStop) notes.push(BUDGET_NOTE[budgetStop]);
  if (modelError) {
    // A quota answer (the provider account is out of credit) is not a broken
    // model: the orchestrator stops or switches instead of correcting.
    const quota = (modelError as { status?: unknown })?.status === 402;
    notes.push(
      `${quota ? QUOTA_PREFIX : 'El modelo falló: '}${modelError instanceof Error ? modelError.message : String(modelError)}`.slice(
        0,
        300
      )
    );
  }
  if (evidence.length > 0) {
    notes.push(
      failed.length === 0
        ? `Criterios verificados: ${evidence.length} de ${evidence.length}.`
        : `Criterios sin cumplir: ${failed.map((e) => e.criterionId).join(', ')} (${evidence.length - failed.length} de ${evidence.length} cumplidos).`
    );
  }
  const summary = [finalText.slice(0, SUMMARY_MAX), ...notes].filter(Boolean).join('\n\n');
  return finish(status, summary || 'Sin resumen.', evidence, checkpoint);
}

const VERDICT_MAX = 3_000;

/** A verifier's verdict (or its absence) as the evidence of a review criterion. */
export function verdictEvidence(
  criterionId: string,
  role: string,
  verdict: Verdict | undefined,
  at: number
): Evidence {
  if (!verdict)
    return {
      criterionId,
      ok: false,
      kind: 'review',
      detail: `[veredicto de ${role}] El verificador no registró un veredicto.`,
      at,
    };
  const findings = verdict.findings.map(
    (f) => `- [${f.severity}] ${f.where}: ${f.problem} → ${f.fix}`
  );
  const detail = [`[veredicto de ${role}] ${verdict.summary}`, ...findings].join('\n');
  return {
    criterionId,
    ok: verdict.ok,
    kind: 'review',
    detail: detail.length > VERDICT_MAX ? `${detail.slice(0, VERDICT_MAX)}…` : detail,
    at,
  };
}

const BUDGET_NOTE: Record<BudgetStop, string> = {
  steps: 'Se agotaron los pasos de la tarea.',
  tokens: 'Se agotaron los tokens de la tarea.',
  minutes: 'Se agotó el tiempo de la tarea.',
  global: 'Se agotó el presupuesto del proyecto.',
};
