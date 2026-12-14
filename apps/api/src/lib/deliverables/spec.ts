import { z } from 'zod';

/**
 * Structured inputs `create_file` accepts besides the text `content`.
 * The zod schemas double as the model-facing tool schema (see
 * tools/create-file.ts), so every `.describe()` here is read by the model:
 * keep them short and exact.
 */

export const THEME_IDS = ['clasico', 'moderno', 'academico', 'minimal', 'roundtable'] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export const DOCUMENT_TYPES = ['academic', 'report', 'business', 'letter', 'general'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const imageSpecSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(60)
    .describe('Id used in the content as ![caption](image:id). Letters, digits, - or _.'),
  url: z
    .string()
    .url()
    .max(2000)
    .describe('Direct https URL of the image file (png/jpeg/webp/gif/svg).'),
  caption: z.string().max(300).optional().describe('Figure caption (without "Figura N").'),
  credit: z
    .string()
    .max(200)
    .optional()
    .describe('Author / owner of the image, e.g. "Jacques-Louis David, Wikimedia Commons".'),
  license: z
    .string()
    .max(100)
    .optional()
    .describe('License, e.g. "Dominio público" or "CC BY-SA 4.0".'),
  sourceUrl: z.string().url().max(2000).optional().describe('Page the image comes from.'),
});
export type ImageSpec = z.infer<typeof imageSpecSchema>;

export const referenceSchema = z.object({
  id: z.string().min(1).max(60).describe('Key cited in the content as [@id] or [@id, p. 12].'),
  type: z.enum(['article', 'book', 'chapter', 'web', 'report']).optional(),
  authors: z
    .array(z.string().min(1).max(200))
    .max(50)
    .optional()
    .describe('People as "Apellido, Nombre" (e.g. "Tulard, Jean"); organizations by full name.'),
  year: z
    .union([z.string().max(20), z.number().int()])
    .optional()
    .describe('Year, or omit if unknown.'),
  title: z.string().min(1).max(500),
  container: z
    .string()
    .max(300)
    .optional()
    .describe('Journal, book (for a chapter) or website name.'),
  publisher: z.string().max(200).optional(),
  volume: z.string().max(20).optional(),
  issue: z.string().max(20).optional(),
  pages: z.string().max(30).optional(),
  edition: z.string().max(30).optional(),
  doi: z.string().max(200).optional(),
  url: z.string().max(2000).optional(),
});
export type ReferenceSpec = z.infer<typeof referenceSchema>;

export const chartSpecSchema = z.object({
  id: z.string().min(1).max(60).describe('Id used in the content as ![caption](chart:id).'),
  type: z.enum(['bar', 'line', 'area', 'pie', 'scatter']),
  title: z.string().max(200).optional(),
  labels: z.array(z.string().max(80)).min(1).max(200).describe('Category / x-axis labels.'),
  series: z
    .array(
      z.object({
        name: z.string().max(80),
        values: z.array(z.number().finite()).max(200),
      })
    )
    .min(1)
    .max(8),
  xLabel: z.string().max(80).optional(),
  yLabel: z.string().max(80).optional(),
});
export type ChartSpec = z.infer<typeof chartSpecSchema>;

export const SLIDE_LAYOUTS = [
  'title',
  'section',
  'content',
  'image',
  'two-column',
  'quote',
] as const;
export const slideSpecSchema = z.object({
  layout: z.enum(SLIDE_LAYOUTS),
  title: z.string().max(300).optional(),
  subtitle: z.string().max(300).optional(),
  bullets: z.array(z.string().max(500)).max(12).optional(),
  body: z.string().max(3000).optional().describe('Short Markdown text (content slides).'),
  left: z.string().max(2000).optional().describe('Markdown of the left column (two-column).'),
  right: z.string().max(2000).optional().describe('Markdown of the right column (two-column).'),
  image: z
    .string()
    .max(2000)
    .optional()
    .describe('https URL, "image:id" (from `images`) or "chart:id" (from `charts`).'),
  caption: z.string().max(300).optional(),
  quote: z.string().max(800).optional(),
  attribution: z.string().max(200).optional(),
  notes: z.string().max(4000).optional().describe('Speaker notes.'),
});
export type SlideSpec = z.infer<typeof slideSpecSchema>;

export const COLUMN_TYPES = [
  'text',
  'number',
  'integer',
  'currency',
  'percent',
  'date',
  'boolean',
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

const cellSchema = z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]);
export const sheetSpecSchema = z.object({
  name: z.string().min(1).max(31),
  columns: z
    .array(
      z.object({
        header: z.string().max(200),
        type: z.enum(COLUMN_TYPES).optional(),
        width: z.number().min(4).max(100).optional(),
        currency: z.string().max(5).optional().describe('ISO code for currency columns, e.g. USD.'),
      })
    )
    .max(100)
    .optional(),
  rows: z
    .array(z.array(cellSchema).max(100))
    .max(20_000)
    .describe(
      'Row values in column order. Strings starting with "=" are formulas (e.g. "=B2*C2").'
    ),
  totals: z.boolean().optional().describe('Add a totals row summing numeric columns.'),
});
export type SheetSpec = z.infer<typeof sheetSpecSchema>;

export const eventSpecSchema = z.object({
  title: z.string().min(1).max(300),
  start: z.string().describe('ISO 8601, e.g. 2026-12-01T10:00 or 2026-12-01 for all-day.'),
  end: z.string().optional(),
  allDay: z.boolean().optional(),
  timezone: z.string().max(60).optional().describe('IANA zone, e.g. America/Guayaquil.'),
  location: z.string().max(300).optional(),
  description: z.string().max(4000).optional(),
  url: z.string().max(2000).optional(),
  reminderMinutes: z.number().int().min(0).max(40_320).optional(),
});
export type EventSpec = z.infer<typeof eventSpecSchema>;

export const contactSpecSchema = z.object({
  name: z.string().min(1).max(200),
  organization: z.string().max(200).optional(),
  jobTitle: z.string().max(200).optional(),
  emails: z.array(z.string().max(200)).max(5).optional(),
  phones: z.array(z.string().max(50)).max(5).optional(),
  address: z.string().max(400).optional(),
  url: z.string().max(2000).optional(),
  note: z.string().max(2000).optional(),
});
export type ContactSpec = z.infer<typeof contactSpecSchema>;

/** Everything the renderers may receive. Only `format`-relevant fields are used. */
export interface DeliverableInput {
  content?: string;
  title?: string;
  subtitle?: string;
  author?: string;
  institution?: string;
  course?: string;
  date?: string;
  documentType?: DocumentType;
  theme?: ThemeId;
  toc?: boolean;
  language?: 'es' | 'en';
  images?: ImageSpec[];
  references?: ReferenceSpec[];
  charts?: ChartSpec[];
  slides?: SlideSpec[];
  sheets?: SheetSpec[];
  events?: EventSpec[];
  contacts?: ContactSpec[];
}
