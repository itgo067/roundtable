import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { extractText, getDocumentProxy } from 'unpdf';
import { buildDocumentHtml, footerHtml } from './html';
import type { Inline } from './markdown';
import {
  documentText,
  dropFigures,
  tocEntries,
  type PBlock,
  type PreparedDocument,
} from './prepare';
import { gotenbergHtmlToPdf, gotenbergMerge } from './services';
import { fontsDir, MONO, themeFontPath, type Theme } from './themes';

/**
 * PDF rendering.
 *
 * Primary path (GOTENBERG_URL set): the prepared document becomes print HTML
 * (html.ts) and Gotenberg's Chromium prints it — real typography with the
 * theme's embedded OFL fonts, page numbers in the footer, a cover page without
 * a number (rendered separately and merged first) and a table of contents
 * whose page numbers come from a first pass (invisible heading markers located
 * per page with pdf.js).
 *
 * Fallback (no Gotenberg, or Gotenberg failed): pdfkit draws the same
 * prepared document: cover, contents with page numbers, figures (PNG/JPEG and
 * our own SVG charts), callouts, tables, references with hanging indent,
 * endnotes and page numbers, using the theme fonts. When the text needs
 * characters the theme font lacks (Cyrillic, Greek, CJK...) the document
 * switches to the bundled Noto Sans (+ CJK fallback). Not supported in the
 * fallback: WebP/GIF/remote SVG images (reported as failed), Korean, RTL and
 * Indic scripts (become `?`). See docs/deliverables.md.
 */

export interface PdfRenderResult {
  data: Buffer;
  pages: number;
  renderer: 'gotenberg' | 'pdfkit';
  doc: PreparedDocument;
}

export async function countPdfPages(data: Buffer): Promise<number> {
  const pdf = await getDocumentProxy(new Uint8Array(data));
  return (pdf as unknown as { numPages?: number }).numPages ?? 0;
}

// ─── Gotenberg path ────────────────────────────────────────────────────────

async function pageTexts(data: Buffer): Promise<string[]> {
  const pdf = await getDocumentProxy(new Uint8Array(data));
  const { text } = await extractText(pdf, { mergePages: false });
  return (Array.isArray(text) ? text : [text]).map((t) => t.replace(/\s+/g, ''));
}

export async function renderPdfGotenberg(
  doc: PreparedDocument,
  signal?: AbortSignal
): Promise<PdfRenderResult> {
  const metadata: Record<string, string> = { Creator: 'Roundtable', Producer: 'Roundtable' };
  if (doc.meta.title) metadata.Title = doc.meta.title;
  if (doc.meta.author) metadata.Author = doc.meta.author;
  const footer = footerHtml(doc);
  const wantsToc = doc.toc && tocEntries(doc).length > 0;

  let tocPages: Map<string, number> | undefined;
  if (wantsToc) {
    // Pass 1: locate each heading's page through its invisible marker.
    const first = buildDocumentHtml(doc, { assets: 'files', part: 'body', markers: true });
    const draft = await gotenbergHtmlToPdf({
      html: first.html,
      files: first.files,
      footerHtml: footer,
      signal,
    });
    const pages = await pageTexts(draft);
    tocPages = new Map();
    for (const entry of tocEntries(doc)) {
      const idx = pages.findIndex((p) => p.includes(`RTMK${entry.id}KM`));
      if (idx >= 0) tocPages.set(entry.id, idx + 1);
    }
  }
  const body = buildDocumentHtml(doc, { assets: 'files', part: 'body', tocPages });
  const bodyPdf = await gotenbergHtmlToPdf({
    html: body.html,
    files: body.files,
    footerHtml: footer,
    metadata,
    outline: true,
    signal,
  });
  let data = bodyPdf;
  if (doc.meta.title) {
    const cover = buildDocumentHtml(doc, { assets: 'files', part: 'cover' });
    const coverPdf = await gotenbergHtmlToPdf({
      html: cover.html,
      files: cover.files,
      metadata,
      signal,
    });
    data = await gotenbergMerge([coverPdf, bodyPdf], signal);
  }
  return { data, pages: await countPdfPages(data), renderer: 'gotenberg', doc };
}

// ─── pdfkit fallback ─────────────────────────────────────────────────────────

// Windows-1252 code points above 0x7F that are not in Latin-1 (0xA0-0xFF).
const CP1252_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'.split('').map((c) => c.codePointAt(0)!));
const REPLACEMENTS: Record<string, string> = {
  '‐': '-',
  '‑': '-',
  '‒': '-',
  '―': '—',
  '−': '-',
  '→': '->',
  '←': '<-',
  '↔': '<->',
  '⇒': '=>',
  '≤': '<=',
  '≥': '>=',
  '≠': '!=',
  '≈': '~',
  '✓': 'v',
  '✔': 'v',
  '✗': 'x',
  '✘': 'x',
  '●': '•',
  '▪': '•',
  '◦': '•',
  '\u00A0': ' ',
  '\u202F': ' ',
  '\u2009': ' ',
  '\u200B': '',
  '\uFE0F': '',
};

function isWinAnsi(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    (cp >= 0x20 && cp <= 0x7e) ||
    (cp >= 0xa0 && cp <= 0xff) ||
    CP1252_EXTRA.has(cp)
  );
}

/** Maps arbitrary Unicode to Windows-1252 (PDF Info dictionary, legacy fonts). */
export function toWinAnsi(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    const cp = ch.codePointAt(0)!;
    if (isWinAnsi(cp)) out += ch;
    else if (ch in REPLACEMENTS) out += REPLACEMENTS[ch];
    else {
      const stripped = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
      out += stripped && [...stripped].every((c) => isWinAnsi(c.codePointAt(0)!)) ? stripped : '?';
    }
  }
  return out;
}

type Doc = PDFKit.PDFDocument;
type Face = 'main' | 'cjk';
interface Style {
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}
interface FontSet {
  regular: string;
  bold: string;
  italic: string;
  boldItalic: string;
  mono: string;
  monoBold: string;
  cjk?: string;
  covers(face: Face, cp: number): boolean;
}

const fontsByDoc = new WeakMap<Doc, FontSet>();
type Probe = { _font?: { font?: { hasGlyphForCodePoint(cp: number): boolean } } };

function registerFonts(doc: Doc, theme: Theme, text: string): FontSet {
  const f = theme.body.files;
  doc.registerFont('T-Regular', themeFontPath(f.regular));
  doc.registerFont('T-Bold', themeFontPath(f.bold));
  doc.registerFont('T-Italic', themeFontPath(f.italic ?? f.regular));
  doc.registerFont('T-BoldItalic', themeFontPath(f.boldItalic ?? f.bold));
  doc.registerFont('T-Mono', themeFontPath(MONO.files.regular));
  doc.registerFont('T-MonoBold', themeFontPath(MONO.files.bold));
  const probe = (name: string) => (doc.font(name) as unknown as Probe)._font?.font;
  const main = probe('T-Regular');
  const covered = (cp: number) =>
    cp === 0x0a || cp === 0x09 || Boolean(main?.hasGlyphForCodePoint(cp));
  const needsUnicode = [...text.normalize('NFC')].some((ch) => {
    const cp = ch.codePointAt(0)!;
    return (
      !covered(cp) && !(ch in REPLACEMENTS) && !/^(\u200B|\u200C|\u200D|\u2060|\uFE0F)$/.test(ch)
    );
  });
  let set: FontSet;
  if (!needsUnicode) {
    set = {
      regular: 'T-Regular',
      bold: 'T-Bold',
      italic: 'T-Italic',
      boldItalic: 'T-BoldItalic',
      mono: 'T-Mono',
      monoBold: 'T-MonoBold',
      covers: (face, cp) => face === 'main' && covered(cp),
    };
  } else {
    const dir = fontsDir();
    const files = {
      'RT-Sans': 'NotoSans-Regular.subset.ttf',
      'RT-Sans-Bold': 'NotoSans-Bold.subset.ttf',
      'RT-Sans-Italic': 'NotoSans-Italic.subset.ttf',
      'RT-Sans-BoldItalic': 'NotoSans-BoldItalic.subset.ttf',
      'RT-Sans-CJK': 'NotoSansSC-Regular.subset.otf',
    };
    for (const [name, file] of Object.entries(files)) doc.registerFont(name, join(dir, file));
    const noto = probe('RT-Sans');
    const cjk = probe('RT-Sans-CJK');
    if (!noto || !cjk) throw new Error('PDF fonts failed to load');
    set = {
      regular: 'RT-Sans',
      bold: 'RT-Sans-Bold',
      italic: 'RT-Sans-Italic',
      boldItalic: 'RT-Sans-BoldItalic',
      mono: 'RT-Sans',
      monoBold: 'RT-Sans-Bold',
      cjk: 'RT-Sans-CJK',
      covers: (face, cp) => (face === 'main' ? noto : cjk).hasGlyphForCodePoint(cp),
    };
  }
  fontsByDoc.set(doc, set);
  return set;
}

const INVISIBLE_RE = /\u200B|\u200C|\u200D|\u2060|\uFE0F/g;

function segmentsFor(doc: Doc, text: string): Array<{ text: string; face: Face }> {
  const fonts = fontsByDoc.get(doc)!;
  const out: Array<{ text: string; face: Face }> = [];
  const push = (t: string, face: Face) => {
    const last = out[out.length - 1];
    if (last && last.face === face) last.text += t;
    else out.push({ text: t, face });
  };
  for (const ch of text.normalize('NFC').replace(INVISIBLE_RE, '')) {
    const cp = ch.codePointAt(0)!;
    if (fonts.covers('main', cp)) push(ch, 'main');
    else if (fonts.cjk && fonts.covers('cjk', cp)) push(ch, 'cjk');
    else if (ch in REPLACEMENTS) push(REPLACEMENTS[ch]!, 'main');
    else push('?', 'main');
  }
  return out;
}

function setFont(doc: Doc, style: Style, face: Face): void {
  const f = fontsByDoc.get(doc)!;
  if (face === 'cjk' && f.cjk) doc.font(f.cjk);
  else if (style.code) doc.font(style.bold ? f.monoBold : f.mono);
  else if (style.bold && style.italic) doc.font(f.boldItalic);
  else if (style.bold) doc.font(f.bold);
  else if (style.italic) doc.font(f.italic);
  else doc.font(f.regular);
}

const M = { top: 68, bottom: 64, side: 62 };
const SAFE_URL_RE = /^(https?:|mailto:)/i;

interface Ctx {
  doc: Doc;
  theme: Theme;
  prepared: PreparedDocument;
  headingPages: Map<string, number>;
}

function contentWidth(doc: Doc): number {
  return doc.page.width - M.side * 2;
}

function ensureSpace(doc: Doc, height: number): void {
  if (doc.y + height > doc.page.height - M.bottom) doc.addPage();
}

function measure(doc: Doc, text: string, style: Style, width: number, size: number): number {
  const segs = segmentsFor(doc, text);
  setFont(doc, style, segs.some((s) => s.face === 'cjk') ? 'cjk' : 'main');
  doc.fontSize(size);
  return doc.heightOfString(segs.map((s) => s.text).join('') || ' ', { width, lineGap: 2 });
}

/** Writes styled runs as one flowing paragraph. */
function writeRuns(
  ctx: Ctx,
  inlines: Inline[],
  o: {
    x: number;
    width?: number;
    size: number;
    color?: string;
    bold?: boolean;
    italic?: boolean;
    align?: 'left' | 'center' | 'right' | 'justify';
    indent?: number;
  }
): void {
  const { doc, theme } = ctx;
  const width = o.width ?? doc.page.width - M.side - o.x;
  const runs = inlines
    .map((r) => (r.sup ? { ...r, text: `[${r.text}]` } : r.math ? { ...r, code: true } : r))
    .filter((r) => r.text.length > 0);
  if (runs.length === 0) runs.push({ text: ' ' });
  ensureSpace(doc, o.size * 1.5);
  const pieces: Array<{ text: string; face: Face; run: Inline; style: Style }> = [];
  for (const run of runs) {
    const style = { ...run, bold: run.bold || o.bold, italic: run.italic || o.italic };
    for (const seg of segmentsFor(doc, run.text)) if (seg.text) pieces.push({ ...seg, run, style });
  }
  if (pieces.length === 0) pieces.push({ text: ' ', face: 'main', run: runs[0]!, style: {} });
  pieces.forEach((p, idx) => {
    const link = p.run.link && SAFE_URL_RE.test(p.run.link) ? p.run.link : undefined;
    setFont(doc, p.style, p.face);
    doc.fontSize(p.run.code ? o.size - 1 : p.run.sup ? o.size - 2 : o.size);
    doc.fillColor(link ? theme.colors.accent : (o.color ?? theme.colors.text));
    const opts: PDFKit.Mixins.TextOptions = {
      continued: idx < pieces.length - 1,
      link: link ?? null,
      lineGap: Math.max(1, (theme.lineHeight - 1.15) * o.size),
      align: o.align ?? 'left',
    };
    if (idx === 0)
      doc.text(p.text, o.x, doc.y, { ...opts, width, ...(o.indent ? { indent: o.indent } : {}) });
    else doc.text(p.text, opts);
  });
}

/** Minimal SVG painter for our own chart SVG (rect/line/path/polyline/circle/text). */
function drawChartSvg(ctx: Ctx, svg: string, x: number, y: number, width: number): number {
  const { doc } = ctx;
  const vb = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  const W = Number(vb?.[1] ?? 960);
  const H = Number(vb?.[2] ?? 540);
  const s = width / W;
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  const num = (tag: string, name: string) => Number(attr(tag, name) ?? 0);
  doc.save();
  doc.translate(x, y).scale(s);
  const tagRe = /<(rect|line|path|polyline|circle)\b[^>]*\/>|<text\b([^>]*)>([^<]*)<\/text>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(svg))) {
    const tag = m[0];
    const fill = attr(tag, 'fill');
    const stroke = attr(tag, 'stroke');
    const opacity = Number(attr(tag, 'fill-opacity') ?? 1);
    switch (m[1]) {
      case 'rect':
        doc
          .rect(num(tag, 'x'), num(tag, 'y'), num(tag, 'width'), num(tag, 'height'))
          .fillOpacity(opacity)
          .fill(fill ?? '#000');
        break;
      case 'line':
        doc
          .moveTo(num(tag, 'x1'), num(tag, 'y1'))
          .lineTo(num(tag, 'x2'), num(tag, 'y2'))
          .lineWidth(num(tag, 'stroke-width') || 1)
          .stroke(stroke ?? '#000');
        break;
      case 'path':
        doc
          .path(attr(tag, 'd') ?? '')
          .fillOpacity(opacity)
          .fill(fill ?? '#000');
        doc.fillOpacity(1);
        break;
      case 'polyline': {
        const pts = (attr(tag, 'points') ?? '')
          .trim()
          .split(/\s+/)
          .map((p) => p.split(',').map(Number));
        pts.forEach(([px, py], i) => (i === 0 ? doc.moveTo(px!, py!) : doc.lineTo(px!, py!)));
        doc.lineWidth(num(tag, 'stroke-width') || 2).stroke(stroke ?? '#000');
        break;
      }
      case 'circle':
        doc.circle(num(tag, 'cx'), num(tag, 'cy'), num(tag, 'r')).fill(fill ?? '#000');
        break;
      default: {
        const a = m[2] ?? '';
        const text = (m[3] ?? '').replace(/&#(\d+);/g, (_x, d: string) =>
          String.fromCharCode(Number(d))
        );
        const size = Number(/font-size="([\d.]+)"/.exec(a)?.[1] ?? 14);
        const anchor = /text-anchor="(\w+)"/.exec(a)?.[1] ?? 'start';
        const bold = /font-weight="700"/.test(a);
        const rot = /rotate\(-90\)/.test(a);
        const t = /translate\(([\d.]+) ([\d.]+)\)/.exec(a);
        let tx = Number(/\sx="([\d.]+)"/.exec(a)?.[1] ?? t?.[1] ?? 0);
        let ty = Number(/\sy="([\d.]+)"/.exec(a)?.[1] ?? t?.[2] ?? 0);
        setFont(doc, { bold }, 'main');
        doc.fontSize(size).fillColor(/fill="([^"]+)"/.exec(a)?.[1] ?? '#000');
        const label = segmentsFor(doc, text)
          .map((sg) => sg.text)
          .join('');
        const w = doc.widthOfString(label);
        if (rot) {
          doc.save().translate(tx, ty).rotate(-90);
          doc.text(label, -w / 2, -size * 0.8, { lineBreak: false });
          doc.restore();
          break;
        }
        if (anchor === 'middle') tx -= w / 2;
        if (anchor === 'end') tx -= w;
        ty -= size * 0.8;
        doc.text(label, tx, ty, { lineBreak: false });
      }
    }
  }
  doc.restore();
  doc.fillOpacity(1);
  return H * s;
}

function drawTable(ctx: Ctx, block: Extract<PBlock, { type: 'table' }>): void {
  const { doc, theme } = ctx;
  const cols = Math.max(1, block.header.length);
  const colW = contentWidth(doc) / cols;
  const pad = 5;
  const size = Math.max(8, theme.size - 1.5);
  const rows = [block.header, ...block.rows];
  rows.forEach((row, r) => {
    const header = r === 0;
    const texts = row.map((cell) => cell.map((x) => x.text).join(''));
    const h =
      Math.max(...texts.map((t) => measure(doc, t, { bold: header }, colW - pad * 2, size))) +
      pad * 2;
    ensureSpace(doc, h);
    const y = doc.y;
    texts.forEach((t, c) => {
      const x = M.side + c * colW;
      if (header) doc.rect(x, y, colW, h).fill(theme.colors.tableHeadBg);
      else if (r % 2 === 0) doc.rect(x, y, colW, h).fill(theme.colors.tableStripe);
      doc.fillColor(header ? theme.colors.tableHeadText : theme.colors.text).fontSize(size);
      const segs = segmentsFor(doc, t);
      if (segs.length === 0) segs.push({ text: ' ', face: 'main' });
      segs.forEach((seg, i) => {
        setFont(doc, { bold: header }, seg.face);
        const o: PDFKit.Mixins.TextOptions = { continued: i < segs.length - 1, lineGap: 2 };
        if (i === 0) doc.text(seg.text, x + pad, y + pad, { ...o, width: colW - pad * 2 });
        else doc.text(seg.text, o);
      });
    });
    doc
      .moveTo(M.side, y + h)
      .lineTo(M.side + contentWidth(doc), y + h)
      .lineWidth(0.5)
      .stroke(theme.colors.rule);
    doc.x = M.side;
    doc.y = y + h;
  });
  doc.moveDown(0.8);
}

function drawBlock(ctx: Ctx, block: PBlock, pageNo: () => number): void {
  const { doc, theme, prepared } = ctx;
  const size = theme.size;
  const c = theme.colors;
  switch (block.type) {
    case 'heading': {
      const hs =
        theme.id === 'academico'
          ? size
          : [size * 1.7, size * 1.35, size * 1.12, size, size, size][block.level - 1]!;
      doc.moveDown(block.level <= 2 ? 0.8 : 0.4);
      ensureSpace(doc, hs * 4);
      ctx.headingPages.set(block.id, pageNo());
      writeRuns(ctx, block.inlines, {
        x: M.side,
        size: hs,
        bold: true,
        italic: theme.id === 'academico' && block.level === 3,
        color: c.heading,
        align: block.level === 1 ? theme.headingAlign : 'left',
      });
      if (block.level === 1 && theme.id !== 'academico') {
        const y = doc.y + 3;
        doc
          .moveTo(M.side, y)
          .lineTo(M.side + (theme.id === 'clasico' ? contentWidth(doc) : 28), y)
          .lineWidth(theme.id === 'clasico' ? 0.6 : 2.5)
          .stroke(theme.id === 'clasico' ? c.rule : c.accent);
        doc.y = y + 4;
      }
      doc.moveDown(0.35);
      return;
    }
    case 'paragraph':
      writeRuns(ctx, block.inlines, { x: M.side, size, indent: theme.indentParagraphs ? 36 : 0 });
      doc.moveDown(theme.indentParagraphs ? 0.15 : 0.55);
      return;
    case 'refitem':
    case 'references': {
      const items = block.type === 'references' ? block.items.map((r) => r.runs) : [block.inlines];
      for (const runs of items) {
        // Hanging indent: first line at the margin, the rest indented 0.5in.
        writeRuns(ctx, runs, {
          x: M.side + 36,
          size: size - (theme.id === 'academico' ? 0 : 0.5),
          indent: -36,
        });
        doc.moveDown(0.4);
      }
      return;
    }
    case 'quote': {
      const top = doc.y;
      writeRuns(ctx, block.inlines, { x: M.side + 16, size, color: c.muted, italic: true });
      doc
        .moveTo(M.side + 4, top)
        .lineTo(M.side + 4, doc.y)
        .lineWidth(2)
        .stroke(c.rule);
      doc.moveDown(0.6);
      return;
    }
    case 'callout': {
      const label = prepared.labels.callout[block.kind];
      const text = block.inlines.map((r) => r.text).join('');
      const w = contentWidth(doc) - 26;
      const h = measure(doc, text, {}, w, size) + size * 2.6;
      ensureSpace(doc, h + 6);
      const top = doc.y;
      const warn = block.kind === 'warning' || block.kind === 'caution';
      doc.rect(M.side, top, contentWidth(doc), h).fill(warn ? '#fdf6e7' : c.calloutBg);
      doc.rect(M.side, top, 3, h).fill(warn ? '#b45309' : c.accent);
      doc.y = top + 8;
      writeRuns(ctx, [{ text: label.toUpperCase() }], {
        x: M.side + 14,
        size: size - 2,
        bold: true,
        color: warn ? '#8a4b08' : c.accent,
      });
      writeRuns(ctx, block.inlines, { x: M.side + 14, width: w, size });
      doc.y = Math.max(doc.y, top + h) + 8;
      return;
    }
    case 'code': {
      const lines = block.text.split('\n');
      const lh = (size - 2) * 1.45;
      let i = 0;
      while (i < lines.length) {
        ensureSpace(doc, lh * 2);
        const room = Math.max(1, Math.floor((doc.page.height - M.bottom - doc.y - 12) / lh));
        const chunk = lines.slice(i, i + room);
        const top = doc.y;
        doc.rect(M.side, top, contentWidth(doc), chunk.length * lh + 12).fill(c.calloutBg);
        doc.y = top + 6;
        for (const line of chunk) {
          const segs = segmentsFor(doc, line || ' ');
          segs.forEach((seg, k) => {
            setFont(doc, { code: true }, seg.face);
            doc.fontSize(size - 2).fillColor(c.text);
            const o: PDFKit.Mixins.TextOptions = {
              continued: k < segs.length - 1,
              lineBreak: false,
              height: lh,
            };
            if (k === 0)
              doc.text(seg.text, M.side + 10, doc.y, { ...o, width: contentWidth(doc) - 20 });
            else doc.text(seg.text, o);
          });
          doc.y = top + 6 + (chunk.indexOf(line) + 1) * lh;
        }
        doc.y = top + chunk.length * lh + 12;
        i += chunk.length;
      }
      doc.x = M.side;
      doc.moveDown(0.6);
      return;
    }
    case 'math':
      drawBlock(ctx, { type: 'code', text: block.tex }, pageNo);
      return;
    case 'hr':
      ensureSpace(doc, 16);
      doc
        .moveTo(M.side, doc.y + 6)
        .lineTo(doc.page.width - M.side, doc.y + 6)
        .lineWidth(0.6)
        .stroke(c.rule);
      doc.moveDown(1);
      return;
    case 'list': {
      const counters: number[] = [];
      for (const item of block.items) {
        counters.length = item.level + 1;
        counters[item.level] =
          (counters[item.level] ?? (item.level === 0 ? block.start - 1 : 0)) + 1;
        const marker = block.ordered ? `${counters[item.level]}.` : '•';
        const x = M.side + 16 + item.level * 18;
        ensureSpace(doc, size * 1.6);
        const y = doc.y;
        setFont(doc, { bold: block.ordered }, 'main');
        doc
          .fontSize(size)
          .fillColor(c.accent)
          .text(marker, x - 14, y, { width: 14, lineBreak: false });
        doc.y = y;
        writeRuns(ctx, item.inlines, { x: x + 2, size });
        doc.moveDown(0.2);
      }
      doc.moveDown(0.4);
      return;
    }
    case 'table':
      drawTable(ctx, block);
      return;
    case 'figure': {
      const maxW = contentWidth(doc) * 0.9;
      const maxH = 300;
      const ratio = block.asset.height / block.asset.width;
      let w = Math.min(maxW, block.asset.width);
      let h = w * ratio;
      if (h > maxH) {
        h = maxH;
        w = h / ratio;
      }
      ensureSpace(doc, h + size * 4);
      const x = M.side + (contentWidth(doc) - w) / 2;
      const top = doc.y + 4;
      if (block.asset.kind === 'chart')
        drawChartSvg(ctx, block.asset.data.toString('utf8'), x, top, w);
      else doc.image(block.asset.data, x, top, { width: w, height: h });
      doc.y = top + h + 6;
      // One run per line: pdfkit misplaces mixed-style runs in centered text.
      const label = `${prepared.labels.figure} ${block.n}.`;
      const caption = block.caption
        .map((r) => r.text)
        .join('')
        .trim();
      writeRuns(ctx, [{ text: caption ? `${label} ${caption}` : label }], {
        x: M.side,
        size: size - 1.5,
        color: c.muted,
        align: 'center',
      });
      if (block.credit) {
        writeRuns(ctx, [{ text: block.credit.map((r) => r.text).join('') }], {
          x: M.side,
          size: size - 2.5,
          color: c.muted,
          align: 'center',
        });
      }
      doc.moveDown(0.8);
      return;
    }
  }
}

function drawCover(ctx: Ctx): void {
  const { doc, theme, prepared } = ctx;
  const { meta } = prepared;
  const c = theme.colors;
  const W = doc.page.width;
  const H = doc.page.height;
  const cw = W - M.side * 2;
  const metaLines = [meta.author, meta.institution, meta.course, meta.date].filter(
    Boolean
  ) as string[];
  const center = theme.cover === 'centered' || theme.cover === 'apa';
  if (theme.cover === 'band') doc.rect(0, 0, W, H * 0.48).fill(c.coverBg);
  if (theme.cover === 'left') doc.rect(0, 0, W, H).fill(c.coverBg);
  const titleSize = theme.cover === 'apa' ? theme.size + 2 : 30;
  const titleY =
    theme.cover === 'band'
      ? H * 0.48 - 150
      : theme.cover === 'apa'
        ? H * 0.28
        : theme.cover === 'left'
          ? H * 0.52
          : theme.cover === 'minimal'
            ? H * 0.16
            : H * 0.36;
  doc.y = titleY;
  if (theme.cover === 'centered') {
    doc
      .moveTo(W * 0.2, titleY - 18)
      .lineTo(W * 0.8, titleY - 18)
      .lineWidth(0.8)
      .stroke(c.rule);
  }
  writeRuns(ctx, [{ text: meta.title ?? '' }], {
    x: M.side,
    width: cw,
    size: titleSize,
    bold: true,
    color: theme.cover === 'band' ? c.coverText : c.coverText,
    align: center ? 'center' : 'left',
  });
  if (meta.subtitle) {
    doc.moveDown(0.4);
    writeRuns(ctx, [{ text: meta.subtitle }], {
      x: M.side,
      width: cw,
      size: theme.cover === 'apa' ? theme.size : 14,
      italic: theme.cover === 'centered',
      bold: theme.cover === 'apa',
      color: theme.cover === 'band' ? '#e6f0f1' : c.muted,
      align: center ? 'center' : 'left',
    });
  }
  if (theme.cover === 'centered') {
    doc.moveDown(0.8);
    doc
      .moveTo(W * 0.2, doc.y)
      .lineTo(W * 0.8, doc.y)
      .lineWidth(0.8)
      .stroke(c.rule);
  }
  if (metaLines.length) {
    const metaY =
      theme.cover === 'apa'
        ? doc.y + theme.size * 2
        : theme.cover === 'band'
          ? H * 0.48 + 40
          : theme.cover === 'left'
            ? doc.y + 30
            : H - M.bottom - metaLines.length * 16 - 10;
    doc.y = metaY;
    for (const line of metaLines) {
      writeRuns(ctx, [{ text: line }], {
        x: M.side,
        width: cw,
        size: theme.cover === 'apa' ? theme.size : 11,
        color: theme.cover === 'apa' ? c.text : c.muted,
        align: center ? 'center' : 'left',
      });
    }
  }
}

export function renderPdfKit(input: PreparedDocument): Promise<PdfRenderResult> {
  // pdfkit draws PNG / JPEG and our own SVG charts; other image types are dropped and reported.
  const prepared = dropFigures(
    input,
    (a) => a.kind === 'image' && a.mime !== 'image/png' && a.mime !== 'image/jpeg',
    'image type not supported by the fallback PDF renderer (set GOTENBERG_URL for webp/gif/svg)'
  );
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: M.top, bottom: M.bottom, left: M.side, right: M.side },
      bufferPages: true,
      info: {
        Title: prepared.meta.title ? toWinAnsi(prepared.meta.title) : 'Document',
        Creator: 'Roundtable',
        ...(prepared.meta.author ? { Author: toWinAnsi(prepared.meta.author) } : {}),
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('error', reject);
    try {
      const theme = prepared.theme;
      registerFonts(doc, theme, documentText(prepared));
      const ctx: Ctx = { doc, theme, prepared, headingPages: new Map() };
      const hasCover = Boolean(prepared.meta.title);
      const firstNumbered = hasCover ? 1 : 0;
      const pageNo = () =>
        doc.bufferedPageRange().start + doc.bufferedPageRange().count - firstNumbered;
      if (hasCover) {
        drawCover(ctx);
        doc.addPage();
      }
      const entries = prepared.toc ? tocEntries(prepared) : [];
      const perPage = 30;
      const tocStart = doc.bufferedPageRange().count - 1;
      const tocPageCount = entries.length ? Math.ceil(entries.length / perPage) : 0;
      for (let i = 1; i < tocPageCount; i++) doc.addPage();
      if (tocPageCount) doc.addPage();
      doc.x = M.side;
      doc.y = M.top;
      for (const block of prepared.blocks) drawBlock(ctx, block, pageNo);
      if (prepared.footnotes.length) {
        drawBlock(ctx, { type: 'hr' }, pageNo);
        writeRuns(ctx, [{ text: prepared.labels.notes }], {
          x: M.side,
          size: theme.size,
          bold: true,
          color: theme.colors.heading,
        });
        doc.moveDown(0.3);
        for (const f of prepared.footnotes) {
          writeRuns(ctx, [{ text: `${f.n}. ` }, ...f.inlines], {
            x: M.side,
            size: theme.size - 1.5,
          });
          doc.moveDown(0.25);
        }
      }
      // Contents with real page numbers.
      if (tocPageCount) {
        entries.forEach((e, i) => {
          if (i % perPage === 0) {
            doc.switchToPage(tocStart + Math.floor(i / perPage));
            doc.y = M.top;
            if (i === 0) {
              writeRuns(ctx, [{ text: prepared.labels.contents }], {
                x: M.side,
                size: theme.size * 1.4,
                bold: true,
                color: theme.colors.heading,
                align: theme.id === 'academico' ? 'center' : 'left',
              });
              doc.moveDown(0.8);
            }
          }
          const x = M.side + (e.level - 1) * 16;
          const y = doc.y;
          const page = String(ctx.headingPages.get(e.id) ?? '');
          writeRuns(ctx, [{ text: e.text }], {
            x,
            width: contentWidth(doc) - (x - M.side) - 40,
            size: theme.size - (e.level - 1) * 0.5,
            color: e.level === 1 ? theme.colors.text : theme.colors.muted,
          });
          setFont(doc, {}, 'main');
          doc
            .fontSize(theme.size)
            .fillColor(theme.colors.text)
            .text(page, M.side + contentWidth(doc) - 36, y, {
              width: 36,
              align: 'right',
              lineBreak: false,
            });
          doc.y = Math.max(doc.y, y + theme.size * 1.4) + 4;
        });
      }
      // Page numbers (cover unnumbered). Drawing inside the bottom margin needs the margin lifted.
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        if (hasCover && i === 0) continue;
        doc.switchToPage(i);
        const bottom = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        setFont(doc, {}, 'main');
        doc
          .fontSize(8.5)
          .fillColor(theme.colors.muted)
          .text(String(i + 1 - firstNumbered), M.side, doc.page.height - 40, {
            width: contentWidth(doc),
            align: theme.id === 'academico' ? 'right' : 'center',
            lineBreak: false,
          });
        doc.page.margins.bottom = bottom;
      }
      const pages = range.count;
      doc.on('end', () =>
        resolve({ data: Buffer.concat(chunks), pages, renderer: 'pdfkit', doc: prepared })
      );
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
