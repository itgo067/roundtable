import { renderChartSvg } from './charts';
import { formatCitation, formatReferences, type FormattedReference, type Lang } from './citations';
import {
  describeImageFailure,
  fetchImage,
  IMAGE_MAX_PER_DOCUMENT,
  type FetchImageOptions,
  type ImageMime,
  type ImageResult,
} from './images';
import {
  extractFootnotes,
  inlineText,
  parseInline,
  parseMarkdown,
  type Block,
  type Inline,
} from './markdown';
import type { ChartSpec, DeliverableInput, ImageSpec } from './spec';
import { selectTheme, type Theme } from './themes';

/**
 * Markdown + structured fields → a renderer-neutral document model.
 *
 * This is where documents get their quality guarantees, for every output
 * format alike:
 * - the title is never repeated as the first heading (and a leading `# H1`
 *   becomes the title when none was given);
 * - blank placeholders ("Autor: ______", "[Nombre del autor]") are removed
 *   and reported, and cover fields that are placeholders count as absent;
 * - images and charts become numbered figures with captions and an
 *   attribution line; failed images are omitted and reported, so raw
 *   Markdown never reaches the output;
 * - `[@id]` citations become APA in-text citations and a sorted reference
 *   list; `[^n]` footnotes are numbered by first use.
 */

export interface Asset {
  key: string;
  kind: 'image' | 'chart';
  mime: ImageMime;
  data: Buffer;
  width: number;
  height: number;
  /** Source URL (images) — reported back to the model. */
  url?: string;
}

export type PBlock =
  | Exclude<Block, { type: 'heading' }>
  | { type: 'heading'; level: number; inlines: Inline[]; id: string; text: string }
  | { type: 'figure'; n: number; asset: Asset; caption: Inline[]; credit?: Inline[] }
  | { type: 'references'; items: FormattedReference[] }
  | { type: 'refitem'; inlines: Inline[] };

export interface Footnote {
  n: number;
  id: string;
  inlines: Inline[];
}

export interface PreparedDocument {
  lang: Lang;
  theme: Theme;
  meta: {
    title?: string;
    subtitle?: string;
    author?: string;
    institution?: string;
    course?: string;
    date: string;
  };
  toc: boolean;
  blocks: PBlock[];
  footnotes: Footnote[];
  labels: Labels;
  report: PrepareReport;
}

export interface PrepareReport {
  duplicateTitleRemoved: boolean;
  titleFromContent: boolean;
  placeholdersRemoved: string[];
  imagesEmbedded: Array<{ url?: string; id?: string; figure: number; kind: 'image' | 'chart' }>;
  imagesFailed: Array<{ url: string; reason: string }>;
  unresolvedCitations: string[];
  missingFootnotes: string[];
  warnings: string[];
}

export interface Labels {
  figure: string;
  source: string;
  contents: string;
  references: string;
  notes: string;
  callout: Record<'note' | 'tip' | 'important' | 'warning' | 'caution', string>;
  page: string;
}

export const LABELS: Record<Lang, Labels> = {
  es: {
    figure: 'Figura',
    source: 'Fuente',
    contents: 'Contenido',
    references: 'Referencias',
    notes: 'Notas',
    callout: {
      note: 'Nota',
      tip: 'Consejo',
      important: 'Importante',
      warning: 'Advertencia',
      caution: 'Precaución',
    },
    page: 'Página',
  },
  en: {
    figure: 'Figure',
    source: 'Source',
    contents: 'Contents',
    references: 'References',
    notes: 'Notes',
    callout: {
      note: 'Note',
      tip: 'Tip',
      important: 'Important',
      warning: 'Warning',
      caution: 'Caution',
    },
    page: 'Page',
  },
};

const REF_HEADING_RE =
  /^(referencias( bibliogr[aá]ficas)?|bibliograf[ií]a|obras citadas|fuentes|references|bibliography|works cited|sources)$/i;

const PLACEHOLDER_WORDS =
  'inserte?|insertar|insert|escribe|completar|completa|tu|su|your|nombre|name|apellido|fecha|date|autor|autora|author|instituci[oó]n|institution|universidad|university|empresa|company|direcci[oó]n|address|tel[eé]fono|phone|correo|email|e-mail|cargo|firma|signature|ciudad|city|curso|course|asignatura|profesora?|teacher|docente|placeholder';
const BRACKET_PLACEHOLDER_RE = new RegExp(
  `\\[(?:${PLACEHOLDER_WORDS})\\b[^\\]\\n]{0,48}\\](?!\\()`,
  'gi'
);
const LABEL_BLANK_RE =
  /(^|[\s|·•(])((?:\*\*|__)?[\p{L}][\p{L}\p{N} .()/-]{0,40}?(?:\*\*|__)?\s*:\s*(?:\*\*|__)?_{3,}(?:\*\*|__)?)/gu;
const BARE_BLANK_RE = /(^|\s)_{4,}(?=\s|$|[.,;])/g;
const FENCE_LINE_RE = /^\s*(```|~~~)/;
const HR_LINE_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;

/** True when a cover field is empty or only a blank placeholder. */
export function isPlaceholderValue(value: string | undefined): boolean {
  if (!value || !value.trim()) return true;
  const v = value.trim();
  if (/^[_\s.\-–—]+$/.test(v)) return true;
  if (/^\[[^\]]*\]$/.test(v) || /^<[^>]*>$/.test(v)) return true;
  return /^(n\/a|tbd|pendiente|por definir|xxx+)$/i.test(v);
}

/** Removes blank placeholders outside code; returns the cleaned text and what was removed. */
export function stripPlaceholders(source: string): { text: string; removed: string[] } {
  const removed: string[] = [];
  let inFence = false;
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (FENCE_LINE_RE.test(line)) inFence = !inFence;
    if (inFence || HR_LINE_RE.test(line) || /^\s*\|?\s*:?-{2,}/.test(line)) {
      out.push(line);
      continue;
    }
    let next = line
      .replace(LABEL_BLANK_RE, (_m, pre: string, hit: string) => {
        removed.push(hit.trim());
        return pre;
      })
      .replace(BRACKET_PLACEHOLDER_RE, (hit) => {
        removed.push(hit.trim());
        return '';
      })
      .replace(BARE_BLANK_RE, (m, pre: string) => {
        removed.push(m.trim());
        return pre;
      });
    if (next !== line) {
      next = next
        // Labels left dangling by a removed placeholder ("Fecha: " at the end or before a separator).
        .replace(
          /(^|[\s|·•(])(?:\*\*|__)?[\p{L}][\p{L} ]{0,40}:(?:\*\*|__)?\s*(?=$|[|·•)])/gu,
          '$1'
        )
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([,.;])/g, '$1')
        .replace(/^(\s*(?:[-*+]|\d+[.)])\s*)[,;·|]\s*/, '$1')
        .trimEnd();
      // Drop lines left with only list markers / separators / emphasis marks.
      if (/^\s*(?:[-*+>]|\d+[.)]|[|·•,;:*_])*\s*$/.test(next)) continue;
    }
    out.push(next);
  }
  return { text: out.join('\n'), removed };
}

function norm(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}

/** Same title, allowing case/accents/punctuation differences or a prefix match. */
export function sameTitle(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return long.startsWith(short) && short.length / long.length >= 0.6;
}

export function formatToday(lang: Lang, now = new Date(), timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat(lang === 'es' ? 'es' : 'en-US', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      ...(timeZone ? { timeZone } : {}),
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

interface ImageRef {
  src: string;
  alt: string;
}

/** Splits paragraphs that contain images into paragraph / image / paragraph. */
function liftImages(blocks: Block[]): Array<Block | { type: 'image'; ref: ImageRef }> {
  const out: Array<Block | { type: 'image'; ref: ImageRef }> = [];
  const flushInto = (target: Inline[]) => {
    const text = inlineText(target).trim();
    if (text) out.push({ type: 'paragraph', inlines: [...target] });
    target.length = 0;
  };
  for (const block of blocks) {
    if (block.type !== 'paragraph' || !block.inlines.some((r) => r.image)) {
      // Images inside lists / tables / quotes cannot be figures: keep alt text only.
      if ('inlines' in block && block.inlines.some((r) => r.image)) {
        out.push({
          ...block,
          inlines: block.inlines.map((r) => (r.image ? { text: r.text.trim() } : r)),
        } as Block);
      } else out.push(block);
      continue;
    }
    const pending: Inline[] = [];
    for (const run of block.inlines) {
      if (run.image) {
        flushInto(pending);
        out.push({ type: 'image', ref: { src: run.image.src, alt: run.text.trim() } });
      } else pending.push(run);
    }
    flushInto(pending);
  }
  return out;
}

function creditRuns(
  spec: ImageSpec | undefined,
  url: string | undefined,
  labels: Labels
): Inline[] | undefined {
  const parts = [spec?.credit?.trim(), spec?.license?.trim()].filter(Boolean) as string[];
  const link = spec?.sourceUrl ?? url;
  if (parts.length === 0 && !link) return undefined;
  const runs: Inline[] = [{ text: `${labels.source}: ` }];
  if (parts.length) {
    runs.push({ text: parts.join(', ') });
    if (spec?.sourceUrl && /^https:\/\//i.test(spec.sourceUrl)) {
      runs.push({ text: '. ' }, { text: spec.sourceUrl, link: spec.sourceUrl });
    }
  } else if (link) {
    let host = link;
    try {
      host = new URL(link).hostname;
    } catch {
      /* keep raw */
    }
    runs.push({ text: host, link: /^https:\/\//i.test(link) ? link : undefined });
  }
  return runs;
}

export interface PrepareOptions {
  now?: Date;
  timeZone?: string;
  signal?: AbortSignal;
  /** Test seam / custom fetcher. */
  fetchImage?: (url: string, opts: FetchImageOptions) => Promise<ImageResult>;
  family?: 'document' | 'presentation';
  /** `keep`: leave citations as `cite` runs (LaTeX uses \\parencite). Default `text`. */
  citations?: 'text' | 'keep';
}

export async function prepareDocument(
  input: DeliverableInput,
  opts: PrepareOptions = {}
): Promise<PreparedDocument> {
  const lang: Lang = input.language ?? 'es';
  const labels = LABELS[lang];
  const report: PrepareReport = {
    duplicateTitleRemoved: false,
    titleFromContent: false,
    placeholdersRemoved: [],
    imagesEmbedded: [],
    imagesFailed: [],
    unresolvedCitations: [],
    missingFootnotes: [],
    warnings: [],
  };

  const stripped = stripPlaceholders(input.content ?? '');
  report.placeholdersRemoved = stripped.removed;
  const { body, footnotes: footnoteDefs } = extractFootnotes(stripped.text);
  const raw = parseMarkdown(body);

  const clean = (v?: string) => (isPlaceholderValue(v) ? undefined : v!.trim());
  let title = clean(input.title);
  // Title handling: never print it twice.
  const first = raw[0];
  if (first?.type === 'heading') {
    const text = inlineText(first.inlines).trim();
    if (title && sameTitle(title, text)) {
      raw.shift();
      report.duplicateTitleRemoved = true;
    } else if (!title && first.level === 1) {
      title = text;
      raw.shift();
      report.titleFromContent = true;
    }
  }
  let subtitle = clean(input.subtitle);
  const second = raw[0];
  if (second?.type === 'heading' && subtitle && sameTitle(subtitle, inlineText(second.inlines)))
    raw.shift();
  else if (!subtitle && report.titleFromContent && second?.type === 'paragraph') {
    // A lone italic line right under the H1 is a subtitle.
    if (second.inlines.length > 0 && second.inlines.every((r) => r.italic || !r.text.trim())) {
      subtitle = inlineText(second.inlines).trim();
      raw.shift();
    }
  }

  // Shift heading levels so the shallowest body heading is level 1.
  const minLevel = Math.min(
    7,
    ...raw.filter((b) => b.type === 'heading').map((b) => (b as { level: number }).level)
  );
  const shift = minLevel <= 6 ? minLevel - 1 : 0;

  // References.
  const refs = formatReferences(input.references ?? [], lang);
  const refMap = new Map(refs.map((r) => [r.id, r] as const));
  const hasCitations = /\[@[\w]/.test(body);

  const theme = selectTheme({
    theme: input.theme,
    documentType: input.documentType,
    hasCitations: refs.length > 0 || hasCitations,
    family: opts.family ?? 'document',
  });

  // Footnote numbering by first reference.
  const footnoteOrder = new Map<string, number>();
  const resolveInlines = (inlines: Inline[]): Inline[] =>
    inlines.flatMap((run): Inline[] => {
      if (run.cite && opts.citations === 'keep') {
        const known = run.cite.filter((c) => refMap.has(c.id));
        for (const c of run.cite)
          if (!refMap.has(c.id) && !report.unresolvedCitations.includes(c.id))
            report.unresolvedCitations.push(c.id);
        return known.length ? [{ ...run, cite: known }] : [];
      }
      if (run.cite) {
        const { text, missing } = formatCitation(run.cite, refMap);
        for (const m of missing)
          if (!report.unresolvedCitations.includes(m)) report.unresolvedCitations.push(m);
        return text
          ? [{ text, ...(run.bold ? { bold: true } : {}), ...(run.italic ? { italic: true } : {}) }]
          : [];
      }
      if (run.footnote) {
        const id = run.footnote;
        if (!footnoteDefs.has(id)) {
          if (!report.missingFootnotes.includes(id)) report.missingFootnotes.push(id);
          return [];
        }
        if (!footnoteOrder.has(id)) footnoteOrder.set(id, footnoteOrder.size + 1);
        return [{ text: String(footnoteOrder.get(id)), sup: true, footnote: id }];
      }
      return [run];
    });

  // Images / charts.
  const imageSpecs = new Map((input.images ?? []).map((s) => [s.id, s] as const));
  const imageByUrl = new Map((input.images ?? []).map((s) => [s.url, s] as const));
  const chartSpecs = new Map((input.charts ?? []).map((c) => [c.id, c] as const));
  const usedImages = new Set<string>();
  const usedCharts = new Set<string>();

  const lifted = liftImages(raw);
  // Append images / charts the content never referenced.
  const referenced = new Set(
    lifted
      .filter((b): b is { type: 'image'; ref: ImageRef } => b.type === 'image')
      .map((b) => b.ref.src)
  );
  const appended: Array<{ type: 'image'; ref: ImageRef }> = [];
  for (const spec of input.images ?? []) {
    if (!referenced.has(`image:${spec.id}`) && !referenced.has(spec.url)) {
      appended.push({ type: 'image', ref: { src: `image:${spec.id}`, alt: spec.caption ?? '' } });
      report.warnings.push(
        `image "${spec.id}" was not referenced in the content; it was added at the end`
      );
    }
  }
  for (const chart of input.charts ?? []) {
    if (!referenced.has(`chart:${chart.id}`)) {
      appended.push({ type: 'image', ref: { src: `chart:${chart.id}`, alt: chart.title ?? '' } });
      report.warnings.push(
        `chart "${chart.id}" was not referenced in the content; it was added at the end`
      );
    }
  }
  // Insert appended figures before a references section when present.
  const refIdx = lifted.findIndex(
    (b) => b.type === 'heading' && REF_HEADING_RE.test(inlineText(b.inlines).trim())
  );
  if (refIdx >= 0) lifted.splice(refIdx, 0, ...appended);
  else lifted.push(...appended);

  // Fetch every remote image once (bounded concurrency, global cap).
  const fetcher = opts.fetchImage ?? fetchImage;
  const urls: string[] = [];
  const figureSrcs = lifted
    .filter((b): b is { type: 'image'; ref: ImageRef } => b.type === 'image')
    .map((b) => b.ref.src);
  for (const src of figureSrcs) {
    const url = src.startsWith('image:')
      ? imageSpecs.get(src.slice(6))?.url
      : src.startsWith('chart:')
        ? undefined
        : src;
    if (url && !urls.includes(url)) urls.push(url);
  }
  const results = new Map<string, ImageResult>();
  const allowed = urls.slice(0, IMAGE_MAX_PER_DOCUMENT);
  for (const url of urls.slice(IMAGE_MAX_PER_DOCUMENT))
    results.set(url, { ok: false, url, reason: 'limit' });
  for (let i = 0; i < allowed.length; i += 4) {
    const batch = allowed.slice(i, i + 4);
    const done = await Promise.all(batch.map((u) => fetcher(u, { signal: opts.signal })));
    done.forEach((r, j) => results.set(batch[j]!, r));
  }

  let figure = 0;
  const blocks: PBlock[] = [];
  let headingId = 0;
  let inRefSection = 0; // heading level of a manual references section, 0 = none
  let refSectionReplaced = false;

  for (const block of lifted) {
    if (block.type === 'image') {
      const { src, alt } = block.ref;
      let asset: Asset | undefined;
      let spec: ImageSpec | undefined;
      let failure: { url: string; reason: string } | undefined;
      if (src.startsWith('chart:')) {
        const chart: ChartSpec | undefined = chartSpecs.get(src.slice(6));
        if (!chart) failure = { url: src, reason: 'unknown chart id' };
        else {
          usedCharts.add(chart.id);
          const svg = renderChartSvg(chart, theme);
          asset = {
            key: `chart-${chart.id}`,
            kind: 'chart',
            mime: 'image/svg+xml',
            data: Buffer.from(svg),
            width: 960,
            height: 540,
          };
        }
      } else {
        spec = src.startsWith('image:') ? imageSpecs.get(src.slice(6)) : imageByUrl.get(src);
        const url = src.startsWith('image:') ? spec?.url : src;
        if (!url) failure = { url: src, reason: 'unknown image id' };
        else {
          if (spec) usedImages.add(spec.id);
          const r = results.get(url);
          if (r?.ok) {
            asset = {
              key: `img-${figure + 1}`,
              kind: 'image',
              mime: r.mime,
              data: r.data,
              width: r.width,
              height: r.height,
              url,
            };
          } else
            failure = {
              url,
              reason: describeImageFailure(r && !r.ok ? r.reason : 'network_error'),
            };
        }
      }
      if (!asset) {
        if (failure && !report.imagesFailed.some((f) => f.url === failure!.url))
          report.imagesFailed.push(failure);
        continue;
      }
      figure++;
      asset.key = `${asset.kind === 'chart' ? 'chart' : 'img'}-${figure}`;
      const captionText =
        (spec?.caption ?? alt ?? '').trim() ||
        (asset.kind === 'chart' ? (chartSpecs.get(src.slice(6))?.title ?? '') : '');
      blocks.push({
        type: 'figure',
        n: figure,
        asset,
        caption: resolveInlines(parseInline(captionText)),
        credit: asset.kind === 'image' ? creditRuns(spec, asset.url, labels) : undefined,
      });
      report.imagesEmbedded.push({
        figure,
        kind: asset.kind,
        ...(asset.url ? { url: asset.url } : {}),
        ...(spec ? { id: spec.id } : asset.kind === 'chart' ? { id: src.slice(6) } : {}),
      });
      continue;
    }

    if (block.type === 'heading') {
      const level = Math.max(1, block.level - shift);
      const text = inlineText(block.inlines).trim();
      if (inRefSection && level <= inRefSection) inRefSection = 0;
      blocks.push({
        type: 'heading',
        level,
        inlines: resolveInlines(block.inlines),
        id: `h-${++headingId}`,
        text,
      });
      if (REF_HEADING_RE.test(text)) {
        inRefSection = level;
        if (refs.length > 0) {
          blocks.push({ type: 'references', items: refs });
          refSectionReplaced = true;
        }
      }
      continue;
    }

    if (inRefSection) {
      // Manual reference list: hanging-indent entries. Replaced when structured references exist.
      if (refs.length > 0) continue;
      if (block.type === 'list')
        for (const item of block.items)
          blocks.push({ type: 'refitem', inlines: resolveInlines(item.inlines) });
      else if (block.type === 'paragraph')
        blocks.push({ type: 'refitem', inlines: resolveInlines(block.inlines) });
      else blocks.push(block);
      continue;
    }

    switch (block.type) {
      case 'paragraph':
      case 'quote':
      case 'callout':
        blocks.push({ ...block, inlines: resolveInlines(block.inlines) });
        break;
      case 'list':
        blocks.push({
          ...block,
          items: block.items.map((it) => ({ ...it, inlines: resolveInlines(it.inlines) })),
        });
        break;
      case 'table':
        blocks.push({
          ...block,
          header: block.header.map(resolveInlines),
          rows: block.rows.map((row) => row.map(resolveInlines)),
        });
        break;
      default:
        blocks.push(block);
    }
  }

  if (refs.length > 0 && !refSectionReplaced) {
    blocks.push({
      type: 'heading',
      level: 1,
      inlines: [{ text: labels.references }],
      id: `h-${++headingId}`,
      text: labels.references,
    });
    blocks.push({ type: 'references', items: refs });
  }
  for (const id of footnoteDefs.keys()) {
    if (!footnoteOrder.has(id))
      report.warnings.push(`footnote [^${id}] is defined but never referenced; it was left out`);
  }

  const footnotes: Footnote[] = [...footnoteOrder.entries()].map(([id, n]) => ({
    id,
    n,
    inlines: resolveInlines(parseInline(footnoteDefs.get(id) ?? '')),
  }));

  if (blocks.length === 0 && !title) report.warnings.push('the document has no content');

  return {
    lang,
    theme,
    meta: {
      title,
      subtitle,
      author: clean(input.author),
      institution: clean(input.institution),
      course: clean(input.course),
      date: clean(input.date) ?? formatToday(lang, opts.now, opts.timeZone),
    },
    toc: input.toc ?? false,
    blocks,
    footnotes,
    labels,
    report,
  };
}

/** Headings listed in a table of contents (levels 1-2). */
export function tocEntries(
  doc: PreparedDocument
): Array<{ id: string; level: number; text: string }> {
  return doc.blocks
    .filter((b): b is Extract<PBlock, { type: 'heading' }> => b.type === 'heading' && b.level <= 2)
    .map((b) => ({ id: b.id, level: b.level, text: b.text }));
}

/**
 * Removes figures a renderer cannot draw (e.g. WebP in the pdfkit fallback),
 * reports them as failed with `reason` and renumbers the remaining figures.
 */
export function dropFigures(
  doc: PreparedDocument,
  cannotDraw: (asset: Asset) => boolean,
  reason: string
): PreparedDocument {
  const dropped = doc.blocks.filter(
    (b): b is Extract<PBlock, { type: 'figure' }> => b.type === 'figure' && cannotDraw(b.asset)
  );
  if (dropped.length === 0) return doc;
  const report: PrepareReport = {
    ...doc.report,
    imagesFailed: [...doc.report.imagesFailed],
    imagesEmbedded: [],
  };
  for (const f of dropped) report.imagesFailed.push({ url: f.asset.url ?? f.asset.key, reason });
  let n = 0;
  const blocks: PBlock[] = [];
  for (const b of doc.blocks) {
    if (b.type !== 'figure') {
      blocks.push(b);
      continue;
    }
    if (dropped.includes(b)) continue;
    const prev = doc.report.imagesEmbedded.find((e) => e.figure === b.n);
    n++;
    blocks.push({ ...b, n });
    if (prev) report.imagesEmbedded.push({ ...prev, figure: n });
  }
  return { ...doc, blocks, report };
}

/** Replaces figure assets in place (e.g. SVG → PNG rasterization). */
export async function mapFigureAssets(
  doc: PreparedDocument,
  fn: (asset: Asset) => Promise<Asset | null>
): Promise<{ doc: PreparedDocument; failed: Asset[] }> {
  const failed: Asset[] = [];
  const blocks: PBlock[] = [];
  for (const b of doc.blocks) {
    if (b.type !== 'figure') {
      blocks.push(b);
      continue;
    }
    const next = await fn(b.asset);
    if (next) blocks.push({ ...b, asset: next });
    else {
      failed.push(b.asset);
      blocks.push(b);
    }
  }
  return { doc: { ...doc, blocks }, failed };
}

/** All visible text of a prepared document (font coverage checks). */
export function documentText(doc: PreparedDocument): string {
  const runs = (inl: Inline[]) => inl.map((r) => r.text).join('');
  const out: string[] = [
    doc.meta.title ?? '',
    doc.meta.subtitle ?? '',
    doc.meta.author ?? '',
    doc.meta.institution ?? '',
    doc.meta.course ?? '',
    doc.meta.date,
  ];
  for (const b of doc.blocks) {
    switch (b.type) {
      case 'heading':
      case 'paragraph':
      case 'quote':
      case 'callout':
      case 'refitem':
        out.push(runs(b.inlines));
        break;
      case 'list':
        for (const it of b.items) out.push(runs(it.inlines));
        break;
      case 'table':
        for (const row of [b.header, ...b.rows]) for (const c of row) out.push(runs(c));
        break;
      case 'code':
        out.push(b.text);
        break;
      case 'figure':
        out.push(runs(b.caption), runs(b.credit ?? []));
        break;
      case 'references':
        for (const r of b.items) out.push(runs(r.runs));
        break;
    }
  }
  for (const f of doc.footnotes) out.push(runs(f.inlines));
  return out.join('\n');
}
