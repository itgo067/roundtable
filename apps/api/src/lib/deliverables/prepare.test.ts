import { describe, expect, it } from 'vitest';
import { formatCitation, formatReferences } from './citations';
import { inlineText } from './markdown';
import {
  isPlaceholderValue,
  prepareDocument,
  sameTitle,
  stripPlaceholders,
  type PBlock,
} from './prepare';
import { fakeFetchImage } from './test-helpers';
import { selectTheme } from './themes';

const text = (blocks: PBlock[]) =>
  blocks
    .map((b) =>
      'inlines' in b ? inlineText(b.inlines) : b.type === 'figure' ? `[fig ${b.n}]` : b.type
    )
    .join('\n');

describe('prepareDocument', () => {
  it('never repeats the title as the first heading', async () => {
    const doc = await prepareDocument(
      { title: 'Napoleón Bonaparte', content: '# Napoleón Bonaparte\n\n## Introducción\n\nTexto.' },
      { fetchImage: fakeFetchImage() }
    );
    expect(doc.meta.title).toBe('Napoleón Bonaparte');
    expect(doc.report.duplicateTitleRemoved).toBe(true);
    expect(doc.blocks[0]).toMatchObject({ type: 'heading', level: 1, text: 'Introducción' });
    expect(text(doc.blocks)).not.toContain('Napoleón Bonaparte');
  });

  it('takes the title from a leading H1 when none is given', async () => {
    const doc = await prepareDocument({
      content: '# Informe Q3\n\n*Resultados del trimestre*\n\n## Ventas\n\nTexto.',
    });
    expect(doc.meta).toMatchObject({ title: 'Informe Q3', subtitle: 'Resultados del trimestre' });
    expect(doc.report.titleFromContent).toBe(true);
    expect(doc.blocks[0]).toMatchObject({ type: 'heading', text: 'Ventas', level: 1 });
  });

  it('removes blank placeholders and reports them; placeholder cover fields count as absent', async () => {
    const doc = await prepareDocument({
      title: 'Ensayo',
      author: '______',
      institution: '[Nombre de la institución]',
      content:
        'Autor: ______ Institución: ______\n\nFecha: [Fecha de entrega]\n\nTexto real con snake_case y __negrita__.',
    });
    const body = text(doc.blocks);
    expect(body).not.toMatch(/_{3,}/);
    expect(body).not.toMatch(/Autor:|Institución:|\[Fecha/);
    expect(body).toContain('Texto real con snake_case y negrita.');
    expect(doc.report.placeholdersRemoved).toEqual([
      'Autor: ______',
      'Institución: ______',
      '[Fecha de entrega]',
    ]);
    expect(doc.meta.author).toBeUndefined();
    expect(doc.meta.institution).toBeUndefined();
  });

  it('keeps horizontal rules and code untouched by the placeholder filter', () => {
    const src = 'a\n\n___\n\n```\nx = "____"\n```';
    expect(stripPlaceholders(src).text).toBe(src);
    expect(isPlaceholderValue('  ')).toBe(true);
    expect(isPlaceholderValue('Ana Pérez')).toBe(false);
    expect(sameTitle('Informe Q3.', 'informe q3')).toBe(true);
    expect(sameTitle('Informe', 'Otra cosa')).toBe(false);
  });

  it('turns images into numbered figures and reports the ones that failed, never leaving raw Markdown', async () => {
    const calls: string[] = [];
    const doc = await prepareDocument(
      {
        content:
          'Intro.\n\n![Retrato de Napoleón Bonaparte](image:retrato)\n\n![Rota](https://example.com/fail.png)\n\nTexto con ![inline](https://example.com/b.png) imagen.',
        images: [
          {
            id: 'retrato',
            url: 'https://upload.example.org/r.png',
            credit: 'J.-L. David',
            license: 'Dominio público',
          },
        ],
      },
      { fetchImage: fakeFetchImage(calls) }
    );
    const figures = doc.blocks.filter((b) => b.type === 'figure');
    expect(figures.map((f) => (f as { n: number }).n)).toEqual([1, 2]);
    expect(doc.report.imagesEmbedded).toHaveLength(2);
    expect(doc.report.imagesFailed).toEqual([
      { url: 'https://example.com/fail.png', reason: 'the server answered HTTP 404' },
    ]);
    const first = figures[0] as Extract<PBlock, { type: 'figure' }>;
    expect(inlineText(first.caption)).toBe('Retrato de Napoleón Bonaparte');
    expect(inlineText(first.credit!)).toBe('Fuente: J.-L. David, Dominio público');
    expect(text(doc.blocks)).not.toMatch(/!\[|\]\(/);
    expect(calls).toEqual([
      'https://upload.example.org/r.png',
      'https://example.com/fail.png',
      'https://example.com/b.png',
    ]);
  });

  it('caps the number of images per document', async () => {
    const content = Array.from(
      { length: 14 },
      (_, i) => `![img ${i}](https://example.com/${i}.png)`
    ).join('\n\n');
    const doc = await prepareDocument({ content }, { fetchImage: fakeFetchImage() });
    expect(doc.report.imagesEmbedded).toHaveLength(12);
    expect(doc.report.imagesFailed).toHaveLength(2);
  });

  it('renders charts as figures', async () => {
    const doc = await prepareDocument({
      content: '![Ventas](chart:v)',
      charts: [
        { id: 'v', type: 'bar', labels: ['a', 'b'], series: [{ name: 'S', values: [1, 2] }] },
      ],
    });
    const fig = doc.blocks[0] as Extract<PBlock, { type: 'figure' }>;
    expect(fig.asset.kind).toBe('chart');
    expect(fig.asset.data.toString()).toContain('<svg');
  });

  it('resolves citations into APA in-text citations and a reference list; numbers footnotes', async () => {
    const doc = await prepareDocument({
      content: 'Dato [@tulard, p. 12] y otro [@a; @b].[^n]\n\nFalta [@nadie].\n\n[^n]: Una nota.',
      references: [
        {
          id: 'tulard',
          authors: ['Tulard, Jean'],
          year: 1977,
          title: 'Napoléon',
          publisher: 'Fayard',
        },
        {
          id: 'a',
          authors: ['García, Ana', 'Pérez, Luis'],
          year: 2020,
          title: 'Uno',
          container: 'Revista',
          volume: '3',
          issue: '2',
          pages: '1-9',
          doi: '10.1/x',
        },
        {
          id: 'b',
          authors: ['López, M.', 'Ruiz, P.', 'Díaz, Q.'],
          year: 2021,
          title: 'Dos',
          url: 'https://example.com',
        },
      ],
    });
    const body = text(doc.blocks);
    expect(body).toContain(
      'Dato (Tulard, 1977, p. 12) y otro (García y Pérez, 2020; López et al., 2021).1'
    );
    expect(body).not.toContain('[@');
    expect(doc.report.unresolvedCitations).toEqual(['nadie']);
    expect(doc.footnotes).toEqual([{ id: 'n', n: 1, inlines: [{ text: 'Una nota.' }] }]);
    const refs = doc.blocks.find((b) => b.type === 'references') as Extract<
      PBlock,
      { type: 'references' }
    >;
    expect(refs.items.map((r) => inlineText(r.runs))).toEqual([
      'García, A., y Pérez, L. (2020). Uno. Revista, 3(2), 1-9. https://doi.org/10.1/x',
      'López, M., Ruiz, P., y Díaz, Q. (2021). Dos. https://example.com',
      'Tulard, J. (1977). Napoléon. Fayard.',
    ]);
    // Book titles are italic in APA.
    expect(refs.items[2]!.runs.find((r) => r.text === 'Napoléon')?.italic).toBe(true);
    // Academic theme is chosen automatically for cited documents.
    expect(doc.theme.id).toBe('academico');
  });

  it('formats APA details: English ampersand, et al., a/b suffixes and n.d.', () => {
    const refs = formatReferences(
      [
        { id: 'x', authors: ['Smith, John'], year: 2020, title: 'A' },
        { id: 'y', authors: ['Smith, John'], year: 2020, title: 'B' },
        { id: 'z', authors: ['World Health Organization'], title: 'Report', type: 'report' },
      ],
      'en'
    );
    const map = new Map(refs.map((r) => [r.id, r] as const));
    expect(formatCitation([{ id: 'x' }, { id: 'y' }], map).text).toBe(
      '(Smith, 2020a; Smith, 2020b)'
    );
    expect(formatCitation([{ id: 'z' }], map).text).toBe('(World Health Organization, n.d.)');
  });
});

describe('selectTheme', () => {
  it('uses the explicit theme, then the document type, then citations, then the family default', () => {
    expect(selectTheme({ theme: 'minimal', documentType: 'academic' }).id).toBe('minimal');
    expect(selectTheme({ documentType: 'academic' }).id).toBe('academico');
    expect(selectTheme({ documentType: 'report' }).id).toBe('moderno');
    expect(selectTheme({ documentType: 'letter' }).id).toBe('clasico');
    expect(selectTheme({ hasCitations: true }).id).toBe('academico');
    expect(selectTheme({ family: 'presentation' }).id).toBe('moderno');
    expect(selectTheme({}).id).toBe('clasico');
  });
});
