/**
 * Tasks and notes as plain files (Markdown / CSV) for Ajustes → Datos: export
 * to leave with your data, import to bring it in. Pure functions, no
 * dependencies. CSV is RFC 4180 with a UTF-8 BOM (Excel) and a formula guard:
 * a cell starting with `=`, `+`, `-`, `@`, TAB or CR gets a leading `'`
 * (removed again on import).
 *
 * Task Markdown: `- [ ] Title · <due> · !!` (due `YYYY-MM-DD` or
 * `YYYY-MM-DD HH:mm`, priority as `!`×n), notes as `  > ` lines, lists as
 * `## <list>` sections under a `# <title>` heading.
 * Note Markdown: `## <created>`, an optional `#tag #tag` line, a blank line,
 * the content; notes separated by a `---` line.
 */

export const MAX_IMPORT_TASKS = 2000;
export const MAX_IMPORT_NOTES = 2000;

export interface PlainTask {
  title: string;
  notes: string | null;
  list: string | null;
  /** `YYYY-MM-DD` or `YYYY-MM-DD HH:mm`, local. */
  due: string | null;
  priority: number;
  done: boolean;
}

export interface PlainNote {
  content: string;
  tags: string[];
  /** `YYYY-MM-DD HH:mm`, local. */
  createdAt: string | null;
}

// ── CSV ────────────────────────────────────────────────────────────────────

const FORMULA = /^[=+\-@\t\r]/;

function csvCell(value: string): string {
  const v = FORMULA.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Rows → CSV text (BOM, CRLF, quoting, formula guard). */
export function csvFormat(rows: string[][]): string {
  return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',') + '\r\n').join('');
}

/** CSV text → rows. Strips the BOM; `;` is the separator when the header has more `;` than `,`. */
export function csvParse(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const header = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = (header.match(/;/g)?.length ?? 0) > (header.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
    } else cell += ch;
    i += 1;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const unguard = (v: string) => (/^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v);
const fold = (v: string) =>
  v
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .trim()
    .toLowerCase();

/** Index of the first header matching one of `names` (accent/case-insensitive), or -1. */
function column(header: string[], names: readonly string[]): number {
  const folded = header.map(fold);
  return folded.findIndex((h) => names.includes(h));
}

const TRUTHY = new Set([
  'x',
  'yes',
  'si',
  'true',
  '1',
  'done',
  'hecha',
  'hecho',
  'completed',
  'completada',
]);

// ── Tasks ──────────────────────────────────────────────────────────────────

function taskLine(t: PlainTask): string[] {
  const parts = [t.title];
  if (t.due) parts.push(t.due);
  if (t.priority > 0) parts.push('!'.repeat(t.priority));
  const lines = [`- [${t.done ? 'x' : ' '}] ${parts.join(' · ')}`];
  if (t.notes) for (const l of t.notes.split('\n')) lines.push(`  > ${l}`);
  return lines;
}

/** Tasks → Markdown: unlisted tasks first, then one `## <list>` section per list. */
export function exportTasksMarkdown(tasks: PlainTask[], opts: { title: string }): string {
  const out = [`# ${opts.title}`, ''];
  const loose = tasks.filter((t) => !t.list);
  for (const t of loose) out.push(...taskLine(t));
  if (loose.length) out.push('');
  const lists: string[] = [];
  for (const t of tasks) if (t.list && !lists.includes(t.list)) lists.push(t.list);
  for (const list of lists) {
    out.push(`## ${list}`, '');
    for (const t of tasks.filter((x) => x.list === list)) out.push(...taskLine(t));
    out.push('');
  }
  return out.join('\n');
}

const DUE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/;

/** Markdown checklist → tasks (headings set the list; see the module doc). */
export function parseTasksMarkdown(text: string): PlainTask[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const hasH2 = lines.some((l) => /^##\s+\S/.test(l));
  const out: PlainTask[] = [];
  let list: string | null = null;
  let last: PlainTask | null = null;
  for (const raw of lines) {
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (heading) {
      const level = heading[1]!.length;
      if (level === 2 || (level === 1 && !hasH2)) list = heading[2]!.trim();
      last = null;
      continue;
    }
    const quote = /^\s+>\s?(.*)$/.exec(raw);
    if (quote && last) {
      last.notes = last.notes === null ? quote[1]! : `${last.notes}\n${quote[1]}`;
      continue;
    }
    const item = /^\s*[-*+]\s+(?:\[( |x|X)\]\s+)?(.+?)\s*$/.exec(raw);
    if (!item) {
      if (raw.trim()) last = null;
      continue;
    }
    const parts = item[2]!.split(' · ');
    let priority = 0;
    let due: string | null = null;
    while (parts.length > 1) {
      const tail = parts[parts.length - 1]!.trim();
      if (/^!{1,3}$/.test(tail) && priority === 0) priority = tail.length;
      else if (DUE.test(tail) && due === null) due = tail;
      else break;
      parts.pop();
    }
    const title = parts.join(' · ').trim();
    if (!title) continue;
    last = { title, notes: null, list, due, priority, done: item[1] === 'x' || item[1] === 'X' };
    out.push(last);
    if (out.length >= MAX_IMPORT_TASKS) break;
  }
  return out;
}

/** Tasks → CSV (`list,title,notes,due,priority,done`). */
export function exportTasksCsv(tasks: PlainTask[]): string {
  return csvFormat([
    ['list', 'title', 'notes', 'due', 'priority', 'done'],
    ...tasks.map((t) => [
      t.list ?? '',
      t.title,
      t.notes ?? '',
      t.due ?? '',
      String(t.priority),
      t.done ? 'x' : '',
    ]),
  ]);
}

/** CSV → tasks. Headers in English or Spanish; a title column is required. */
export function parseTasksCsv(text: string): { tasks: PlainTask[]; warnings: string[] } {
  const [header = [], ...rows] = csvParse(text);
  const col = {
    title: column(header, ['title', 'titulo', 'tarea', 'task']),
    list: column(header, ['list', 'lista']),
    notes: column(header, ['notes', 'notas']),
    due: column(header, ['due', 'vence', 'fecha']),
    priority: column(header, ['priority', 'prioridad']),
    done: column(header, ['done', 'hecha', 'completada', 'status', 'estado']),
  };
  if (col.title < 0)
    return { tasks: [], warnings: ['No title column (title / título) in the CSV header.'] };
  const get = (r: string[], i: number) => (i < 0 ? '' : unguard((r[i] ?? '').trim()));
  const tasks: PlainTask[] = [];
  for (const r of rows) {
    const title = get(r, col.title);
    if (!title) continue;
    const p = Number(get(r, col.priority));
    tasks.push({
      title,
      notes: get(r, col.notes) || null,
      list: get(r, col.list) || null,
      due: get(r, col.due) || null,
      priority: Number.isInteger(p) && p >= 0 && p <= 3 ? p : 0,
      done: TRUTHY.has(fold(get(r, col.done))),
    });
    if (tasks.length >= MAX_IMPORT_TASKS) break;
  }
  return { tasks, warnings: [] };
}

// ── Notes ──────────────────────────────────────────────────────────────────

/** Notes → Markdown (see the module doc). */
export function exportNotesMarkdown(notes: PlainNote[], opts: { title: string }): string {
  const blocks = notes.map((n) => {
    const lines: string[] = [];
    if (n.createdAt) lines.push(`## ${n.createdAt}`);
    if (n.tags.length) lines.push(n.tags.map((t) => `#${t}`).join(' '));
    if (lines.length) lines.push('');
    lines.push(n.content);
    return lines.join('\n');
  });
  return `# ${opts.title}\n\n${blocks.join('\n\n---\n\n')}\n`;
}

const TAG_LINE = /^(#[\p{L}\p{N}_-]+)(\s+#[\p{L}\p{N}_-]+)*$/u;

function noteFromBlock(block: string, title: string | null): PlainNote | null {
  const lines = block.split('\n');
  let createdAt: string | null = title;
  let tags: string[] = [];
  // Leading `# title` / `## date` lines and a tags line.
  while (lines.length && !lines[0]!.trim()) lines.shift();
  if (lines[0] && /^#\s+\S/.test(lines[0])) lines.shift();
  while (lines.length && !lines[0]!.trim()) lines.shift();
  if (lines[0] && /^##\s+\S/.test(lines[0])) createdAt = lines.shift()!.slice(3).trim();
  while (lines.length && !lines[0]!.trim()) lines.shift();
  if (lines[0] && TAG_LINE.test(lines[0].trim())) {
    tags = lines
      .shift()!
      .trim()
      .split(/\s+/)
      .map((t) => t.slice(1).toLowerCase());
  }
  const content = lines.join('\n').trim();
  return content ? { content, tags, createdAt } : null;
}

/** Markdown → notes (split on `---` lines, else on `##` headings, else one note). */
export function parseNotesMarkdown(text: string): PlainNote[] {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let blocks: string[];
  if (/^---\s*$/m.test(src)) blocks = src.split(/^---\s*$/m);
  else if (/^##\s+\S/m.test(src)) {
    blocks = src.split(/^(?=##\s+\S)/m);
    // A leading `# title` alone is not a note.
    blocks = blocks.filter((b) => b.replace(/^#\s+.*$/m, '').trim());
  } else blocks = [src];
  const out: PlainNote[] = [];
  for (const b of blocks) {
    const note = noteFromBlock(b, null);
    if (note) out.push(note);
    if (out.length >= MAX_IMPORT_NOTES) break;
  }
  return out;
}

/** Notes → CSV (`created,tags,content`, tags space-separated). */
export function exportNotesCsv(notes: PlainNote[]): string {
  return csvFormat([
    ['created', 'tags', 'content'],
    ...notes.map((n) => [n.createdAt ?? '', n.tags.join(' '), n.content]),
  ]);
}

/** CSV → notes. A content column (content / contenido / nota / texto) is required. */
export function parseNotesCsv(text: string): { notes: PlainNote[]; warnings: string[] } {
  const [header = [], ...rows] = csvParse(text);
  const col = {
    content: column(header, ['content', 'contenido', 'nota', 'note', 'text', 'texto']),
    tags: column(header, ['tags', 'etiquetas']),
    created: column(header, ['created', 'creada', 'fecha']),
  };
  if (col.content < 0)
    return { notes: [], warnings: ['No content column (content / contenido) in the CSV header.'] };
  const get = (r: string[], i: number) => (i < 0 ? '' : unguard((r[i] ?? '').trim()));
  const notes: PlainNote[] = [];
  for (const r of rows) {
    const content = get(r, col.content);
    if (!content) continue;
    notes.push({
      content,
      tags: get(r, col.tags)
        .split(/[\s,]+/)
        .map((t) => t.replace(/^#/, '').toLowerCase())
        .filter(Boolean),
      createdAt: get(r, col.created) || null,
    });
    if (notes.length >= MAX_IMPORT_NOTES) break;
  }
  return { notes, warnings: [] };
}
