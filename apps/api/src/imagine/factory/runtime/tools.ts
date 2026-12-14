import { tool, type JSONValue, type ToolSet } from 'ai';
import { z } from 'zod';
import { guardToolSet } from '../../../tools/guards';
import type { ToolLogger } from '../../../tools/types';
import { roleSpec } from '../orchestrator/roles';
import type { ApprovalKind, ApprovalRequest, RunContext, TaskContract, ToolId } from '../types';
import { isTrivialCommand } from './checks';
import type { AcceptanceCheck } from './contracts';
import { PathError, oneE2eAtATime, relativeToProject, resolveInProject } from './paths';
import { loadScreenshot } from './screenshots';
import { classifyCommand, isSecretPath } from './policy';
import {
  EXEC_DEFAULT_SEC,
  EXEC_MAX_SEC,
  OpsError,
  createProjectOps,
  tail,
  type ProjectOps,
} from './project-ops';

/**
 * The factory's tool set for ONE task (design §2): built from the role's
 * permissions (`RoleSpec.tools`), every call confined to the project dir and
 * executed only through `ComputerClient`. Sensitive commands wait for a human
 * (`ctx.approve`). Wrapped with the chat's loop guards (repeat guard +
 * per-tool timeouts).
 */

/** Tools this runtime builds (`web_search` comes from the caller, see types.ts). */
export const RUNTIME_TOOLS: readonly ToolId[] = [
  'fs_read',
  'fs_write',
  'fs_edit',
  'fs_list',
  'exec',
  'proc_start',
  'proc_stop',
  'proc_logs',
  'git_checkpoint',
  'git_diff',
  'preview_fetch',
  'preview_screenshot',
  'ask_human',
];

/** Per-tool timeouts (ms). ask_human waits for a person: no timeout. */
export function factoryToolTimeoutMs(name: string): number {
  switch (name) {
    case 'exec':
      return (EXEC_MAX_SEC + 30) * 1000;
    case 'proc_start':
      return 6 * 60_000;
    case 'preview_screenshot':
      return 2 * 60_000;
    case 'git_checkpoint':
    case 'git_diff':
      return 90_000;
    case 'ask_human':
      return 0;
    default:
      return 60_000;
  }
}

/** A tool failure the model can act on (never a thrown stack). */
function failure(err: unknown): { error: string; message: string } {
  if (err instanceof PathError) {
    return {
      error: err.code,
      message:
        err.code === 'protected_path'
          ? '.git is managed by git_checkpoint; do not write into it.'
          : 'Paths must be relative to the project folder (no «..», no absolute paths outside it).',
    };
  }
  if (err instanceof OpsError) return { error: err.code, message: err.message };
  const e = err as { code?: unknown; message?: unknown; status?: unknown };
  if (typeof e?.code === 'string' && typeof e?.status === 'number') {
    return { error: e.code, message: `computer service: ${e.status} ${e.code}` };
  }
  return { error: 'failed', message: err instanceof Error ? err.message : String(err) };
}

/**
 * `ctx.approve` resolves true only when the person ALREADY said yes;
 * otherwise the request is recorded and the task must not act. The model is
 * told to stop, and the runner ends the task `blocked` (the orchestrator
 * re-runs it once approved).
 */
const PENDING = {
  error: 'approval_pending',
  message:
    "This needs the person's approval, which was requested and is pending. It was NOT done. Stop now: do not call more tools; answer with a one-line summary of where you are. The task will be resumed after the approval.",
};

export interface FactoryToolsOptions {
  ctx: RunContext;
  task: TaskContract;
  /** Defaults to the role's tools (orchestrator/roles.ts). */
  allow?: readonly ToolId[];
  /** An approval was requested and is pending (the runner stops the loop). */
  onApprovalPending?: (req: ApprovalRequest) => void;
  /** The agent declared how a criterion is checked (`declare_checks`). */
  onDeclareCheck?: (criterionId: string, check: AcceptanceCheck) => void;
  /**
   * An independent verifier recorded its verdict on a `review` criterion
   * (`record_verdict`); the runner turns it into that criterion's evidence.
   */
  onVerdict?: (criterionId: string, verdict: Verdict) => void;
  /**
   * The task's model reads images: `preview_screenshot` then returns the
   * capture itself, so the agent can look at its own work.
   */
  seeImages?: boolean;
  /** Extra tools the role is allowed (e.g. `web_search` from the chat registry). */
  extra?: ToolSet;
  logger?: ToolLogger;
  /** Tests: a prebuilt ops object. */
  ops?: ProjectOps;
}

export function createFactoryTools({
  ctx,
  task,
  allow = roleSpec(task.role).tools,
  onApprovalPending,
  onDeclareCheck,
  onVerdict,
  seeImages = false,
  extra = {},
  logger,
  ops = createProjectOps({
    userId: ctx.userId,
    projectDir: ctx.projectDir,
    computer: ctx.computer,
    signal: ctx.signal,
  }),
}: FactoryToolsOptions): ToolSet {
  const allowed = new Set<ToolId>(allow);
  const projectDir = ctx.projectDir;
  /** Captures waiting to be shown to the model (artifact path → base64 PNG). */
  const seen = new Map<string, string>();

  async function approved(kind: ApprovalKind, summary: string, command: string): Promise<boolean> {
    const request: ApprovalRequest = { kind, taskId: task.id, summary, command };
    const yes = await ctx.approve(request);
    ctx.emit({ type: 'task.approval', taskId: task.id, kind, summary, approved: yes });
    if (!yes) onApprovalPending?.(request);
    return yes;
  }

  /**
   * Reading secrets is almost never what a task needs (an agent read a
   * process's environment just to learn its port): the first try gets a
   * refusal with other ways to do it; only the SAME command again asks the
   * person, so one incidental read does not stop the whole run.
   */
  const secretWarned = new Set<string>();
  const SECRET_REFUSAL = {
    ok: false as const,
    error:
      "This reads secrets or credentials and needs the person's approval. Your task almost never needs it: find another way (ports: `ss -ltnp` or `lsof -i`; variable NAMES: `.env.example` or the code; config: the files you wrote). If you truly need it, run exactly the same call again and the person will be asked.",
  };
  function refuseSecretOnce(kind: ApprovalKind, key: string): boolean {
    if (kind !== 'secret' || secretWarned.has(key)) return false;
    secretWarned.add(key);
    ctx.emit({
      type: 'task.approval',
      taskId: task.id,
      kind,
      summary: 'Lectura de secretos evitada',
      approved: false,
    });
    return true;
  }

  /** Runs `fn` only when `command` needs no approval or the person already said yes. */
  async function gated<T>(
    command: string,
    fn: () => Promise<T>
  ): Promise<T | typeof PENDING | typeof SECRET_REFUSAL> {
    const match = classifyCommand(command, projectDir);
    if (match && refuseSecretOnce(match.kind, command)) return SECRET_REFUSAL;
    if (match && !(await approved(match.kind, match.summary, command))) return PENDING;
    return fn();
  }

  const safe =
    <I, O>(fn: (input: I) => Promise<O>) =>
    async (input: I) => {
      try {
        return await fn(input);
      } catch (err) {
        return failure(err);
      }
    };

  const all: Partial<Record<ToolId, ToolSet[string]>> = {
    fs_read: tool({
      description:
        'Read a UTF-8 text file of the project (path relative to the project folder). Returns its content; long files can be read by line range.',
      inputSchema: z.object({
        path: z.string().min(1).max(1024),
        fromLine: z.number().int().min(1).optional(),
        toLine: z.number().int().min(1).optional(),
      }),
      execute: safe(async ({ path, fromLine, toLine }) => {
        const rel = relativeToProject(projectDir, resolveInProject(projectDir, path));
        if (isSecretPath(rel)) {
          if (refuseSecretOnce('secret', `fs_read:${rel}`)) return SECRET_REFUSAL;
          if (!(await approved('secret', 'Leer un archivo con secretos', rel))) return PENDING;
        }
        const text = await ops.readText(path);
        const lines = text.split('\n');
        const from = fromLine ?? 1;
        const to = Math.min(lines.length, toLine ?? lines.length);
        const slice = lines.slice(from - 1, to).join('\n');
        return {
          path: rel,
          totalLines: lines.length,
          fromLine: from,
          toLine: to,
          content: slice.length > 40_000 ? `${slice.slice(0, 40_000)}\n…(truncated)` : slice,
        };
      }),
    }),

    fs_write: tool({
      description:
        'Create or overwrite a text file of the project (parent folders are created). Use fs_edit for small changes to an existing file.',
      inputSchema: z.object({
        path: z.string().min(1).max(1024),
        content: z.string().max(1024 * 1024),
      }),
      execute: safe(async ({ path, content }) => ops.writeText(path, content)),
    }),

    fs_edit: tool({
      description:
        'Replace an exact string in a project file. `old_string` must match exactly once (include surrounding lines to make it unique) unless replace_all is true.',
      inputSchema: z.object({
        path: z.string().min(1).max(1024),
        old_string: z.string().min(1),
        new_string: z.string(),
        replace_all: z.boolean().optional(),
      }),
      execute: safe(async ({ path, old_string, new_string, replace_all }) =>
        ops.edit(path, old_string, new_string, replace_all)
      ),
    }),

    fs_list: tool({
      description: 'List a folder of the project (default: the project root).',
      inputSchema: z.object({ path: z.string().max(1024).optional() }),
      execute: safe(async ({ path }) => ({
        path: path ?? '.',
        entries: await ops.list(path ?? '.'),
      })),
    }),

    exec: tool({
      description:
        "Run one shell command (bash -lc) in the project folder of the user's computer (Linux with Node, Python, git). One-shot: it must finish; for servers and watchers use proc_start. Returns exit code and the end of stdout/stderr.",
      inputSchema: z.object({
        command: z.string().min(1).max(8000),
        cwd: z.string().max(1024).optional().describe('Subfolder of the project.'),
        timeoutSec: z.number().int().min(1).max(EXEC_MAX_SEC).optional(),
      }),
      execute: safe(async ({ command, cwd, timeoutSec }) =>
        gated(command, async () => {
          const r = await ops.exec(oneE2eAtATime(command, projectDir), {
            cwd,
            timeoutSec: timeoutSec ?? EXEC_DEFAULT_SEC,
          });
          return {
            exitCode: r.exitCode,
            timedOut: r.timedOut,
            truncated: r.truncated,
            stdout: tail(r.stdout),
            stderr: tail(r.stderr),
          };
        })
      ),
    }),

    proc_start: tool({
      description:
        'Start a long-running process (dev server, API, watcher) in the background under a name. It must listen on 0.0.0.0 (HOST and PORT are set for it). With `port`, waits until the port answers. Returns status, readiness and the first log lines.',
      inputSchema: z.object({
        name: z.string().min(1).max(32).describe('Short id: lowercase letters, digits, - or _.'),
        command: z.string().min(1).max(4000),
        cwd: z.string().max(1024).optional(),
        port: z.number().int().min(1024).max(65535).optional(),
        readyTimeoutSec: z.number().int().min(1).max(300).optional(),
      }),
      execute: safe(async (input) => gated(input.command, () => ops.procStart(input))),
    }),

    proc_stop: tool({
      description: 'Stop a background process started with proc_start (its whole process group).',
      inputSchema: z.object({ name: z.string().min(1).max(32) }),
      execute: safe(async ({ name }) => ops.procStop(name)),
    }),

    proc_logs: tool({
      description: 'Status (running or not) and the last log lines of a background process.',
      inputSchema: z.object({
        name: z.string().min(1).max(32),
        lines: z.number().int().min(1).max(500).optional(),
      }),
      execute: safe(async ({ name, lines }) => ops.procLogs(name, lines)),
    }),

    git_checkpoint: tool({
      description:
        'Save a checkpoint of the project: git init if needed, add everything, commit. Returns the commit hash.',
      inputSchema: z.object({ message: z.string().min(1).max(200) }),
      execute: safe(async ({ message }) => ops.checkpoint(`${message} [${task.id}]`)),
    }),

    git_diff: tool({
      description:
        'Show what changed since the last checkpoint (or since `from`, a commit or ref), optionally only for one path or as a summary (stat).',
      inputSchema: z.object({
        from: z.string().max(80).optional(),
        path: z.string().max(1024).optional(),
        stat: z.boolean().optional(),
      }),
      execute: safe(async (input) => ops.diff(input)),
    }),

    preview_fetch: tool({
      description:
        "HTTP request to a port of the user's computer (a server you started), as the preview sees it. Returns status, content type and the start of the body.",
      inputSchema: z.object({
        port: z.number().int().min(1024).max(65535),
        path: z.string().max(2048).optional().describe('Starts with «/». Default «/».'),
        method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
        body: z
          .string()
          .max(64 * 1024)
          .optional(),
        contentType: z.string().max(100).optional(),
      }),
      execute: safe(async (input) => ops.fetch(input)),
    }),

    preview_screenshot: tool({
      description:
        'Capture a PNG of a page served on a port of the computer (desktop 1280×800 or mobile 390×844). Saves it under .factory/shots/ and returns its path; an independent reviewer judges it.',
      inputSchema: z.object({
        port: z.number().int().min(1024).max(65535),
        path: z.string().max(2048).optional(),
        viewport: z.enum(['desktop', 'mobile']).optional(),
      }),
      execute: safe(async ({ port, path, viewport }) => {
        const shot = await ops.screenshot({
          port,
          path,
          viewport,
          name: `${task.id}-${Date.now()}`,
        });
        if (seeImages) {
          const png = await loadScreenshot(ctx.computer, ctx.userId, shot.artifact).catch(
            () => null
          );
          if (png) seen.set(shot.artifact, png.toString('base64'));
        }
        return shot;
      }),
      // With a vision model the capture goes back as an image, once.
      toModelOutput: ({ output }) => {
        const artifact = (output as { artifact?: unknown } | undefined)?.artifact;
        const base64 = typeof artifact === 'string' ? seen.get(artifact) : undefined;
        if (!base64) return { type: 'json', value: output as JSONValue };
        seen.delete(artifact as string);
        return {
          type: 'content',
          value: [
            { type: 'text', text: JSON.stringify(output) },
            { type: 'file', mediaType: 'image/png', data: { type: 'data', data: base64 } },
          ],
        };
      },
    }),

    ask_human: tool({
      description:
        'Leave one short question for the person when a decision really changes the result. Write it in Spanish, neutral «tú». There is no live answer during the task: go on with a sensible default and name it in your summary.',
      inputSchema: z.object({
        question: z.string().min(1).max(500),
        options: z.array(z.string().min(1).max(120)).max(5).optional(),
      }),
      execute: safe(async ({ question, options }) => {
        ctx.emit({
          type: 'task.question',
          taskId: task.id,
          question,
          ...(options ? { options } : {}),
        });
        return {
          noted: true,
          message:
            'The question was shown to the person. Do not wait: continue with a sensible default and say which in your summary.',
        };
      }),
    }),
  };

  const set: ToolSet = {};
  for (const id of allowed) {
    const t = all[id] ?? extra[id];
    if (t) set[id] = t;
  }
  const open = task.acceptance.filter((c) => c.evidence !== 'review');
  if (open.length > 0) set.declare_checks = declareChecksTool(task, onDeclareCheck);
  if (roleSpec(task.role).independent && task.acceptance.some((c) => c.evidence === 'review'))
    set.record_verdict = recordVerdictTool(task, onVerdict);
  return guardToolSet(set, { timeoutMs: factoryToolTimeoutMs, logger });
}

/** An independent verifier's verdict on one `review` criterion. */
export interface Verdict {
  ok: boolean;
  summary: string;
  findings: Array<{
    severity: 'blocker' | 'major' | 'minor';
    where: string;
    problem: string;
    fix: string;
  }>;
}

/**
 * `record_verdict`: the evidence of an independent verifier (qa, security,
 * performance, reviewer, auditor) for a `review` criterion. Without it the
 * verifier's judgement would only live in its summary, which nobody
 * downstream reads. The orchestrator's judge still checks it.
 */
function recordVerdictTool(
  task: TaskContract,
  onVerdict?: (criterionId: string, verdict: Verdict) => void
) {
  const review = new Set(task.acceptance.filter((c) => c.evidence === 'review').map((c) => c.id));
  return tool({
    description:
      'Record your verdict on a review criterion, with the evidence you gathered. ok=true only when you verified it yourself and found no blocker or major problem. Every finding names where (file:line, URL, screen), the problem and the concrete fix; the builders receive them as their correction.',
    inputSchema: z.object({
      criterionId: z.string().min(1).max(100),
      ok: z.boolean(),
      summary: z.string().min(1).max(1_000).describe('What you checked and what you saw.'),
      findings: z
        .array(
          z.object({
            severity: z.enum(['blocker', 'major', 'minor']),
            where: z.string().min(1).max(300),
            problem: z.string().min(1).max(500),
            fix: z.string().min(1).max(500),
          })
        )
        .max(25),
    }),
    execute: async ({ criterionId, ok, summary, findings }) => {
      if (!review.has(criterionId))
        return { recorded: false, reason: 'not a review criterion of this task' };
      const serious = findings.some((f) => f.severity !== 'minor');
      if (ok && serious)
        return {
          recorded: false,
          reason: 'ok=true with blocker or major findings: a verdict with those is a failure',
        };
      onVerdict?.(criterionId, { ok, summary, findings });
      return { recorded: true, criterionId, ok };
    },
  });
}

const CheckSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('command'),
    command: z.string().min(1).max(2000),
    timeoutSec: z.number().int().min(1).max(600).optional(),
  }),
  z.object({
    kind: z.literal('http'),
    port: z.number().int().min(1024).max(65535),
    path: z.string().max(2048).optional(),
    method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
    body: z
      .string()
      .max(64 * 1024)
      .optional(),
    contentType: z.string().max(100).optional(),
    expectStatus: z.number().int().min(100).max(599).optional(),
    expectBodyIncludes: z.string().max(500).optional(),
  }),
  z.object({
    kind: z.literal('file'),
    path: z.string().min(1).max(1024),
    pattern: z.string().max(500).optional(),
  }),
  z.object({
    kind: z.literal('screenshot'),
    port: z.number().int().min(1024).max(65535),
    path: z.string().max(2048).optional(),
    viewport: z.enum(['desktop', 'mobile']).optional(),
  }),
]);

/**
 * `declare_checks`: how each acceptance criterion is verified, when the
 * contract's text does not say it (checks.ts). The RUNTIME runs them after
 * the loop; a check that proves nothing (`true`, `echo`, `|| true`) is refused.
 */
function declareChecksTool(
  task: TaskContract,
  onDeclare?: (criterionId: string, check: AcceptanceCheck) => void
) {
  const kinds = new Map(task.acceptance.map((c) => [c.id, c.evidence]));
  return tool({
    description:
      'Declare how each acceptance criterion will be verified (a command that must exit 0, an HTTP request to a port, a file and a pattern, or a screenshot of a port). Call it before finishing for criteria whose text has no runnable spec. The runtime runs these checks itself after you finish.',
    inputSchema: z.object({
      checks: z
        .array(z.object({ criterionId: z.string().min(1).max(100), check: CheckSchema }))
        .min(1)
        .max(30),
    }),
    execute: async ({ checks }) => {
      const accepted: string[] = [];
      const refused: Array<{ criterionId: string; reason: string }> = [];
      for (const { criterionId, check } of checks) {
        const kind = kinds.get(criterionId);
        if (!kind) refused.push({ criterionId, reason: 'unknown criterion' });
        else if (kind !== check.kind)
          refused.push({ criterionId, reason: `criterion needs ${kind} evidence` });
        else if (check.kind === 'command' && isTrivialCommand(check.command))
          refused.push({ criterionId, reason: 'the command proves nothing' });
        else {
          onDeclare?.(criterionId, check as AcceptanceCheck);
          accepted.push(criterionId);
        }
      }
      return { accepted, refused };
    },
  });
}
