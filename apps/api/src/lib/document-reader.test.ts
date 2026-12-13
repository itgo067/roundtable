import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractAttachments } from './attachments';
import { renderDeliverable } from './deliverables/formats';
import {
  DocumentReadError,
  extractDocumentText,
  htmlToText,
  readableExtension,
  safeUnzip,
} from './document-reader';

afterEach(() => {
  delete process.env.CONVERTER_URL;
  vi.unstubAllGlobals();
});

describe('document reader', () => {
  it('reads DOCX headings, lists, tables and footnotes', async () => {
    const { data } = await renderDeliverable('docx', {
      title: 'Informe',
      content:
        '## Ventas\n\n- Norte\n- Sur\n\n| Región | Total |\n|---|---|\n| Norte | 10 |\n\nTexto.[^1]\n\n[^1]: Una nota.',
    });
    const r = await extractDocumentText(data, 'docx');
    expect(r.kind).toBe('text');
    expect(r.text).toContain('# Informe');
    expect(r.text).toContain('## Ventas');
    expect(r.text).toContain('- Norte');
    expect(r.text).toContain('| Región | Total |\n| --- | --- |\n| Norte | 10 |');
    expect(r.text).toContain('1. Una nota.');
  });

  it('reads XLSX sheets as Markdown tables with the sheet names', async () => {
    const { data } = await renderDeliverable('xlsx', {
      sheets: [
        {
          name: 'Ventas',
          columns: [{ header: 'Producto' }, { header: 'Total', type: 'number' }],
          rows: [
            ['A', 1.5],
            ['B', '=1+1'],
          ],
        },
        { name: 'Notas', rows: [['hola']] },
      ],
    });
    const r = await extractDocumentText(data, 'xlsx');
    expect(r).toMatchObject({ kind: 'spreadsheet', parts: 2 });
    expect(r.text).toContain('## Hoja: Ventas');
    expect(r.text).toContain('| Producto | Total |');
    expect(r.text).toContain('| A | 1.5 |');
    expect(r.text).toContain('| B | =1+1 |');
    expect(r.text).toContain('## Hoja: Notas');
  });

  it('reads PPTX slide text and speaker notes', async () => {
    const { data } = await renderDeliverable('pptx', {
      slides: [
        { layout: 'title', title: 'Plan 2027' },
        {
          layout: 'content',
          title: 'Puntos',
          bullets: ['Uno', 'Dos'],
          notes: 'Recordar el presupuesto.',
        },
      ],
    });
    const r = await extractDocumentText(data, 'pptx');
    expect(r).toMatchObject({ kind: 'presentation', parts: 2 });
    expect(r.text).toContain('## Diapositiva 1: Plan 2027');
    expect(r.text).toContain('## Diapositiva 2: Puntos');
    expect(r.text).toContain('- Uno');
    expect(r.text).toContain('Notas del orador: Recordar el presupuesto.');
  });

  it('reads OpenDocument text and spreadsheets', async () => {
    const content = `<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text><text:h text:outline-level="1">Título</text:h><text:p>Hola<text:tab/>mundo</text:p><text:list><text:list-item><text:p>Elemento</text:p></text:list-item></text:list><table:table table:name="T"><table:table-row><table:table-cell><text:p>a</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2"><text:p>b</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`;
    const odt = Buffer.from(
      zipSync({
        mimetype: strToU8('application/vnd.oasis.opendocument.text'),
        'content.xml': strToU8(content),
      })
    );
    const r = await extractDocumentText(odt, 'odt');
    expect(r.text).toContain('## Título');
    expect(r.text).toContain('Hola\tmundo');
    expect(r.text).toContain('- Elemento');
    expect(r.text).toContain('| a | b | b |');
  });

  it('reads EPUB chapters and HTML', async () => {
    const { data } = await renderDeliverable('epub', {
      title: 'Libro',
      content: '# Libro\n\n## Uno\n\nTexto uno.\n\n## Dos\n\nTexto dos.',
    });
    const r = await extractDocumentText(data, 'epub');
    expect(r.text).toContain('Texto uno.');
    expect(r.text).toContain('Texto dos.');
    expect(htmlToText('<h2>T</h2><p>a &amp; b</p><script>x()</script><ul><li>c</li></ul>')).toBe(
      '## T\n\na & b\n\n- c'
    );
  });

  it('keeps LaTeX and plain text as is, and caps very long documents', async () => {
    const tex = '\\section{Intro}\n$$E=mc^2$$';
    expect((await extractDocumentText(Buffer.from(tex), 'tex')).text).toBe(tex);
    const long = await extractDocumentText(Buffer.from('x'.repeat(60_000)), 'txt');
    expect(long.truncated).toBe(true);
    expect(long.text).toMatch(/contenido truncado, 10000 caracteres omitidos/);
  });

  it('refuses zip bombs, too many entries and XML entities', () => {
    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i < 4001; i++) many[`f${i}.xml`] = strToU8('x');
    expect(() => safeUnzip(Buffer.from(zipSync(many, { level: 0 })), () => true)).toThrow(
      DocumentReadError
    );
    const bomb = Buffer.from(
      zipSync({ 'word/document.xml': new Uint8Array(41 * 1024 * 1024) }, { level: 9 })
    );
    expect(bomb.length).toBeLessThan(200_000);
    expect(() => safeUnzip(bomb, () => true)).toThrow(/too large|too compressed/);
    const entity = Buffer.from(
      zipSync({ 'word/document.xml': strToU8('<!DOCTYPE x [<!ENTITY a "aaaa">]><w:document/>') })
    );
    return expect(extractDocumentText(entity, 'docx')).rejects.toThrow(/entity/i);
  });

  it('converts legacy formats through the converter, or says it is unavailable', async () => {
    await expect(extractDocumentText(Buffer.from('legacy'), 'doc')).rejects.toThrow(
      /CONVERTER_URL/
    );
    process.env.CONVERTER_URL = 'http://converter:3000';
    const { data: docx } = await renderDeliverable('docx', {
      content: '## Desde Word 97\n\nTexto.',
    });
    const fetchMock = vi.fn(async () => new Response(new Uint8Array(docx), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await extractDocumentText(Buffer.from('legacy'), 'doc');
    expect(r.text).toContain('Desde Word 97');
    expect(fetchMock.mock.calls[0]![0]).toBe('http://converter:3000/convert?from=doc&to=docx');
  });

  it('detects readable files by extension or MIME type', () => {
    expect(readableExtension('a.DOCX', '')).toBe('docx');
    expect(readableExtension('sin-extension', 'application/vnd.ms-excel')).toBe('xls');
    expect(readableExtension('video.mp4', 'video/mp4')).toBeNull();
  });
});

describe('extractAttachments with documents', () => {
  it('turns uploaded documents into file attachments with extracted text', async () => {
    const { data } = await renderDeliverable('xlsx', {
      sheets: [{ name: 'Datos', rows: [['a', 1]] }],
    });
    const [att, broken] = await extractAttachments([
      {
        originalname: 'datos.xlsx',
        mimetype: 'application/octet-stream',
        buffer: data,
      } as Express.Multer.File,
      {
        originalname: 'roto.docx',
        mimetype: 'application/octet-stream',
        buffer: Buffer.from('no zip'),
      } as Express.Multer.File,
    ]);
    expect(att).toMatchObject({ type: 'file', name: 'datos.xlsx', pageCount: 1 });
    expect(att!.extractedText).toContain('## Hoja: Datos');
    expect(broken!.extractedText).toMatch(/^\(No se pudo leer el contenido de este archivo/);
  });
});
