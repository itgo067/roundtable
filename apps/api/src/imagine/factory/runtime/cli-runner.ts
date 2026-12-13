import type { ToolLogger } from '../../../tools/types';
import { roleSpec } from '../orchestrator/roles';
import type {
  AgentRunner,
  Evidence,
  RoleSpec,
  RunContext,
  TaskContract,
  TaskResult,
} from '../types';
import {
  CLI_AGENTS,
  agentTuning,
  isCliAgentId,
  isSessionId,
  type CliAgentId,
  type CliAgentSpec,
  AGENT_PROVIDER,
  isAgentEffort,
  type CliLaunch,
  type ParseState,
} from './cli-agents';
import type { RunEvent } from './contracts';
import { FACTORY_DIR, isProjectDir, oneE2eAtATime, sq } from './paths';
import { createProjectOps, type ProjectOps } from './project-ops';
import { SUMMARY_MAX, closeTask, taskBrief } from './runner';
import type { Verdict } from './tools';

/**
 * «Usa tu agente»: the AgentRunner for tasks assigned to a coding-agent CLI
 * the person has in their computer (`ctx.model = { provider: 'agent',
 * modelId: 'claude-code' | 'codex' }`, cli-agents.ts). The CLI does the work
 * with its own tools and the person's own sign-in; Roundtable launches it in
 * the background, turns its JSON output into the Mesa's events and, when it
 * is done, closes the task exactly like the tool loop does (`closeTask`):
 * the runtime runs the acceptance checks itself.
 *
 * A CLI that is missing, not signed in, out of its plan's limits or failing
 * ends as «El modelo falló: …», so the orchestrator moves the task to the
 * Roundtable models (the model switch the factory already has).
 */

export interface CliRunnerOptions {
  instructions?: (task: TaskContract, role: RoleSpec) => string | undefined;
  wake?: (userId: string) => Promise<unknown>;
  logger?: ToolLogger;
  now?: () => number;
  /** How often the output is read (default 2 s). */
  pollMs?: number;
  /** No new output for this long (and the CLI still alive): cut off (default 15 min). */
  stallMs?: number;
  /** Tests: the project ops (default: over `ctx.computer`). */
  ops?: (ctx: RunContext) => ProjectOps;
  sleep?: (ms: number) => Promise<void>;
}

export const CLI_STALL_MS = 15 * 60_000;
const AGENT_DIR = `${FACTORY_DIR}/agent`;
const ALIVE = '__RT_ALIVE__';

/** What is kept of an agent's session between a task and its corrections. */
interface SavedSession {
  sessionId: string;
  /** Claude Code's cumulative list-price estimate when it was saved. */
  costUsd?: number;
}

/**
 * The task a correction belongs to: the scheduler names corrections
 * `<root>.fix<n>` (a builder's) and `<root>.r<n>` (a verifier's rerun).
 */
export function lineageRoot(taskId: string): string {
  return taskId.replace(/\.(?:fix|r)\d+$/, '');
}

/** One session file per line of work and agent (`.factory/agent/<root>.<agent>.session.json`). */
export function sessionFile(projectDir: string, taskId: string, agent: CliAgentId): string {
  const root = lineageRoot(taskId).replace(/[^a-zA-Z0-9._-]/g, '_');
  return `${projectDir}/${AGENT_DIR}/${root}.${agent}.session.json`;
}

/** How the CLI must leave things for the runtime's checks (it has no proc_start). */
export function cliRules(
  task: TaskContract,
  verdictFile: string | null,
  projectDir?: string
): string {
  return [
    "You are one member of a software team, working in the project folder of the user's own Linux computer.",
    'Do the whole task yourself: write the files, install dependencies inside the project, run and test it.',
    'Never deploy, publish, push, read secrets (.env, ~/.ssh) or touch anything outside the project.',
    `If a criterion needs a server running (an HTTP check or a screenshot), leave it running in the background when you finish, listening on 0.0.0.0 and the port the criterion names, started like this so it survives you: \`mkdir -p ${FACTORY_DIR}/proc && setsid nohup <command> > ${FACTORY_DIR}/proc/<name>.log 2>&1 < /dev/null & echo $! > ${FACTORY_DIR}/proc/<name>.pid\` (name: lowercase letters, digits, - or _). Check it answers before you finish.`,
    ...(projectDir
      ? [
          `Run end-to-end tests (Playwright, Cypress, anything that starts the app on fixed ports) only inside the project's test lock, so two runs never fight for the same ports: \`${oneE2eAtATime('npx playwright test', projectDir).replace(/\n/g, '; ')}\` (same wrapper for any other e2e command).`,
        ]
      : []),
    ...(verdictFile
      ? [
          'Your own sandbox may forbid opening ports or starting servers (listen EPERM, nice EPERM). That is your sandbox, not the project: never report it as a finding and never set ok=false because of it. Roundtable runs the HTTP and browser checks itself; review the code, run what your sandbox allows, and judge only what you could verify or read.',
          `You are an independent verifier: do not change the code. When done, write your verdict as JSON to \`${verdictFile}\`: {"ok": boolean, "summary": string, "findings": [{"severity": "blocker"|"major"|"minor", "where": string, "problem": string, "fix": string}]}. ok=false when any blocker or major finding remains.`,
        ]
      : []),
    'When you are done, answer with a short summary of what you did and anything left open. Roundtable then runs the acceptance checks itself; claiming success does not count.',
    `Task contract (${task.id}):`,
  ].join('\n');
}

export function createCliRunner(opts: CliRunnerOptions = {}): AgentRunner {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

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

      const agentId = ctx.model.modelId;
      emit({ type: 'task.started', taskId: task.id, role: task.role, model: `agent:${agentId}` });
      if (ctx.signal.aborted) return finish('blocked', 'Detenida antes de empezar.');
      if (!isProjectDir(ctx.projectDir)) {
        return finish('blocked', `Carpeta de proyecto no válida: ${ctx.projectDir}`);
      }
      if (!isCliAgentId(agentId))
        return finish('failed', `El modelo falló: agente desconocido «${agentId}».`);
      const agent: CliAgentSpec = CLI_AGENTS[agentId];

      const sh = async (command: string, timeoutMs = 30_000) =>
        ctx.computer.exec(ctx.userId, { command, cwd: ctx.projectDir, timeoutMs }, ctx.signal);

      // 1. The computer, awake, with the project dir in place.
      try {
        const state = await ctx.computer.state(ctx.userId);
        if (state.state !== 'running') {
          if (!opts.wake) return finish('blocked', 'La computadora está dormida.');
          await opts.wake(ctx.userId);
        }
        const mk = await ctx.computer.exec(
          ctx.userId,
          { command: `mkdir -p ${sq(`${ctx.projectDir}/${AGENT_DIR}`)}`, timeoutMs: 30_000 },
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

      const left = ctx.budgetLeft();
      const maxMinutes = Math.max(0, Math.min(task.budget.maxMinutes, left.minutes));
      const maxSteps = Math.max(0, Math.min(task.budget.maxSteps, left.steps));
      if (maxMinutes <= 0 || maxSteps < 1) {
        emit({ type: 'task.budget', taskId: task.id, reason: 'global' });
        return finish('blocked', 'No queda presupuesto para esta tarea.');
      }

      const ops = opts.ops
        ? opts.ops(ctx)
        : createProjectOps({
            userId: ctx.userId,
            projectDir: ctx.projectDir,
            computer: ctx.computer,
            signal: ctx.signal,
          });
      const role = roleSpec(task.role);
      const failWith = (message: string) =>
        closeTask({
          ops,
          task,
          ctx,
          role,
          declared: new Map(),
          verdicts: new Map(),
          emit,
          now,
          finish,
          finalText: '',
          modelError: new Error(message),
          budgetStop: null,
          logger: opts.logger,
        });

      // 2. Installed and signed in (the CLI's own status; credentials untouched).
      const status = await sh(
        `command -v ${agent.binary} >/dev/null 2>&1 || { echo __RT_MISSING__; exit 0; }; ${agent.statusCommand}`
      ).catch((err: unknown) => ({ exitCode: 1, stdout: '', stderr: String(err) }));
      if (status.stdout.includes('__RT_MISSING__'))
        return failWith(`${agent.label} no está instalado en tu computadora.`);
      if (!agent.signedIn(status.stdout))
        return failWith(`${agent.label} no tiene la sesión iniciada en tu computadora.`);

      // 3. Launch in the background (its own process group), prompt from a file.
      const base = `${ctx.projectDir}/${AGENT_DIR}/${task.id.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const verdictFile = role.independent ? `${AGENT_DIR}/${task.id}.verdict.json` : null;
      const prompt = [
        cliRules(task, verdictFile, ctx.projectDir),
        taskBrief(task, ctx, maxSteps),
        opts.instructions?.(task, role) ?? '',
      ]
        .filter(Boolean)
        .join('\n\n');
      await ctx.computer.writeFile(ctx.userId, `${base}.prompt`, Buffer.from(prompt, 'utf8'));

      // The agent's session for this line of work (the task and its
      // corrections): a correction resumes it, so the agent keeps what it
      // already read and did instead of starting from zero.
      const sessionPath = sessionFile(ctx.projectDir, task.id, agent.id);
      const saved = await ctx.computer
        .readFile(ctx.userId, sessionPath)
        .then((b) => JSON.parse(b.toString('utf8')) as SavedSession)
        .catch(() => null);
      // The ladder step the orchestrator gave this task (model alias and
      // effort); a task without one gets the role's profile.
      const step = ctx.model.provider === AGENT_PROVIDER ? ctx.model : null;
      const tuning: Pick<CliLaunch, 'model' | 'effort'> =
        step && (step.variant || step.effort)
          ? {
              ...(step.variant ? { model: step.variant } : {}),
              ...(isAgentEffort(step.effort) ? { effort: step.effort } : {}),
            }
          : agentTuning(agent.id, task.role);

      const deadline = now() + maxMinutes * 60_000;
      const state: ParseState = { lastText: '' };
      let sessionId: string | null = null;
      let sessionCostUsd: number | undefined;

      type Outcome = {
        result: { ok: boolean; text: string; error?: string } | null;
        stop: 'minutes' | 'stalled' | 'stopped' | null;
        steps: number;
        launchError?: string;
      };
      const runOnce = async (launchOpts: CliLaunch): Promise<Outcome> => {
        emit({
          type: 'task.agent',
          taskId: task.id,
          agent: agent.id,
          ...(launchOpts.model ? { model: launchOpts.model } : {}),
          ...(launchOpts.effort ? { effort: launchOpts.effort } : {}),
          resumed: !!launchOpts.resume,
        });
        const launch = await sh(
          [
            `rm -f ${sq(`${base}.jsonl`)} ${sq(`${base}.err`)}${verdictFile ? ` ${sq(`${ctx.projectDir}/${verdictFile}`)}` : ''}`,
            `setsid nohup bash -lc ${sq(agent.command(`${base}.prompt`, ctx.projectDir, launchOpts))} > ${sq(`${base}.jsonl`)} 2> ${sq(`${base}.err`)} < /dev/null &`,
            'echo $!',
          ].join('\n')
        );
        const pid = Number.parseInt(launch.stdout.trim().split('\n').pop() ?? '', 10);
        if (launch.exitCode !== 0 || !Number.isFinite(pid))
          return { result: null, stop: null, steps: 0, launchError: launch.stderr.slice(0, 200) };
        const kill = () =>
          sh(
            `kill -TERM -- -${pid} 2>/dev/null || kill -TERM ${pid} 2>/dev/null; sleep 1; kill -KILL -- -${pid} 2>/dev/null; true`
          ).catch(() => undefined);

        // 4. Follow its output until it exits, stalls, runs out of time or is stopped.
        let offset = 0;
        let partial = '';
        let lastOutputAt = now();
        let steps = 0;
        let result: Outcome['result'] = null;
        let stop: Outcome['stop'] = null;
        const consume = (chunk: string) => {
          const lines = (partial + chunk).split('\n');
          partial = lines.pop() ?? '';
          for (const line of lines) {
            for (const ev of agent.parse(line, state)) {
              if (ev.kind === 'step') {
                steps++;
                usage.steps++;
                emit({ type: 'task.step', taskId: task.id, step: usage.steps, maxSteps });
              } else if (ev.kind === 'text') {
                emit({ type: 'task.text', taskId: task.id, text: ev.text.slice(0, SUMMARY_MAX) });
              } else if (ev.kind === 'tool') {
                emit({ type: 'task.tool.call', taskId: task.id, tool: ev.tool, input: ev.input });
              } else if (ev.kind === 'session') {
                if (isSessionId(ev.id)) sessionId = ev.id;
              } else if (ev.kind === 'usage') {
                usage.inputTokens += ev.inputTokens;
                usage.outputTokens += ev.outputTokens;
                if (ev.sessionCostUsd !== undefined) sessionCostUsd = ev.sessionCostUsd;
              } else {
                result = ev;
              }
            }
          }
        };

        for (;;) {
          if (ctx.signal.aborted) {
            stop = 'stopped';
            break;
          }
          const r = await sh(
            `tail -c +${offset + 1} ${sq(`${base}.jsonl`)} 2>/dev/null; printf '\\n${ALIVE}%s' "$(kill -0 ${pid} 2>/dev/null && echo 1 || echo 0)"`
          ).catch(() => null);
          if (r) {
            const at = r.stdout.lastIndexOf(`\n${ALIVE}`);
            const chunk = at >= 0 ? r.stdout.slice(0, at) : r.stdout;
            const alive = at >= 0 ? r.stdout.slice(at + ALIVE.length + 1).trim() === '1' : true;
            if (chunk.length > 0) {
              offset += Buffer.byteLength(chunk, 'utf8');
              lastOutputAt = now();
              consume(chunk);
            }
            if (!alive) {
              if (partial) consume('\n');
              break;
            }
          }
          if (now() >= deadline) {
            stop = 'minutes';
            break;
          }
          if (now() - lastOutputAt >= (opts.stallMs ?? CLI_STALL_MS)) {
            stop = 'stalled';
            break;
          }
          await sleep(opts.pollMs ?? 2_000);
        }
        if (stop) await kill();
        return { result, stop, steps };
      };

      const resume = saved?.sessionId && isSessionId(saved.sessionId) ? saved.sessionId : undefined;
      let outcome = await runOnce({ ...tuning, ...(resume ? { resume } : {}) });
      // A resumed session that is gone, or a model the person's plan does
      // not offer, fails before the first step: once more, fresh and with
      // the CLI's own defaults, before calling it a model failure.
      const failedEarly = (o: Outcome) =>
        !o.stop && o.steps === 0 && !(o.result as Outcome['result'])?.ok;
      if (failedEarly(outcome) && !ctx.signal.aborted) {
        const first = outcome;
        sessionId = null;
        sessionCostUsd = undefined;
        outcome = await runOnce({});
        // Failed again the same way: the first answer says why (a limit
        // reached, signed out) better than an empty second one.
        if (failedEarly(outcome) && !outcome.result && first.result) outcome = first;
      }
      if (outcome.launchError !== undefined)
        return failWith(`no se pudo iniciar ${agent.label}: ${outcome.launchError}`);
      const stop = outcome.stop;

      if (sessionId) {
        const sameSession = sessionId === saved?.sessionId;
        const costUsd =
          sessionCostUsd === undefined
            ? undefined
            : Math.max(0, sessionCostUsd - (sameSession ? (saved?.costUsd ?? 0) : 0));
        if (costUsd !== undefined)
          emit({
            type: 'task.agent',
            taskId: task.id,
            agent: agent.id,
            resumed: sameSession,
            costUsd,
          });
        const record: SavedSession = {
          sessionId,
          ...(sessionCostUsd !== undefined ? { costUsd: sessionCostUsd } : {}),
        };
        await ctx.computer
          .writeFile(ctx.userId, sessionPath, Buffer.from(JSON.stringify(record), 'utf8'))
          .catch((err: unknown) =>
            opts.logger?.warn({ err: String(err) }, 'factory: agent session not saved')
          );
      }
      if (stop === 'stopped' || ctx.signal.aborted) return finish('blocked', 'Detenida.');

      // 5. The verifier's verdict, when it is one.
      const verdicts = new Map<string, Verdict>();
      if (verdictFile) {
        const v = await ctx.computer
          .readFile(ctx.userId, `${ctx.projectDir}/${verdictFile}`)
          .then((b) => JSON.parse(b.toString('utf8')) as Verdict)
          .catch(() => null);
        if (v && typeof v.ok === 'boolean') {
          const verdict: Verdict = {
            ok: v.ok,
            summary: String(v.summary ?? ''),
            findings: Array.isArray(v.findings) ? v.findings : [],
          };
          for (const c of task.acceptance) if (c.evidence === 'review') verdicts.set(c.id, verdict);
        }
      }

      const done = outcome.result;
      let modelError: Error | null = null;
      if (stop === 'stalled')
        modelError = new Error(
          `${agent.label} no respondió en ${Math.round((opts.stallMs ?? CLI_STALL_MS) / 60_000)} minutos`
        );
      else if (done && !done.ok) modelError = new Error(`${agent.label}: ${done.error ?? 'error'}`);
      else if (!done && stop !== 'minutes') {
        const err = await sh(`tail -c 400 ${sq(`${base}.err`)} 2>/dev/null`).catch(() => null);
        modelError = new Error(
          `${agent.label} terminó sin resultado${err?.stdout.trim() ? `: ${err.stdout.trim()}` : ''}`
        );
      }
      if (stop === 'minutes') emit({ type: 'task.budget', taskId: task.id, reason: 'minutes' });

      return closeTask({
        ops,
        task,
        ctx,
        role,
        declared: new Map(),
        verdicts,
        emit,
        now,
        finish,
        finalText: done?.text ?? state.lastText,
        modelError,
        budgetStop: stop === 'minutes' ? 'minutes' : null,
        logger: opts.logger,
      });
    },
  };
}

/** One AgentRunner for the factory: agent CLIs for `agent:` models, the tool loop otherwise. */
export function dispatchRunner(loop: AgentRunner, cli: AgentRunner): AgentRunner {
  return {
    run: (task, ctx) => (ctx.model.provider === 'agent' ? cli : loop).run(task, ctx),
  };
}
