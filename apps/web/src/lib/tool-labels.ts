import type { ToolCallRecord } from '../types/chat';

type T = (key: string, options?: Record<string, unknown>) => string;

/**
 * A tool id as people read it: «list_files» → «List files»,
 * «mcp__crm__update_contact» → «Update contact». Raw ids (snake_case,
 * camelCase, the MCP prefix) never reach the screen.
 */
export function humanizeToolName(name: string): string {
  const bare = name.replace(/^mcp__.+?__/, '');
  const words = bare
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!words) return name;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** File names a group of `read_file` calls read (from the result, else nothing). */
function readNames(calls: readonly ToolCallRecord[]): string[] {
  const out: string[] = [];
  for (const c of calls) {
    const name = isObj(c.result) && typeof c.result.name === 'string' ? c.result.name : '';
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * Native assistant tools (agenda, tasks, reminders, contacts, notes): each has its own human
 * line under `agenda.tool.<name>` (pluralized where the count matters).
 */
export const NATIVE_TOOL_LABELS: ReadonlySet<string> = new Set([
  'agenda_list',
  'agenda_free_slots',
  'agenda_create_event',
  'agenda_update_event',
  'agenda_cancel_event',
  'task_add',
  'task_list',
  'task_complete',
  'task_update',
  'update_reminder',
  'snooze_reminder',
  // Phase 2: contacts and notes.
  'contact_find',
  'contact_upsert',
  'update_note',
  'search_notes',
]);

const COUNTED = new Set(['agenda_cancel_event', 'task_complete']);

/**
 * The one quiet line for an internal tool the user did not ask about by
 * name: «Revisé los archivos de esta mesa», «Leí informe.pdf». Unknown tools
 * get «Usé <Humanized name>». Never a raw tool id.
 */
export function toolLineLabel(name: string, calls: readonly ToolCallRecord[], t: T): string {
  const count = calls.length;
  if (NATIVE_TOOL_LABELS.has(name)) {
    if (!COUNTED.has(name)) return t(`agenda.tool.${name}`);
    const ids = calls.flatMap((c) =>
      isObj(c.args) && Array.isArray(c.args.ids) ? c.args.ids : [null]
    );
    return t(`agenda.tool.${name}`, { count: Math.max(ids.length, 1) });
  }
  if (name === 'browse') return t('app.tool.browse');
  if (name === 'list_files') {
    const scoped = calls.some((c) => isObj(c.args) && typeof c.args.mesaId === 'string');
    return t(scoped ? 'app.tool.listFilesMesa' : 'app.tool.listFiles');
  }
  if (name === 'read_file') {
    const names = readNames(calls);
    if (names.length === 0) return t('app.tool.readFileUnnamed', { count });
    if (names.length === 1) return t('app.tool.readFile', { name: names[0] });
    return t('app.tool.readFiles', { name: names[0], count: names.length - 1 });
  }
  return t(count === 1 ? 'chat.message.toolCard.one' : 'chat.message.toolCard.other', {
    name: humanizeToolName(name),
    count,
  });
}

/** Tools with their own «doing» phrase in the live activity line (`app.activity.*`). */
const ACTIVITY_TOOLS: ReadonlySet<string> = new Set([
  'web_search',
  'run_python',
  'list_files',
  'create_reminder',
  'create_note',
  'list_calendar_events',
  'create_calendar_event',
  'read_email',
  'ask_user',
  // Native assistant: «Revisando tu agenda», «Agendando», «Buscando huecos libres»…
  ...NATIVE_TOOL_LABELS,
]);

/**
 * A call waiting for the user's Permitir / Denegar: an `approval.request`
 * event not yet resolved, from ANY tool (connectors, the native series
 * delete…), never inferred from the tool's name.
 */
export function waitsForApproval(c: ToolCallRecord): boolean {
  if (c.result !== undefined) return false;
  let waiting = false;
  for (const e of c.events ?? []) {
    if (e.name === 'approval.request') waiting = true;
    else if (e.name === 'approval.resolved') waiting = false;
  }
  return waiting;
}

/** Calls that never are «the current activity» (bookkeeping, not work). */
const QUIET_ACTIVITY: ReadonlySet<string> = new Set(['todo_write', 'suggest_mode', 'load_skill']);

/**
 * What the agent is doing right now, as one human phrase for the live activity
 * line: «Redactando ensayo.pdf», «Buscando fuentes», «Leyendo informe.pdf»,
 * «Esperando tu permiso», else «Escribiendo la respuesta» / «Pensando».
 * `calls` are the live turn's calls in order; a call without a result (or
 * still being written, `preparing`) is the one in flight. Never a raw id.
 */
export function activityLabel(
  calls: readonly ToolCallRecord[],
  writing: boolean,
  t: T,
  readNamesById?: ReadonlyMap<string, string>
): string {
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i]!;
    if (QUIET_ACTIVITY.has(c.name)) continue;
    if (c.result !== undefined) break;
    const args = isObj(c.args) ? c.args : {};
    if (waitsForApproval(c)) return t('app.activity.approval');
    if (c.name === 'browse') return browseActivity(c, calls, t);
    if (c.name.startsWith('mcp__'))
      return t('app.activity.tool', { name: humanizeToolName(c.name) });
    if (c.name === 'create_file') {
      const name = typeof args.filename === 'string' && args.filename.trim() ? args.filename : '';
      return name ? t('app.activity.create_file', { name }) : t('app.activity.create_fileUnnamed');
    }
    if (c.name === 'read_file') {
      const id = typeof args.id === 'string' ? args.id : '';
      const name = id ? readNamesById?.get(id) : undefined;
      return name ? t('app.activity.read_file', { name }) : t('app.activity.read_fileUnnamed');
    }
    if (c.name === 'run_python') {
      const file = analysisFile(args.code);
      return file ? t('app.activity.run_pythonFile', { name: file }) : t('app.activity.run_python');
    }
    if (ACTIVITY_TOOLS.has(c.name)) return t(`app.activity.${c.name}`);
    return t('app.activity.tool', { name: humanizeToolName(c.name) });
  }
  return t(writing ? 'app.activity.writing' : 'app.activity.thinking');
}

/**
 * The browser agent's activity: «Navegando en tienda.example» while it opens a
 * page, «Leyendo la página» while it reads, else what the step says it does
 * («Comparando precios en 3 tiendas»).
 */
function browseActivity(c: ToolCallRecord, calls: readonly ToolCallRecord[], t: T): string {
  const args = isObj(c.args) ? c.args : {};
  const action = typeof args.action === 'string' ? args.action : '';
  const hostOf = (url: unknown) => {
    try {
      return typeof url === 'string' ? new URL(url).hostname.replace(/^www\./, '') : '';
    } catch {
      return '';
    }
  };
  if (action === 'navigate') {
    const host = hostOf(args.url);
    return host ? t('app.activity.browseTo', { site: host }) : t('app.activity.browse');
  }
  if (action === 'read' || action === 'extract' || action === 'screenshot')
    return t('app.activity.browseRead');
  if (action === 'finish') return t('app.activity.browseFinish');
  const intent = typeof args.intent === 'string' ? args.intent.trim() : '';
  if (intent) return intent;
  // The site it is on: the last address any browse call reached.
  for (let i = calls.length - 1; i >= 0; i--) {
    const r = calls[i]!.result;
    const host = calls[i]!.name === 'browse' && isObj(r) ? hostOf(r.url) : '';
    if (host) return t('app.activity.browseOn', { site: host });
  }
  return t('app.activity.browse');
}

/**
 * The data file an analysis reads («ventas.csv»), from the code it runs, for
 * «Analizando ventas.csv». Never the language: the code stays behind «Ver
 * código».
 */
export function analysisFile(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const m = /["']([^"'\s]+\.(?:csv|tsv|xlsx|xls|json|txt|ods|parquet))["']/i.exec(code);
  return m ? m[1]!.split('/').pop()! : null;
}

/** File names by id, from the `list_files` results of a turn (for «Leyendo x»). */
export function fileNamesById(calls: readonly ToolCallRecord[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of calls) {
    if (c.name !== 'list_files' || !isObj(c.result) || !Array.isArray(c.result.items)) continue;
    for (const item of c.result.items) {
      if (isObj(item) && typeof item.id === 'string' && typeof item.name === 'string')
        out.set(item.id, item.name);
    }
  }
  return out;
}

/** «12 s», «1 min 05 s»: how long the current activity has been going. */
export function formatElapsed(seconds: number, t: T): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return t('app.activity.seconds', { s });
  return t('app.activity.minutes', {
    m: Math.floor(s / 60),
    s: String(s % 60).padStart(2, '0'),
  });
}
