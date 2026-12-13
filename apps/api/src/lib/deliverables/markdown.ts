/**
 * Minimal Markdown → block model used to render DOCX and PDF deliverables.
 *
 * Supports what models actually write in reports: ATX headings, paragraphs,
 * bullet / numbered lists (nesting by indentation), block quotes, fenced code,
 * horizontal rules, GitHub-style tables, and inline **bold**, *italic*,
 * `code` and [links](url). Anything else is kept as plain text — the goal is a
 * faithful, readable document, not a full CommonMark implementation.
 */

export interface Inline {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  link?: string;
  /** `![alt](src)`: `text` is the alt text. */
  image?: { src: string; title?: string };
  /** `[^id]` footnote reference: `text` is the id until numbered. */
  footnote?: string;
  /** `[@a; @b, p. 4]` citation (resolved to text by prepare.ts). */
  cite?: Array<{ id: string; locator?: string }>;
  /** Superscript (numbered footnote marks). */
  sup?: boolean;
  /** `$...$` inline math: `text` is the TeX source. */
  math?: boolean;
  /** `$$...$$` written inside a paragraph: display-style math. */
  display?: boolean;
}

export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

export interface ListItem {
  level: number;
  inlines: Inline[];
}

export type Block =
  | { type: 'heading'; level: number; inlines: Inline[] }
  | { type: 'paragraph'; inlines: Inline[] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { type: 'code'; lang?: string; text: string }
  | { type: 'quote'; inlines: Inline[] }
  | { type: 'callout'; kind: CalloutKind; inlines: Inline[] }
  | { type: 'hr' }
  | { type: 'math'; tex: string }
  | { type: 'table'; header: Inline[][]; rows: Inline[][][] };

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^\s*(```|~~~)\s*([\w+-]*)\s*$/;
const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const BULLET_RE = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED_RE = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const CALLOUT_RE = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i;
const FOOTNOTE_DEF_RE = /^\[\^([^\]\s]+)\]:\s?(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function isTableStart(lines: string[], i: number): boolean {
  const line = lines[i] ?? '';
  const next = lines[i + 1] ?? '';
  return line.includes('|') && TABLE_SEP_RE.test(next) && next.includes('-');
}

function isBlockStart(lines: string[], i: number): boolean {
  const line = lines[i]!;
  return (
    HEADING_RE.test(line) ||
    FENCE_RE.test(line) ||
    /^\s*\$\$/.test(line) ||
    HR_RE.test(line) ||
    BULLET_RE.test(line) ||
    ORDERED_RE.test(line) ||
    QUOTE_RE.test(line) ||
    isTableStart(lines, i)
  );
}

function indentLevel(spaces: string): number {
  const width = spaces.replace(/\t/g, '    ').length;
  return Math.min(Math.floor(width / 2), 4);
}

/**
 * Splits footnote definitions (`[^id]: text`, with indented continuation
 * lines) out of the source. Fenced code is left untouched.
 */
export function extractFootnotes(source: string): {
  body: string;
  footnotes: Map<string, string>;
} {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  const footnotes = new Map<string, string>();
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE_RE.test(line)) inFence = !inFence;
    const def = inFence ? null : FOOTNOTE_DEF_RE.exec(line);
    if (!def) {
      out.push(line);
      continue;
    }
    const text = [def[2]!];
    while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]!)) text.push(lines[++i]!.trim());
    if (!footnotes.has(def[1]!)) footnotes.set(def[1]!, text.join(' ').trim());
  }
  return { body: out.join('\n'), footnotes };
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker)) body.push(lines[i++]!);
      i++; // closing fence (or EOF)
      if (/^(math|latex|tex)$/i.test(fence[2] ?? ''))
        blocks.push({ type: 'math', tex: body.join('\n').trim() });
      else blocks.push({ type: 'code', lang: fence[2] || undefined, text: body.join('\n') });
      continue;
    }

    // Display math: `$$ ... $$` on one line or spanning several.
    const mathOpen = /^\s*\$\$(.*)$/.exec(line);
    if (mathOpen) {
      const rest = mathOpen[1]!;
      const closeSame = rest.lastIndexOf('$$');
      if (closeSame >= 0) {
        blocks.push({ type: 'math', tex: rest.slice(0, closeSame).trim() });
        i++;
        continue;
      }
      const body: string[] = rest.trim() ? [rest] : [];
      i++;
      while (i < lines.length && !lines[i]!.includes('$$')) body.push(lines[i++]!);
      if (i < lines.length) {
        const last = lines[i]!.slice(0, lines[i]!.indexOf('$$'));
        if (last.trim()) body.push(last);
        i++;
      }
      blocks.push({ type: 'math', tex: body.join('\n').trim() });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1]!.length,
        inlines: parseInline(heading[2]!),
      });
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    if (isTableStart(lines, i)) {
      const header = splitRow(line).map(parseInline);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) {
        const cells = splitRow(lines[i]!);
        while (cells.length < header.length) cells.push('');
        rows.push(cells.slice(0, header.length).map(parseInline));
        i++;
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i]!)) {
        body.push(QUOTE_RE.exec(lines[i]!)![1]!);
        i++;
      }
      const callout = CALLOUT_RE.exec(body[0] ?? '');
      if (callout) {
        body[0] = body[0]!.slice(callout[0].length);
        blocks.push({
          type: 'callout',
          kind: callout[1]!.toLowerCase() as CalloutKind,
          inlines: parseInline(body.join(' ').trim()),
        });
      } else {
        blocks.push({ type: 'quote', inlines: parseInline(body.join(' ').trim()) });
      }
      continue;
    }

    const bullet = BULLET_RE.exec(line);
    const ordered = ORDERED_RE.exec(line);
    if (bullet || ordered) {
      const isOrdered = !bullet;
      const items: ListItem[] = [];
      const start = ordered ? Number(ordered[2]) : 1;
      while (i < lines.length) {
        const cur = lines[i]!;
        const b = BULLET_RE.exec(cur);
        const o = ORDERED_RE.exec(cur);
        if (b && (!isOrdered || indentLevel(b[1]!) > 0)) {
          items.push({ level: indentLevel(b[1]!), inlines: parseInline(b[2]!) });
          i++;
        } else if (o && (isOrdered || indentLevel(o[1]!) > 0)) {
          items.push({ level: indentLevel(o[1]!), inlines: parseInline(o[3]!) });
          i++;
        } else if (cur.trim() && /^\s{2,}\S/.test(cur) && items.length > 0) {
          // Lazy continuation line of the previous item.
          const last = items[items.length - 1]!;
          last.inlines.push({ text: ' ' }, ...parseInline(cur.trim()));
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ordered: isOrdered, start, items });
      continue;
    }

    // Paragraph: consecutive lines until a blank line or another block.
    const body: string[] = [line.trim()];
    i++;
    while (i < lines.length && lines[i]!.trim() && !isBlockStart(lines, i)) {
      body.push(lines[i]!.trim());
      i++;
    }
    blocks.push({ type: 'paragraph', inlines: parseInline(body.join(' ')) });
  }

  return blocks;
}

const INLINE_RE =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)|\[\^([^\]\s]+)\]|\[(@[^\]]+)\]|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\$\$([^$\n]+?)\$\$|\$(?![\s$])([^$\n]+?)(?<![\s\\])\$(?!\d)|\*\*|__|\*|_/g;

/** `@a; @b, p. 4` → [{id:a},{id:b, locator:'p. 4'}]; null when not a citation. */
function parseCitation(raw: string): Array<{ id: string; locator?: string }> | null {
  const parts = raw.split(';').map((p) => p.trim());
  const out: Array<{ id: string; locator?: string }> = [];
  for (const part of parts) {
    const m = /^@([\w][\w:.-]*)\s*(?:,\s*(.+))?$/.exec(part);
    if (!m) return null;
    out.push(m[2] ? { id: m[1]!, locator: m[2].trim() } : { id: m[1]! });
  }
  return out.length ? out : null;
}

/** Parses inline emphasis, code spans and links into styled runs. */
export function parseInline(text: string): Inline[] {
  // Pre-count markers so an unmatched `*` / `**` stays literal.
  const counts = { '**': 0, __: 0, '*': 0, _: 0 } as Record<string, number>;
  const tokens: Array<{ index: number; length: number; kind: string; m: RegExpExecArray }> = [];
  INLINE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_RE.exec(text))) {
    const tok = m[0];
    let kind = tok;
    if (m[1]) kind = 'code';
    else if (m[4] !== undefined && tok.startsWith('!')) kind = 'image';
    else if (m[6]) kind = 'footnote';
    else if (m[7]) {
      if (!parseCitation(m[7])) continue;
      kind = 'cite';
    } else if (m[8]) kind = 'link';
    else if (m[10] || m[11]) kind = 'math';
    else if (tok === '_' || tok === '__') {
      // Intra-word underscores (snake_case) are literal.
      const before = text[m.index - 1] ?? ' ';
      const after = text[m.index + tok.length] ?? ' ';
      if (/\w/.test(before) && /\w/.test(after)) continue;
    }
    if (kind in counts) counts[kind]!++;
    tokens.push({ index: m.index, length: tok.length, kind, m });
  }
  const usable = { ...counts };
  for (const k of Object.keys(usable)) if (usable[k]! % 2 === 1) usable[k]!--;

  const out: Inline[] = [];
  let bold = false;
  let italic = false;
  let pos = 0;
  const seen = { '**': 0, __: 0, '*': 0, _: 0 } as Record<string, number>;
  const push = (run: Inline) => {
    if (!run.text) return;
    const prev = out[out.length - 1];
    if (
      prev &&
      !prev.code &&
      !run.code &&
      !prev.link &&
      !run.link &&
      !prev.image &&
      !run.image &&
      !prev.footnote &&
      !run.footnote &&
      !prev.cite &&
      !run.cite &&
      !prev.sup &&
      !run.sup &&
      !prev.math &&
      !run.math &&
      prev.bold === run.bold &&
      prev.italic === run.italic
    ) {
      prev.text += run.text;
    } else out.push(run);
  };
  const style = () => ({ ...(bold ? { bold } : {}), ...(italic ? { italic } : {}) });

  for (const t of tokens) {
    push({ text: text.slice(pos, t.index), ...style() });
    pos = t.index + t.length;
    if (t.kind === 'code') {
      push({ text: t.m[2]!.trim(), code: true, ...style() });
    } else if (t.kind === 'image') {
      push({
        text: t.m[3] || ' ',
        image: t.m[5] ? { src: t.m[4]!, title: t.m[5] } : { src: t.m[4]! },
      });
    } else if (t.kind === 'footnote') {
      push({ text: t.m[6]!, footnote: t.m[6]! });
    } else if (t.kind === 'cite') {
      push({ text: t.m[7]!, cite: parseCitation(t.m[7]!)!, ...style() });
    } else if (t.kind === 'math') {
      push({
        text: (t.m[10] ?? t.m[11])!.trim(),
        math: true,
        ...(t.m[10] ? { display: true } : {}),
      });
    } else if (t.kind === 'link') {
      push({ text: t.m[8]!, link: t.m[9]!, ...style() });
    } else {
      seen[t.kind]!++;
      if (seen[t.kind]! > usable[t.kind]!) {
        push({ text: t.m[0], ...style() });
      } else if (t.kind === '**' || t.kind === '__') bold = !bold;
      else italic = !italic;
    }
  }
  push({ text: text.slice(pos), ...style() });
  return out.map((r) =>
    r.code || r.image || r.footnote || r.cite || r.math
      ? r
      : { ...r, text: r.text.replace(/\\([\\`*_[\]()#+\-.!|])/g, '$1') }
  );
}

/** Plain text of a run list (used for PDF measuring and alt text). */
export function inlineText(inlines: Inline[]): string {
  return inlines.map((r) => r.text).join('');
}
