import i18next from 'i18next';
import { apiPost } from './api-client';

/*
 * Imagine's factory in the web app (docs/imagine.md, «Fábrica: la Mesa»).
 * The API sends `imagine.factory.*` events, each with the run's WHOLE state
 * (`FactoryState`, apps/api/src/imagine/factory/orchestrator/state.ts) and a
 * growing `revision`: the Mesa keeps the newest snapshot and ignores older
 * ones, so a re-attach mid-run (or a late event) draws the same thing.
 * This file mirrors the parts of the state the Mesa draws, validates what
 * comes in, and derives the views: the team's status, the plan as stages
 * of parallel tasks, correction lineages, the budget.
 */

export type FactoryRole =
  | 'product'
  | 'requirements'
  | 'research'
  | 'architect'
  | 'uxui'
  | 'data'
  | 'backend'
  | 'frontend'
  | 'native'
  | 'integrations'
  | 'qa'
  | 'security'
  | 'performance'
  | 'reviewer'
  | 'devops'
  | 'docs'
  | 'release'
  | 'auditor';

export type FactoryStage = 'discovery' | 'design' | 'build' | 'verify' | 'deliver';

/** The stages in reading order (Descubrimiento → … → Entrega). */
export const STAGES: readonly FactoryStage[] = [
  'discovery',
  'design',
  'build',
  'verify',
  'deliver',
];

/**
 * Where each role sits in the plan (the registry's phase; the auditor's
 * final check reads after delivery, as in the design's flow, step 7).
 */
export const ROLE_STAGE: Readonly<Record<FactoryRole, FactoryStage>> = {
  product: 'discovery',
  requirements: 'discovery',
  research: 'discovery',
  architect: 'design',
  uxui: 'design',
  data: 'design',
  backend: 'build',
  frontend: 'build',
  native: 'build',
  integrations: 'build',
  qa: 'verify',
  security: 'verify',
  performance: 'verify',
  reviewer: 'verify',
  devops: 'deliver',
  docs: 'deliver',
  release: 'deliver',
  auditor: 'deliver',
};

export const FACTORY_ROLES = Object.keys(ROLE_STAGE) as FactoryRole[];
const ROLE_SET: ReadonlySet<string> = new Set(FACTORY_ROLES);

/** A voice per stage: the role's avatar and its tasks share it. */
export const STAGE_VOICE: Readonly<Record<FactoryStage, string>> = {
  discovery: 'var(--voice-1)',
  design: 'var(--voice-3)',
  build: 'var(--voice-2)',
  verify: 'var(--voice-4)',
  deliver: 'var(--voice-5)',
};

export const roleVoiceOf = (role: FactoryRole) => STAGE_VOICE[ROLE_STAGE[role]];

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

const TASK_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'running',
  'verifying',
  'done',
  'failed',
  'blocked',
  'awaiting_approval',
  'skipped',
  'cancelled',
]);

export type RunStatus =
  | 'planning'
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'budget_exhausted';

const RUN_STATUSES: ReadonlySet<string> = new Set([
  'planning',
  'running',
  'paused',
  'awaiting_approval',
  'done',
  'failed',
  'cancelled',
  'budget_exhausted',
]);

export type EvidenceKind = 'command' | 'http' | 'screenshot' | 'file' | 'review';
const EVIDENCE_KINDS: ReadonlySet<string> = new Set([
  'command',
  'http',
  'screenshot',
  'file',
  'review',
]);

export interface FactoryEvidence {
  criterionId: string;
  ok: boolean;
  kind: EvidenceKind;
  detail: string;
  artifact?: string;
  at: number;
}

export interface FactoryCriterion {
  id: string;
  text: string;
  evidence: EvidenceKind;
}

export interface FactoryTask {
  id: string;
  role: FactoryRole;
  title: string;
  dependsOn: string[];
  acceptance: FactoryCriterion[];
  status: TaskStatus;
  round: number;
  correctionOf?: string;
  supersededBy?: string;
  evidence: FactoryEvidence[];
  error?: string;
  /** What the agent said when it finished (its own words, short). */
  summary?: string;
  /** When it started and finished (ms): the node's time. */
  startedAt?: number;
  endedAt?: number;
  /** Agent steps it took (our tool loop or an agent CLI's turns). */
  steps?: number;
  /** Tokens it spent (input weighted by cache, plus output), when known. */
  tokens?: number;
  /** «Usa tu agente»: the agent CLI that did it (claude-code, codex), if one did. */
  agent?: string;
  /** Its step on the role's model ladder (1-based) and, when it climbed there, why. */
  ladder?: { step: number; of: number; climbed?: ClimbReason };
}

export type ClimbReason = 'review' | 'checks' | 'stuck' | 'failed';
const CLIMB_REASONS: ReadonlySet<string> = new Set(['review', 'checks', 'stuck', 'failed']);

export type ApprovalKind = 'publish' | 'deploy' | 'destructive' | 'secret';

export interface FactoryApproval {
  id: string;
  kind: ApprovalKind;
  taskId: string;
  summary: string;
  command?: string;
  status: 'pending' | 'approved' | 'declined';
}

export interface FactoryBudget {
  limits: { maxTokens: number; maxMinutes: number; maxCostUsd: number | null };
  usage: { inputTokens: number; outputTokens: number; elapsedMs: number; costUsd: number };
  stop: string | null;
}

/** One agent's current action, in words the person reads («Escribiendo `App.tsx`»). */
export interface FactoryActivity {
  kind: 'write' | 'read' | 'run' | 'server' | 'look' | 'say';
  /** A file, a command or a sentence, short. */
  target?: string;
}

const short = (v: string, max = 60) => (v.length > max ? `${v.slice(0, max - 1)}…` : v);
const base = (p: string) => p.split('/').filter(Boolean).slice(-2).join('/');

/** What a runtime event (`imagine.factory.agent`) says the task is doing, or null. */
export function activityOf(e: Record<string, unknown>): FactoryActivity | null {
  if (e.type === 'task.text' && typeof e.text === 'string' && e.text.trim())
    return { kind: 'say', target: short(e.text.trim().split('\n')[0]!, 110) };
  if (e.type !== 'task.tool.call') return null;
  const tool = String(e.tool ?? '');
  const input = obj(e.input) ?? {};
  const file = str(input.path) || str(input.file_path) || str(input.filePath);
  if (
    /^(fs_write|fs_edit|Write|Edit|MultiEdit|NotebookEdit|apply_patch)$/.test(tool) ||
    (tool === 'fs_write' && file)
  )
    return file ? { kind: 'write', target: base(file) } : { kind: 'write' };
  if (/^(fs_read|fs_list|Read|Glob|Grep|LS)$/.test(tool))
    return file ? { kind: 'read', target: base(file) } : { kind: 'read' };
  if (/^(proc_start)$/.test(tool)) return { kind: 'server' };
  if (/^(preview_screenshot|preview_fetch)$/.test(tool)) return { kind: 'look' };
  if (/^(exec|Bash)$/.test(tool)) {
    const cmd = str(input.command);
    return cmd ? { kind: 'run', target: short(cmd.split('\n')[0]!) } : { kind: 'run' };
  }
  return null;
}

export interface FactoryView {
  runId: string;
  status: RunStatus;
  title: string;
  /** The project's folder name in the computer (`/home/dev/imagine/<slug>/`). */
  slug: string | null;
  team: Array<{ role: FactoryRole; reason: string }>;
  tasks: Record<string, FactoryTask>;
  /** Task ids in creation order (planned first, then corrections). */
  order: string[];
  gate: { status: 'open' | 'passed' | 'failed'; rounds: number };
  approvals: FactoryApproval[];
  budget: FactoryBudget;
  /** The port the app answers on while it runs (live preview), when known. */
  preview: { port: number } | null;
  /** What each running task is doing right now (live only; from the agents' events). */
  activity?: Record<string, FactoryActivity>;
  message?: string;
  revision: number;
}

const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const strings = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** `/home/dev/imagine/<slug>/` → `<slug>`. */
export function slugOf(projectDir: string): string | null {
  const m = /\/imagine\/([a-z0-9][a-z0-9-]{0,62})\/?$/.exec(projectDir);
  return m ? m[1]! : null;
}

function parseEvidence(raw: unknown): FactoryEvidence[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e) => {
    const r = obj(e);
    if (!r || typeof r.criterionId !== 'string' || !EVIDENCE_KINDS.has(String(r.kind))) return [];
    return [
      {
        criterionId: r.criterionId,
        ok: r.ok === true,
        kind: r.kind as EvidenceKind,
        detail: str(r.detail),
        ...(typeof r.artifact === 'string' ? { artifact: r.artifact } : {}),
        at: num(r.at),
      },
    ];
  });
}

function parseTask(raw: unknown): FactoryTask | null {
  const r = obj(raw);
  const c = obj(r?.contract);
  if (!r || !c || typeof c.id !== 'string' || !ROLE_SET.has(String(c.role))) return null;
  return {
    id: c.id,
    role: c.role as FactoryRole,
    title: str(c.title, c.id),
    dependsOn: strings(c.dependsOn),
    acceptance: Array.isArray(c.acceptance)
      ? c.acceptance.flatMap((a) => {
          const x = obj(a);
          return x && typeof x.id === 'string' && typeof x.text === 'string'
            ? [
                {
                  id: x.id,
                  text: x.text,
                  evidence: (EVIDENCE_KINDS.has(String(x.evidence))
                    ? x.evidence
                    : 'review') as EvidenceKind,
                },
              ]
            : [];
        })
      : [],
    status: (TASK_STATUSES.has(String(r.status)) ? r.status : 'pending') as TaskStatus,
    round: num(r.round),
    ...(typeof r.correctionOf === 'string' ? { correctionOf: r.correctionOf } : {}),
    ...(typeof r.supersededBy === 'string' ? { supersededBy: r.supersededBy } : {}),
    evidence: parseEvidence(r.evidence),
    ...(typeof r.error === 'string' ? { error: r.error } : {}),
    ...(typeof r.summary === 'string' && r.summary.trim() ? { summary: r.summary } : {}),
    ...(typeof r.startedAt === 'number' ? { startedAt: r.startedAt } : {}),
    ...(typeof r.endedAt === 'number' ? { endedAt: r.endedAt } : {}),
    ...(typeof obj(r.usage)?.steps === 'number' ? { steps: obj(r.usage)!.steps as number } : {}),
    ...(tokensOf(r.usage) ? { tokens: tokensOf(r.usage) } : {}),
    ...(agentOf(r.model) ? { agent: agentOf(r.model)! } : {}),
    ...(ladderOf(r.model) ? { ladder: ladderOf(r.model)! } : {}),
  };
}

/** The model choice's ladder step (`{ step, steps, climbed }`), 1-based for people. */
function ladderOf(raw: unknown): FactoryTask['ladder'] | null {
  const m = obj(raw);
  if (typeof m?.step !== 'number' || typeof m.steps !== 'number' || m.steps < 2) return null;
  return {
    step: m.step + 1,
    of: m.steps,
    ...(CLIMB_REASONS.has(String(m.climbed)) ? { climbed: m.climbed as ClimbReason } : {}),
  };
}

/** A task's tokens (input + output), 0 when unknown. */
function tokensOf(usage: unknown): number {
  const u = obj(usage);
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  return n(u?.inputTokens) + n(u?.outputTokens);
}

/** The agent CLI of a task's model choice (`{ model: { provider: 'agent', modelId } }`). */
function agentOf(raw: unknown): string | null {
  const m = obj(obj(raw)?.model);
  return m?.provider === 'agent' && typeof m.modelId === 'string' ? m.modelId : null;
}

/** True for a factory snapshot (the v1 engine's state has `projectId` instead). */
export function isFactoryState(raw: unknown): boolean {
  const r = obj(raw);
  return Boolean(r && r.v === 1 && typeof r.runId === 'string' && obj(r.tasks));
}

/**
 * A factory state as the server sends it (the bare `FactoryState` of an
 * event) or saved it (`Message.imagine` = `{ kind: 'factory', state }`), or
 * null when it is not one (the v1 engine's state has no `kind`).
 */
export function parseFactoryState(input: unknown): FactoryView | null {
  const wrapped = obj(input);
  const raw = wrapped?.kind === 'factory' ? wrapped.state : input;
  if (!isFactoryState(raw)) return null;
  const r = raw as Record<string, unknown>;
  const tasks: Record<string, FactoryTask> = {};
  for (const v of Object.values(obj(r.tasks)!)) {
    const t = parseTask(v);
    if (t) tasks[t.id] = t;
  }
  const order = strings(r.order).filter((id) => tasks[id]);
  for (const id of Object.keys(tasks)) if (!order.includes(id)) order.push(id);
  const plan = obj(r.plan);
  const brief = obj(plan?.brief);
  const gate = obj(r.gate);
  const budget = obj(r.budget);
  const limits = obj(budget?.limits);
  const usage = obj(budget?.usage);
  const preview = obj(r.preview);
  const port = num(preview?.port, NaN);
  return {
    runId: r.runId as string,
    status: (RUN_STATUSES.has(String(r.status)) ? r.status : 'running') as RunStatus,
    title: str(brief?.title) || str(r.request),
    slug: slugOf(str(r.projectDir)),
    team: Array.isArray(plan?.team)
      ? plan.team.flatMap((m) => {
          const x = obj(m);
          return x && ROLE_SET.has(String(x.role))
            ? [{ role: x.role as FactoryRole, reason: str(x.reason) }]
            : [];
        })
      : [],
    tasks,
    order,
    gate: {
      status:
        gate?.status === 'passed' || gate?.status === 'failed'
          ? (gate.status as 'passed' | 'failed')
          : 'open',
      rounds: num(gate?.rounds),
    },
    approvals: Array.isArray(r.approvals)
      ? r.approvals.flatMap((a) => {
          const x = obj(a);
          return x &&
            typeof x.id === 'string' &&
            ['publish', 'deploy', 'destructive', 'secret'].includes(String(x.kind))
            ? [
                {
                  id: x.id,
                  kind: x.kind as ApprovalKind,
                  taskId: str(x.taskId),
                  summary: str(x.summary),
                  ...(typeof x.command === 'string' ? { command: x.command } : {}),
                  status:
                    x.status === 'approved' || x.status === 'declined'
                      ? (x.status as 'approved' | 'declined')
                      : ('pending' as const),
                },
              ]
            : [];
        })
      : [],
    budget: {
      limits: {
        maxTokens: num(limits?.maxTokens),
        maxMinutes: num(limits?.maxMinutes),
        maxCostUsd: typeof limits?.maxCostUsd === 'number' ? limits.maxCostUsd : null,
      },
      usage: {
        inputTokens: num(usage?.inputTokens),
        outputTokens: num(usage?.outputTokens),
        elapsedMs: num(usage?.elapsedMs),
        costUsd: num(usage?.costUsd),
      },
      stop: typeof budget?.stop === 'string' ? budget.stop : null,
    },
    preview: Number.isInteger(port) && port >= 1024 && port <= 65535 ? { port } : null,
    ...(typeof r.message === 'string' ? { message: r.message } : {}),
    revision: num(r.revision),
  };
}

/** True for the API's `imagine.factory.*` stream events. */
export function isFactoryEvent(json: Record<string, unknown>): boolean {
  return typeof json.type === 'string' && json.type.startsWith('imagine.factory.');
}

/**
 * The port of a dev server a task started (`proc_start` with `port`, as the
 * runtime reports it in `imagine.factory.agent`), if this event says so.
 */
export function startedPort(event: Record<string, unknown>): number | null {
  const e = obj(event.event);
  if (!e || e.type !== 'task.tool.call' || e.tool !== 'proc_start') return null;
  const port = num(obj(e.input)?.port, NaN);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null;
}

/**
 * The snapshot to keep after an event: the event's when it is newer, else
 * the one already drawn (an older or repeated revision changes nothing).
 * The app's port is kept across snapshots (the state does not carry it yet:
 * it comes from the runtime's `proc_start`). Null when the event carries no
 * factory state.
 */
export function applyFactoryEvent(
  prev: FactoryView | undefined,
  event: Record<string, unknown>
): FactoryView | null {
  const parsed = parseFactoryState(event.state);
  if (!parsed) return prev ?? null;
  const port = startedPort(event);
  const fresh = !(prev && prev.runId === parsed.runId && parsed.revision <= prev.revision);
  const snap = fresh ? parsed : prev!;
  const preview = port ? { port } : (parsed.preview ?? prev?.preview ?? null);
  // The agents' live actions ride on `imagine.factory.agent` (not in the state).
  let activity = prev && prev.runId === parsed.runId ? prev.activity : undefined;
  const ev = event.type === 'imagine.factory.agent' ? obj(event.event) : null;
  const taskId = ev ? str(ev.taskId) || str(event.taskId) : '';
  if (ev && taskId) {
    if (ev.type === 'task.finished') {
      if (activity?.[taskId]) {
        activity = { ...activity };
        delete activity[taskId];
      }
    } else {
      const a = activityOf(ev);
      if (a) activity = { ...(activity ?? {}), [taskId]: a };
    }
  }
  if (!fresh && preview?.port === snap.preview?.port && activity === prev!.activity) return prev!;
  return { ...snap, preview, ...(activity ? { activity } : {}) };
}

export const FINAL_RUN: ReadonlySet<RunStatus> = new Set([
  'done',
  'failed',
  'cancelled',
  'budget_exhausted',
]);

// ─── Lineages: a planned task and its corrections ───────────────────────────

/** The planned task a correction (or re-verification) descends from. */
export function rootOf(s: FactoryView, id: string): string {
  let cur = s.tasks[id];
  const seen = new Set<string>();
  while (cur?.correctionOf && s.tasks[cur.correctionOf] && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = s.tasks[cur.correctionOf];
  }
  return cur?.id ?? id;
}

/** One node of the plan: a planned task and its attempts (corrections), oldest first. */
export interface Lineage {
  id: string;
  role: FactoryRole;
  stage: FactoryStage;
  attempts: FactoryTask[];
  /** The attempt that counts now (the newest). */
  current: FactoryTask;
  /** Planned tasks (lineage ids) this one waits on. */
  after: string[];
}

export function lineages(s: FactoryView): Lineage[] {
  const by = new Map<string, FactoryTask[]>();
  for (const id of s.order) {
    const root = rootOf(s, id);
    const list = by.get(root) ?? [];
    list.push(s.tasks[id]!);
    by.set(root, list);
  }
  return [...by.entries()].map(([id, attempts]) => {
    const first = attempts[0]!;
    const after = new Set<string>();
    for (const a of attempts)
      for (const d of a.dependsOn) {
        const r = s.tasks[d] ? rootOf(s, d) : d;
        if (r !== id) after.add(r);
      }
    return {
      id,
      role: first.role,
      stage: ROLE_STAGE[first.role],
      attempts,
      current: attempts[attempts.length - 1]!,
      after: [...after],
    };
  });
}

/**
 * The plan as stages of rows: each stage holds its nodes in rows by depth
 * (a node goes below what it waits on in the same stage), the nodes of a row
 * run in parallel, side by side. Empty stages are left out.
 */
export function planStages(s: FactoryView): Array<{ stage: FactoryStage; rows: Lineage[][] }> {
  const all = lineages(s);
  const byId = new Map(all.map((l) => [l.id, l]));
  const depth = new Map<string, number>();
  const depthOf = (l: Lineage, guard: Set<string>): number => {
    const known = depth.get(l.id);
    if (known !== undefined) return known;
    if (guard.has(l.id)) return 0;
    guard.add(l.id);
    let d = 0;
    for (const a of l.after) {
      const dep = byId.get(a);
      if (dep && dep.stage === l.stage) d = Math.max(d, depthOf(dep, guard) + 1);
    }
    depth.set(l.id, d);
    return d;
  };
  return STAGES.flatMap((stage) => {
    const nodes = all.filter((l) => l.stage === stage);
    if (nodes.length === 0) return [];
    const rows: Lineage[][] = [];
    for (const l of nodes) {
      const d = depthOf(l, new Set());
      (rows[d] ??= []).push(l);
    }
    return [{ stage, rows: rows.filter(Boolean) }];
  });
}

// ─── The team ────────────────────────────────────────────────────────────────

export type MemberStatus = 'waiting' | 'working' | 'done' | 'failed' | 'blocked';

/** A role's status from its tasks (the attempts that count now). */
export function memberStatus(s: FactoryView, role: FactoryRole): MemberStatus {
  const now = lineages(s)
    .filter((l) => l.role === role)
    .map((l) => l.current.status);
  if (now.length === 0) return 'waiting';
  if (now.some((x) => x === 'running' || x === 'verifying')) return 'working';
  if (now.some((x) => x === 'failed')) return 'failed';
  if (now.some((x) => x === 'blocked' || x === 'awaiting_approval')) return 'blocked';
  if (now.every((x) => x === 'done' || x === 'skipped')) return 'done';
  return 'waiting';
}

/** Planned tasks finished (a node counts once, whatever its corrections). */
export function progress(s: FactoryView): { done: number; total: number; corrections: number } {
  const all = lineages(s);
  return {
    done: all.filter((l) => l.current.status === 'done' || l.current.status === 'skipped').length,
    total: all.length,
    /** Correction rounds used (the highest round of any task). */
    corrections: Math.max(0, ...Object.values(s.tasks).map((t) => t.round)),
  };
}

/** Whether the plan has a quality gate (any verification role besides the auditor). */
export function hasGate(s: FactoryView): boolean {
  return lineages(s).some((l) => ['qa', 'security', 'performance', 'reviewer'].includes(l.role));
}

/** The evidence that decided a criterion of an attempt, if any. */
export function evidenceFor(t: FactoryTask, criterionId: string): FactoryEvidence | undefined {
  const all = t.evidence.filter((e) => e.criterionId === criterionId);
  return all[all.length - 1];
}

/** The last lines of a command's output (the detail is already trimmed by the API). */
export function tail(text: string, lines = 6): string {
  return text.trimEnd().split('\n').slice(-lines).join('\n');
}

/** A capture the browser can show (a URL; a path inside the computer cannot be). */
export function captureSrc(e: FactoryEvidence): string | null {
  const a = e.artifact ?? '';
  return /^(data:image\/|https:\/\/|\/api\/)/.test(a) ? a : null;
}

// ─── Budget ──────────────────────────────────────────────────────────────────

export function budgetUse(b: FactoryBudget): {
  tokens: number;
  tokensMax: number;
  minutes: number;
  minutesMax: number;
  /** Highest fraction used (0..1). */
  worst: number;
} {
  const tokens = b.usage.inputTokens + b.usage.outputTokens;
  const minutes = b.usage.elapsedMs / 60_000;
  const ft = b.limits.maxTokens > 0 ? tokens / b.limits.maxTokens : 0;
  const fm = b.limits.maxMinutes > 0 ? minutes / b.limits.maxMinutes : 0;
  return {
    tokens,
    tokensMax: b.limits.maxTokens,
    minutes,
    minutesMax: b.limits.maxMinutes,
    worst: Math.min(1, Math.max(ft, fm)),
  };
}

/** «1,2 M», «840 k», «900». */
export function compactNumber(n: number, lng = 'es'): string {
  return new Intl.NumberFormat(lng, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

// ─── API ─────────────────────────────────────────────────────────────────────

/** The live preview's URL path for the app running on `port` (valid until `expiresAt`). */
export function requestLivePreview(
  slug: string,
  port: number
): Promise<{ path: string; expiresAt: string }> {
  return apiPost<{ path: string; expiresAt: string }>('/imagine/factory/live', { slug, port });
}

/* The mesa's run controls (apps/api/src/routes/imagine.ts, mounted at /chat). */
const runPath = (conversationId: string, what: string) =>
  `/chat/imagine/${encodeURIComponent(conversationId)}/factory/${what}`;

/** «Aprobar» / «Rechazar» a step that waits for the person. */
export function decideApproval(conversationId: string, approvalId: string, approved: boolean) {
  return apiPost<{ ok: boolean }>(runPath(conversationId, 'decide'), { approvalId, approved });
}

export function controlFactory(conversationId: string, action: 'pause' | 'resume' | 'stop') {
  return apiPost<{ ok: boolean }>(runPath(conversationId, action), {});
}

// ─── The exchange's status line ──────────────────────────────────────────────

/** The run waits for the person: an approval, or the budget ran out. */
export function factoryNeedsYou(s: FactoryView): boolean {
  return s.approvals.some((a) => a.status === 'pending') || s.status === 'budget_exhausted';
}

/** «Frontend y Backend trabajando» (the activity line while it runs). */
export function factoryActivity(
  s: FactoryView,
  t: (key: string, o?: Record<string, unknown>) => string,
  lng = i18next.language || 'es'
): string {
  if (s.status === 'planning' || s.order.length === 0) return t('app.factory.activity.planning');
  if (s.approvals.some((a) => a.status === 'pending')) return t('app.factory.activity.waiting');
  const roles = [
    ...new Set(
      lineages(s)
        .filter((l) => l.current.status === 'running' || l.current.status === 'verifying')
        .map((l) => t(`app.factory.role.${l.role}`))
    ),
  ];
  if (roles.length === 0) return t('app.factory.activity.idle');
  const list = new Intl.ListFormat(lng, { style: 'long', type: 'conjunction' }).format(roles);
  return t('app.factory.activity.working', { roles: list });
}

/** Raises the run's limits (tokens, minutes) so it can continue. */
export function raiseFactoryLimits(
  conversationId: string,
  limits: { tokens: number; minutes: number }
) {
  return apiPost<{ ok: boolean }>(runPath(conversationId, 'limits'), limits);
}
