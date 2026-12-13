import { join } from 'node:path';
import type { DocumentType, ThemeId } from './spec';

/**
 * Document / presentation themes. One definition drives every renderer: the
 * print HTML (Gotenberg), the pdfkit fallback, DOCX styles, PPTX masters and
 * XLSX header styling. Fonts are bundled OFL files in `apps/api/fonts/themes`
 * (see THIRD_PARTY_NOTICES.md); DOCX/PPTX cannot embed them, so they name a
 * widely installed equivalent (`office`).
 */

export interface FontFaceFiles {
  regular: string;
  bold: string;
  italic?: string;
  boldItalic?: string;
  /** Extra files with a CSS unicode-range (latin-ext for subset fonts). */
  extra?: Array<{ file: string; weight: number; style: 'normal' | 'italic'; range: string }>;
}

export interface FontFamily {
  /** CSS family name used in the print HTML. */
  css: string;
  files: FontFaceFiles;
  /** Installed font named in DOCX/PPTX (they cannot embed ours). */
  office: string;
  /** CSS fallback stack. */
  fallback: string;
}

export interface Theme {
  id: ThemeId;
  label: { es: string; en: string };
  body: FontFamily;
  heading: FontFamily;
  /** Body size in pt and line height. */
  size: number;
  lineHeight: number;
  headingAlign: 'left' | 'center';
  /** APA-like: first-line paragraph indent, no space between paragraphs. */
  indentParagraphs: boolean;
  cover: 'centered' | 'band' | 'left' | 'apa' | 'minimal';
  colors: {
    text: string;
    muted: string;
    heading: string;
    accent: string;
    rule: string;
    tableHeadBg: string;
    tableHeadText: string;
    tableStripe: string;
    calloutBg: string;
    coverBg: string;
    coverText: string;
  };
}

const LATIN_EXT_RANGE =
  'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF';

const LORA: FontFamily = {
  css: 'RT Lora',
  office: 'Georgia',
  fallback: 'Georgia, "Times New Roman", serif',
  files: {
    regular: 'Lora-Regular.ttf',
    bold: 'Lora-Bold.ttf',
    italic: 'Lora-Italic.ttf',
    boldItalic: 'Lora-BoldItalic.ttf',
  },
};
const CRIMSON: FontFamily = {
  css: 'RT Crimson Pro',
  office: 'Times New Roman',
  fallback: '"Times New Roman", serif',
  files: {
    regular: 'CrimsonPro-Regular.ttf',
    bold: 'CrimsonPro-Bold.ttf',
    italic: 'CrimsonPro-Italic.ttf',
  },
};
const INSTRUMENT: FontFamily = {
  css: 'RT Instrument Sans',
  office: 'Calibri',
  fallback: 'Calibri, Arial, sans-serif',
  files: {
    regular: 'InstrumentSans-Regular.ttf',
    bold: 'InstrumentSans-Bold.ttf',
    italic: 'InstrumentSans-Italic.ttf',
    boldItalic: 'InstrumentSans-BoldItalic.ttf',
  },
};
const WORK: FontFamily = {
  css: 'RT Work Sans',
  office: 'Arial',
  fallback: 'Arial, sans-serif',
  files: {
    regular: 'WorkSans-Regular.ttf',
    bold: 'WorkSans-Bold.ttf',
    italic: 'WorkSans-Italic.ttf',
    boldItalic: 'WorkSans-BoldItalic.ttf',
  },
};
const ONEST: FontFamily = {
  css: 'RT Onest',
  office: 'Calibri',
  fallback: 'Calibri, Arial, sans-serif',
  files: {
    regular: 'onest-latin-400-normal.woff',
    bold: 'onest-latin-700-normal.woff',
    extra: [
      {
        file: 'onest-latin-ext-400-normal.woff',
        weight: 400,
        style: 'normal',
        range: LATIN_EXT_RANGE,
      },
      {
        file: 'onest-latin-ext-700-normal.woff',
        weight: 700,
        style: 'normal',
        range: LATIN_EXT_RANGE,
      },
    ],
  },
};
export const MONO: FontFamily = {
  css: 'RT JetBrains Mono',
  office: 'Consolas',
  fallback: 'Consolas, "Courier New", monospace',
  files: { regular: 'JetBrainsMono-Regular.ttf', bold: 'JetBrainsMono-Bold.ttf' },
};

export const THEMES: Record<ThemeId, Theme> = {
  clasico: {
    id: 'clasico',
    label: { es: 'Clásico', en: 'Classic' },
    body: LORA,
    heading: LORA,
    size: 11,
    lineHeight: 1.5,
    headingAlign: 'left',
    indentParagraphs: false,
    cover: 'centered',
    colors: {
      text: '#1d1d1b',
      muted: '#5b5a55',
      heading: '#1f3a5f',
      accent: '#1f3a5f',
      rule: '#c9c4b8',
      tableHeadBg: '#1f3a5f',
      tableHeadText: '#ffffff',
      tableStripe: '#f5f3ee',
      calloutBg: '#f3f1ea',
      coverBg: '#ffffff',
      coverText: '#1f3a5f',
    },
  },
  moderno: {
    id: 'moderno',
    label: { es: 'Moderno', en: 'Modern' },
    body: INSTRUMENT,
    heading: INSTRUMENT,
    size: 10.5,
    lineHeight: 1.55,
    headingAlign: 'left',
    indentParagraphs: false,
    cover: 'band',
    colors: {
      text: '#1b1f24',
      muted: '#5a6270',
      heading: '#0f4c5c',
      accent: '#0f8b8d',
      rule: '#d7dde3',
      tableHeadBg: '#0f4c5c',
      tableHeadText: '#ffffff',
      tableStripe: '#f2f6f8',
      calloutBg: '#eaf5f5',
      coverBg: '#0f4c5c',
      coverText: '#ffffff',
    },
  },
  academico: {
    id: 'academico',
    label: { es: 'Académico', en: 'Academic' },
    body: CRIMSON,
    heading: CRIMSON,
    size: 12,
    lineHeight: 1.7,
    headingAlign: 'center',
    indentParagraphs: true,
    cover: 'apa',
    colors: {
      text: '#000000',
      muted: '#3a3a3a',
      heading: '#000000',
      accent: '#000000',
      rule: '#999999',
      tableHeadBg: '#ffffff',
      tableHeadText: '#000000',
      tableStripe: '#ffffff',
      calloutBg: '#f4f4f4',
      coverBg: '#ffffff',
      coverText: '#000000',
    },
  },
  minimal: {
    id: 'minimal',
    label: { es: 'Minimal', en: 'Minimal' },
    body: WORK,
    heading: WORK,
    size: 10,
    lineHeight: 1.6,
    headingAlign: 'left',
    indentParagraphs: false,
    cover: 'minimal',
    colors: {
      text: '#222222',
      muted: '#6f6f6f',
      heading: '#111111',
      accent: '#555555',
      rule: '#e2e2e2',
      tableHeadBg: '#f2f2f2',
      tableHeadText: '#111111',
      tableStripe: '#fafafa',
      calloutBg: '#f6f6f6',
      coverBg: '#ffffff',
      coverText: '#111111',
    },
  },
  // Brand tokens from packages/brand/tokens.css (ink, cobalt accent, warm surfaces).
  roundtable: {
    id: 'roundtable',
    label: { es: 'Roundtable', en: 'Roundtable' },
    body: ONEST,
    heading: ONEST,
    size: 10.5,
    lineHeight: 1.55,
    headingAlign: 'left',
    indentParagraphs: false,
    cover: 'left',
    colors: {
      text: '#141413',
      muted: '#55534d',
      heading: '#141413',
      accent: '#2f5bea',
      rule: '#e7e4dc',
      tableHeadBg: '#f6f5f1',
      tableHeadText: '#141413',
      tableStripe: '#fbfaf8',
      calloutBg: '#eef2fe',
      coverBg: '#f6f5f1',
      coverText: '#141413',
    },
  },
};

const DEFAULT_BY_TYPE: Record<DocumentType, ThemeId> = {
  academic: 'academico',
  report: 'moderno',
  business: 'moderno',
  letter: 'clasico',
  general: 'clasico',
};

/**
 * Theme choice: the explicit one wins; otherwise by document type; otherwise
 * academic when the document carries references or citations; otherwise the
 * family default (presentations: Moderno, documents: Clásico).
 */
export function selectTheme(opts: {
  theme?: ThemeId;
  documentType?: DocumentType;
  hasCitations?: boolean;
  family?: 'document' | 'presentation' | 'spreadsheet';
}): Theme {
  if (opts.theme && THEMES[opts.theme]) return THEMES[opts.theme];
  if (opts.documentType) return THEMES[DEFAULT_BY_TYPE[opts.documentType]];
  if (opts.hasCitations) return THEMES.academico;
  return opts.family === 'presentation' || opts.family === 'spreadsheet'
    ? THEMES.moderno
    : THEMES.clasico;
}

/** Folder with the bundled fonts (`PDF_FONTS_DIR` overrides; themes live in `themes/`). */
export function fontsDir(): string {
  return process.env.PDF_FONTS_DIR ?? join(__dirname, '..', '..', '..', 'fonts');
}

export function themeFontPath(file: string): string {
  return join(fontsDir(), 'themes', file);
}

/** Hex without `#` (DOCX / PPTX / XLSX want it bare). */
export function bare(hex: string): string {
  return hex.replace(/^#/, '').toUpperCase();
}
