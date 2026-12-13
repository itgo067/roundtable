import { unzipSync, strFromU8 } from 'fflate';
import PDFDocument from 'pdfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DeliverableInputError,
  DeliverableUnavailableError,
  extensionFor,
  maxFileBytes,
  renderDeliverable,
  sanitizeFilename,
  unavailableFormats,
  userQuotaBytes,
} from './formats';
import { toWinAnsi } from './render-pdf';
import { fakeFetchImage, pdfText } from './test-helpers';

const REPORT = [
  '# Informe trimestral',
  '',
  'Autor: ______ Institución: ______',
  '',
  '## Resumen',
  '',
  'Año **2026**: crecimiento del *12 %* — según [fuente](https://example.com).',
  '',
  '![Retrato de Napoleón Bonaparte](https://example.com/retrato.png)',
  '',
  '![Imagen rota](https://example.com/fail.png)',
  '',
  '- Ventas',
  '- Márgenes',
  '',
  '1. Paso uno',
  '2. Paso dos',
  '',
  '> [!WARNING]',
  '> Revisar los márgenes.',
  '',
  '| Región | Total |',
  '|---|---|',
  '| Norte | 10 |',
  '',
  'Una fórmula $E = mc^2$ y una nota.[^1]',
  '',
  '```',
  'x = 1',
  '```',
  '',
  '[^1]: Nota al pie.',
].join('\n');

const opts = { fetchImage: fakeFetchImage() };
const ENV = [
  'GOTENBERG_URL',
  'CONVERTER_URL',
  'LATEX_URL',
  'DELIVERABLE_MAX_BYTES',
  'DELIVERABLE_USER_QUOTA_BYTES',
];

function tinyPdf(): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.text('pdf');
    doc.end();
  });
}

function unzipText(buf: Buffer): Record<string, string> {
  const files = unzipSync(new Uint8Array(buf));
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v)]));
}

afterEach(() => {
  for (const k of ENV) delete process.env[k];
  vi.unstubAllGlobals();
});

describe('text and data formats', () => {
  it('stores text formats as UTF-8 (CSV with a BOM, TSV from sheets)', async () => {
    expect((await renderDeliverable('md', { content: '# Hola ñ' })).data.toString('utf8')).toBe(
      '# Hola ñ'
    );
    const csv = (await renderDeliverable('csv', { content: 'a,b\n1,2' })).data;
    expect(csv.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const tsv = (
      await renderDeliverable('tsv', {
        sheets: [
          { name: 'x', columns: [{ header: 'a' }, { header: 'b' }], rows: [[1, 'dos\ttres']] },
        ],
      })
    ).data;
    expect(tsv.toString('utf8')).toBe('a\tb\n1\tdos tres\n');
    await expect(renderDeliverable('txt', {})).rejects.toBeInstanceOf(DeliverableInputError);
  });

  it('pretty-prints JSON, validates XML and YAML', async () => {
    expect((await renderDeliverable('json', { content: '{"a":[1,2]}' })).data.toString()).toBe(
      '{\n  "a": [\n    1,\n    2\n  ]\n}\n'
    );
    await expect(renderDeliverable('json', { content: '{oops' })).rejects.toBeInstanceOf(
      DeliverableInputError
    );
    expect(
      (await renderDeliverable('xml', { content: '<a><b>1</b></a>' })).data.toString()
    ).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<a>/);
    await expect(renderDeliverable('xml', { content: '<a><b></a>' })).rejects.toBeInstanceOf(
      DeliverableInputError
    );
    await expect(renderDeliverable('yaml', { content: 'a:\n\tb: 1' })).rejects.toBeInstanceOf(
      DeliverableInputError
    );
  });

  it('writes iCalendar events in UTC from the user time zone, with escaping and reminders', async () => {
    const ics = (
      await renderDeliverable('ics', {
        events: [
          {
            title: 'Revisión, comité; Q4',
            start: '2026-12-01T10:00',
            end: '2026-12-01T11:30',
            timezone: 'America/Guayaquil',
            reminderMinutes: 15,
          },
        ],
      })
    ).data.toString();
    expect(ics).toContain('DTSTART:20261201T150000Z');
    expect(ics).toContain('DTEND:20261201T163000Z');
    expect(ics).toContain('SUMMARY:Revisión\\, comité\\; Q4');
    expect(ics).toContain('TRIGGER:-PT15M');
    expect(ics.split('\r\n')[0]).toBe('BEGIN:VCALENDAR');
    const allDay = (
      await renderDeliverable('ics', { events: [{ title: 'Feriado', start: '2026-12-25' }] })
    ).data.toString();
    expect(allDay).toContain('DTSTART;VALUE=DATE:20261225');
    expect(allDay).toContain('DTEND;VALUE=DATE:20261226');
    await expect(renderDeliverable('ics', { events: [] })).rejects.toBeInstanceOf(
      DeliverableInputError
    );
  });

  it('writes vCards', async () => {
    const vcf = (
      await renderDeliverable('vcf', {
        contacts: [
          { name: 'Ana María Pérez', emails: ['ana@example.com'], phones: ['+593 99 123 4567'] },
        ],
      })
    ).data.toString();
    expect(vcf).toContain('FN:Ana María Pérez');
    expect(vcf).toContain('N:Pérez;Ana María;;;');
    expect(vcf).toContain('TEL;VALUE=uri;TYPE=voice:tel:+593991234567');
  });

  it('keeps raw HTML and renders Markdown HTML as a themed, self-contained page', async () => {
    const full = '<!doctype html><html><body>x</body></html>';
    expect((await renderDeliverable('html', { content: full })).data.toString()).toBe(full);
    const frag = (
      await renderDeliverable('html', { content: '<p>hi</p>', title: 'A <b> title' })
    ).data.toString();
    expect(frag).toContain('<title>A &lt;b&gt; title</title>');
    const md = await renderDeliverable('html', { content: REPORT }, opts);
    const html = md.data.toString();
    expect(html).toContain('<h1 class="title">Informe trimestral</h1>');
    expect(html).not.toMatch(/<h1 id="h-\d+">Informe trimestral/);
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).toContain('<math');
    expect(html).not.toMatch(/!\[|_{4,}|<script/);
  });

  it('draws charts as SVG; PNG needs the document service', async () => {
    const chart = {
      id: 'c',
      type: 'line' as const,
      title: 'Ventas',
      labels: ['a', 'b'],
      series: [{ name: 'S', values: [1, 3] }],
    };
    const svg = (await renderDeliverable('svg', { charts: [chart] })).data.toString();
    expect(svg).toMatch(/^<svg[^>]+viewBox="0 0 960 540"/);
    expect(svg).toContain('Ventas');
    await expect(renderDeliverable('png', { charts: [chart] })).rejects.toBeInstanceOf(
      DeliverableUnavailableError
    );
  });

  it('bundles several files in a zip', async () => {
    const r = await renderDeliverable(
      'zip',
      {},
      {
        files: [
          { filename: 'a.md', format: 'md', content: '# a' },
          { filename: 'b', format: 'csv', content: 'x,y' },
        ],
      }
    );
    expect(Object.keys(unzipText(r.data))).toEqual(['a.md', 'b.csv']);
    await expect(renderDeliverable('zip', {}, { files: [] })).rejects.toBeInstanceOf(
      DeliverableInputError
    );
  });
});

describe('PDF (pdfkit fallback, no GOTENBERG_URL)', () => {
  it('prints the title once, drops placeholders, embeds images and reports failures', async () => {
    const r = await renderDeliverable('pdf', { content: REPORT }, opts);
    expect(r.data.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(r.info.renderer).toBe('pdfkit');
    expect(r.info.pages).toBeGreaterThanOrEqual(2);
    const text = await pdfText(r.data);
    expect(text.match(/Informe trimestral/g)).toHaveLength(1);
    expect(text).not.toMatch(/_{3,}|Autor:|Institución:|!\[|\]\(/);
    expect(text).toContain('Figura 1. Retrato de Napoleón Bonaparte');
    expect(text).toContain('Año');
    expect(text).toContain('Norte');
    expect(text).toContain('Nota al pie.');
    expect(r.info.images).toEqual({
      embedded: [{ figure: 1, kind: 'image', url: 'https://example.com/retrato.png' }],
      failed: [{ url: 'https://example.com/fail.png', reason: 'the server answered HTTP 404' }],
    });
    expect(r.info.removedPlaceholders).toEqual(['Autor: ______', 'Institución: ______']);
    expect(r.info.warnings.join(' ')).toMatch(/equations are shown as LaTeX source/);
    // Theme fonts are embedded instead of plain Helvetica.
    const raw = r.data.toString('latin1');
    expect(raw).not.toContain('/Helvetica');
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+Lora/);
  });

  it('switches to Noto for Cyrillic and Chinese text', async () => {
    const md = '# Отчёт 报告\n\nПривет, мир! 你好，世界。 canción';
    const r = await renderDeliverable('pdf', { content: md });
    const raw = r.data.toString('latin1');
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSans-/);
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSansSC/);
    const text = await pdfText(r.data);
    expect(text).toContain('Привет');
    expect(text).toContain('你好');
  });

  it('adds a contents page with page numbers and an APA reference list', async () => {
    const r = await renderDeliverable('pdf', {
      title: 'Ensayo',
      toc: true,
      content: '## Uno\n\nTexto [@a].\n\n## Dos\n\nMás texto.',
      references: [
        { id: 'a', authors: ['Tulard, Jean'], year: 1977, title: 'Napoléon', publisher: 'Fayard' },
      ],
    });
    const text = await pdfText(r.data);
    expect(text).toContain('Contenido');
    expect(text).toContain('Texto (Tulard, 1977).');
    expect(text).toContain('Tulard, J. (1977). Napoléon. Fayard.');
    expect(r.info.theme).toBe('academico');
    expect(r.info.citations).toEqual({ references: 1, unresolved: [] });
  });
});

describe('PDF through Gotenberg (mocked)', () => {
  it('sends sanitized print HTML with fonts and images, renders the cover apart and merges', async () => {
    process.env.GOTENBERG_URL = 'http://gotenberg:3000';
    const pdf = await tinyPdf();
    const calls: Array<{ url: string; files: Map<string, string>; fields: Map<string, string> }> =
      [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body: FormData }) => {
        const files = new Map<string, string>();
        const fields = new Map<string, string>();
        for (const [k, v] of init.body.entries()) {
          if (typeof v === 'string') fields.set(k, v);
          else
            files.set(
              (v as File).name,
              Buffer.from(await (v as Blob).arrayBuffer()).toString('latin1')
            );
        }
        calls.push({ url, files, fields });
        return new Response(new Uint8Array(pdf), { status: 200 });
      })
    );
    const r = await renderDeliverable('pdf', { content: REPORT, theme: 'roundtable' }, opts);
    expect(r.info.renderer).toBe('gotenberg');
    expect(calls.map((c) => c.url)).toEqual([
      'http://gotenberg:3000/forms/chromium/convert/html',
      'http://gotenberg:3000/forms/chromium/convert/html',
      'http://gotenberg:3000/forms/pdfengines/merge',
    ]);
    const body = calls[0]!;
    const html = body.files.get('index.html')!;
    expect(Buffer.from(html, 'latin1').toString('utf8')).not.toMatch(
      /<h\d[^>]*>(<span[^>]*>[^<]*<\/span>)?Informe trimestral/
    );
    expect(html).toContain('<img src="img-1.png"');
    expect(html).not.toMatch(/!\[|<script/);
    expect(body.files.has('img-1.png')).toBe(true);
    expect(body.files.has('onest-latin-400-normal.woff')).toBe(true);
    expect(body.files.get('footer.html')).toContain('pageNumber');
    expect(body.fields.get('preferCssPageSize')).toBe('true');
    // The cover is rendered without the page-number footer.
    expect(calls[1]!.files.has('footer.html')).toBe(false);
    expect(Buffer.from(calls[1]!.files.get('index.html')!, 'latin1').toString('utf8')).toContain(
      'Informe trimestral'
    );
  });

  it('falls back to pdfkit when Gotenberg is down, and says so', async () => {
    process.env.GOTENBERG_URL = 'http://gotenberg:3000';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      })
    );
    const r = await renderDeliverable('pdf', { content: '## Hola\n\nTexto.' });
    expect(r.info.renderer).toBe('pdfkit');
    expect(r.info.warnings.join(' ')).toMatch(/typesetting service failed/);
  });
});

describe('office formats', () => {
  it('renders DOCX with styles, cover, contents field, footnotes, images and captions', async () => {
    const r = await renderDeliverable('docx', { content: REPORT, toc: true }, opts);
    const files = unzipSync(new Uint8Array(r.data));
    const xml = strFromU8(files['word/document.xml']!);
    expect(xml).toContain('Informe trimestral');
    expect(xml.match(/Informe trimestral/g)).toHaveLength(1);
    expect(xml).toContain('TOC \\h \\o &quot;1-2&quot;');
    expect(xml).toContain('Figura 1. ');
    expect(xml).not.toMatch(/_{3,}|Autor:/);
    expect(Object.keys(files).some((f) => f.startsWith('word/media/'))).toBe(true);
    expect(strFromU8(files['word/footnotes.xml']!)).toContain('Nota al pie.');
    expect(strFromU8(files['word/styles.xml']!)).toContain('Georgia');
    expect(r.info.images?.failed).toHaveLength(1);
  });

  it('builds PPTX decks from slides (notes, images) or from Markdown', async () => {
    const r = await renderDeliverable(
      'pptx',
      {
        title: 'Plan',
        images: [{ id: 'p', url: 'https://example.com/p.png' }],
        slides: [
          { layout: 'title', title: 'Plan 2027', subtitle: 'Comité' },
          { layout: 'content', title: 'Puntos', bullets: ['Uno', 'Dos'], notes: 'Decir esto.' },
          { layout: 'image', title: 'Foto', image: 'image:p', caption: 'Pie' },
          { layout: 'two-column', title: 'A/B', left: 'A', right: 'B' },
          { layout: 'quote', quote: 'Cita', attribution: 'Autor' },
          { layout: 'section', title: 'Cierre' },
        ],
      },
      opts
    );
    expect(r.info.slides).toBe(6);
    expect(r.info.theme).toBe('moderno');
    const files = unzipSync(new Uint8Array(r.data));
    const slides = Object.keys(files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
    expect(slides).toHaveLength(6);
    expect(
      Object.keys(files).some(
        (f) => f.startsWith('ppt/notesSlides/') && strFromU8(files[f]!).includes('Decir esto.')
      )
    ).toBe(true);
    expect(Object.keys(files).some((f) => f.startsWith('ppt/media/'))).toBe(true);
    const fromMd = await renderDeliverable('pptx', {
      content: '# Deck\n\n## Uno\n\n- a\n- b\n\nNotas: hablar\n\n## Dos\n\n> Gran frase — Alguien',
    });
    expect(fromMd.info.slides).toBe(3);
  });

  it('builds XLSX with typed columns, formulas, frozen header, totals and several sheets', async () => {
    const r = await renderDeliverable('xlsx', {
      sheets: [
        {
          name: 'Ventas/2026',
          columns: [
            { header: 'Producto' },
            { header: 'Unidades', type: 'integer' },
            { header: 'Precio', type: 'currency', currency: 'USD' },
            { header: 'Total', type: 'currency' },
            { header: 'Margen', type: 'percent' },
          ],
          rows: [
            ['A', 2, 10.5, '=B2*C2', '35%'],
            ['B', 3, '1.200,50', '=B3*C3', 0.2],
          ],
          totals: true,
        },
        { name: 'Notas', rows: [['x']] },
      ],
    });
    expect(r.info.sheets).toEqual([
      { name: 'Ventas 2026', rows: 2, columns: 5 },
      { name: 'Notas', rows: 1, columns: 1 },
    ]);
    expect(r.info.warnings[0]).toMatch(/renamed/);
    const files = unzipText(r.data);
    const sheet = files['xl/worksheets/sheet1.xml']!;
    expect(sheet).toContain('<f>B2*C2</f>');
    expect(sheet).toContain('<f>SUM(D2:D3)</f>');
    expect(sheet).toMatch(/state="frozen"/);
    expect(sheet).toContain('<v>1200.5</v>');
    expect(sheet).toContain('<v>0.35</v>');
    expect(sheet).toContain('autoFilter');
    expect(files['xl/styles.xml']).toContain('0.0%');
    const csv = await renderDeliverable('xlsx', { content: 'a;b\n1;2' });
    expect(csv.info.sheets).toEqual([{ name: 'Hoja 1', rows: 1, columns: 2 }]);
  });

  it('converts to legacy / OpenDocument formats only through the converter service', async () => {
    await expect(renderDeliverable('doc', { content: 'x' })).rejects.toThrow(/conversion service/);
    expect(unavailableFormats()).toEqual(
      expect.arrayContaining(['doc', 'xls', 'ppt', 'odt', 'png'])
    );
    process.env.CONVERTER_URL = 'http://converter:3000';
    const fetchMock = vi.fn(
      async () => new Response(new Uint8Array(Buffer.from('DOCBYTES')), { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const r = await renderDeliverable('doc', { content: '## Hola' });
    expect(r.data.toString()).toBe('DOCBYTES');
    expect(r.info.renderer).toBe('docx+converter');
    expect(fetchMock.mock.calls[0]![0]).toBe('http://converter:3000/convert?from=docx&to=doc');
    expect(unavailableFormats()).not.toContain('doc');
  });
});

describe('EPUB and LaTeX', () => {
  it('writes an EPUB 3 package with chapters, navigation and images', async () => {
    const r = await renderDeliverable('epub', { content: REPORT }, opts);
    const files = unzipSync(new Uint8Array(r.data));
    const names = Object.keys(files);
    expect(names[0]).toBe('mimetype');
    expect(strFromU8(files.mimetype!)).toBe('application/epub+zip');
    expect(names).toEqual(
      expect.arrayContaining([
        'META-INF/container.xml',
        'OEBPS/content.opf',
        'OEBPS/nav.xhtml',
        'OEBPS/chapter-1.xhtml',
        'OEBPS/img-1.png',
      ])
    );
    expect(strFromU8(files['OEBPS/chapter-1.xhtml']!)).toMatch(/<img [^>]*\/>/);
  });

  it('writes compilable LaTeX with biblatex citations, real footnotes, equations and the .bib', async () => {
    const input = {
      title: 'Artículo',
      content:
        '## Intro\n\nTexto 50 % & más [@a, p. 3].[^n]\n\n$$\\int_0^1 x\\,dx$$\n\n[^n]: Nota.',
      references: [
        {
          id: 'a',
          authors: ['García, Ana', 'World Health Organization'],
          year: 2020,
          title: 'Uno',
          container: 'Revista',
          volume: '3',
        },
      ],
    };
    const tex = (await renderDeliverable('tex', input)).data.toString();
    expect(tex).toContain('\\begin{filecontents*}[overwrite]{references.bib}');
    expect(tex).toContain('@article{a,');
    expect(tex).toContain('author = {García, Ana and {World Health Organization}}');
    expect(tex).toContain('Texto 50 \\% \\& más \\parencite[p. 3]{a}.\\footnote{Nota.}');
    expect(tex).toContain('\\begin{equation}\n\\int_0^1 x\\,dx\n\\end{equation}');
    expect(tex).toContain('\\usepackage[style=apa,backend=biber]{biblatex}');
    expect(tex).toContain('\\printbibliography');
    expect(tex).not.toMatch(/\\write18|shell-escape/);
    const zip = unzipText((await renderDeliverable('latex', input)).data);
    expect(Object.keys(zip).sort()).toEqual(['main.tex', 'references.bib']);
    expect(extensionFor('latex')).toBe('zip');
    await expect(renderDeliverable('pdf', input, { engine: 'latex' })).rejects.toBeInstanceOf(
      DeliverableUnavailableError
    );
  });

  it('compiles through the LaTeX service when configured', async () => {
    process.env.LATEX_URL = 'http://latex:3000';
    const pdf = await tinyPdf();
    const fetchMock = vi.fn(async () => new Response(new Uint8Array(pdf), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await renderDeliverable('pdf', { content: '## A\n\n$x$' }, { engine: 'latex' });
    expect(r.info).toMatchObject({ renderer: 'latex', pages: 1 });
    expect(fetchMock.mock.calls[0]![0]).toBe('http://latex:3000/compile');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: 'LaTeX compilation failed. ! Undefined control sequence.' },
          { status: 422 }
        )
      )
    );
    await expect(
      renderDeliverable('pdf', { content: '$\\foo$' }, { engine: 'latex' })
    ).rejects.toThrow(/did not compile: .*Undefined control sequence/);
  });
});

describe('limits and names', () => {
  it('reads the size limits from the environment', () => {
    expect(maxFileBytes()).toBe(10 * 1024 * 1024);
    expect(userQuotaBytes()).toBe(100 * 1024 * 1024);
    process.env.DELIVERABLE_MAX_BYTES = '1000';
    process.env.DELIVERABLE_USER_QUOTA_BYTES = 'nope';
    expect(maxFileBytes()).toBe(1000);
    expect(userQuotaBytes()).toBe(100 * 1024 * 1024);
  });

  it('sanitizeFilename forces the extension and strips path and reserved characters', () => {
    expect(sanitizeFilename('../../etc/passwd', 'txt')).toBe('passwd.txt');
    expect(sanitizeFilename('report.PDF', 'pdf')).toBe('report.pdf');
    expect(sanitizeFilename('report.md', 'pdf')).toBe('report.md.pdf');
    expect(sanitizeFilename('a<b>:c"d|e?f*\u0000g', 'csv')).toBe('abcdefg.csv');
    expect(sanitizeFilename('...', 'json')).toBe('file.json');
    expect(sanitizeFilename('x'.repeat(300), 'md')).toHaveLength(120);
    expect(sanitizeFilename('Informe año.docx', 'docx')).toBe('Informe año.docx');
    expect(sanitizeFilename('proyecto', 'latex')).toBe('proyecto.zip');
  });

  it('toWinAnsi keeps Latin-1/cp1252 and maps or replaces the rest', () => {
    expect(toWinAnsi('Ñandú “café” – 5 €')).toBe('Ñandú “café” – 5 €');
    expect(toWinAnsi('a → b ≥ c')).toBe('a -> b >= c');
    expect(toWinAnsi('漢')).toBe('?');
  });
});
