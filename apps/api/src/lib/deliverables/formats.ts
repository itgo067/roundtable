import { zipSync } from 'fflate';
import { renderChartSvg } from './charts';
import { DeliverableInputError, DeliverableUnavailableError } from './errors';
import { sanitizeSvg } from './images';
import { buildDocumentHtml, escapeHtml } from './html';
import {
  prepareDocument,
  type PrepareOptions,
  type PrepareReport,
  type PreparedDocument,
} from './prepare';
import { ensureRasterFigures } from './raster';
import { renderDocxDocument } from './render-docx';
import { DataFormatError, renderIcs, renderVcf, renderXml, renderYaml } from './render-data';
import { renderEpub } from './render-epub';
import {
  buildBeamerProject,
  buildLatexProject,
  compileLatex,
  LatexCompileError,
  LatexUnavailableError,
  latexAvailable,
  singleTex,
  zipProject,
} from './render-latex';
import { countPdfPages, renderPdfGotenberg, renderPdfKit } from './render-pdf';
import { renderPptx, slidesFromMarkdown } from './render-pptx';
import { renderXlsx } from './render-xlsx';
import {
  convertDocument,
  converterAvailable,
  gotenbergAvailable,
  gotenbergOfficeToPdf,
  rasterizeToPng,
  ServiceError,
  ServiceUnavailableError,
} from './services';
import type { DeliverableInput } from './spec';
import { selectTheme } from './themes';

/**
 * Deliverable formats: how `create_file` turns the model's content into file
 * bytes, and what it reports back. See docs/deliverables.md (format matrix).
 *
 * Native: md, txt, csv, tsv, json, xml, yaml, html, ics, vcf, svg, docx,
 * xlsx, pptx, epub, tex, latex (zip), zip, pdf (Gotenberg or pdfkit).
 * Converted (CONVERTER_URL): doc, odt, rtf (from docx), xls, ods (from
 * xlsx), ppt, odp (from pptx). Needs GOTENBERG_URL: png, PDF of a deck.
 * Needs LATEX_URL: PDF compiled from LaTeX (`engine: "latex"`).
 */

export const DELIVERABLE_FORMATS = [
  'pdf',
  'docx',
  'doc',
  'odt',
  'rtf',
  'epub',
  'md',
  'txt',
  'html',
  'tex',
  'latex',
  'xlsx',
  'xls',
  'ods',
  'csv',
  'tsv',
  'pptx',
  'ppt',
  'odp',
  'json',
  'xml',
  'yaml',
  'ics',
  'vcf',
  'svg',
  'png',
  'zip',
] as const;
export type DeliverableFormat = (typeof DELIVERABLE_FORMATS)[number];

export const MIME_TYPES: Record<DeliverableFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  epub: 'application/epub+zip',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  html: 'text/html; charset=utf-8',
  tex: 'application/x-tex; charset=utf-8',
  latex: 'application/zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  odp: 'application/vnd.oasis.opendocument.presentation',
  json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  yaml: 'application/yaml; charset=utf-8',
  ics: 'text/calendar; charset=utf-8',
  vcf: 'text/vcard; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  zip: 'application/zip',
};

/** File extension per format (only `latex` differs: it is a project zip). */
export function extensionFor(format: DeliverableFormat): string {
  return format === 'latex' ? 'zip' : format;
}

/** Formats that need an optional service, and which one. */
export const FORMAT_SERVICE: Partial<Record<DeliverableFormat, 'converter' | 'gotenberg'>> = {
  doc: 'converter',
  odt: 'converter',
  rtf: 'converter',
  xls: 'converter',
  ods: 'converter',
  ppt: 'converter',
  odp: 'converter',
  png: 'gotenberg',
};

/** Formats this install cannot produce right now (missing service env). */
export function unavailableFormats(): DeliverableFormat[] {
  return (Object.keys(FORMAT_SERVICE) as DeliverableFormat[]).filter((f) =>
    FORMAT_SERVICE[f] === 'converter' ? !converterAvailable() : !gotenbergAvailable()
  );
}

/** Max characters of `content` accepted from the model in one call. */
export const MAX_CONTENT_CHARS = 500_000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_USER_QUOTA_BYTES = 100 * 1024 * 1024;

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** Per-file cap (`DELIVERABLE_MAX_BYTES`, default 10 MiB). */
export function maxFileBytes(): number {
  return positiveInt(process.env.DELIVERABLE_MAX_BYTES, DEFAULT_MAX_BYTES);
}

/** Per-user total cap (`DELIVERABLE_USER_QUOTA_BYTES`, default 100 MiB). */
export function userQuotaBytes(): number {
  return positiveInt(process.env.DELIVERABLE_USER_QUOTA_BYTES, DEFAULT_USER_QUOTA_BYTES);
}

export { DeliverableInputError, DeliverableUnavailableError };

/**
 * Safe download name: last path segment only, no control or reserved characters,
 * at most 120 chars, and always the extension of `format`.
 */
export function sanitizeFilename(raw: string, format: DeliverableFormat): string {
  const ext = extensionFor(format);
  const lastSegment =
    raw
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop() ?? '';
  const base = lastSegment
    .normalize('NFC')
    .split('')
    .filter((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f)
    .join('')
    .replace(/[<>:"|?*]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  const withoutExt = base.replace(new RegExp(`\\.${ext}$`, 'i'), '').replace(/\.+$/, '');
  const stem = (withoutExt || 'file').slice(0, 120 - ext.length - 1).trim() || 'file';
  return `${stem}.${ext}`;
}

/** What was actually produced (returned to the model so it reports truthfully). */
export interface RenderInfo {
  renderer?: string;
  theme?: string;
  pages?: number;
  slides?: number;
  sheets?: Array<{ name: string; rows: number; columns: number }>;
  images?: {
    embedded: Array<{ url?: string; id?: string; figure: number; kind: 'image' | 'chart' }>;
    failed: Array<{ url: string; reason: string }>;
  };
  citations?: { references: number; unresolved: string[] };
  footnotes?: number;
  equations?: number;
  removedPlaceholders?: string[];
  duplicateTitleRemoved?: boolean;
  title?: string;
  files?: string[];
  warnings: string[];
}

export interface Rendered {
  data: Buffer;
  info: RenderInfo;
}

function docInfo(doc: PreparedDocument, extra: Partial<RenderInfo> = {}): RenderInfo {
  const r: PrepareReport = doc.report;
  const equations = doc.blocks.filter((b) => b.type === 'math').length;
  return {
    theme: doc.theme.id,
    ...(doc.meta.title ? { title: doc.meta.title } : {}),
    images: { embedded: r.imagesEmbedded, failed: r.imagesFailed },
    ...(r.unresolvedCitations.length || doc.blocks.some((b) => b.type === 'references')
      ? {
          citations: {
            references:
              doc.blocks.find((b) => b.type === 'references')?.type === 'references'
                ? (doc.blocks.find((b) => b.type === 'references') as { items: unknown[] }).items
                    .length
                : 0,
            unresolved: r.unresolvedCitations,
          },
        }
      : {}),
    ...(doc.footnotes.length ? { footnotes: doc.footnotes.length } : {}),
    ...(equations ? { equations } : {}),
    ...(r.placeholdersRemoved.length ? { removedPlaceholders: r.placeholdersRemoved } : {}),
    ...(r.duplicateTitleRemoved ? { duplicateTitleRemoved: true } : {}),
    warnings: [
      ...r.warnings,
      ...r.missingFootnotes.map(
        (id) => `footnote [^${id}] has no definition; the mark was removed`
      ),
    ],
    ...extra,
  };
}

function requireText(content: string | undefined, format: string): string {
  if (!content || !content.trim())
    throw new DeliverableInputError(`\`content\` is required for ${format}`);
  return content;
}

function utf8(text: string, bom = false): Buffer {
  return Buffer.from(`${bom ? '\uFEFF' : ''}${text.replace(/^\uFEFF/, '')}`, 'utf8');
}

function sheetToDelimited(
  rows: Array<Array<string | number | boolean | null>>,
  header: string[] | undefined,
  delim: string
): string {
  const cell = (v: string | number | boolean | null) => {
    const s = v === null ? '' : String(v);
    if (delim === '\t') return s.replace(/[\t\r\n]+/g, ' ');
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return (
    [...(header ? [header] : []), ...rows].map((r) => r.map(cell).join(delim)).join('\n') + '\n'
  );
}

async function convertVia(
  source: Buffer,
  from: 'docx' | 'xlsx' | 'pptx',
  to: DeliverableFormat,
  signal?: AbortSignal
): Promise<Buffer> {
  if (!converterAvailable()) {
    throw new DeliverableUnavailableError(
      `${to} needs the document conversion service, which is not configured on this server. Offer ${from} instead.`
    );
  }
  try {
    return await convertDocument(source, from, to, signal);
  } catch (err) {
    if (err instanceof ServiceUnavailableError) {
      throw new DeliverableUnavailableError(
        `the conversion service is not responding; offer ${from} instead`
      );
    }
    throw new DeliverableUnavailableError(
      `the conversion to ${to} failed: ${(err as Error).message}`
    );
  }
}

export interface RenderOptions extends PrepareOptions {
  /** `latex`: PDF compiled from LaTeX (LATEX_URL). Default: HTML (Gotenberg) / pdfkit. */
  engine?: 'html' | 'latex';
  /** Files of a `zip` bundle. */
  files?: Array<{ filename: string; format: DeliverableFormat; content: string; title?: string }>;
  /** User timezone (calendar files). */
  timeZone?: string;
}

async function renderPdfDocument(doc: PreparedDocument, signal?: AbortSignal): Promise<Rendered> {
  const warnings: string[] = [];
  if (gotenbergAvailable()) {
    try {
      const r = await renderPdfGotenberg(doc, signal);
      return { data: r.data, info: docInfo(r.doc, { renderer: 'gotenberg', pages: r.pages }) };
    } catch (err) {
      warnings.push(
        `the typesetting service failed (${(err as Error).message.slice(0, 120)}); used the basic PDF renderer`
      );
    }
  }
  const r = await renderPdfKit(doc);
  const info = docInfo(r.doc, { renderer: 'pdfkit', pages: r.pages });
  if (
    doc.blocks.some((b) => b.type === 'math' || ('inlines' in b && b.inlines.some((x) => x.math)))
  ) {
    warnings.push(
      'equations are shown as LaTeX source (the basic PDF renderer cannot typeset math)'
    );
  }
  info.warnings.push(...warnings);
  return { data: r.data, info };
}

/** Renders the model's input into the bytes of the requested format. */
export async function renderDeliverable(
  format: DeliverableFormat,
  input: DeliverableInput,
  opts: RenderOptions = {}
): Promise<Rendered> {
  const signal = opts.signal;
  const prepare = (extra: Partial<PrepareOptions> = {}) =>
    prepareDocument(input, { ...opts, ...extra });
  switch (format) {
    case 'md':
    case 'txt':
      return { data: utf8(requireText(input.content, format)), info: { warnings: [] } };
    case 'csv':
    case 'tsv': {
      const sheet = input.sheets?.[0];
      if (sheet) {
        const text = sheetToDelimited(
          sheet.rows,
          sheet.columns?.map((c) => c.header),
          format === 'csv' ? ',' : '\t'
        );
        return {
          data: utf8(text, format === 'csv'),
          info: {
            warnings:
              input.sheets!.length > 1 ? ['only the first sheet fits in a CSV/TSV file'] : [],
          },
        };
      }
      // UTF-8 BOM so spreadsheet apps (Excel) detect the encoding.
      return {
        data: utf8(requireText(input.content, format), format === 'csv'),
        info: { warnings: [] },
      };
    }
    case 'json': {
      let parsed: unknown;
      try {
        parsed = JSON.parse(requireText(input.content, format));
      } catch (err) {
        throw new DeliverableInputError(`content is not valid JSON: ${(err as Error).message}`);
      }
      return {
        data: Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`, 'utf8'),
        info: { warnings: [] },
      };
    }
    case 'xml':
    case 'yaml':
    case 'ics':
    case 'vcf':
      try {
        if (format === 'xml')
          return { data: renderXml(requireText(input.content, format)), info: { warnings: [] } };
        if (format === 'yaml')
          return { data: renderYaml(requireText(input.content, format)), info: { warnings: [] } };
        if (format === 'ics')
          return {
            data: renderIcs(input.events ?? [], { timezone: opts.timeZone, now: opts.now }),
            info: { warnings: [] },
          };
        return { data: renderVcf(input.contacts ?? []), info: { warnings: [] } };
      } catch (err) {
        if (err instanceof DataFormatError) throw new DeliverableInputError(err.message);
        throw err;
      }
    case 'html': {
      const content = input.content ?? '';
      // Raw HTML from the model is kept as given (a full document or a fragment).
      if (/^\s*(<!doctype html|<html[\s>])/i.test(content))
        return { data: utf8(content), info: { warnings: [] } };
      if (/^\s*<[a-z][\s\S]*>\s*$/i.test(content) && !/^\s*<(https?:|!\[)/i.test(content)) {
        const doc = [
          '<!doctype html>',
          '<html>',
          '<head>',
          '<meta charset="utf-8">',
          '<meta name="viewport" content="width=device-width, initial-scale=1">',
          `<title>${escapeHtml(input.title ?? 'Document')}</title>`,
          '</head>',
          '<body>',
          content,
          '</body>',
          '</html>',
          '',
        ].join('\n');
        return { data: utf8(doc), info: { warnings: [] } };
      }
      // Markdown → themed, self-contained page.
      const doc = await prepare();
      const { html } = buildDocumentHtml(doc, { assets: 'inline', part: 'all', embedFonts: false });
      return { data: utf8(html), info: docInfo(doc, { renderer: 'html' }) };
    }
    case 'pdf': {
      if (input.slides?.length && opts.engine !== 'latex') {
        // A deck exported to PDF: build the PPTX, print it with LibreOffice.
        if (!gotenbergAvailable()) {
          throw new DeliverableUnavailableError(
            'exporting a presentation to PDF needs the document service (GOTENBERG_URL); offer pptx instead'
          );
        }
        const deck = await renderPptx(input, opts);
        const data = await gotenbergOfficeToPdf(deck.data, 'pptx', signal);
        return {
          data,
          info: {
            renderer: 'gotenberg-libreoffice',
            theme: deck.theme.id,
            slides: deck.slides,
            pages: await countPdfPages(data),
            images: { embedded: deck.report.imagesEmbedded, failed: deck.report.imagesFailed },
            warnings: [...deck.report.warnings, ...deck.warnings],
          },
        };
      }
      if (opts.engine === 'latex') {
        if (!latexAvailable()) {
          throw new DeliverableUnavailableError(
            'compiling LaTeX needs the LaTeX service (LATEX_URL), which is not configured; offer the .tex source or a regular PDF'
          );
        }
        const doc = await ensureRasterFigures(
          await prepare({ citations: 'keep' }),
          ['image/png', 'image/jpeg'],
          signal
        );
        const project = buildLatexProject(doc, input.references ?? [], input.documentType);
        try {
          const data = await compileLatex(zipProject(project), signal);
          return {
            data,
            info: docInfo(doc, { renderer: 'latex', pages: await countPdfPages(data) }),
          };
        } catch (err) {
          if (err instanceof LatexUnavailableError)
            throw new DeliverableUnavailableError(err.message);
          if (err instanceof LatexCompileError)
            throw new DeliverableInputError(`LaTeX did not compile: ${err.message}`);
          throw err;
        }
      }
      return renderPdfDocument(await prepare(), signal);
    }
    case 'docx':
    case 'doc':
    case 'odt':
    case 'rtf': {
      const r = await renderDocxDocument(await prepare(), signal);
      const info = docInfo(r.doc, { renderer: 'docx' });
      info.warnings.push(...r.warnings);
      if (format === 'docx') return { data: r.data, info };
      return {
        data: await convertVia(r.data, 'docx', format, signal),
        info: { ...info, renderer: 'docx+converter' },
      };
    }
    case 'epub': {
      const doc = await prepare();
      return { data: renderEpub(doc), info: docInfo(doc, { renderer: 'epub' }) };
    }
    case 'tex':
    case 'latex': {
      const doc = await ensureRasterFigures(
        await prepare({ citations: 'keep' }),
        ['image/png', 'image/jpeg'],
        signal
      );
      let project;
      if (input.slides?.length) {
        const prepared = doc;
        project = buildBeamerProject(prepared, input.slides, (src) => {
          const entry = prepared.report.imagesEmbedded.find((e) =>
            src.startsWith('image:') || src.startsWith('chart:')
              ? e.id === src.slice(6)
              : e.url === src
          );
          const fig =
            entry && prepared.blocks.find((b) => b.type === 'figure' && b.n === entry.figure);
          if (!fig || fig.type !== 'figure') return undefined;
          return {
            name: `figures/${fig.asset.key}.${fig.asset.mime === 'image/png' ? 'png' : 'jpg'}`,
            data: fig.asset.data,
          };
        });
      } else project = buildLatexProject(doc, input.references ?? [], input.documentType);
      const info = docInfo(doc, { renderer: input.slides?.length ? 'beamer' : 'latex' });
      if (format === 'tex') {
        if (project.figures.length)
          info.warnings.push(
            `the .tex references ${project.figures.length} figure file(s) under figures/; use format "latex" (project zip) to include them`
          );
        return { data: utf8(singleTex(project)), info };
      }
      info.files = [
        'main.tex',
        ...(project.bib ? ['references.bib'] : []),
        ...project.figures.map((f) => f.name),
      ];
      return { data: zipProject(project), info };
    }
    case 'xlsx':
    case 'xls':
    case 'ods': {
      const r = await renderXlsx(input);
      const info: RenderInfo = {
        renderer: 'xlsx',
        theme: r.theme.id,
        sheets: r.sheets,
        warnings: r.warnings,
      };
      if (format === 'xlsx') return { data: r.data, info };
      return {
        data: await convertVia(r.data, 'xlsx', format, signal),
        info: { ...info, renderer: 'xlsx+converter' },
      };
    }
    case 'pptx':
    case 'ppt':
    case 'odp': {
      const r = await renderPptx(input, opts);
      const info: RenderInfo = {
        renderer: 'pptx',
        theme: r.theme.id,
        slides: r.slides,
        images: { embedded: r.report.imagesEmbedded, failed: r.report.imagesFailed },
        warnings: [...r.report.warnings, ...r.warnings],
      };
      if (format === 'pptx') return { data: r.data, info };
      return {
        data: await convertVia(r.data, 'pptx', format, signal),
        info: { ...info, renderer: 'pptx+converter' },
      };
    }
    case 'svg':
    case 'png': {
      const theme = selectTheme({ theme: input.theme, documentType: input.documentType });
      let svg: string | null;
      if (input.charts?.length) svg = renderChartSvg(input.charts[0]!, theme);
      else svg = sanitizeSvg(requireText(input.content, format));
      if (!svg)
        throw new DeliverableInputError(
          'content is not an SVG image; pass SVG markup or a chart in `charts`'
        );
      const info: RenderInfo = {
        renderer: input.charts?.length ? 'chart' : 'svg',
        theme: theme.id,
        warnings: input.charts && input.charts.length > 1 ? ['only the first chart was used'] : [],
      };
      if (format === 'svg') return { data: utf8(svg), info };
      if (!gotenbergAvailable()) {
        throw new DeliverableUnavailableError(
          'PNG export needs the document service (GOTENBERG_URL); offer svg instead'
        );
      }
      const size = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
      try {
        const png = await rasterizeToPng(
          Buffer.from(svg),
          'image/svg+xml',
          Number(size?.[1] ?? 960),
          Number(size?.[2] ?? 540),
          signal
        );
        return { data: png, info };
      } catch (err) {
        if (err instanceof ServiceUnavailableError || err instanceof ServiceError) {
          throw new DeliverableUnavailableError(
            `the PNG export failed (${err.message}); offer svg instead`
          );
        }
        throw err;
      }
    }
    case 'zip': {
      const files = opts.files ?? [];
      if (files.length === 0)
        throw new DeliverableInputError(
          'a zip needs `files` (each with filename, format and content)'
        );
      if (files.length > 10) throw new DeliverableInputError('a zip can bundle at most 10 files');
      const entries: Record<string, Uint8Array> = {};
      const warnings: string[] = [];
      for (const f of files) {
        if (f.format === 'zip') throw new DeliverableInputError('a zip cannot contain another zip');
        const r = await renderDeliverable(
          f.format,
          { ...input, content: f.content, title: f.title, slides: undefined, sheets: undefined },
          { ...opts, files: undefined }
        );
        let name = sanitizeFilename(f.filename, f.format);
        for (let i = 2; entries[name]; i++)
          name = sanitizeFilename(`${f.filename.replace(/\.[^.]+$/, '')}-${i}`, f.format);
        entries[name] = new Uint8Array(r.data);
        warnings.push(...r.info.warnings.map((w) => `${name}: ${w}`));
        if (r.info.images?.failed.length)
          warnings.push(`${name}: ${r.info.images.failed.length} image(s) failed`);
      }
      if (Object.keys(entries).length === 0) throw new DeliverableInputError('empty zip');
      return {
        data: Buffer.from(zipSync(entries, { level: 6 })),
        info: { renderer: 'zip', files: Object.keys(entries), warnings },
      };
    }
  }
}

/** Slides derived from Markdown (exported for tests). */
export { slidesFromMarkdown };
