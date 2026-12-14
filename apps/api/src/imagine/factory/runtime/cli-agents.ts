import type { ComputerClient } from '../../../lib/computer/client';
import { sq } from './paths';

/**
 * «Usa tu agente» (openspec/changes/use-your-agent): the coding-agent CLIs a
 * person has installed and signed in to in THEIR computer. Roundtable only
 * launches the official binary and reads its JSON output; it never reads,
 * copies or relays credentials (terms.md): sign-in is the person's own, in
 * the CLI's own flow, and the session lives only in their computer.
 *
 * Output formats verified 2026-11-16 (Claude Code 2.1.326, codex-cli 0.164.0);
 * sessions, resume and usage verified 2026-12-13 (Claude Code 2.1.346,
 * codex-cli 0.164.0).
 */

export type CliAgentId = 'claude-code' | 'codex';

/** What one JSON line of the agent's output means for the task. */
export type CliEvent =
  | { kind: 'step' }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; tool: string; input: unknown }
  /** The CLI's own session id: a correction resumes it (`--resume`, `exec resume`). */
  | { kind: 'session'; id: string }
  /**
   * Tokens of this run, input weighted like the tool loop's (cache reads at
   * 0.1, writes at 1.25: `effectiveInputTokens`). `sessionCostUsd`: Claude
   * Code's list-price estimate for the WHOLE session so far (cumulative across
   * resumes); the person's plan pays, not Roundtable.
   */
  | { kind: 'usage'; inputTokens: number; outputTokens: number; sessionCostUsd?: number }
  | { kind: 'result'; ok: boolean; text: string; error?: string };

/** How hard the agent thinks (Claude `--effort`, Codex `model_reasoning_effort`). */
export type AgentEffort = 'low' | 'medium' | 'high';

export const isAgentEffort = (e: unknown): e is AgentEffort =>
  e === 'low' || e === 'medium' || e === 'high';

/** How one run of the CLI is launched. */
export interface CliLaunch {
  /** Session to resume (a correction of work this agent already did). */
  resume?: string;
  /** Model alias for the CLI (`opus`, `sonnet`); omitted: the CLI's own default. */
  model?: string;
  effort?: AgentEffort;
}

export interface CliAgentSpec {
  id: CliAgentId;
  /** Shown as plain text (no logo, not part of a feature name: terms.md). */
  label: string;
  binary: string;
  /** Shell command that runs the agent on the prompt file, in the project. */
  command(promptFile: string, projectDir: string, launch?: CliLaunch): string;
  /** Shell command that prints the CLI's own sign-in status. */
  statusCommand: string;
  /** True when that status says the person is signed in. */
  signedIn(stdout: string): boolean;
  /** Parses one output line (null when it means nothing for the task). */
  parse(line: string, state: ParseState): CliEvent[];
}

/** Per-run parser memory (Codex reports the final text before «turn.completed»). */
export interface ParseState {
  lastText: string;
}

const json = (line: string): Record<string, unknown> | null => {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  try {
    const v = JSON.parse(t) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** A session id the shell can take unquoted-safe (UUIDs; anything else is dropped). */
export const isSessionId = (v: string) => /^[A-Za-z0-9-]{8,64}$/.test(v);

/** A model name the shell can take as is (`opus`, `gpt-5.1-codex`); anything else is dropped. */
export const isModelName = (v: string) => /^[A-Za-z0-9._:-]{1,64}$/.test(v);

/**
 * Claude Code's `result.usage` (all turns of the run): `input_tokens`
 * excludes the cache, which is counted apart.
 */
export function claudeUsage(u: Record<string, unknown>): {
  inputTokens: number;
  outputTokens: number;
} {
  const read = num(u.cache_read_input_tokens);
  const write = num(u.cache_creation_input_tokens);
  return {
    inputTokens: Math.ceil(num(u.input_tokens) + read * 0.1 + write * 1.25),
    outputTokens: num(u.output_tokens),
  };
}

/** Codex's `turn.completed.usage`: `input_tokens` includes the cached ones. */
export function codexUsage(u: Record<string, unknown>): {
  inputTokens: number;
  outputTokens: number;
} {
  const input = num(u.input_tokens);
  const cached = Math.min(input, num(u.cached_input_tokens));
  return {
    inputTokens: Math.ceil(input - cached + cached * 0.1),
    outputTokens: num(u.output_tokens),
  };
}

/**
 * What a builder must not do on its own (publish, deploy, read secrets): the
 * same lines as the runtime's approvals (policy.ts), in Claude Code's rule
 * syntax. Anything else in the project is fair game.
 */
export const CLAUDE_DENY = [
  'Bash(git push:*)',
  'Bash(npm publish:*)',
  'Bash(pnpm publish:*)',
  'Bash(gh release:*)',
  'Bash(vercel:*)',
  'Bash(netlify deploy:*)',
  'Bash(fly deploy:*)',
  'Bash(flyctl deploy:*)',
  'Bash(docker push:*)',
  'Bash(kubectl apply:*)',
  'Bash(printenv)',
  'Bash(env)',
  'Read(./.env)',
  'Read(./.env.local)',
  'Read(./.env.production)',
  'Read(~/.ssh/**)',
  'Read(~/.claude/**)',
  'Read(~/.codex/**)',
];

export const CLI_AGENTS: Record<CliAgentId, CliAgentSpec> = {
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    binary: 'claude',
    command: (promptFile, _projectDir, launch = {}) =>
      [
        'claude -p --output-format stream-json --verbose',
        ...(launch.resume && isSessionId(launch.resume) ? [`--resume ${launch.resume}`] : []),
        ...(launch.model && isModelName(launch.model) ? [`--model ${launch.model}`] : []),
        ...(launch.effort ? [`--effort ${launch.effort}`] : []),
        '--permission-mode acceptEdits',
        '--allowedTools Read Edit Write Glob Grep Bash',
        `--disallowedTools ${CLAUDE_DENY.map(sq).join(' ')}`,
        `< ${sq(promptFile)}`,
      ].join(' '),
    statusCommand: 'claude auth status --json',
    signedIn: (stdout) => json(stdout)?.loggedIn === true,
    parse(line, state) {
      const e = json(line);
      if (!e) return [];
      if (e.type === 'system' && e.subtype === 'init' && str(e.session_id))
        return [{ kind: 'session', id: str(e.session_id) }];
      if (e.type === 'assistant') {
        const msg = e.message as { content?: unknown } | undefined;
        const blocks = Array.isArray(msg?.content)
          ? (msg!.content as Record<string, unknown>[])
          : [];
        const out: CliEvent[] = [{ kind: 'step' }];
        for (const b of blocks) {
          if (b.type === 'text' && str(b.text).trim()) {
            state.lastText = str(b.text).trim();
            out.push({ kind: 'text', text: state.lastText });
          } else if (b.type === 'tool_use') {
            out.push({ kind: 'tool', tool: str(b.name) || 'tool', input: b.input ?? {} });
          }
        }
        return out;
      }
      if (e.type === 'result') {
        const ok = e.is_error !== true && (e.subtype === undefined || e.subtype === 'success');
        const text = str(e.result).trim() || state.lastText;
        const out: CliEvent[] = [];
        if (str(e.session_id)) out.push({ kind: 'session', id: str(e.session_id) });
        if (e.usage && typeof e.usage === 'object') {
          const cost = num(e.total_cost_usd);
          out.push({
            kind: 'usage',
            ...claudeUsage(e.usage as Record<string, unknown>),
            ...(cost ? { sessionCostUsd: cost } : {}),
          });
        }
        out.push(
          ok
            ? { kind: 'result', ok, text }
            : { kind: 'result', ok, text, error: text || str(e.subtype) || 'error' }
        );
        return out;
      }
      return [];
    },
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    binary: 'codex',
    command: (promptFile, projectDir, launch = {}) => {
      const tuning = [
        ...(launch.model && isModelName(launch.model) ? [`-m ${launch.model}`] : []),
        ...(launch.effort ? [`-c model_reasoning_effort=${sq(`"${launch.effort}"`)}`] : []),
      ];
      // `exec resume` has no --sandbox/-C: the same settings as config
      // overrides, and the runner already starts it in the project folder.
      if (launch.resume && isSessionId(launch.resume))
        return [
          'codex exec resume --json --skip-git-repo-check',
          `-c sandbox_mode=${sq('"workspace-write"')} -c sandbox_workspace_write.network_access=true`,
          ...tuning,
          `${launch.resume} - < ${sq(promptFile)}`,
        ].join(' ');
      return [
        // workspace-write blocks the network by default: the verifier could
        // not start the app to test it («listen EPERM»). Network on, still
        // confined to the project.
        'codex exec --json --sandbox workspace-write -c sandbox_workspace_write.network_access=true --skip-git-repo-check',
        ...tuning,
        `-C ${sq(projectDir)} - < ${sq(promptFile)}`,
      ].join(' ');
    },
    statusCommand: 'codex login status 2>&1',
    signedIn: (stdout) => /logged in/i.test(stdout) && !/not logged in/i.test(stdout),
    parse(line, state) {
      const e = json(line);
      if (!e) return [];
      const item = (e.item ?? {}) as Record<string, unknown>;
      switch (e.type) {
        case 'thread.started':
          return str(e.thread_id) ? [{ kind: 'session', id: str(e.thread_id) }] : [];
        case 'turn.started':
          return [{ kind: 'step' }];
        case 'item.started':
          if (item.type === 'command_execution')
            return [{ kind: 'tool', tool: 'exec', input: { command: str(item.command) } }];
          return [];
        case 'item.completed':
          if (item.type === 'agent_message' && str(item.text).trim()) {
            state.lastText = str(item.text).trim();
            return [{ kind: 'text', text: state.lastText }];
          }
          if (item.type === 'file_change')
            return [{ kind: 'tool', tool: 'fs_write', input: { changes: item.changes ?? [] } }];
          return [];
        case 'turn.completed':
          return [
            ...(e.usage && typeof e.usage === 'object'
              ? [{ kind: 'usage' as const, ...codexUsage(e.usage as Record<string, unknown>) }]
              : []),
            { kind: 'result', ok: true, text: state.lastText },
          ];
        case 'turn.failed':
        case 'error': {
          const err = e.error as { message?: unknown } | undefined;
          const msg = str(err?.message) || str(e.message) || 'error';
          return [{ kind: 'result', ok: false, text: state.lastText, error: msg }];
        }
        default:
          return [];
      }
    },
  },
};

export const isCliAgentId = (v: string): v is CliAgentId => v in CLI_AGENTS;

/** Provider id of agent models in the factory (`{ provider: 'agent', modelId }`). */
export const AGENT_PROVIDER = 'agent';

/** Roles an agent CLI may take: the ones that build, and the code review. */
export const AGENT_BUILD_ROLES: ReadonlySet<string> = new Set([
  'architect',
  'uxui',
  'data',
  'backend',
  'frontend',
  'native',
  'integrations',
]);
export const AGENT_REVIEW_ROLES: ReadonlySet<string> = new Set(['reviewer']);

/** Roles where the agent's strongest thinking pays off: the design that the rest builds on, and the review. */
const DEEP_ROLES: ReadonlySet<string> = new Set(['architect', 'reviewer']);

/**
 * Model and effort per role, like a profile per agent: deep roles get the
 * strongest model and high effort; builders a balanced model at medium
 * effort, which spends the person's plan limits slower. Codex keeps the model
 * of its own config (only the effort changes). If the plan does not offer the
 * model, the runner retries once with the CLI's defaults.
 */
export function agentTuning(agent: CliAgentId, role: string): Pick<CliLaunch, 'model' | 'effort'> {
  const deep = DEEP_ROLES.has(role);
  if (agent === 'claude-code')
    return deep ? { model: 'opus', effort: 'high' } : { model: 'sonnet', effort: 'medium' };
  return { effort: deep ? 'high' : 'medium' };
}

/** The instance lets people use their agent CLIs (operator opt-in; never on by default). */
export function agentClisEnabled(): boolean {
  return process.env.IMAGINE_AGENT_CLIS?.trim().toLowerCase() === 'true';
}

/** Who builds first when several agents are on (the order the orchestrator tries). */
export const AGENT_PRIORITY: readonly CliAgentId[] = ['claude-code', 'codex'];

/**
 * The orchestrator's choice, from the agents that are ON and signed in: the
 * first one (by priority) takes the roles that build; a second one, when
 * there is one, takes the code review (never the agent that built). Other
 * roles, and a review with a single agent, stay with Roundtable models.
 */
export function agentForRole(
  available: readonly string[]
): (role: string) => { provider: string; modelId: string } | null {
  const ready = AGENT_PRIORITY.filter((id) => available.includes(id));
  const [builder, reviewer] = ready;
  return (role) => {
    const pick = AGENT_BUILD_ROLES.has(role)
      ? builder
      : AGENT_REVIEW_ROLES.has(role)
        ? reviewer
        : undefined;
    return pick ? { provider: AGENT_PROVIDER, modelId: pick } : null;
  };
}

export interface DetectedAgent {
  id: CliAgentId;
  label: string;
  installed: boolean;
  signedIn: boolean;
}

/**
 * Which agent CLIs the person's computer has and whether they are signed in,
 * asked to each CLI itself (its own status command; credentials untouched).
 */
export async function detectAgents(
  computer: Pick<ComputerClient, 'exec'>,
  userId: string
): Promise<DetectedAgent[]> {
  const out: DetectedAgent[] = [];
  for (const a of Object.values(CLI_AGENTS)) {
    const r = await computer
      .exec(userId, {
        command: `command -v ${a.binary} >/dev/null 2>&1 || { echo __RT_MISSING__; exit 0; }; ${a.statusCommand}`,
        timeoutMs: 30_000,
      })
      .catch(() => null);
    const installed = !!r && !r.stdout.includes('__RT_MISSING__');
    out.push({ id: a.id, label: a.label, installed, signedIn: installed && a.signedIn(r!.stdout) });
  }
  return out;
}
