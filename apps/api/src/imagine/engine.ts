import type { Message } from '@chat/sdk';
import { IMAGINE_LIMITS } from './config';
import {
  applyBuilderOutput,
  byteLength,
  HumanError,
  parseBuilderOutput,
  slugify,
  type ProjectFile,
} from './workspace';
import {
  buildMessages,
  designMessages,
  planMessages,
  publishMessages,
  readJson,
  reviewMessages,
  type RoleContext,
} from './prompts';
import {
  allGood,
  failingClaims,
  filesDigest,
  findingsOf,
  reviewCheck,
  type ImagineCheck,
} from './checks';
import { staticChecks } from './static-checks';
import { readTokens, tokensCheck, type DesignTokens } from './design-tokens';
import { resolveKind, type ImagineKind } from './kinds';
import { runtimeCheck, selftestCheck, type ProbeReport, type SelftestReport } from './probe';

/**
 * The Imagine engine: a coordinated team of five role agents that share one
 * project workspace (docs/imagine.md):
 *
 *   Planifica → Diseña → Construye → [Ronda 0] ⇄ Revisa (at most 2 rounds) → Publica
 *
 * Each role is one call to a model chosen for its task (the caller decides:
 * Auto per role, or the seated models). Every change of state is emitted as
 * an `imagine.*` event carrying the whole state snapshot, so a client that
 * re-attaches mid-run (or reloads) draws the same thing. The user can keep
 * writing while it works: `queue()` adds a follow-up the next step takes.
 * Publishing is NEVER done here: the run ends asking for approval.
 *
 * Verification is typed (checks.ts): deterministic checks, the design-token
 * scan, the runtime probe and the app's self-test in the user's preview, and
 * Revisa's claims. The engine decides only on `isGood`, never on prose. A
 * Construye pass that writes nothing, or two passes in a row that change
 * nothing, stop the run with a plain message instead of burning more calls.
 *
 * Idea credit (typed checks, stall guard, self-repair round, runtime
 * observation, kinds as data, token contract, assumptions ledger, decide-for-me,
 * kept check): storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 *
 * Pure orchestration: models, storage and time are injected (tests use mocks).
 */

export const ROLES = ['plan', 'design', 'build', 'review', 'publish'] as const;
export type Role = (typeof ROLES)[number];
export type SeatStatus = 'wait' | 'run' | 'done' | 'fail';

/** Runs of the same request that did not work before a retry is refused. */
export const NOT_WORKING_LIMIT = 3;
/**
 * How long the engine waits for the preview's runtime reports AFTER Revisa
 * answers (ms). Reports that arrive while Revisa reads the code count too:
 * they are kept as they come, so the real window is Revisa's call plus this.
 */
export const PROBE_WAIT_MS = 5_000;
/** The same for the self-test, which also drives the app's core flow. */
export const SELFTEST_WAIT_MS = 12_000;

export interface TeamSeat {
  role: Role;
  status: SeatStatus;
  /** What the agent does or did, in one human line. */
  line: string;
  /** The model that sat in this seat (never shown as a raw id). */
  model?: { provider: string; modelId: string };
  /** Working time (ms since the run started) when this seat started; only while it runs. */
  since?: number;
}

export interface PlanStep {
  text: string;
  /** «stopped» (detenido): the run ended before it was done. */
  status: 'pending' | 'in_progress' | 'done' | 'stopped';
}

export interface FollowUp {
  text: string;
  at: number;
  /** The role that took it (null while queued). */
  takenBy: Role | null;
}

/** A question the team asks in the composer («Te necesita»). */
export interface TeamQuestion {
  role: Role;
  text: string;
  /** 0–5 short options; the composer always adds «Escribir otra respuesta…». */
  options: string[];
  multi: boolean;
  at: number;
}

export interface TeamAnswer {
  role: Role;
  question: string;
  answer: string;
  /** No answer in time: the team went on with sensible defaults. */
  defaulted?: boolean;
}

/** A default a role chose without asking (the «supuestos» ledger). */
export interface Assumption {
  role: Role;
  text: string;
  severity: 'low' | 'high';
}

/** «Decídelo tú»: what a role decided instead of asking. */
export interface Decision {
  role: Role;
  question: string;
  choice: string;
  why: string;
  options: string[];
  at: number;
}

export type HaltReason = 'empty' | 'stalled' | 'not-working';

export interface ImagineState {
  projectId: string;
  /** The ImagineRun row (the web relays the preview's reports to it). */
  runId?: string;
  title: string;
  /** The suggested web address (the slug is assigned on the first publish). */
  slug: string;
  /** The kind of app (kinds.json id), null when none fits. */
  kind: string | null;
  phase: Role | 'done' | 'failed' | 'stopped';
  team: TeamSeat[];
  plan: PlanStep[];
  /** Times Revisa sent changes back to Construye in this run. */
  reviewRounds: number;
  /** Changes in the latest send-back. */
  returned: number;
  /** True once «Ronda 0» (self-repair before Revisa) was used. */
  selfRepaired: boolean;
  /** Latest version built (the live preview), null until the first build. */
  version: number | null;
  /** The last change, for «Construye cambió el calendario · hace 4 s». */
  change: { role: Role; text: string; at: number } | null;
  files: Array<{ path: string; size: number }>;
  followUps: FollowUp[];
  /** The question waiting for the user (the run is paused), null otherwise. */
  question: TeamQuestion | null;
  /** Questions asked in this run and what the user answered. */
  answers: TeamAnswer[];
  /** «Decídelo tú» is on for this run. */
  decideForMe: boolean;
  /** What the team decided instead of asking. */
  decisions: Decision[];
  /** Defaults chosen without asking. */
  assumptions: Assumption[];
  /** The checks of the latest reviewed version. */
  checks: ImagineCheck[];
  /** isGood over every check of the latest version; null until reviewed. */
  good: boolean | null;
  /** What could not be verified (the checks' unknowns), for the honest close. */
  unverified: string[];
  /** The preview's runtime reports the engine is waiting for (the web mounts the self-test frame). */
  awaiting: { version: number; selftest: boolean } | null;
  /** Runs of this request that did not work, including this one when it halts. */
  notWorkingStreak: number;
  /** Why the run stopped by itself (no progress), when it did. */
  halt?: HaltReason;
  startedAt: number;
  /** Working time: time spent waiting for an answer or a retry is not counted. */
  durationMs: number;
  /** Set when the run ends ready: publishing waits for the user's approval. */
  publish: {
    status: 'pending' | 'published' | 'declined';
    version?: number;
    url?: string;
  } | null;
  /** The human reason of a failure or a halt. */
  error?: string;
}

export interface RoleCallResult {
  content: string;
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  /** Filled by the engine: which seat made the call. */
  role?: Role;
}

export interface CallHooks {
  /** Waits `ms` without counting it as working time (a retry's backoff). */
  wait: (ms: number) => Promise<void>;
}

export interface EngineDeps {
  /** One model call for a role (no tools). Retries and fallback live in the caller. */
  call: (
    role: Role,
    messages: Message[],
    signal: AbortSignal,
    hooks: CallHooks
  ) => Promise<RoleCallResult>;
  /** Stores a version of the files and returns its number. */
  saveVersion: (files: ProjectFile[], change: string | null, digest: string) => Promise<number>;
  /** Persists the checks of a version. */
  saveChecks?: (version: number, checks: ImagineCheck[]) => Promise<void>;
  /** A version of this project with the same digest whose checks were all good. */
  keptChecks?: (digest: string) => Promise<{ version: number; checks: ImagineCheck[] } | null>;
  emit: (event: Record<string, unknown>) => void;
  signal: AbortSignal;
  now?: () => number;
  locale?: 'es' | 'en';
  /** Where the app will be published, for Publica's words. */
  addressOf?: (slug: string) => string;
  /**
   * false: publishing is off on this instance (no IMAGINE_PUBLISH_DOMAIN).
   * The run ends ready without a publish approval; the user saves the app to
   * their directory or exports it instead. Default true.
   */
  publishing?: boolean;
  /** How long a question waits for its answer (tests shorten it). */
  answerWaitMs?: number;
  /** How long the engine waits for the preview's runtime reports. */
  probeWaitMs?: number;
  /** How long it waits for the self-test (defaults to `probeWaitMs` when that is set). */
  selftestWaitMs?: number;
}

export interface EngineInput {
  projectId: string;
  runId?: string;
  request: string;
  /** The project's files (latest version), empty for a new project. */
  files: ProjectFile[];
  /** The latest version number of an existing project (what the preview shows). */
  version?: number | null;
  /** Title of an existing project (kept). */
  title?: string;
  /** Plan of the previous run, when this one changes an existing project. */
  previous?: string;
  /** «Decídelo tú»: never ask, decide and say so. */
  decideForMe?: boolean;
  /** Earlier «Solo preguntar» Q&As (background only). */
  background?: Array<{ q: string; a: string }>;
  /** Runs of this request that did not work so far. */
  notWorkingStreak?: number;
  /** «Reintentar» (the same request again), not a new request. */
  retry?: boolean;
}

export interface EngineResult {
  state: ImagineState;
  files: ProjectFile[];
  /** The final prose (what the team did), in the user's language. */
  summary: string;
  usages: RoleCallResult[];
}

const LINES = {
  es: {
    plan: 'Leyendo tu pedido',
    design: 'Esperando el plan',
    build: 'Esperando el diseño',
    review: 'Espera la primera versión',
    publish: 'Espera la revisión',
    designing: 'Eligiendo paleta y pantallas',
    building: 'Escribiendo la app',
    fixing: (n: number) => `Corrigiendo ${n} ${n === 1 ? 'cambio' : 'cambios'}`,
    selfFixing: (n: number) => `Arreglando ${n} ${n === 1 ? 'fallo' : 'fallos'} antes de revisar`,
    reviewing: 'Probando en móvil y escritorio',
    approved: 'Todo verificado',
    approvedUnknown: (n: number) =>
      `Sin cambios pendientes · ${n} ${n === 1 ? 'cosa' : 'cosas'} sin verificar`,
    leftOver: (n: number) => `Quedan ${n} ${n === 1 ? 'detalle' : 'detalles'}`,
    returned: (n: number) => `Devolvió ${n} ${n === 1 ? 'cambio' : 'cambios'}`,
    selfRepair: (n: number) => `Devolvió ${n} ${n === 1 ? 'fallo' : 'fallos'} sin gastar revisión`,
    kept: (v: number) => `Sin cambios desde v${v}: reutiliza su revisión`,
    keptNote: (v: number) => `Reutilizado de la versión ${v} (mismos archivos)`,
    unchanged: 'No cambió ningún archivo',
    preparing: 'Preparando la publicación',
    ready: (addr: string) => `Listo para publicar en ${addr}`,
    readyPending: (n: number, addr: string) =>
      `Listo con ${n} ${n === 1 ? 'pendiente' : 'pendientes'} · se puede publicar en ${addr}`,
    readyUnverified: (n: number, addr: string) =>
      `Listo con ${n} ${n === 1 ? 'cosa' : 'cosas'} sin verificar · se puede publicar en ${addr}`,
    planned: (n: number) => `Plan de ${n} pasos`,
    built: (n: number, files: number) =>
      `Versión ${n} · ${files} ${files === 1 ? 'archivo' : 'archivos'}`,
    failed: 'No pudo completar su paso',
    stopped: 'Detenido',
    halted: 'Se detuvo: sin avance',
    opening: (title: string) =>
      `Voy con un equipo: planificamos, diseñamos, construimos y probamos «${title}» antes de publicarla. Puedes ver la vista previa en vivo; si algo no te gusta, dímelo aquí mientras trabajamos.`,
    fallbackSummary: (addr: string) =>
      `Listo: la app está construida y revisada. Para publicarla en ${addr} necesito tu permiso.`,
    readyLocal: 'Lista: guárdala en tu directorio o expórtala',
    readyLocalPending: (n: number) =>
      `Lista con ${n} ${n === 1 ? 'pendiente' : 'pendientes'} · guárdala en tu directorio o expórtala`,
    readyLocalUnverified: (n: number) =>
      `Lista con ${n} ${n === 1 ? 'cosa' : 'cosas'} sin verificar · guárdala en tu directorio o expórtala`,
    preparingLocal: 'Preparando la entrega',
    openingLocal: (title: string) =>
      `Voy con un equipo: planificamos, diseñamos, construimos y probamos «${title}». Puedes ver la vista previa en vivo; si algo no te gusta, dímelo aquí mientras trabajamos.`,
    fallbackLocal:
      'Listo: la app está construida y revisada. Puedes guardarla en tu directorio o exportarla.',
    changed: 'Cambió los archivos',
    asking: 'Te hace una pregunta',
    noAnswer: 'Sin respuesta: el equipo eligió lo más razonable',
    sensible: 'Lo más habitual',
    firstOption: 'Es la opción más común; puedes cambiarla con un toque.',
    unreadable: 'Revisa no devolvió verificaciones legibles',
    halt: {
      empty:
        'Construye no escribió ningún archivo en esta pasada. Me detuve para no gastar más: prueba a pedirlo con otras palabras.',
      stalled:
        'Dos pasadas seguidas sin cambios en los archivos: el equipo no estaba avanzando. Me detuve; prueba a describir el cambio de otra forma.',
      notWorking: (n: number) =>
        `Esto no está funcionando: ${n} intentos sin avance. No lo reintento; describe el pedido de otra forma o simplifícalo.`,
    },
    close: {
      assumed: (n: number) =>
        `Supuse ${n} ${n === 1 ? 'cosa' : 'cosas'} sin preguntarte (están en el Plan).`,
      // Each unknown is already a sentence («No se pudo verificar la autoprueba: …»).
      unverified: (items: string[]) => items.map((x) => `${x.replace(/[.\s]+$/, '')}.`).join(' '),
      pending: (titles: string[]) =>
        `${titles.length === 1 ? 'Queda 1 cosa por corregir' : `Quedan ${titles.length} cosas por corregir`}: ${titles.map((x) => `«${x}»`).join(', ')}.`,
    },
  },
  en: {
    plan: 'Reading your request',
    design: 'Waiting for the plan',
    build: 'Waiting for the design',
    review: 'Waiting for the first version',
    publish: 'Waiting for the review',
    designing: 'Choosing palette and screens',
    building: 'Writing the app',
    fixing: (n: number) => `Fixing ${n} ${n === 1 ? 'change' : 'changes'}`,
    selfFixing: (n: number) => `Fixing ${n} ${n === 1 ? 'defect' : 'defects'} before review`,
    reviewing: 'Testing on phone and desktop',
    approved: 'Everything verified',
    approvedUnknown: (n: number) =>
      `Nothing left to change · ${n} ${n === 1 ? 'thing' : 'things'} unverified`,
    leftOver: (n: number) => `${n} ${n === 1 ? 'detail' : 'details'} left`,
    returned: (n: number) => `Sent back ${n} ${n === 1 ? 'change' : 'changes'}`,
    selfRepair: (n: number) =>
      `Sent back ${n} ${n === 1 ? 'defect' : 'defects'} without a review round`,
    kept: (v: number) => `Unchanged since v${v}: reuses its review`,
    keptNote: (v: number) => `Reused from version ${v} (same files)`,
    unchanged: 'No file changed',
    preparing: 'Preparing the release',
    ready: (addr: string) => `Ready to publish at ${addr}`,
    readyPending: (n: number, addr: string) =>
      `Done with ${n} ${n === 1 ? 'thing' : 'things'} pending · can be published at ${addr}`,
    readyUnverified: (n: number, addr: string) =>
      `Done with ${n} ${n === 1 ? 'thing' : 'things'} unverified · can be published at ${addr}`,
    planned: (n: number) => `Plan of ${n} steps`,
    built: (n: number, files: number) =>
      `Version ${n} · ${files} ${files === 1 ? 'file' : 'files'}`,
    failed: 'Could not finish its step',
    stopped: 'Stopped',
    halted: 'Stopped: no progress',
    opening: (title: string) =>
      `I'm on it with a team: we plan, design, build and test «${title}» before publishing it. The live preview is right here; if something is off, tell me while we work.`,
    fallbackSummary: (addr: string) =>
      `Done: the app is built and reviewed. To publish it at ${addr} I need your permission.`,
    readyLocal: 'Ready: save it to your directory or export it',
    readyLocalPending: (n: number) =>
      `Ready with ${n} ${n === 1 ? 'thing' : 'things'} pending · save it to your directory or export it`,
    readyLocalUnverified: (n: number) =>
      `Ready with ${n} ${n === 1 ? 'thing' : 'things'} unverified · save it to your directory or export it`,
    preparingLocal: 'Preparing the handoff',
    openingLocal: (title: string) =>
      `I'm on it with a team: we plan, design, build and test «${title}». The live preview is right here; if something is off, tell me while we work.`,
    fallbackLocal:
      'Done: the app is built and reviewed. You can save it to your directory or export it.',
    changed: 'Changed the files',
    asking: 'Has a question for you',
    noAnswer: 'No answer: the team chose the most sensible option',
    sensible: 'The usual choice',
    firstOption: 'It is the most common option; you can change it with one tap.',
    unreadable: 'Revisa did not return readable checks',
    halt: {
      empty:
        'Construye wrote no file in this pass. I stopped so nothing more is spent: try asking in other words.',
      stalled:
        'Two passes in a row changed no file: the team was not making progress. I stopped; try describing the change differently.',
      notWorking: (n: number) =>
        `This is not working: ${n} attempts without progress. I won't retry it; describe the request differently or simplify it.`,
    },
    close: {
      assumed: (n: number) =>
        `I assumed ${n} ${n === 1 ? 'thing' : 'things'} without asking (they are in the Plan).`,
      unverified: (items: string[]) => items.map((x) => `${x.replace(/[.\s]+$/, '')}.`).join(' '),
      pending: (titles: string[]) =>
        `${titles.length === 1 ? '1 thing is' : `${titles.length} things are`} left to fix: ${titles.map((x) => `«${x}»`).join(', ')}.`,
    },
  },
} as const;

type Lines = (typeof LINES)['es'] | (typeof LINES)['en'];

/** One run of the team. Create, `run()`, and `queue()` follow-ups while it runs. */
export class ImagineEngine {
  readonly state: ImagineState;
  private readonly deps: EngineDeps;
  private readonly input: EngineInput;
  private readonly L: Lines;
  private readonly locale: 'es' | 'en';
  private files: ProjectFile[];
  private usages: RoleCallResult[] = [];
  private kind: ImagineKind | null = null;
  private tokens: DesignTokens | null = null;
  /** The raw error behind a failure (logged by the caller, never shown). */
  cause: unknown = null;
  private now: () => number;
  /** Time not counted as working time (answers, retry waits). */
  private pausedMs = 0;
  private pauseStart: number | null = null;
  private waiting: { resolve: (answer: string | null) => void } | null = null;
  /** Runtime reports from the preview, by version. */
  private reports = new Map<number, { probe?: ProbeReport; selftest?: SelftestReport }>();
  private reportWaiters = new Set<() => void>();

  constructor(input: EngineInput, deps: EngineDeps) {
    this.input = input;
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.locale = deps.locale ?? 'es';
    this.L = LINES[this.locale];
    this.files = input.files;
    const startedAt = this.now();
    this.state = {
      projectId: input.projectId,
      ...(input.runId ? { runId: input.runId } : {}),
      title: input.title ?? '',
      slug: '',
      kind: null,
      phase: 'plan',
      team: ROLES.map((role) => ({ role, status: 'wait', line: this.L[role] })),
      plan: [],
      reviewRounds: 0,
      returned: 0,
      selfRepaired: false,
      version: input.files.length > 0 ? (input.version ?? null) : null,
      change: null,
      files: input.files.map((f) => ({ path: f.path, size: byteLength(f.content) })),
      followUps: [],
      question: null,
      answers: [],
      decideForMe: input.decideForMe === true,
      decisions: [],
      assumptions: [],
      checks: [],
      good: null,
      unverified: [],
      awaiting: null,
      notWorkingStreak: input.notWorkingStreak ?? 0,
      startedAt,
      durationMs: 0,
      publish: null,
    };
  }

  /** A message the user wrote while the team works; the next step takes it. */
  queue(text: string): boolean {
    const clean = text.trim().slice(0, IMAGINE_LIMITS.maxFollowUpChars);
    if (!clean) return false;
    const pending = this.state.followUps.filter((f) => !f.takenBy).length;
    if (pending >= IMAGINE_LIMITS.maxQueued) return false;
    if (['done', 'failed', 'stopped'].includes(this.state.phase)) return false;
    this.state.followUps.push({ text: clean, at: this.now(), takenBy: null });
    this.emit('imagine.followup', { text: clean, queued: true });
    return true;
  }

  /** Working time so far: wall time minus answers and retry waits. */
  activeMs(): number {
    const paused = this.pausedMs + (this.pauseStart !== null ? this.now() - this.pauseStart : 0);
    return Math.max(0, this.now() - this.state.startedAt - paused);
  }

  /** True while the run waits for the user's answer. */
  get asking(): boolean {
    return this.waiting !== null;
  }

  /** The user's answer to the pending question; false when nothing is asked. */
  answer(text: string): boolean {
    const clean = text.trim().slice(0, IMAGINE_LIMITS.maxAnswerChars);
    if (!this.waiting || !clean) return false;
    this.waiting.resolve(clean);
    return true;
  }

  /**
   * A runtime report from the user's preview (already validated by the
   * route). Only versions this run built are accepted; the first report of
   * each kind per version wins.
   */
  report(version: number, kind: 'probe', report: ProbeReport): boolean;
  report(version: number, kind: 'selftest', report: SelftestReport): boolean;
  report(
    version: number,
    kind: 'probe' | 'selftest',
    report: ProbeReport | SelftestReport
  ): boolean {
    if (this.state.version === null || version !== this.state.version) return false;
    if (['done', 'failed', 'stopped'].includes(this.state.phase)) return false;
    const entry = this.reports.get(version) ?? {};
    if (entry[kind]) return false;
    if (kind === 'probe') entry.probe = report as ProbeReport;
    else entry.selftest = report as SelftestReport;
    this.reports.set(version, entry);
    for (const w of this.reportWaiters) w();
    return true;
  }

  /** Pauses the working clock while `fn` runs (answers, retry waits). */
  private async paused<T>(fn: () => Promise<T>): Promise<T> {
    this.pauseStart = this.now();
    try {
      return await fn();
    } finally {
      if (this.pauseStart !== null) this.pausedMs += this.now() - this.pauseStart;
      this.pauseStart = null;
    }
  }

  /** An abortable sleep that is not working time (a retry's backoff). */
  private wait = (ms: number): Promise<void> =>
    this.paused(
      () =>
        new Promise<void>((resolve, reject) => {
          if (this.deps.signal.aborted) return reject(new StopError());
          const onAbort = () => {
            clearTimeout(timer);
            reject(new StopError());
          };
          const timer = setTimeout(() => {
            this.deps.signal.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          this.deps.signal.addEventListener('abort', onAbort, { once: true });
        })
    );

  /**
   * Asks the user (the composer shows the options; the Mesa says «Te
   * necesita») and waits. The clock stops while it waits; no answer in time
   * means the team goes on with sensible defaults; «Detener» stops the run.
   * Returns false when the run already asked its share of questions.
   */
  private async ask(role: Role, q: Omit<TeamQuestion, 'role' | 'at'>): Promise<boolean> {
    if (this.state.answers.length >= IMAGINE_LIMITS.maxQuestions) return false;
    if (this.deps.signal.aborted) throw new StopError();
    const seat = this.seat(role);
    const line = seat.line;
    seat.line = this.L.asking;
    this.state.question = { role, ...q, at: this.now() };
    this.pauseStart = this.now();
    this.emit('imagine.ask', { role, question: q.text, options: q.options, multi: q.multi });
    const answer = await new Promise<string | null>((resolve, reject) => {
      const timer = setTimeout(
        () => resolve(null),
        this.deps.answerWaitMs ?? IMAGINE_LIMITS.maxAnswerWaitMs
      );
      const onAbort = () => {
        clearTimeout(timer);
        reject(new StopError());
      };
      this.deps.signal.addEventListener('abort', onAbort, { once: true });
      this.waiting = {
        resolve: (a) => {
          clearTimeout(timer);
          this.deps.signal.removeEventListener('abort', onAbort);
          resolve(a);
        },
      };
    }).finally(() => {
      this.waiting = null;
      if (this.pauseStart !== null) this.pausedMs += this.now() - this.pauseStart;
      this.pauseStart = null;
    });
    this.state.question = null;
    this.state.answers.push({
      role,
      question: q.text,
      answer: answer ?? this.L.noAnswer,
      ...(answer === null ? { defaulted: true } : {}),
    });
    seat.line = line;
    this.emit('imagine.answer', { role, answer: answer ?? null, defaulted: answer === null });
    return true;
  }

  /** «Decídelo tú»: records what the role decided and tells the user. */
  private decide(role: Role, d: Omit<Decision, 'role' | 'at'>): void {
    if (this.state.decisions.length >= IMAGINE_LIMITS.maxQuestions * 2) return;
    const decision: Decision = { role, ...d, at: this.now() };
    this.state.decisions.push(decision);
    this.emit('imagine.decided', {
      role,
      question: d.question,
      choice: d.choice,
      why: d.why,
      options: d.options,
    });
  }

  /**
   * A role's answer may carry a question (ask mode) or a decision (decide
   * mode). Asks or records it; returns the role's answer to use (re-asked
   * with the answer or the decision in context when needed).
   */
  private async settle<T>(
    role: Role,
    raw: Record<string, unknown> | null,
    again: () => Promise<T>,
    current: T
  ): Promise<T> {
    const decided = decidedFrom(raw);
    if (decided) this.decide(role, decided);
    const q = questionFrom(raw);
    if (!q) return current;
    if (this.state.decideForMe) {
      // It asked anyway: take the first option, say so, and let it work with it.
      this.decide(role, {
        question: q.text,
        choice: q.options[0] ?? this.L.sensible,
        why: this.L.firstOption,
        options: q.options,
      });
      return again();
    }
    if (await this.ask(role, q)) return again();
    return current;
  }

  private addAssumptions(role: Role, raw: unknown): void {
    for (const a of assumptionsFrom(raw)) {
      if (this.state.assumptions.length >= 12) break;
      if (this.state.assumptions.some((x) => x.text === a.text)) continue;
      this.state.assumptions.push({ role, ...a });
    }
  }

  private emit(type: string, extra: Record<string, unknown> = {}): void {
    this.state.durationMs = this.activeMs();
    this.deps.emit({ type, ...extra, state: structuredClone(this.state) });
  }

  private seat(role: Role): TeamSeat {
    return this.state.team.find((s) => s.role === role)!;
  }

  private setSeat(
    role: Role,
    status: SeatStatus,
    line?: string,
    extra: Record<string, unknown> = {}
  ) {
    const s = this.seat(role);
    s.status = status;
    if (line) s.line = line;
    if (status === 'run') {
      this.state.phase = role;
      s.since = this.activeMs();
    } else delete s.since;
    this.emit('imagine.member', {
      role,
      status,
      line: s.line,
      ...(s.since !== undefined ? { since: s.since } : {}),
      ...extra,
    });
  }

  /** Follow-ups not yet taken: this role takes them now. */
  private takeFollowUps(role: Role): string[] {
    const taken = this.state.followUps.filter((f) => !f.takenBy);
    for (const f of taken) f.takenBy = role;
    if (taken.length > 0) this.emit('imagine.followup', { takenBy: role, count: taken.length });
    return taken.map((f) => f.text);
  }

  /** Every follow-up so far (later roles keep honoring earlier ones). */
  private allFollowUps(): string[] {
    const decisions = this.state.decisions.map(
      (d) => `Decided for the user (keep it unless they change it): ${d.question} → ${d.choice}`
    );
    return [...this.state.followUps.filter((f) => f.takenBy).map((f) => f.text), ...decisions];
  }

  private context(extra: Partial<RoleContext> = {}): RoleContext {
    return {
      request: this.input.request,
      followUps: this.allFollowUps(),
      files: this.files,
      title: this.state.title,
      plan: this.state.plan.map((p) => p.text),
      previous: this.input.previous,
      answers: this.state.answers.map((a) => ({
        question: a.question,
        answer: a.answer,
        defaulted: a.defaulted === true,
      })),
      canAsk: this.state.answers.length < IMAGINE_LIMITS.maxQuestions,
      decideForMe: this.state.decideForMe,
      kind: this.kind,
      tokens: this.tokens,
      locale: this.locale,
      background: this.input.background,
      notWorking: this.input.retry ? this.state.notWorkingStreak : 0,
      ...extra,
    };
  }

  private async call(role: Role, messages: Message[]): Promise<RoleCallResult> {
    if (this.deps.signal.aborted) throw new StopError();
    const res = await this.deps.call(role, messages, this.deps.signal, { wait: this.wait });
    this.usages.push({ ...res, role });
    this.seat(role).model = { provider: res.provider, modelId: res.model };
    return res;
  }

  private address(): string {
    return this.deps.addressOf?.(this.state.slug) ?? `${this.state.slug}.r8e.org`;
  }

  private markSteps(done: number[]): void {
    for (const i of done) {
      const step = this.state.plan[i - 1];
      if (step) step.status = 'done';
    }
    const next = this.state.plan.find((p) => p.status !== 'done');
    for (const p of this.state.plan) if (p.status === 'in_progress') p.status = 'pending';
    if (next) next.status = 'in_progress';
    this.emit('imagine.plan', { steps: this.state.plan.length });
  }

  /**
   * Waits for the preview's reports of `version`: the probe, and the
   * self-test when the kind is interactive. Called once Revisa has answered,
   * so reports that came in during its call are already here; the wait only
   * covers the ones still on their way (at most `probeWaitMs`, or
   * `selftestWaitMs` when a self-test is expected). Missing reports become
   * unknowns, never passes.
   */
  private async observe(
    version: number | null,
    selftest: boolean
  ): Promise<{ probe: ProbeReport | null; selftest: SelftestReport | null }> {
    if (version === null) return { probe: null, selftest: null };
    const have = () => {
      const r = this.reports.get(version);
      return !!r?.probe && (!selftest || !!r.selftest);
    };
    if (!have()) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.reportWaiters.delete(check);
          this.deps.signal.removeEventListener('abort', done);
          resolve();
        };
        const check = () => {
          if (have()) done();
        };
        const wait = selftest
          ? (this.deps.selftestWaitMs ?? this.deps.probeWaitMs ?? SELFTEST_WAIT_MS)
          : (this.deps.probeWaitMs ?? PROBE_WAIT_MS);
        const timer = setTimeout(done, wait);
        this.reportWaiters.add(check);
        this.deps.signal.addEventListener('abort', done, { once: true });
      });
    }
    if (this.deps.signal.aborted) throw new StopError();
    const r = this.reports.get(version);
    return { probe: r?.probe ?? null, selftest: selftest ? (r?.selftest ?? null) : null };
  }

  /**
   * What the app is meant to do, for the kind's conditional checks: the
   * request, the title and the plan steps (a study guide whose plan never
   * mentions numbers gets no «numeric-input» claim).
   */
  private intent(): string {
    return [this.input.request, this.state.title, ...this.state.plan.map((p) => p.text)].join('\n');
  }

  /**
   * The deterministic line Publica's prose ends with: what is left to fix
   * (by name), what could not be verified, and what was assumed. A run with
   * failing claims or unknowns never closes as a plain «Listo».
   */
  private honestClose(): string {
    const parts: string[] = [];
    const left = pendingTitles(this.state.checks);
    if (left.length > 0) parts.push(this.L.close.pending(left));
    if (this.state.unverified.length > 0)
      parts.push(this.L.close.unverified(this.state.unverified));
    if (this.state.assumptions.length > 0)
      parts.push(this.L.close.assumed(this.state.assumptions.length));
    return parts.join(' ');
  }

  /** Publica's seat line: plain «Listo» only when nothing is pending or unverified. */
  private get publishing(): boolean {
    return this.deps.publishing !== false;
  }

  private readyLine(): string {
    const addr = this.address();
    const left = pendingTitles(this.state.checks).length;
    if (!this.publishing) {
      if (left > 0) return this.L.readyLocalPending(left);
      if (this.state.unverified.length > 0)
        return this.L.readyLocalUnverified(this.state.unverified.length);
      return this.L.readyLocal;
    }
    if (left > 0) return this.L.readyPending(left, addr);
    if (this.state.unverified.length > 0)
      return this.L.readyUnverified(this.state.unverified.length, addr);
    return this.L.ready(addr);
  }

  async run(): Promise<EngineResult> {
    let role: Role = 'plan';
    let summary = '';
    try {
      // A retry of a request that keeps not working is refused up front.
      if (this.input.retry && this.state.notWorkingStreak >= NOT_WORKING_LIMIT)
        throw new HaltError('not-working', this.L.halt.notWorking(this.state.notWorkingStreak));

      // 1 · Planifica
      this.takeFollowUps('plan');
      this.setSeat('plan', 'run');
      const planCall = async () =>
        readJson((await this.call('plan', planMessages(this.context()))).content);
      let planned = await planCall();
      planned = await this.settle(
        'plan',
        planned,
        async () => (await planCall()) ?? planned,
        planned
      );
      this.addAssumptions('plan', planned?.assumptions);
      const steps = Array.isArray(planned?.steps)
        ? (planned!.steps as unknown[])
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim().slice(0, 80))
            .slice(0, 7)
        : [];
      if (!this.state.title)
        this.state.title =
          (typeof planned?.title === 'string' && planned.title.trim().slice(0, 60)) ||
          this.input.request.slice(0, 40);
      this.state.slug = slugify(
        typeof planned?.slug === 'string' && planned.slug.trim() ? planned.slug : this.state.title
      );
      this.kind = resolveKind(planned?.kind, this.input.request, !!planned && 'kind' in planned);
      this.state.kind = this.kind?.id ?? null;
      this.state.plan = (steps.length > 0 ? steps : [this.input.request.slice(0, 80)]).map(
        (text) => ({ text, status: 'pending' as const })
      );
      this.state.plan[0]!.status = 'in_progress';
      // The opening prose: what the team is going to do.
      const opening =
        (typeof planned?.summary === 'string' && planned.summary.trim()) ||
        (this.publishing
          ? this.L.opening(this.state.title)
          : this.L.openingLocal(this.state.title));
      this.deps.emit({ type: 'imagine.prose', content: opening });
      this.emit('imagine.plan', { steps: this.state.plan.length });
      this.setSeat('plan', 'done', this.L.planned(this.state.plan.length));

      // 2 · Diseña
      role = 'design';
      this.takeFollowUps('design');
      this.setSeat('design', 'run', this.L.designing);
      const designCall = async () =>
        readJson((await this.call('design', designMessages(this.context()))).content);
      let designed = await designCall();
      designed = await this.settle(
        'design',
        designed,
        async () => (await designCall()) ?? designed,
        designed
      );
      this.addAssumptions('design', designed?.assumptions);
      this.tokens = readTokens(designed?.tokens);
      const brief =
        typeof designed?.brief === 'string'
          ? designed.brief
          : typeof designed?.line === 'string'
            ? designed.line
            : '';
      const designLine =
        typeof designed?.line === 'string' && designed.line.trim()
          ? designed.line.trim().slice(0, 60)
          : this.L.designing;
      this.setSeat('design', 'done', designLine);

      // 3 · Construye → [Ronda 0] ⇄ Revisa
      let findings: string[] = [];
      let selfRepair = false;
      let unchangedPasses = 0;
      const interactive = !!this.kind?.interactive && this.kind.selftest.es.length > 0;
      for (;;) {
        role = 'build';
        this.takeFollowUps('build');
        this.setSeat(
          'build',
          'run',
          findings.length > 0
            ? selfRepair
              ? this.L.selfFixing(findings.length)
              : this.L.fixing(findings.length)
            : this.L.building
        );
        const before = filesDigest(this.files);
        const buildCall = () =>
          this.call('build', buildMessages(this.context({ brief, findings })));
        let built = await buildCall();
        const asked = built.content.match(/<question>([\s\S]*?)<\/question>/)?.[1];
        const decided = built.content.match(/<decided>([\s\S]*?)<\/decided>/)?.[1];
        built = await this.settle(
          'build',
          {
            ...(asked ? { question: readJson(asked) } : {}),
            ...(decided ? { decided: readJson(decided) } : {}),
          },
          buildCall,
          built
        );
        selfRepair = false;
        const out = parseBuilderOutput(built.content);
        const assumed = built.content.match(/<assumptions>([\s\S]*?)<\/assumptions>/)?.[1];
        if (assumed) this.addAssumptions('build', safeJson(assumed));
        if (out.writes.length === 0 && out.deletes.length === 0) {
          if (out.refused.length > 0)
            throw new HumanError(
              `Los archivos no cumplen los límites del proyecto (${out.refused.slice(0, 3).join(', ')}).`
            );
          throw new HaltError('empty', this.L.halt.empty);
        }
        this.files = applyBuilderOutput(this.files, out);
        const digest = filesDigest(this.files);
        if (digest === before) {
          unchangedPasses += 1;
          if (unchangedPasses >= 2) throw new HaltError('stalled', this.L.halt.stalled);
          this.setSeat('build', 'done', this.L.unchanged);
        } else {
          unchangedPasses = 0;
          const change = out.change ?? this.L.changed;
          const n = await this.deps.saveVersion(this.files, change, digest);
          this.state.version = n;
          this.state.files = this.files.map((f) => ({
            path: f.path,
            size: byteLength(f.content),
          }));
          this.state.change = { role: 'build', text: change, at: this.now() };
          this.emit('imagine.files', {
            version: n,
            written: out.writes.map((f) => f.path),
            deleted: out.deletes,
            change,
          });
          // The preview loads this version; its probe (and self-test) report back.
          this.state.awaiting = { version: n, selftest: interactive };
          this.emit('imagine.preview', { version: n });
          const doneMatch = built.content.match(/<done>([\s\S]*?)<\/done>/);
          const claimed = doneMatch
            ? doneMatch[1]!
                .split(/[^0-9]+/)
                .map(Number)
                .filter((x) => Number.isInteger(x) && x > 0)
            : [];
          // The plan must move while the team works (seen live: it sat at «0 de 5»
          // until the end when the model skipped <done>). Without a claim, a
          // version that exists covers every building step; the last step (the
          // review) waits for Revisa.
          this.markSteps(
            claimed.length > 0
              ? claimed
              : this.state.plan
                  .slice(0, Math.max(1, this.state.plan.length - 1))
                  .map((_, i) => i + 1)
          );
          this.setSeat('build', 'done', this.L.built(n, this.files.length));
        }

        role = 'review';
        this.takeFollowUps('review');
        this.setSeat('review', 'run', this.L.reviewing);

        // Kept check: the same files as a version whose checks were all good.
        const kept = await this.deps.keptChecks?.(digest);
        if (kept && allGood(kept.checks)) {
          this.state.checks = kept.checks.map((c) => ({
            ...c,
            note: this.L.keptNote(kept.version),
          }));
          this.state.good = true;
          this.state.unverified = [];
          this.state.awaiting = null;
          this.emit('imagine.review', {
            round: this.state.reviewRounds + 1,
            findings: [],
            returned: false,
            kept: kept.version,
            good: true,
            checks: this.state.checks,
          });
          this.setSeat('review', 'done', this.L.kept(kept.version));
          break;
        }

        const automatic = [
          staticChecks(this.files, {
            locale: this.locale,
            kind: this.kind,
            intent: this.intent(),
          }),
          tokensCheck(this.files, this.tokens, this.locale),
        ];

        // Ronda 0: a must-hold defect goes straight back once, before Revisa.
        const defects = failingClaims(automatic).filter((c) => c.must);
        if (defects.length > 0 && !this.state.selfRepaired) {
          this.state.selfRepaired = true;
          selfRepair = true;
          findings = findingsOf(defects);
          this.state.checks = automatic;
          this.state.good = false;
          this.emit('imagine.review', {
            round: 0,
            selfRepair: true,
            findings,
            returned: true,
            good: false,
            checks: automatic,
          });
          this.setSeat('review', 'done', this.L.selfRepair(defects.length));
          continue;
        }

        // The runtime reports arrive while Revisa reads the code (they are kept
        // as they come); after its answer the engine waits only for the rest.
        // Before, the wait started WITH Revisa's call and ended 5 s later, so
        // a self-test that needed longer than that was lost even when Revisa
        // took a minute («La autoprueba no informó resultados»).
        const reviewed = readJson(
          (await this.call('review', reviewMessages(this.context({ brief }), automatic))).content
        );
        this.addAssumptions('review', reviewed?.assumptions);
        const seen = await this.observe(this.state.version, interactive);
        this.state.awaiting = null;
        const checks: ImagineCheck[] = [
          ...automatic,
          runtimeCheck(seen.probe, this.locale),
          ...(interactive ? [selftestCheck(seen.selftest, this.locale)] : []),
          reviewCheck(reviewed, this.L.unreadable),
        ];
        this.state.checks = checks;
        this.state.good = allGood(checks);
        this.state.unverified = [...new Set(checks.flatMap((c) => c.unknowns))];
        if (this.state.version !== null) await this.deps.saveChecks?.(this.state.version, checks);
        const failing = failingClaims(checks);
        findings = findingsOf(failing);
        const again =
          failing.length > 0 && this.state.reviewRounds < IMAGINE_LIMITS.maxReviewRounds;
        this.emit('imagine.review', {
          round: this.state.reviewRounds + 1,
          findings,
          returned: again,
          good: this.state.good,
          checks,
        });
        if (!again) {
          this.setSeat(
            'review',
            'done',
            failing.length > 0
              ? this.L.leftOver(failing.length)
              : this.state.unverified.length > 0
                ? this.L.approvedUnknown(this.state.unverified.length)
                : this.L.approved
          );
          break;
        }
        this.state.reviewRounds += 1;
        this.state.returned = findings.length;
        this.setSeat('review', 'done', this.L.returned(findings.length));
      }

      // 4 · Publica (prepares; publishing itself always waits for approval)
      role = 'publish';
      this.takeFollowUps('publish');
      this.setSeat('publish', 'run', this.publishing ? this.L.preparing : this.L.preparingLocal);
      const address = this.publishing ? this.address() : null;
      const published = readJson(
        (await this.call('publish', publishMessages(this.context(), address))).content
      );
      const prose =
        (typeof published?.summary === 'string' && published.summary.trim()) ||
        (address ? this.L.fallbackSummary(address) : this.L.fallbackLocal);
      summary = [prose, this.honestClose()].filter(Boolean).join(' ');
      for (const p of this.state.plan) p.status = 'done';
      // Without publishing on this instance there is nothing to approve.
      if (this.publishing)
        this.state.publish = { status: 'pending', version: this.state.version ?? undefined };
      this.state.phase = 'done';
      this.setSeat('publish', 'done', this.readyLine());
      this.emit('imagine.done', { version: this.state.version });
    } catch (err) {
      const halted = err instanceof HaltError;
      const stopped = halted || err instanceof StopError || this.deps.signal.aborted;
      const seat = this.seat(role);
      seat.status = stopped ? 'wait' : 'fail';
      delete seat.since;
      seat.line = halted ? this.L.halted : stopped ? this.L.stopped : this.L.failed;
      this.state.phase = stopped ? 'stopped' : 'failed';
      this.state.question = null;
      this.state.awaiting = null;
      // Open steps did not happen: they read «detenido».
      for (const p of this.state.plan) if (p.status !== 'done') p.status = 'stopped';
      if (halted) {
        this.state.halt = err.reason;
        this.state.error = err.message;
        this.state.notWorkingStreak += 1;
      } else if (stopped) {
        this.state.error = undefined;
      } else {
        this.state.error = err instanceof HumanError ? err.message : this.L.failed;
        this.state.notWorkingStreak += 1;
      }
      if (!stopped && !(err instanceof HumanError)) this.cause = err;
      this.emit(stopped ? 'imagine.stopped' : 'imagine.failed', {
        role,
        ...(this.state.error ? { message: this.state.error } : {}),
        ...(halted ? { halt: err.reason } : {}),
      });
      summary = halted ? err.message : '';
    }
    this.state.question = null;
    this.state.durationMs = this.activeMs();
    return { state: this.state, files: this.files, summary, usages: this.usages };
  }
}

/** Thrown when the user stops the run between steps. */
export class StopError extends Error {
  constructor() {
    super('stopped');
  }
}

/** The run stops by itself: no progress (its message is written for the user). */
export class HaltError extends Error {
  constructor(
    readonly reason: HaltReason,
    message: string
  ) {
    super(message);
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
}

/**
 * A question a role raised in its answer (`"question": { "text", "options",
 * "multi" }`), cleaned; null when there is none or it is unusable.
 */
export function questionFrom(
  json: Record<string, unknown> | null
): { text: string; options: string[]; multi: boolean } | null {
  const q = json?.question;
  if (!q || typeof q !== 'object' || Array.isArray(q)) return null;
  const r = q as Record<string, unknown>;
  const text = typeof r.text === 'string' ? r.text.trim().slice(0, 200) : '';
  if (!text) return null;
  const options = cleanOptions(r.options, 5);
  return { text, options, multi: r.multi === true && options.length > 1 };
}

function cleanOptions(raw: unknown, max: number): string[] {
  return Array.isArray(raw)
    ? [
        ...new Set(
          raw
            .filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
            .map((o) => o.trim().slice(0, 80))
        ),
      ].slice(0, max)
    : [];
}

/** «Decídelo tú»: the `decided` a role returned, cleaned; null when absent or unusable. */
export function decidedFrom(
  json: Record<string, unknown> | null
): Omit<Decision, 'role' | 'at'> | null {
  const d = json?.decided;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const r = d as Record<string, unknown>;
  const question = typeof r.question === 'string' ? r.question.trim().slice(0, 200) : '';
  const choice = typeof r.choice === 'string' ? r.choice.trim().slice(0, 80) : '';
  if (!question || !choice) return null;
  const options = cleanOptions(r.options, 4);
  return {
    question,
    choice,
    why: typeof r.why === 'string' ? r.why.trim().slice(0, 160) : '',
    options: options.includes(choice) ? options : [choice, ...options].slice(0, 4),
  };
}

/** The `assumptions` a role listed, cleaned (at most 4 per answer). */
export function assumptionsFrom(raw: unknown): Array<{ text: string; severity: 'low' | 'high' }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .flatMap((a) => {
      if (typeof a === 'string') return [{ text: a, severity: 'low' as const }];
      if (!a || typeof a !== 'object') return [];
      const r = a as Record<string, unknown>;
      return typeof r.text === 'string'
        ? [{ text: r.text, severity: r.severity === 'high' ? ('high' as const) : ('low' as const) }]
        : [];
    })
    .map((a) => ({ ...a, text: a.text.trim().replace(/\s+/g, ' ').slice(0, 140) }))
    .filter((a) => a.text.length > 0)
    .slice(0, 4);
}

/** The titles of the failing claims, deduplicated, in order. */
function pendingTitles(checks: readonly ImagineCheck[]): string[] {
  return [...new Set(failingClaims(checks).map((c) => c.title))];
}
