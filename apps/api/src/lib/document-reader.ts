import { XMLParser } from 'fast-xml-parser';
import { unzipSync } from 'fflate';
import { convertDocument, converterAvailable } from './deliverables/services';

/**
 * Reads uploaded documents as text for the model: Word / OpenDocument / RTF
 * text with headings and tables (Markdown), spreadsheets as one Markdown table
 * per sheet (with the sheet name), slides with their text and speaker notes,
 * EPUB chapters, HTML, XML, JSON, Markdown, CSV/TSV, LaTeX and BibTeX.
 *
 * Safety:
 * - nothing is executed: macros are never run (the XML is only parsed), and
 *   legacy binaries (doc/xls/ppt/rtf) go through the internal converter
 *   (CONVERTER_URL, LibreOffice with macros disabled) and are then parsed;
 * - zip bombs: at most 4,000 entries, only the parts we need are inflated, each
 *   capped at 40 MB declared size and 100 MB in total, and a part whose
 *   declared size is more than 200x its compressed size is refused;
 * - XML: no DTD / external entity processing;
 * - output capped at 50,000 characters, 500 rows per sheet, 300 slides.
 */

export const MAX_DOCUMENT_CHARS = 50_000;
const MAX_ENTRIES = 4_000;
const MAX_PART_BYTES = 40 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_RATIO = 200;
const MAX_ROWS_PER_SHEET = 500;
const MAX_SLIDES = 300;
const TRUNCATION = '\n\n[... contenido truncado, {remaining} caracteres omitidos ...]';

export type DocumentKind = 'text' | 'spreadsheet' | 'presentation' | 'data';

export interface DocumentExtraction {
  text: string;
  kind: DocumentKind;
  /** Sheets, slides or chapters found. */
  parts?: number;
  truncated: boolean;
}

export class DocumentReadError extends Error {}

const READABLE = [
  'docx',
  'doc',
  'odt',
  'rtf',
  'xlsx',
  'xls',
  'ods',
  'csv',
  'tsv',
  'pptx',
  'ppt',
  'odp',
  'txt',
  'md',
  'markdown',
  'json',
  'xml',
  'yaml',
  'yml',
  'html',
  'htm',
  'epub',
  'tex',
  'bib',
] as const;

const MIME_EXT: Record<string, string> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/msword': 'doc',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/rtf': 'rtf',
  'text/rtf': 'rtf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'text/csv': 'csv',
  'text/tab-separated-values': 'tsv',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'application/json': 'json',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'text/html': 'html',
  'application/epub+zip': 'epub',
  'application/x-tex': 'tex',
  'text/x-tex': 'tex',
};

/** Extension used to read a file (by name first, then MIME); null when unsupported. */
export function readableExtension(filename: string, mime: string): string | null {
  const ext = filename.includes('.')
    ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase()
    : '';
  if ((READABLE as readonly string[]).includes(ext)) return ext;
  const byMime = MIME_EXT[mime.split(';')[0]!.trim().toLowerCase()];
  return byMime ?? null;
}

// ─── zip ────────────────────────────────────────────────────────────────────

/** Inflates only the entries `want` accepts, under the zip-bomb limits. */
export function safeUnzip(
  data: Buffer,
  want: (name: string) => boolean
): Record<string, Uint8Array> {
  let entries = 0;
  let total = 0;
  let refused: string | undefined;
  let out: Record<string, Uint8Array>;
  try {
    out = unzipSync(new Uint8Array(data), {
      filter: (file) => {
        entries++;
        if (entries > MAX_ENTRIES) {
          refused = 'too many entries';
          return false;
        }
        if (!want(file.name)) return false;
        if (
          file.originalSize > MAX_PART_BYTES ||
          (file.size > 0 &&
            file.originalSize / file.size > MAX_RATIO &&
            file.originalSize > 1024 * 1024)
        ) {
          refused = `part ${file.name} is too large or too compressed`;
          return false;
        }
        total += file.originalSize;
        if (total > MAX_TOTAL_BYTES) {
          refused = 'document too large once uncompressed';
          return false;
        }
        return true;
      },
    });
  } catch (err) {
    throw new DocumentReadError(
      `the file is not a valid zip-based document (${(err as Error).message})`
    );
  }
  if (refused) throw new DocumentReadError(refused);
  for (const [name, bytes] of Object.entries(out)) {
    if (bytes.length > MAX_PART_BYTES) throw new DocumentReadError(`part ${name} is too large`);
  }
  return out;
}

const decoder = new TextDecoder('utf-8');
const text = (b: Uint8Array | undefined) => (b ? decoder.decode(b) : '');

// ─── XML walking (order-preserving) ─────────────────────────────────────────

type XNode = Record<string, unknown>;
const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  trimValues: false,
  processEntities: true,
  htmlEntities: false,
  parseTagValue: false,
  parseAttributeValue: false,
});

function parseXml(xml: string): XNode[] {
  if (/<!ENTITY/i.test(xml)) throw new DocumentReadError('XML entity declarations are not allowed');
  return parser.parse(xml) as XNode[];
}

function tagOf(node: XNode): string | undefined {
  return Object.keys(node).find((k) => k !== ':@');
}
function kids(node: XNode): XNode[] {
  const tag = tagOf(node);
  const v = tag ? node[tag] : undefined;
  return Array.isArray(v) ? (v as XNode[]) : [];
}
function attr(node: XNode, name: string): string | undefined {
  const a = node[':@'] as Record<string, string> | undefined;
  return a?.[name];
}
function* walk(nodes: XNode[]): Generator<XNode> {
  for (const n of nodes) {
    yield n;
    yield* walk(kids(n));
  }
}
function find(nodes: XNode[], tag: string): XNode | undefined {
  for (const n of walk(nodes)) if (tagOf(n) === tag) return n;
  return undefined;
}

/** Concatenated text of a node; `map` lets callers translate tabs / breaks. */
function textOf(node: XNode, map: Record<string, string> = {}): string {
  const tag = tagOf(node);
  if (tag === '#text') return String(node['#text'] ?? '');
  if (tag && tag in map) return map[tag]!;
  return kids(node)
    .map((k) => textOf(k, map))
    .join('');
}

function mdTable(rows: string[][]): string {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const clean = (c: string) =>
    c
      .replace(/\|/g, '\\|')
      .replace(/\s*\n\s*/g, ' ')
      .trim();
  const norm = rows.map((r) => Array.from({ length: width }, (_, i) => clean(r[i] ?? '')));
  if (norm.length === 0) return '';
  const [head, ...body] = norm;
  return [
    `| ${head!.join(' | ')} |`,
    `| ${head!.map(() => '---').join(' | ')} |`,
    ...body.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');
}

// ─── DOCX ───────────────────────────────────────────────────────────────────

const W_MAP = { 'w:tab': '\t', 'w:br': '\n', 'w:cr': '\n', 'w:instrText': '', 'w:delText': '' };

function docxBody(nodes: XNode[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    const tag = tagOf(n);
    if (tag === 'w:p') {
      const pPr = kids(n).find((k) => tagOf(k) === 'w:pPr');
      const style = pPr
        ? attr(kids(pPr).find((k) => tagOf(k) === 'w:pStyle') ?? {}, 'w:val')
        : undefined;
      const isList = pPr ? kids(pPr).some((k) => tagOf(k) === 'w:numPr') : false;
      const t = textOf(n, W_MAP).trim();
      if (!t) continue;
      const h = /^(?:Heading|Ttulo|Titulo|berschrift)?\s*(\d)$/i.exec(
        style?.replace(/[^\w]/g, '') ?? ''
      );
      const heading = style && /heading|t[ií]tulo|title/i.test(style) ? (h ? Number(h[1]) : 1) : 0;
      if (style && /^title$/i.test(style)) out.push(`# ${t}`);
      else if (heading) out.push(`${'#'.repeat(Math.min(6, heading + 1))} ${t}`);
      else out.push(isList ? `- ${t}` : t);
    } else if (tag === 'w:tbl') {
      const rows = kids(n)
        .filter((r) => tagOf(r) === 'w:tr')
        .map((r) =>
          kids(r)
            .filter((c) => tagOf(c) === 'w:tc')
            .map((c) => textOf(c, W_MAP))
        );
      out.push(mdTable(rows));
    } else if (tag === 'w:sdt' || tag === 'w:sdtContent' || tag === 'w:body') {
      out.push(...docxBody(kids(n)));
    }
  }
  return out;
}

function readDocx(data: Buffer): DocumentExtraction {
  const parts = safeUnzip(data, (n) => n === 'word/document.xml' || n === 'word/footnotes.xml');
  const doc = parts['word/document.xml'];
  if (!doc) throw new DocumentReadError('word/document.xml is missing');
  const body = find(parseXml(text(doc)), 'w:body');
  const lines = body ? docxBody(kids(body)) : [];
  const notes = parts['word/footnotes.xml']
    ? kids(find(parseXml(text(parts['word/footnotes.xml'])), 'w:footnotes') ?? {})
        .filter((f) => tagOf(f) === 'w:footnote' && Number(attr(f, 'w:id')) > 0)
        .map((f) => textOf(f, W_MAP).trim())
        .filter(Boolean)
    : [];
  if (notes.length) lines.push('', '## Notas al pie', ...notes.map((n, i) => `${i + 1}. ${n}`));
  return { text: lines.join('\n\n'), kind: 'text', truncated: false };
}

// ─── XLSX ───────────────────────────────────────────────────────────────────

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  return [...letters].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0) - 1;
}

/** Style indexes (cellXfs) whose number format is a date. */
function xlsxDateStyles(styles: Uint8Array | undefined): Set<number> {
  const out = new Set<number>();
  if (!styles) return out;
  const nodes = parseXml(text(styles));
  const custom = new Map<number, string>();
  for (const n of walk(nodes)) {
    if (tagOf(n) === 'numFmt') custom.set(Number(attr(n, 'numFmtId')), attr(n, 'formatCode') ?? '');
  }
  const isDate = (id: number) => {
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47)) return true;
    const code = (custom.get(id) ?? '').replace(/"[^"]*"|\[[^\]]*\]/g, '');
    return /[dy]/i.test(code) || /m{3,}/i.test(code);
  };
  const xfs = find(nodes, 'cellXfs');
  kids(xfs ?? {})
    .filter((x) => tagOf(x) === 'xf')
    .forEach((x, i) => {
      if (isDate(Number(attr(x, 'numFmtId') ?? 0))) out.add(i);
    });
  return out;
}

/** Excel serial date (1900 system) → ISO date (time kept when present). */
function excelDate(serial: number): string {
  if (!Number.isFinite(serial)) return String(serial);
  const ms = Math.round((serial - 25569) * 86_400_000);
  const iso = new Date(ms).toISOString();
  return serial % 1 === 0 ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ');
}

function readXlsx(data: Buffer): DocumentExtraction {
  const parts = safeUnzip(
    data,
    (n) =>
      n === 'xl/workbook.xml' ||
      n === 'xl/_rels/workbook.xml.rels' ||
      n === 'xl/sharedStrings.xml' ||
      n === 'xl/styles.xml' ||
      /^xl\/worksheets\/sheet\d+\.xml$/.test(n)
  );
  const dateStyles = xlsxDateStyles(parts['xl/styles.xml']);
  const wb = parseXml(text(parts['xl/workbook.xml']));
  const rels = parseXml(text(parts['xl/_rels/workbook.xml.rels']));
  const relTarget = new Map<string, string>();
  for (const n of walk(rels))
    if (tagOf(n) === 'Relationship') relTarget.set(attr(n, 'Id') ?? '', attr(n, 'Target') ?? '');
  const shared: string[] = [];
  if (parts['xl/sharedStrings.xml']) {
    for (const n of walk(parseXml(text(parts['xl/sharedStrings.xml'])))) {
      if (tagOf(n) === 'si') shared.push(textOf(n, { rPh: '' }));
    }
  }
  const sections: string[] = [];
  const sheets = [...walk(wb)].filter((n) => tagOf(n) === 'sheet');
  for (const sheet of sheets) {
    const name = attr(sheet, 'name') ?? 'Hoja';
    const target = relTarget.get(attr(sheet, 'r:id') ?? '') ?? '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    const xml = parts[path];
    if (!xml) continue;
    const rows: string[][] = [];
    let total = 0;
    for (const row of walk(parseXml(text(xml)))) {
      if (tagOf(row) !== 'row') continue;
      total++;
      if (rows.length >= MAX_ROWS_PER_SHEET) continue;
      const cells: string[] = [];
      for (const c of kids(row).filter((k) => tagOf(k) === 'c')) {
        const t = attr(c, 't');
        const v = kids(c).find((k) => tagOf(k) === 'v');
        const f = kids(c).find((k) => tagOf(k) === 'f');
        let value = v ? textOf(v) : '';
        if (t === 's') value = shared[Number(value)] ?? '';
        else if (t === 'inlineStr') value = textOf(c);
        else if (t === 'b') value = value === '1' ? 'TRUE' : 'FALSE';
        else if (value && dateStyles.has(Number(attr(c, 's') ?? -1)))
          value = excelDate(Number(value));
        if (!value && f) value = `=${textOf(f)}`;
        cells[colIndex(attr(c, 'r') ?? 'A')] = value;
      }
      rows.push(Array.from(cells, (x) => x ?? ''));
    }
    const more = total > rows.length ? `\n\n(${total - rows.length} filas más no incluidas)` : '';
    sections.push(`## Hoja: ${name}\n\n${rows.length ? mdTable(rows) : '(vacía)'}${more}`);
  }
  return {
    text: sections.join('\n\n'),
    kind: 'spreadsheet',
    parts: sections.length,
    truncated: false,
  };
}

// ─── PPTX ───────────────────────────────────────────────────────────────────

/** Placeholder types that carry no content (slide number, date, footer, thumbnail). */
const SKIP_PLACEHOLDERS = new Set(['sldNum', 'dt', 'ftr', 'hdr', 'sldImg']);

function paragraphs(nodes: XNode[]): string[] {
  const out: string[] = [];
  const visit = (list: XNode[]) => {
    for (const n of list) {
      const tag = tagOf(n);
      if (tag === 'p:sp') {
        const ph = [...walk(kids(n))].find((k) => tagOf(k) === 'p:ph');
        if (ph && SKIP_PLACEHOLDERS.has(attr(ph, 'type') ?? '')) continue;
      }
      if (tag === 'a:p') {
        const t = textOf(n, { 'a:br': '\n' }).trim();
        if (t && t !== '<number>') out.push(t);
        continue;
      }
      visit(kids(n));
    }
  };
  visit(nodes);
  return out;
}

function readPptx(data: Buffer): DocumentExtraction {
  const parts = safeUnzip(data, (n) =>
    /^ppt\/(slides|notesSlides)\/(_rels\/)?(slide|notesSlide)\d+\.xml(\.rels)?$/.test(n)
  );
  const slides = Object.keys(parts)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]))
    .slice(0, MAX_SLIDES);
  const sections = slides.map((path, i) => {
    const lines = paragraphs(parseXml(text(parts[path])));
    const relPath = path.replace('slides/', 'slides/_rels/') + '.rels';
    let notes: string[] = [];
    if (parts[relPath]) {
      for (const n of walk(parseXml(text(parts[relPath])))) {
        const target = attr(n, 'Target') ?? '';
        if (tagOf(n) === 'Relationship' && /notesSlide\d+\.xml$/.test(target)) {
          const notesXml = parts[`ppt/notesSlides/${target.split('/').pop()}`];
          if (notesXml)
            notes = paragraphs(parseXml(text(notesXml))).filter((l) => !/^\d+$/.test(l));
        }
      }
    }
    const [title, ...rest] = lines;
    return [
      `## Diapositiva ${i + 1}${title ? `: ${title}` : ''}`,
      ...rest.map((l) => `- ${l}`),
      ...(notes.length ? ['', `Notas del orador: ${notes.join(' ')}`] : []),
    ].join('\n');
  });
  return {
    text: sections.join('\n\n'),
    kind: 'presentation',
    parts: sections.length,
    truncated: false,
  };
}

// ─── OpenDocument (odt / ods / odp) ─────────────────────────────────────────

const ODF_MAP = { 'text:tab': '\t', 'text:line-break': '\n', 'text:s': ' ', 'text:note': '' };

function odfBlocks(
  nodes: XNode[],
  out: string[],
  kind: 'text' | 'spreadsheet' | 'presentation'
): void {
  for (const n of nodes) {
    const tag = tagOf(n);
    if (tag === 'text:h') {
      const level = Number(attr(n, 'text:outline-level') ?? 1);
      const t = textOf(n, ODF_MAP).trim();
      if (t) out.push(`${'#'.repeat(Math.min(6, level + 1))} ${t}`);
    } else if (tag === 'text:p') {
      const t = textOf(n, ODF_MAP).trim();
      if (t) out.push(t);
    } else if (tag === 'text:list') {
      for (const item of walk(kids(n))) {
        if (tagOf(item) === 'text:p') {
          const t = textOf(item, ODF_MAP).trim();
          if (t) out.push(`- ${t}`);
        }
      }
    } else if (tag === 'table:table') {
      const rows: string[][] = [];
      for (const r of walk(kids(n))) {
        if (tagOf(r) !== 'table:table-row' || rows.length >= MAX_ROWS_PER_SHEET) continue;
        const repeat = Math.min(Number(attr(r, 'table:number-rows-repeated') ?? 1), 1);
        const cells: string[] = [];
        for (const c of kids(r)) {
          if (tagOf(c) !== 'table:table-cell' && tagOf(c) !== 'table:covered-table-cell') continue;
          const reps = Math.min(Number(attr(c, 'table:number-columns-repeated') ?? 1), 50);
          const value = kids(c)
            .filter((k) => tagOf(k) === 'text:p')
            .map((k) => textOf(k, ODF_MAP))
            .join(' ');
          for (let i = 0; i < reps; i++) cells.push(value);
        }
        while (cells.length && !cells[cells.length - 1]) cells.pop();
        for (let i = 0; i < repeat; i++) rows.push(cells);
      }
      while (rows.length && rows[rows.length - 1]!.length === 0) rows.pop();
      const title = kind === 'spreadsheet' ? `## Hoja: ${attr(n, 'table:name') ?? 'Hoja'}\n\n` : '';
      out.push(`${title}${rows.length ? mdTable(rows) : '(vacía)'}`);
    } else if (tag === 'draw:page') {
      const lines: string[] = [];
      odfBlocks(
        kids(n).filter((k) => tagOf(k) !== 'presentation:notes'),
        lines,
        'text'
      );
      const notesNode = kids(n).find((k) => tagOf(k) === 'presentation:notes');
      const notes: string[] = [];
      if (notesNode) odfBlocks([notesNode], notes, 'text');
      out.push(
        [
          `## Diapositiva ${out.filter((l) => l.startsWith('## Diapositiva')).length + 1}: ${attr(n, 'draw:name') ?? ''}`.trim(),
          ...lines.map((l) => `- ${l}`),
          ...(notes.length ? ['', `Notas del orador: ${notes.join(' ')}`] : []),
        ].join('\n')
      );
    } else {
      odfBlocks(kids(n), out, kind);
    }
  }
}

function readOdf(data: Buffer, ext: 'odt' | 'ods' | 'odp'): DocumentExtraction {
  const parts = safeUnzip(data, (n) => n === 'content.xml');
  if (!parts['content.xml']) throw new DocumentReadError('content.xml is missing');
  const kind = ext === 'ods' ? 'spreadsheet' : ext === 'odp' ? 'presentation' : 'text';
  const body = find(parseXml(text(parts['content.xml'])), 'office:body');
  const out: string[] = [];
  odfBlocks(body ? kids(body) : [], out, kind);
  return { text: out.join('\n\n'), kind, truncated: false };
}

// ─── HTML / EPUB ────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** HTML → readable Markdown-ish text (headings, lists, paragraphs, table rows). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<h([1-6])[^>]*>/gi, (_m, l: string) => `\n\n${'#'.repeat(Number(l))} `)
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|h[1-6]|ul|ol|table|blockquote|header|footer)>/gi, '\n\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const cp =
          e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function readEpub(data: Buffer): DocumentExtraction {
  const parts = safeUnzip(data, (n) => /\.(opf|x?html?|xml)$/i.test(n));
  const container = text(parts['META-INF/container.xml']);
  const opfPath = /full-path="([^"]+)"/.exec(container)?.[1];
  const opf = opfPath ? text(parts[opfPath]) : '';
  if (!opf) throw new DocumentReadError('the EPUB package document is missing');
  const base = opfPath!.includes('/') ? opfPath!.slice(0, opfPath!.lastIndexOf('/') + 1) : '';
  const manifest = new Map<string, string>();
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[0])?.[1];
    const href = /\bhref="([^"]+)"/.exec(m[0])?.[1];
    if (id && href) manifest.set(id, href);
  }
  const chapters = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)]
    .map((m) => manifest.get(m[1]!))
    .filter((h): h is string => Boolean(h))
    .map((href) => htmlToText(text(parts[`${base}${decodeURIComponent(href)}`])))
    .filter(Boolean);
  return {
    text: chapters.join('\n\n---\n\n'),
    kind: 'text',
    parts: chapters.length,
    truncated: false,
  };
}

// ─── entry point ────────────────────────────────────────────────────────────

function cap(result: DocumentExtraction): DocumentExtraction {
  // eslint-disable-next-line no-control-regex -- strip NUL bytes from extracted text
  const clean = result.text.replace(/\u0000/g, '');
  if (clean.length <= MAX_DOCUMENT_CHARS) return { ...result, text: clean };
  const remaining = clean.length - MAX_DOCUMENT_CHARS;
  return {
    ...result,
    text: clean.slice(0, MAX_DOCUMENT_CHARS) + TRUNCATION.replace('{remaining}', String(remaining)),
    truncated: true,
  };
}

const LEGACY_TARGET: Record<string, 'docx' | 'xlsx' | 'pptx'> = {
  doc: 'docx',
  rtf: 'docx',
  xls: 'xlsx',
  ppt: 'pptx',
};

/** Extracts readable text from an uploaded document. Throws DocumentReadError. */
export async function extractDocumentText(
  data: Buffer,
  ext: string,
  signal?: AbortSignal
): Promise<DocumentExtraction> {
  switch (ext) {
    case 'docx':
      return cap(readDocx(data));
    case 'xlsx':
      return cap(readXlsx(data));
    case 'pptx':
      return cap(readPptx(data));
    case 'odt':
    case 'ods':
    case 'odp':
      return cap(readOdf(data, ext));
    case 'epub':
      return cap(readEpub(data));
    case 'doc':
    case 'rtf':
    case 'xls':
    case 'ppt': {
      if (!converterAvailable()) {
        throw new DocumentReadError(
          `.${ext} files need the conversion service (CONVERTER_URL), which is not configured`
        );
      }
      const target = LEGACY_TARGET[ext]!;
      const converted = await convertDocument(data, ext, target, signal);
      return extractDocumentText(converted, target, signal);
    }
    case 'html':
    case 'htm':
      return cap({ text: htmlToText(data.toString('utf8')), kind: 'text', truncated: false });
    case 'csv':
    case 'tsv':
    case 'json':
    case 'xml':
    case 'yaml':
    case 'yml':
      return cap({
        text: data.toString('utf8').replace(/^\uFEFF/, ''),
        kind: ext === 'csv' || ext === 'tsv' ? 'spreadsheet' : 'data',
        truncated: false,
      });
    default:
      // txt, md, markdown, tex, bib: plain text (LaTeX keeps its structure and equations).
      return cap({
        text: data.toString('utf8').replace(/^\uFEFF/, ''),
        kind: 'text',
        truncated: false,
      });
  }
}
