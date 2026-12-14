import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import {
  DELIVERABLE_FORMATS,
  MAX_CONTENT_CHARS,
  unavailableFormats,
  type RenderInfo,
} from '../lib/deliverables/formats';
import {
  chartSpecSchema,
  contactSpecSchema,
  DOCUMENT_TYPES,
  eventSpecSchema,
  imageSpecSchema,
  referenceSchema,
  sheetSpecSchema,
  slideSpecSchema,
  THEME_IDS,
} from '../lib/deliverables/spec';
import {
  createDeliverable,
  DeliverableInputError,
  DeliverableLimitError,
  DeliverableUnavailableError,
} from '../lib/deliverables/store';
import { pickLang } from '../lib/skills/catalog';
import type { ToolModule } from './types';

/** Successful `create_file` result (also what the web file card reads). */
export interface CreateFileResult {
  id: string;
  filename: string;
  format: string;
  mimeType: string;
  size: number;
  /** API path (relative to the API base) of the authenticated download. */
  downloadPath: string;
  /** What was actually produced: the model must describe the file from this. */
  produced: RenderInfo;
  /** One-line factual summary of `produced`. */
  summary: string;
}

/** Failed `create_file` attempts allowed per turn before the tool refuses. */
export const MAX_FILE_FAILURES = 2;

/** Capability line prefix; the deliverables prompt contributor keys on it. */
export const CREATE_FILE_CAPABILITY = '- `create_file`:';

/** Factual one-liner of what a render produced (pages, images, theme...). */
export function summarizeRender(format: string, info: RenderInfo): string {
  const parts: string[] = [format.toUpperCase()];
  if (info.pages !== undefined) parts.push(`${info.pages} page(s)`);
  if (info.slides !== undefined) parts.push(`${info.slides} slide(s)`);
  if (info.sheets)
    parts.push(`sheets: ${info.sheets.map((s) => `${s.name} (${s.rows} rows)`).join(', ')}`);
  if (info.theme) parts.push(`theme ${info.theme}`);
  if (info.title) parts.push(`cover title "${info.title}"`);
  if (info.images) {
    const ok = info.images.embedded.filter((e) => e.kind === 'image').length;
    const charts = info.images.embedded.filter((e) => e.kind === 'chart').length;
    const failed = info.images.failed.length;
    if (ok || failed)
      parts.push(`${ok} image(s) embedded${failed ? `, ${failed} image(s) NOT embedded` : ''}`);
    if (charts) parts.push(`${charts} chart(s)`);
  }
  if (info.citations) {
    parts.push(
      `${info.citations.references} reference(s)${info.citations.unresolved.length ? `, unresolved citations: ${info.citations.unresolved.join(', ')}` : ''}`
    );
  }
  if (info.equations) parts.push(`${info.equations} equation(s)`);
  if (info.footnotes) parts.push(`${info.footnotes} note(s)`);
  if (info.files) parts.push(`files: ${info.files.join(', ')}`);
  if (info.removedPlaceholders?.length)
    parts.push(`removed blank placeholders: ${info.removedPlaceholders.join(' | ')}`);
  return parts.join('; ');
}

const GUIDANCE_RULES = [
  '- Usa `create_file` cuando el usuario pida un archivo o documento descargable, o cuando el entregable sea claramente un archivo (informe, plan exportable, presentación, hoja de cálculo, evento de calendario). Para documentos escribe el contenido en Markdown; para presentaciones usa `slides`; para hojas de cálculo usa `sheets`.',
  '- Formato: dedúcelo de lo que pidió («presentación»/«diapositivas» → pptx, «hoja de cálculo»/«Excel»/«tabla para editar» → xlsx, «Word» → docx, «PDF» → pdf). Solo si de verdad no se deduce (por ejemplo «hazme un ensayo» sin más), pregunta el formato UNA vez con `ask_user` y opciones (PDF, Word…).',
  '- Nombre del archivo: NUNCA lo preguntes. Si el usuario dio uno, úsalo; si no, elige uno corto y descriptivo en su idioma (por ejemplo «memes-presentacion.pptx»).',
  '- Si falta otro dato que cambia el resultado (extensión, autor en la portada…), pregúntalo junto con el formato en la MISMA llamada a `ask_user` (con `questions`, una pregunta corta por dato), nunca en turnos separados.',
  '- Después de crear un archivo NO pegues enlaces ni rutas de descarga: la interfaz ya muestra la tarjeta del archivo. Resume en una o dos frases qué contiene.',
  '- Para guardar resultados de `run_python` como archivo, pasa su salida real (por ejemplo el CSV que imprimió) como `content` o como `sheets` de `create_file`.',
];

/**
 * `create_file`: produces a downloadable file (documents, spreadsheets,
 * presentations, LaTeX, calendar/contact files, charts, zip bundles) stored per
 * user and linked to the conversation. Only offered in single mode with a
 * persisted conversation: incognito turns store nothing, and Council / Mixin
 * members would race to create duplicate files. See docs/deliverables.md.
 */
export const createFileModule: ToolModule = {
  id: 'create_file',
  writes: true,
  toolNames: ['create_file'],
  modes: ['single'],
  isAvailable: (ctx) => Boolean(ctx.conversationId),
  guidance: {
    capability: `${CREATE_FILE_CAPABILITY} crea un archivo descargable (PDF, Word, Excel, PowerPoint, OpenDocument, EPUB, LaTeX, CSV, JSON, calendario .ics, contacto .vcf, gráficos SVG/PNG, zip) que el usuario recibe como tarjeta con botón de descarga.`,
    rules: GUIDANCE_RULES,
  },
  create(ctx): ToolSet {
    const conversationId = ctx.conversationId;
    if (!conversationId) return {};
    const missing = unavailableFormats();
    const latexOff = !process.env.LATEX_URL?.trim();
    const unavailable = [...missing, ...(latexOff ? ['pdf with engine "latex"'] : [])];
    // Loop guard: after MAX_FILE_FAILURES failed attempts in this turn, stop
    // trying and make the model tell the user what failed (never a silent
    // retry storm, never "done" when there is no file).
    let failures = 0;
    let lastError = '';
    return {
      create_file: tool({
        description: [
          'Create a downloadable file for the user.',
          'Documents (pdf, docx, doc, odt, rtf, epub, html, md, txt): write `content` in Markdown. Do NOT start with the title as a heading (it goes on the cover from `title`); use ## for sections. Supported: tables, lists, footnotes [^1] + "[^1]: text", callouts "> [!NOTE]" / "> [!TIP]" / "> [!WARNING]", math $x^2$ and $$...$$, images ![caption](image:id) or ![caption](https://...), charts ![caption](chart:id), citations [@id] / [@id, p. 12] with `references` (APA 7 list added automatically).',
          'Presentations (pptx, ppt, odp; or pdf with `slides`): pass `slides`. Spreadsheets (xlsx, xls, ods, csv, tsv): pass `sheets` (or CSV / Markdown tables in `content`). LaTeX: format "tex" (single file) or "latex" (project zip with .bib and figures); format "pdf" with engine "latex" compiles it. Calendar: format "ics" with `events`. Contacts: "vcf" with `contacts`. Charts: "svg"/"png" with `charts`. Bundle: "zip" with `files`.',
          'Never choose the format or file name yourself: if the user did not specify them, or required details are missing or ambiguous, ask first. Never write blank placeholders such as "Autor: ____" or "[Nombre]": ask for the detail or leave it out. Leave out author/institution unless the user gave them.',
          'The result reports what was actually produced (pages, slides, images embedded and failed, theme, warnings): describe the file only from it.',
          unavailable.length ? `Not available on this server: ${unavailable.join(', ')}.` : '',
        ]
          .filter(Boolean)
          .join(' '),
        inputSchema: z.object({
          filename: z
            .string()
            .min(1)
            .max(200)
            .describe('File name, e.g. "informe-q3.pdf". The extension is set from `format`.'),
          format: z.enum(DELIVERABLE_FORMATS).describe('Output format.'),
          content: z
            .string()
            .max(MAX_CONTENT_CHARS)
            .optional()
            .describe('Markdown for documents; raw text for txt/csv/tsv/json/xml/yaml/svg/html.'),
          title: z
            .string()
            .max(200)
            .optional()
            .describe('Document title (cover page / deck title).'),
          subtitle: z.string().max(300).optional(),
          author: z.string().max(200).optional().describe('Only when the user gave it.'),
          institution: z.string().max(200).optional().describe('Only when the user gave it.'),
          course: z.string().max(200).optional().describe('Course / subject, only when given.'),
          date: z.string().max(60).optional().describe('Cover date as written; default: today.'),
          documentType: z.enum(DOCUMENT_TYPES).optional().describe('Picks the default theme.'),
          theme: z
            .enum(THEME_IDS)
            .optional()
            .describe(
              'clasico, moderno, academico (APA), minimal or roundtable. Default from documentType.'
            ),
          toc: z.boolean().optional().describe('Add a table of contents.'),
          language: z
            .enum(['es', 'en'])
            .optional()
            .describe('Language of labels (Figura/Figure...).'),
          engine: z
            .enum(['html', 'latex'])
            .optional()
            .describe('pdf only: "latex" compiles LaTeX.'),
          images: z.array(imageSpecSchema).max(12).optional(),
          references: z.array(referenceSchema).max(200).optional(),
          charts: z.array(chartSpecSchema).max(10).optional(),
          slides: z.array(slideSpecSchema).max(60).optional(),
          sheets: z.array(sheetSpecSchema).max(20).optional(),
          events: z.array(eventSpecSchema).max(50).optional(),
          contacts: z.array(contactSpecSchema).max(100).optional(),
          files: z
            .array(
              z.object({
                filename: z.string().min(1).max(200),
                format: z.enum(DELIVERABLE_FORMATS),
                content: z.string().max(MAX_CONTENT_CHARS),
                title: z.string().max(200).optional(),
              })
            )
            .max(10)
            .optional()
            .describe('zip only: the files to bundle.'),
        }),
        execute: async (args) => {
          if (failures >= MAX_FILE_FAILURES) {
            return {
              error: `Stopped after ${failures} failed attempts (last error: ${lastError}). Do not call create_file again in this turn. Tell the user plainly that the file could not be created and why.`,
              gaveUp: true,
            };
          }
          const result = await (async () => {
            const { filename, format, engine, files, ...rest } = args;
            const total =
              (rest.content?.length ?? 0) + (files ?? []).reduce((n, f) => n + f.content.length, 0);
            if (total > MAX_CONTENT_CHARS) {
              return {
                error: `content is too long (${total} chars, max ${MAX_CONTENT_CHARS}). Split it into several files.`,
              };
            }
            try {
              const { meta, info } = await createDeliverable(ctx.prisma, {
                userId: ctx.userId,
                conversationId,
                filename,
                format,
                input: { ...rest, language: rest.language ?? pickLang(ctx.locale) },
                options: {
                  engine,
                  files,
                  signal: ctx.abortSignal,
                  timeZone: ctx.timezone,
                },
              });
              ctx.logger.info(
                {
                  tool: 'create_file',
                  format,
                  size: meta.size,
                  renderer: info.renderer,
                  imagesFailed: info.images?.failed.length ?? 0,
                },
                'create_file: deliverable stored'
              );
              return {
                id: meta.id,
                filename: meta.filename,
                format: meta.format,
                mimeType: meta.mimeType,
                size: meta.size,
                downloadPath: `/deliverables/${meta.id}/download`,
                produced: info,
                summary: summarizeRender(format, info),
              } satisfies CreateFileResult;
            } catch (err) {
              if (
                err instanceof DeliverableInputError ||
                err instanceof DeliverableLimitError ||
                err instanceof DeliverableUnavailableError
              ) {
                return { error: err.message };
              }
              ctx.logger.error(
                { tool: 'create_file', format, err: String(err) },
                'create_file failed'
              );
              return { error: 'The file could not be created.' };
            }
          })();
          if (result && typeof result === 'object' && 'error' in result && result.error) {
            failures++;
            lastError = String(result.error);
            return { ...result, attempt: failures };
          }
          return result;
        },
      }),
    };
  },
};
