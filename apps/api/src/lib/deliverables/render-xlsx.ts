import { DeliverableInputError } from './errors';
import ExcelJS from 'exceljs';
import { inlineText, parseMarkdown } from './markdown';
import type { ColumnType, DeliverableInput, SheetSpec } from './spec';
import { bare, selectTheme, type Theme } from './themes';

/**
 * Spreadsheets with `exceljs` (MIT): one or more sheets with typed columns
 * (number formats for integer / decimal / currency / percent / date /
 * boolean), a styled and frozen header row, auto-filter, auto column widths,
 * formulas (cells starting with "="), an optional totals row (SUM formulas)
 * and document properties. Without structured `sheets`, the content is read
 * as CSV / TSV or as Markdown tables (one sheet per table).
 */

export interface XlsxRenderResult {
  data: Buffer;
  sheets: Array<{ name: string; rows: number; columns: number }>;
  theme: Theme;
  warnings: string[];
}

type Cell = string | number | boolean | null;

/** RFC 4180 CSV / TSV parsing (quoted fields, escaped quotes, newlines in quotes). */
export function parseDelimited(text: string, delimiter?: string): string[][] {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const firstLine = src.split('\n', 1)[0] ?? '';
  const delim =
    delimiter ??
    ([',', ';', '\t'] as const).reduce((best, d) =>
      firstLine.split(d).length > firstLine.split(best).length ? d : best
    );
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delim) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** Content → sheets: Markdown tables (one sheet each) or CSV/TSV. */
export function sheetsFromContent(content: string): SheetSpec[] {
  const tables = parseMarkdown(content).filter((b) => b.type === 'table');
  if (tables.length) {
    return tables.map((t, i) => ({
      name: `Hoja ${i + 1}`,
      columns: t.header.map((h) => ({ header: inlineText(h) })),
      rows: t.rows.map((r) => r.map((c) => inlineText(c))),
    }));
  }
  const rows = parseDelimited(content);
  if (rows.length === 0) return [];
  return [{ name: 'Hoja 1', columns: rows[0]!.map((h) => ({ header: h })), rows: rows.slice(1) }];
}

const NUMBER_RE = /^-?(\d{1,3}([.,\s]\d{3})*|\d+)([.,]\d+)?$/;

/** "1.234,56" / "1,234.56" / "12%" / "$ 1,200" → number (null when not numeric). */
export function toNumber(value: string): number | null {
  let v = value.trim().replace(/[$€£¥\s]|USD|EUR/gi, '');
  const pct = v.endsWith('%');
  if (pct) v = v.slice(0, -1);
  if (!NUMBER_RE.test(v)) return null;
  const lastComma = v.lastIndexOf(',');
  const lastDot = v.lastIndexOf('.');
  if (lastComma > lastDot) v = v.replace(/\./g, '').replace(',', '.');
  else v = v.replace(/,/g, '');
  const n = Number(v.replace(/\s/g, ''));
  if (!Number.isFinite(n)) return null;
  return pct ? n / 100 : n;
}

function inferType(values: Cell[]): ColumnType {
  const filled = values.filter(
    (v) => v !== null && v !== '' && !(typeof v === 'string' && v.startsWith('='))
  );
  if (filled.length === 0) return 'text';
  if (filled.every((v) => typeof v === 'boolean')) return 'boolean';
  if (filled.every((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v))) return 'date';
  if (filled.every((v) => typeof v === 'string' && /%\s*$/.test(v) && toNumber(v) !== null))
    return 'percent';
  if (filled.every((v) => typeof v === 'string' && /[$€£]/.test(v) && toNumber(v) !== null))
    return 'currency';
  const nums = filled.map((v) =>
    typeof v === 'number' ? v : typeof v === 'string' ? toNumber(v) : null
  );
  if (nums.every((n) => n !== null))
    return nums.every((n) => Number.isInteger(n)) ? 'integer' : 'number';
  return 'text';
}

const CURRENCY_SYMBOL: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  MXN: '$',
  COP: '$',
  ARS: '$',
  CLP: '$',
  PEN: 'S/',
  BRL: 'R$',
};

function numFmt(type: ColumnType, currency?: string): string | undefined {
  switch (type) {
    case 'integer':
      return '#,##0';
    case 'number':
      return '#,##0.00';
    case 'currency': {
      const sym = CURRENCY_SYMBOL[(currency ?? 'USD').toUpperCase()] ?? currency ?? '$';
      return `"${sym}" #,##0.00;[Red]-"${sym}" #,##0.00`;
    }
    case 'percent':
      return '0.0%';
    case 'date':
      return 'yyyy-mm-dd';
    default:
      return undefined;
  }
}

function convert(value: Cell, type: ColumnType): ExcelJS.CellValue {
  if (value === null || value === '') return null;
  if (typeof value === 'string' && value.startsWith('=') && value.length > 1) {
    return { formula: value.slice(1) } as ExcelJS.CellFormulaValue;
  }
  switch (type) {
    case 'integer':
    case 'number':
    case 'currency':
    case 'percent': {
      if (typeof value === 'number') return value;
      const n = typeof value === 'string' ? toNumber(value) : null;
      if (n === null) return String(value);
      // "12%" already became 0.12; a bare "12" in a percent column means 12 %.
      return type === 'percent' && typeof value === 'string' && !value.includes('%') && n > 1
        ? n / 100
        : n;
    }
    case 'date': {
      if (typeof value !== 'string') return value;
      const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
      return Number.isNaN(d.getTime()) ? value : d;
    }
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (/^(true|sí|si|yes|1|verdadero)$/i.test(String(value))) return true;
      if (/^(false|no|0|falso)$/i.test(String(value))) return false;
      return String(value);
    default:
      return typeof value === 'string' ? value : String(value);
  }
}

function colLetter(n: number): string {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26))
    s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

function sheetName(raw: string, used: Set<string>): string {
  let base =
    raw
      .replace(/[[\]:*?/\\]/g, ' ')
      .replace(/^'+|'+$/g, '')
      .trim()
      .slice(0, 31) || 'Hoja';
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 28)} ${i}`;
  used.add(name.toLowerCase());
  base = name;
  return base;
}

export async function renderXlsx(input: DeliverableInput): Promise<XlsxRenderResult> {
  const theme = selectTheme({
    theme: input.theme,
    documentType: input.documentType,
    family: 'spreadsheet',
  });
  const specs = input.sheets?.length ? input.sheets : sheetsFromContent(input.content ?? '');
  if (specs.length === 0)
    throw new DeliverableInputError(
      'the spreadsheet has no data: pass `sheets` or CSV / Markdown tables in `content`'
    );
  const warnings: string[] = [];
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Roundtable';
  wb.created = new Date();
  if (input.title) wb.title = input.title;
  const used = new Set<string>();
  const out: XlsxRenderResult['sheets'] = [];

  for (const spec of specs) {
    const width = Math.max(spec.columns?.length ?? 0, ...spec.rows.map((r) => r.length), 1);
    const columns = Array.from(
      { length: width },
      (_, i) => spec.columns?.[i] ?? { header: colLetter(i + 1) }
    );
    const types = columns.map(
      (col, i) => col.type ?? inferType(spec.rows.map((r) => (r[i] ?? null) as Cell))
    );
    const ws = wb.addWorksheet(sheetName(spec.name, used), {
      views: [{ state: 'frozen', ySplit: 1, xSplit: 0 }],
      properties: { defaultRowHeight: 18 },
    });
    if (spec.name !== ws.name)
      warnings.push(`sheet "${spec.name}" was renamed to "${ws.name}" (Excel name rules)`);
    const header = ws.addRow(columns.map((c) => c.header));
    header.height = 22;
    header.eachCell((cell) => {
      cell.font = {
        bold: true,
        color: { argb: `FF${bare(theme.colors.tableHeadText)}` },
        name: theme.body.office,
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: `FF${bare(theme.colors.tableHeadBg)}` },
      };
      cell.alignment = { vertical: 'middle', wrapText: true };
      cell.border = { bottom: { style: 'thin', color: { argb: `FF${bare(theme.colors.rule)}` } } };
    });
    for (const row of spec.rows) {
      ws.addRow(columns.map((_, i) => convert((row[i] ?? null) as Cell, types[i]!)));
    }
    const lastData = spec.rows.length + 1;
    if (spec.totals && spec.rows.length) {
      const totals = ws.addRow(
        columns.map((_, i) => {
          if (i === 0 && !['integer', 'number', 'currency'].includes(types[0]!))
            return input.language === 'en' ? 'Total' : 'Total';
          return ['integer', 'number', 'currency'].includes(types[i]!)
            ? ({
                formula: `SUM(${colLetter(i + 1)}2:${colLetter(i + 1)}${lastData})`,
              } as ExcelJS.CellFormulaValue)
            : null;
        })
      );
      totals.font = { bold: true, name: theme.body.office };
      totals.eachCell((cell) => {
        cell.border = { top: { style: 'thin', color: { argb: 'FF000000' } } };
      });
    }
    columns.forEach((col, i) => {
      const column = ws.getColumn(i + 1);
      const fmt = numFmt(types[i]!, col.currency);
      if (fmt) column.numFmt = fmt;
      if (['integer', 'number', 'currency', 'percent'].includes(types[i]!))
        column.alignment = { horizontal: 'right' };
      const longest = Math.max(
        col.header.length,
        ...spec.rows.slice(0, 500).map((r) => {
          const v = r[i];
          return v === null || v === undefined ? 0 : String(v).length;
        })
      );
      column.width = col.width ?? Math.min(60, Math.max(8, longest + 2));
    });
    header.eachCell((cell) => (cell.alignment = { vertical: 'middle', wrapText: true }));
    if (spec.rows.length)
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: lastData, column: width } };
    // Zebra rows for readability (not on formulas-only totals).
    for (let r = 2; r <= lastData; r++) {
      if (r % 2 === 1) {
        ws.getRow(r).eachCell({ includeEmpty: true }, (cell) => {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: `FF${bare(theme.colors.tableStripe)}` },
          };
        });
      }
    }
    out.push({ name: ws.name, rows: spec.rows.length, columns: width });
  }
  const data = Buffer.from(await wb.xlsx.writeBuffer());
  return { data, sheets: out, theme, warnings };
}
