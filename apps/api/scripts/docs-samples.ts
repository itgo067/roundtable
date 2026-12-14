/**
 * End-to-end samples of the document engine (manual review, not CI).
 *
 *   GOTENBERG_URL=http://127.0.0.1:3999 CONVERTER_URL=http://127.0.0.1:3998 \
 *   LATEX_URL=http://127.0.0.1:3997 pnpm --filter @chat/api exec tsx scripts/docs-samples.ts
 *
 * Writes every family to apps/api/.review/docs-samples/ (gitignored) and prints
 * the produced report of each. Needs network for the Wikimedia images.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderDeliverable,
  sanitizeFilename,
  type DeliverableFormat,
  type RenderOptions,
} from '../src/lib/deliverables/formats';
import type { DeliverableInput } from '../src/lib/deliverables/spec';
import { extractDocumentText } from '../src/lib/document-reader';

const OUT = join(__dirname, '..', '.review', 'docs-samples');

const ACADEMIC: DeliverableInput = {
  title: 'Napoleón Bonaparte y la construcción del Estado moderno',
  subtitle: 'Reformas administrativas, Código Civil e imagen pública (1799-1815)',
  date: '8 de noviembre de 2026',
  documentType: 'academic',
  toc: true,
  language: 'es',
  images: [
    {
      id: 'retrato',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/50/Jacques-Louis_David_-_The_Emperor_Napoleon_in_His_Study_at_the_Tuileries_-_Google_Art_Project.jpg/960px-Jacques-Louis_David_-_The_Emperor_Napoleon_in_His_Study_at_the_Tuileries_-_Google_Art_Project.jpg',
      caption: 'El emperador Napoleón en su estudio de las Tullerías (Jacques-Louis David, 1812)',
      credit: 'Jacques-Louis David, National Gallery of Art, vía Wikimedia Commons',
      license: 'Dominio público',
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Jacques-Louis_David_-_The_Emperor_Napoleon_in_His_Study_at_the_Tuileries_-_Google_Art_Project.jpg',
    },
    {
      id: 'alpes',
      url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/3/31/David_-_Napoleon_crossing_the_Alps_-_Malmaison1.jpg/960px-David_-_Napoleon_crossing_the_Alps_-_Malmaison1.jpg',
      caption: 'Napoleón cruzando los Alpes (Jacques-Louis David, 1801)',
      credit: 'Jacques-Louis David, Château de Malmaison, vía Wikimedia Commons',
      license: 'Dominio público',
    },
  ],
  charts: [
    {
      id: 'campanas',
      type: 'bar',
      title: 'Batallas principales por año',
      labels: ['1805', '1806', '1807', '1809', '1812', '1813'],
      series: [{ name: 'Batallas', values: [3, 2, 2, 3, 2, 4] }],
      yLabel: 'Número de batallas',
    },
  ],
  references: [
    {
      id: 'tulard',
      type: 'book',
      authors: ['Tulard, Jean'],
      year: 1977,
      title: 'Napoléon ou le mythe du sauveur',
      publisher: 'Fayard',
    },
    {
      id: 'roberts',
      type: 'book',
      authors: ['Roberts, Andrew'],
      year: 2014,
      title: 'Napoleon: A life',
      publisher: 'Viking',
    },
    {
      id: 'woloch',
      type: 'article',
      authors: ['Woloch, Isser'],
      year: 1986,
      title: 'Napoleonic conscription: State power and civil society',
      container: 'Past & Present',
      volume: '111',
      issue: '1',
      pages: '101-129',
      doi: '10.1093/past/111.1.101',
    },
  ],
  content: `# Napoleón Bonaparte y la construcción del Estado moderno

Autor: ______ Institución: ______

## Introducción

Napoleón Bonaparte (1769-1821) transformó la administración francesa y dejó instituciones que sobreviven hasta hoy [@tulard]. Este trabajo analiza tres ejes: la centralización administrativa, el Código Civil y la construcción de su imagen pública[^1].

![Retrato de Napoleón Bonaparte](image:retrato)

## Reformas administrativas

La creación de los prefectos en 1800 concentró la autoridad en París. La recaudación mejoró de forma sostenida, y el reclutamiento se volvió sistemático [@woloch, p. 104].

> [!NOTE]
> Los prefectos respondían directamente al Ministerio del Interior.

| Reforma | Año | Efecto principal |
|---|---|---|
| Prefectos | 1800 | Centralización territorial |
| Banco de Francia | 1800 | Estabilidad monetaria |
| Código Civil | 1804 | Igualdad ante la ley |
| Universidad imperial | 1808 | Educación uniforme |

## El Código Civil

El Código de 1804 unificó el derecho privado. Si $n$ es el número de costumbres regionales previas, el código redujo el sistema a una sola norma: $$\\lim_{n \\to \\infty} \\frac{1}{n} = 0$$

## Imagen pública y propaganda

La pintura oficial fue una herramienta política [@roberts].

![Napoleón cruzando los Alpes](image:alpes)

![Batallas por año](chart:campanas)

## Conclusiones

El legado institucional napoleónico combina modernización y autoritarismo [@tulard; @roberts].

[^1]: La bibliografía sobre su imagen es extensa; aquí se citan obras de síntesis.
`,
};

const SHEETS: DeliverableInput = {
  title: 'Presupuesto 2027',
  sheets: [
    {
      name: 'Presupuesto',
      columns: [
        { header: 'Partida', type: 'text' },
        { header: 'Cantidad', type: 'integer' },
        { header: 'Precio unitario', type: 'currency', currency: 'USD' },
        { header: 'Total', type: 'currency', currency: 'USD' },
        { header: 'Margen', type: 'percent' },
        { header: 'Fecha', type: 'date' },
      ],
      rows: [
        ['Licencias', 12, 49.9, '=B2*C2', 0.35, '2027-01-15'],
        ['Servidores', 3, 220, '=B3*C3', 0.2, '2027-02-01'],
        ['Soporte', 1, 1500, '=B4*C4', 0.4, '2027-03-10'],
      ],
      totals: true,
    },
    {
      name: 'Supuestos',
      columns: [{ header: 'Supuesto' }, { header: 'Valor' }],
      rows: [
        ['Tipo de cambio', 1],
        ['Inflación', '3.5%'],
      ],
    },
  ],
};

const DECK: DeliverableInput = {
  title: 'Plan de lanzamiento 2027',
  subtitle: 'Propuesta para el comité',
  date: 'Noviembre de 2026',
  images: ACADEMIC.images,
  charts: ACADEMIC.charts,
  slides: [
    {
      layout: 'title',
      title: 'Plan de lanzamiento 2027',
      subtitle: 'Propuesta para el comité',
      notes: 'Saludo y objetivo de la reunión.',
    },
    { layout: 'section', title: 'Contexto' },
    {
      layout: 'content',
      title: 'Qué cambia',
      bullets: [
        '**Mercado**: demanda creciente en la región',
        'Competencia fragmentada',
        '  Tres actores con más del 10 %',
        'Ventana de 9 meses',
      ],
      notes: 'Enfatizar la ventana.',
    },
    {
      layout: 'image',
      title: 'Referencia histórica',
      image: 'image:alpes',
      caption: 'Liderazgo y narrativa',
    },
    {
      layout: 'content',
      title: 'Tracción',
      body: 'Crecimiento sostenido en los últimos seis trimestres.',
      image: 'chart:campanas',
    },
    {
      layout: 'two-column',
      title: 'Opciones',
      left: '**Opción A**\n\n- Menor costo\n- Lanzamiento en marzo',
      right: '**Opción B**\n\n- Mayor alcance\n- Lanzamiento en junio',
    },
    {
      layout: 'quote',
      quote: 'La estrategia sin ejecución es solo una intención.',
      attribution: 'Equipo de producto',
    },
  ],
};

async function save(
  name: string,
  format: DeliverableFormat,
  input: DeliverableInput,
  opts: RenderOptions = {}
) {
  try {
    const { data, info } = await renderDeliverable(format, input, opts);
    const file = join(OUT, sanitizeFilename(name, format));
    writeFileSync(file, data);
    const brief = {
      ...info,
      images: info.images
        ? { embedded: info.images.embedded.length, failed: info.images.failed }
        : undefined,
    };
    console.warn(`OK ${file} (${data.length} bytes)`, JSON.stringify(brief));
  } catch (err) {
    console.warn(`FAIL ${name}.${format}: ${(err as Error).message}`);
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  await save('academico-napoleon', 'pdf', ACADEMIC);
  const gotenberg = process.env.GOTENBERG_URL;
  delete process.env.GOTENBERG_URL;
  await save('academico-napoleon-fallback-pdfkit', 'pdf', ACADEMIC);
  process.env.GOTENBERG_URL = gotenberg;
  await save('informe-moderno', 'pdf', {
    ...ACADEMIC,
    theme: 'moderno',
    documentType: 'report',
    references: ACADEMIC.references,
  });
  await save('informe-roundtable', 'pdf', { ...ACADEMIC, theme: 'roundtable' });
  await save('informe-clasico', 'pdf', { ...ACADEMIC, theme: 'clasico', toc: false });
  await save('informe-minimal', 'pdf', { ...ACADEMIC, theme: 'minimal', toc: false });
  await save('academico-napoleon', 'docx', ACADEMIC);
  await save('academico-napoleon', 'doc', ACADEMIC);
  await save('academico-napoleon', 'odt', ACADEMIC);
  await save('academico-napoleon', 'rtf', ACADEMIC);
  await save('academico-napoleon', 'epub', ACADEMIC);
  await save('academico-napoleon', 'html', ACADEMIC);
  await save('presupuesto', 'xlsx', SHEETS);
  await save('presupuesto', 'xls', SHEETS);
  await save('presupuesto', 'ods', SHEETS);
  await save('lanzamiento', 'pptx', DECK);
  await save('lanzamiento', 'ppt', DECK);
  await save('lanzamiento', 'odp', DECK);
  await save('lanzamiento-deck', 'pdf', DECK);
  await save('reunion', 'ics', {
    events: [
      {
        title: 'Revisión del plan, comité',
        start: '2026-12-01T10:00',
        end: '2026-12-01T11:30',
        timezone: 'America/Guayaquil',
        location: 'Sala 3, Quito',
        description: 'Revisar opciones A y B.',
        reminderMinutes: 30,
      },
    ],
  });
  await save('contacto', 'vcf', {
    contacts: [
      {
        name: 'Ana María Pérez',
        organization: 'Ejemplo S.A.',
        emails: ['ana@example.com'],
        phones: ['+593 99 123 4567'],
      },
    ],
  });
  await save('batallas', 'png', { charts: ACADEMIC.charts });
  await save('batallas', 'svg', { charts: ACADEMIC.charts });
  // LaTeX: article with equations, a figure and 3 references.
  const LATEX: DeliverableInput = {
    ...ACADEMIC,
    toc: false,
    images: [ACADEMIC.images![0]!],
    charts: undefined,
    content:
      ACADEMIC.content!.replace('![Napoleón cruzando los Alpes](image:alpes)\n', '').replace(
        '![Batallas por año](chart:campanas)\n',
        ''
      ) +
      '\n## Modelo simple\n\nSea $x_t$ la recaudación en el año $t$. Suponemos crecimiento geométrico:\n\n$$x_t = x_0 (1 + g)^t, \\qquad g = \\frac{x_T - x_0}{T x_0}$$\n',
  };
  await save('articulo-latex', 'tex', LATEX);
  await save('articulo-latex', 'latex', LATEX);
  await save('articulo-latex', 'pdf', LATEX, { engine: 'latex' });
  // Reading uploads back (what the model receives for an attached file).
  for (const name of [
    'academico-napoleon.docx',
    'academico-napoleon.doc',
    'academico-napoleon.odt',
    'presupuesto.xlsx',
    'presupuesto.xls',
    'lanzamiento.pptx',
    'lanzamiento.ppt',
  ]) {
    try {
      const ext = name.split('.').pop()!;
      const r = await extractDocumentText(readFileSync(join(OUT, name)), ext);
      const file = join(OUT, `read-${name}.md`);
      writeFileSync(file, r.text);
      console.warn(
        `READ ${file} (${r.kind}, ${r.text.length} chars${r.parts !== undefined ? `, ${r.parts} parts` : ''})`
      );
    } catch (err) {
      console.warn(`READ FAIL ${name}: ${(err as Error).message}`);
    }
  }
  await save(
    'paquete',
    'zip',
    {},
    {
      files: [
        { filename: 'notas.md', format: 'md', content: '# Notas\n\nTexto.' },
        { filename: 'datos.csv', format: 'csv', content: 'a,b\n1,2' },
      ],
    }
  );
}

void main();
