import { apiGet, apiPost, apiPatch, apiBlob } from './api-client';
import { IMAGINE_ROLES, roleVoice, type ImagineRole } from './voices';

/*
 * Imagine in the web app (docs/imagine.md): the run's state as the API sends
 * it (`imagine.*` SSE events carry the whole snapshot; the saved reply keeps
 * it on `Message.imagine`), and the project calls (versions, publish,
 * export, usage). Names never show raw model ids; voices are fixed per role.
 */

export type SeatStatus = 'wait' | 'run' | 'done' | 'fail';

export interface ImagineSeat {
  role: ImagineRole;
  status: SeatStatus;
  line: string;
  model?: { provider: string; modelId: string };
  /** Working time (ms since the run started) when this seat started; only while it runs. */
  since?: number;
}

export interface ImaginePlanStep {
  text: string;
  /** «stopped»: the run ended before it happened («detenido»). */
  status: 'pending' | 'in_progress' | 'done' | 'stopped';
}

/** One claim of a check (docs/imagine.md, «Verificaciones»). */
export interface ImagineClaim {
  id: string;
  title: string;
  passed: boolean;
  detail: string;
  must?: boolean;
}

/** A typed check of a version: static · tokens · runtime · selftest · review. */
export interface ImagineCheck {
  id: string;
  passed: boolean;
  score?: number;
  threshold?: number;
  claims: ImagineClaim[];
  /** What could not be observed: never a pass. */
  unknowns: string[];
  note: string;
}

/** A default a role chose without asking («supuestos»). */
export interface ImagineAssumption {
  role: ImagineRole;
  text: string;
  severity: 'low' | 'high';
}

/** «Decídelo tú»: what a role decided instead of asking. */
export interface ImagineDecision {
  role: ImagineRole;
  question: string;
  choice: string;
  why: string;
  options: string[];
  at: number;
}

export interface ImagineFollowUp {
  text: string;
  at: number;
  takenBy: ImagineRole | null;
}

/** A question the team is waiting on (the composer shows it with its options). */
export interface ImagineQuestion {
  role: ImagineRole;
  text: string;
  options: string[];
  multi: boolean;
  at: number;
}

export interface ImagineAnswer {
  role: ImagineRole;
  question: string;
  answer: string;
  defaulted?: boolean;
}

export interface ImaginePublish {
  status: 'pending' | 'published' | 'declined';
  version?: number;
  url?: string;
}

export interface ImagineRunState {
  projectId: string;
  /** The run (the preview's runtime reports go to it while it is live). */
  runId?: string;
  title: string;
  slug: string;
  /** The kind of app (kinds.json id), null when none fits. */
  kind: string | null;
  phase: ImagineRole | 'done' | 'failed' | 'stopped';
  team: ImagineSeat[];
  plan: ImaginePlanStep[];
  reviewRounds: number;
  returned: number;
  /** «Ronda 0» was used (self-repair before Revisa). */
  selfRepaired: boolean;
  version: number | null;
  change: { role: ImagineRole; text: string; at: number } | null;
  files: Array<{ path: string; size: number }>;
  followUps: ImagineFollowUp[];
  /** The question the run is paused on (Te necesita), null otherwise. */
  question: ImagineQuestion | null;
  /** Questions asked in the run and the user's answers. */
  answers: ImagineAnswer[];
  decideForMe: boolean;
  decisions: ImagineDecision[];
  assumptions: ImagineAssumption[];
  /** The checks of the latest reviewed version. */
  checks: ImagineCheck[];
  /** Every check good; null until reviewed. */
  good: boolean | null;
  /** What could not be verified. */
  unverified: string[];
  /** The runtime reports the run waits for (the web mounts the self-test frame). */
  awaiting: { version: number; selftest: boolean } | null;
  notWorkingStreak: number;
  /** Why the run stopped by itself (no progress). */
  halt?: 'empty' | 'stalled' | 'not-working';
  startedAt: number;
  durationMs: number;
  publish: ImaginePublish | null;
  error?: string;
}

/**
 * How a finished run really ended: failing claims still pending, and the
 * checks that could not be verified (their ids: `selftest`, `runtime`,
 * `review`…). A run with either never reads as a plain «Listo».
 */
export interface ImagineOutcome {
  pending: number;
  unverified: string[];
}

export function imagineOutcome(s: ImagineRunState): ImagineOutcome {
  const pending = new Set(
    s.checks.flatMap((c) => c.claims.filter((x) => !x.passed).map((x) => x.title))
  ).size;
  const unverified = s.checks.filter((c) => c.unknowns.length > 0).map((c) => c.id);
  return { pending, unverified };
}

/** The status words of a finished run: plain «Listo…» only when all was verified. */
export function outcomeLabel(
  o: ImagineOutcome,
  t: (key: string, opts?: Record<string, unknown>) => string
): string | null {
  if (o.pending > 0) return t('app.turn.donePending', { count: o.pending });
  if (o.unverified.length === 1) {
    const id = o.unverified[0]!;
    return ['selftest', 'runtime', 'review'].includes(id)
      ? t(`app.turn.unverified.${id}`)
      : t('app.turn.doneUnverified', { count: 1 });
  }
  if (o.unverified.length > 1) return t('app.turn.doneUnverified', { count: o.unverified.length });
  return null;
}

const ROLE_SET: ReadonlySet<string> = new Set(IMAGINE_ROLES);
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);

function parseClaims(raw: unknown): ImagineClaim[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c) => {
    const r = c as Record<string, unknown> | null;
    return r &&
      typeof r.id === 'string' &&
      typeof r.title === 'string' &&
      typeof r.passed === 'boolean'
      ? [
          {
            id: r.id,
            title: r.title,
            passed: r.passed,
            detail: str(r.detail),
            ...(r.must === true ? { must: true } : {}),
          },
        ]
      : [];
  });
}

/** Checks as the server sends them, dropping anything malformed. */
export function parseChecks(raw: unknown): ImagineCheck[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c) => {
    const r = c as Record<string, unknown> | null;
    if (!r || typeof r.id !== 'string' || typeof r.passed !== 'boolean') return [];
    return [
      {
        id: r.id,
        passed: r.passed,
        claims: parseClaims(r.claims),
        unknowns: Array.isArray(r.unknowns)
          ? r.unknowns.filter((u): u is string => typeof u === 'string')
          : [],
        note: str(r.note),
        ...(typeof r.score === 'number' ? { score: r.score } : {}),
        ...(typeof r.threshold === 'number' ? { threshold: r.threshold } : {}),
      },
    ];
  });
}

function parseAssumptions(raw: unknown): ImagineAssumption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a) => {
    const r = a as Record<string, unknown> | null;
    return r && typeof r.text === 'string' && ROLE_SET.has(String(r.role))
      ? [
          {
            role: r.role as ImagineRole,
            text: r.text,
            severity: r.severity === 'high' ? ('high' as const) : ('low' as const),
          },
        ]
      : [];
  });
}

function parseDecisions(raw: unknown): ImagineDecision[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((d) => {
    const r = d as Record<string, unknown> | null;
    return r &&
      typeof r.question === 'string' &&
      typeof r.choice === 'string' &&
      ROLE_SET.has(String(r.role))
      ? [
          {
            role: r.role as ImagineRole,
            question: r.question,
            choice: r.choice,
            why: str(r.why),
            options: Array.isArray(r.options)
              ? r.options.filter((o): o is string => typeof o === 'string')
              : [r.choice],
            at: typeof r.at === 'number' ? r.at : 0,
          },
        ]
      : [];
  });
}

const PHASES = new Set([
  'plan',
  'design',
  'build',
  'review',
  'publish',
  'done',
  'failed',
  'stopped',
]);

/** A state as the server sends or saved it, or null when it is not one. */
export function parseImagineState(raw: unknown): ImagineRunState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.projectId !== 'string' || !Array.isArray(r.team) || !PHASES.has(String(r.phase)))
    return null;
  const team = IMAGINE_ROLES.map((role) => {
    const s = (r.team as Array<Record<string, unknown>>).find((x) => x?.role === role) ?? {};
    const status = ['wait', 'run', 'done', 'fail'].includes(String(s.status))
      ? (s.status as SeatStatus)
      : 'wait';
    return {
      role,
      status,
      line: typeof s.line === 'string' ? s.line : '',
      ...(s.model && typeof s.model === 'object'
        ? { model: s.model as { provider: string; modelId: string } }
        : {}),
      ...(typeof s.since === 'number' ? { since: s.since } : {}),
    };
  });
  const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const awaiting = r.awaiting as { version?: unknown; selftest?: unknown } | null | undefined;
  return {
    projectId: r.projectId,
    ...(typeof r.runId === 'string' ? { runId: r.runId } : {}),
    kind: typeof r.kind === 'string' ? r.kind : null,
    selfRepaired: r.selfRepaired === true,
    decideForMe: r.decideForMe === true,
    decisions: parseDecisions(r.decisions),
    assumptions: parseAssumptions(r.assumptions),
    checks: parseChecks(r.checks),
    good: typeof r.good === 'boolean' ? r.good : null,
    unverified: Array.isArray(r.unverified)
      ? r.unverified.filter((u): u is string => typeof u === 'string')
      : [],
    awaiting:
      awaiting && typeof awaiting.version === 'number'
        ? { version: awaiting.version, selftest: awaiting.selftest === true }
        : null,
    notWorkingStreak: num(r.notWorkingStreak),
    ...(r.halt === 'empty' || r.halt === 'stalled' || r.halt === 'not-working'
      ? { halt: r.halt }
      : {}),
    title: typeof r.title === 'string' ? r.title : '',
    slug: typeof r.slug === 'string' ? r.slug : '',
    phase: r.phase as ImagineRunState['phase'],
    team,
    plan: Array.isArray(r.plan)
      ? (r.plan as Array<Record<string, unknown>>)
          .filter((p) => typeof p?.text === 'string')
          .map((p) => ({
            text: p.text as string,
            status:
              p.status === 'done' || p.status === 'in_progress' || p.status === 'stopped'
                ? (p.status as 'done' | 'in_progress' | 'stopped')
                : 'pending',
          }))
      : [],
    reviewRounds: num(r.reviewRounds),
    returned: num(r.returned),
    version: typeof r.version === 'number' ? r.version : null,
    change:
      r.change &&
      typeof r.change === 'object' &&
      typeof (r.change as { text?: unknown }).text === 'string'
        ? (r.change as ImagineRunState['change'])
        : null,
    files: Array.isArray(r.files) ? (r.files as ImagineRunState['files']) : [],
    followUps: Array.isArray(r.followUps) ? (r.followUps as ImagineFollowUp[]) : [],
    question: parseQuestion(r.question),
    answers: Array.isArray(r.answers)
      ? (r.answers as Array<Record<string, unknown>>).flatMap((a) =>
          a &&
          typeof a.question === 'string' &&
          typeof a.answer === 'string' &&
          (IMAGINE_ROLES as readonly string[]).includes(String(a.role))
            ? [
                {
                  role: a.role as ImagineRole,
                  question: a.question,
                  answer: a.answer,
                  ...(a.defaulted === true ? { defaulted: true } : {}),
                },
              ]
            : []
        )
      : [],
    startedAt: num(r.startedAt),
    durationMs: num(r.durationMs),
    publish: r.publish && typeof r.publish === 'object' ? (r.publish as ImaginePublish) : null,
    ...(typeof r.error === 'string' ? { error: r.error } : {}),
  };
}

function parseQuestion(raw: unknown): ImagineQuestion | null {
  if (!raw || typeof raw !== 'object') return null;
  const q = raw as Record<string, unknown>;
  if (typeof q.text !== 'string' || !q.text.trim()) return null;
  if (!(IMAGINE_ROLES as readonly string[]).includes(String(q.role))) return null;
  return {
    role: q.role as ImagineRole,
    text: q.text,
    options: Array.isArray(q.options)
      ? q.options.filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
      : [],
    multi: q.multi === true,
    at: typeof q.at === 'number' ? q.at : 0,
  };
}

/** True for the API's `imagine.*` stream events. */
export function isImagineEvent(json: Record<string, unknown>): boolean {
  return typeof json.type === 'string' && json.type.startsWith('imagine.');
}

/** Role display names (always with their voice). */
export const ROLE_KEY: Record<ImagineRole, string> = {
  plan: 'app.imagine.role.plan',
  design: 'app.imagine.role.design',
  build: 'app.imagine.role.build',
  review: 'app.imagine.role.review',
  publish: 'app.imagine.role.publish',
};

export { roleVoice };

export type ImagineView = 'running' | 'asking' | 'review' | 'done' | 'failed' | 'stopped';

/** Which of the DS states the team card shows. */
export function teamView(s: ImagineRunState, live: boolean): ImagineView {
  if (s.phase === 'failed') return 'failed';
  if (s.phase === 'stopped' || (!live && s.phase !== 'done')) return 'stopped';
  if (s.phase === 'done') return 'done';
  if (s.question) return 'asking';
  return s.reviewRounds > 0 && (s.phase === 'build' || s.phase === 'review') ? 'review' : 'running';
}

/** The seat working now (one at a time), if any. */
export function activeSeat(s: ImagineRunState): ImagineSeat | undefined {
  return s.team.find((x) => x.status === 'run');
}

/** «1 min 20 s», «12 s», «6 min»: how long it has been working. */
export function formatElapsed(ms: number, lng = 'es'): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const en = lng.startsWith('en');
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  if (m > 0) return s > 0 && m < 5 ? `${m} min ${s} s` : `${m} min`;
  return en ? `${s} s` : `${s} s`;
}

/** The ring's geometry (ImagineEquipo): five seats at 72° from the top, r = 64 of 160. */
export const RING = { size: 160, c: 80, r: 64, seat: 9.6, halo: 14.6, gap: 14 } as const;

export function seatPoint(i: number): { x: number; y: number } {
  const a = ((-90 + i * 72) * Math.PI) / 180;
  return { x: RING.c + RING.r * Math.cos(a), y: RING.c + RING.r * Math.sin(a) };
}

/** stroke-dasharray / offset of the arc that starts at seat `i`. */
export function arcDash(i: number): { dasharray: string; dashoffset: number } {
  const circ = 2 * Math.PI * RING.r;
  const seg = circ / 5;
  return {
    dasharray: `${seg - RING.gap} ${circ - (seg - RING.gap)}`,
    dashoffset: -(RING.gap / 2 + i * seg),
  };
}

export const TEAM_VOICES: readonly string[] = IMAGINE_ROLES.map(roleVoice);

// ─── Project API ──────────────────────────────────────────────────────────

export interface ImagineProjectView {
  id: string;
  title: string;
  slug: string | null;
  published: {
    version: number;
    at: string | null;
    url: string | null;
    path: string;
    label: string;
  } | null;
  versions: Array<{
    n: number;
    change: string | null;
    size: number;
    files: number;
    createdAt: string;
    /** null: not reviewed; true / false: every check good or not. */
    good?: boolean | null;
  }>;
  latest: number | null;
  /** «Decídelo tú» for this project. */
  decideForMe?: boolean;
  /** «Solo preguntar»: the last Q&As (oldest first). */
  asks?: ImagineAsk[];
  /** The publish domain (`<slug>.<domain>`), null when apps live under /api/s/. */
  domain: string | null;
  /**
   * False when publishing is off on this instance (no IMAGINE_PUBLISH_DOMAIN):
   * no «Publicar», the app is saved to the user's directory or exported.
   * Absent (older API): on.
   */
  publishing?: boolean;
  preview: { n: number; path: string } | null;
}

/** The browser URL of an API path (`/api` + path), absolute for «Abrir». */
export function apiUrl(path: string): string {
  // Dev-preview fixtures hand a data: URL; real paths are API paths.
  return /^(data:|https?:)/.test(path) ? path : `/api${path}`;
}

/** The public address of a published project: its own domain, else this host. */
export function publishedHref(p: NonNullable<ImagineProjectView['published']>): string {
  return p.url ?? `${window.location.origin}${apiUrl(p.path)}`;
}
export function publishedLabel(p: NonNullable<ImagineProjectView['published']>): string {
  return p.url ? p.label : `${window.location.host}${apiUrl(p.path)}`;
}

export function fetchProject(id: string, version?: number | null): Promise<ImagineProjectView> {
  return apiGet<ImagineProjectView>(
    `/imagine/projects/${encodeURIComponent(id)}${version ? `?version=${version}` : ''}`
  );
}

export function publishProject(
  id: string,
  body: { version?: number; slug?: string; messageId?: string }
): Promise<ImagineProjectView> {
  return apiPost<ImagineProjectView>(`/imagine/projects/${encodeURIComponent(id)}/publish`, body);
}

export function unpublishProject(id: string): Promise<ImagineProjectView> {
  return apiPost<ImagineProjectView>(`/imagine/projects/${encodeURIComponent(id)}/unpublish`, {});
}

export function declinePublish(id: string, messageId?: string): Promise<unknown> {
  return apiPost(`/imagine/projects/${encodeURIComponent(id)}/decline`, { messageId });
}

/**
 * «Guardar en mi directorio»: the version's files go to the user's computer.
 * Without a computer the API answers 409 `no_computer` and this downloads the
 * .zip export instead (`{ downloaded: true }`).
 */
export async function saveProject(
  id: string,
  name: string,
  version?: number
): Promise<{ path: string; files: number } | { downloaded: true }> {
  try {
    return await apiPost<{ path: string; files: number }>(
      `/imagine/projects/${encodeURIComponent(id)}/save`,
      version ? { version } : {}
    );
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'no_computer') throw err;
    await exportProject(id, name, version);
    return { downloaded: true };
  }
}

export async function exportProject(id: string, name: string, version?: number): Promise<void> {
  const blob = await apiBlob(
    `/imagine/projects/${encodeURIComponent(id)}/export${version ? `?version=${version}` : ''}`
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}${version ? `-v${version}` : ''}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Answers the question the team is waiting on (resumes the same run). */
export function answerQuestion(conversationId: string, text: string): Promise<unknown> {
  return apiPost(`/chat/imagine/${encodeURIComponent(conversationId)}/answer`, { text });
}

export function queueFollowUp(conversationId: string, text: string): Promise<unknown> {
  return apiPost(`/chat/imagine/${encodeURIComponent(conversationId)}/queue`, { text });
}

export interface ImagineAsk {
  q: string;
  a: string;
  at: string;
}

/** «Solo preguntar»: a read-only answer about the project (no run, no version). */
export function askProject(id: string, question: string, locale: string): Promise<ImagineAsk> {
  return apiPost<ImagineAsk>(`/imagine/projects/${encodeURIComponent(id)}/ask`, {
    question,
    locale,
  });
}

/** «Decídelo tú» for a project (the next runs decide instead of asking). */
export function setDecideForMe(id: string, decideForMe: boolean): Promise<unknown> {
  return apiPatch(`/imagine/projects/${encodeURIComponent(id)}`, { decideForMe });
}

/** The user's default «Decídelo tú» for NEW projects (sent as `preferences.imagineDecide`). */
export const DECIDE_DEFAULT_KEY = 'imagineDecide';

/** Relays a runtime report from the preview frame to the live run. */
export function sendRunReport(
  runId: string,
  body: { version: number; kind: 'probe' | 'selftest'; report: unknown }
): Promise<unknown> {
  return apiPost(`/imagine/runs/${encodeURIComponent(runId)}/probe`, body);
}

/**
 * A message from a preview frame, if it is one of ours: the probe
 * (`r8e-probe`) or the app's self-test (`r8e-selftest`). The shape is
 * re-validated by the server; this only filters and bounds it.
 */
export function readFrameReport(
  data: unknown
): { kind: 'probe' | 'selftest'; report: Record<string, unknown> } | null {
  if (!data || typeof data !== 'object') return null;
  const r = data as Record<string, unknown>;
  const kind = r.type === 'r8e-probe' ? 'probe' : r.type === 'r8e-selftest' ? 'selftest' : null;
  if (!kind) return null;
  try {
    if (JSON.stringify(r).length > 16_000) return null;
  } catch {
    return null;
  }
  return { kind, report: r };
}

/**
 * Where Imagine runs for this user (`GET /imagine/usage`). Static apps use no
 * compute (free and unlimited, no meter); server code (v2, when on) runs on
 * the user's own computer with their plan's resources and monthly hours.
 */
export type ImagineUsage =
  | { runtime: 'static'; resources: null }
  | {
      runtime: 'computer';
      resources: { vcpu: number; ramGb: number; diskGb: number; persistent: boolean };
      /** This month's awake hours; limit null = no cap. */
      hours: { usedSeconds: number; limitSeconds: number | null } | null;
    };

export function fetchImagineUsage(): Promise<ImagineUsage> {
  return apiGet<ImagineUsage>('/imagine/usage');
}
