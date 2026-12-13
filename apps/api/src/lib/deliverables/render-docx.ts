import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  FootnoteReferenceRun,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableOfContents,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from 'docx';
import type { Inline } from './markdown';
import { tocEntries, type PBlock, type PreparedDocument } from './prepare';
import { ensureRasterFigures } from './raster';
import { bare, MONO } from './themes';

/**
 * Prepared document → DOCX (`docx`, MIT). A real, editable Word document:
 * theme styles (Title, Heading 1-3, captions), a cover page, a table of
 * contents field (Word fills page numbers on open), embedded figures with
 * numbered captions and attribution, real tables, native footnotes,
 * references with hanging indent and page numbers in the footer (none on the
 * cover). Fonts are named, not embedded: each theme names a widely installed
 * equivalent (themes.ts). Equations are written as LaTeX source in Cambria
 * Math (reported to the model).
 */

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;
const SAFE_URL_RE = /^(https?:|mailto:)/i;
const CONTENT_WIDTH_PX = 600; // ~15.9 cm at 96 dpi

export interface DocxRenderResult {
  data: Buffer;
  doc: PreparedDocument;
  warnings: string[];
}

function runs(
  inlines: Inline[],
  footnoteIds: Map<string, number>,
  extra: { bold?: boolean; color?: string } = {}
): ParagraphChild[] {
  return inlines.map((r) => {
    if (r.sup && r.footnote && footnoteIds.has(r.footnote))
      return new FootnoteReferenceRun(footnoteIds.get(r.footnote)!);
    const run = new TextRun({
      text: r.text,
      bold: r.bold || extra.bold || undefined,
      italics: r.italic || r.math || undefined,
      color: extra.color,
      ...(r.code
        ? { font: MONO.office, shading: { type: ShadingType.CLEAR, fill: 'F2F2F2' } }
        : {}),
      ...(r.math ? { font: 'Cambria Math' } : {}),
      ...(r.link ? { style: 'Hyperlink' } : {}),
    });
    return r.link && SAFE_URL_RE.test(r.link)
      ? new ExternalHyperlink({ link: r.link, children: [run] })
      : run;
  });
}

export async function renderDocxDocument(
  input: PreparedDocument,
  signal?: AbortSignal
): Promise<DocxRenderResult> {
  const prepared = await ensureRasterFigures(
    input,
    ['image/png', 'image/jpeg', 'image/gif'],
    signal
  );
  const { theme, meta, labels } = prepared;
  const c = theme.colors;
  const warnings: string[] = [];
  const footnoteIds = new Map(prepared.footnotes.map((f) => [f.id, f.n] as const));
  const font = theme.body.office;
  const headFont = theme.heading.office;
  const pt = (n: number) => Math.round(n * 2); // half-points
  const lineSpacing = Math.round(240 * Math.min(2, theme.lineHeight * 0.92));
  let orderedInstances = 0;
  let mathWarned = false;

  const children: Array<Paragraph | Table | TableOfContents> = [];

  // Cover page.
  if (meta.title) {
    const center = theme.cover === 'centered' || theme.cover === 'apa';
    const align = center ? AlignmentType.CENTER : AlignmentType.LEFT;
    children.push(
      new Paragraph({ children: [], spacing: { before: theme.cover === 'minimal' ? 1200 : 3200 } })
    );
    children.push(
      new Paragraph({ style: 'Title', alignment: align, children: [new TextRun(meta.title)] })
    );
    if (meta.subtitle)
      children.push(
        new Paragraph({
          style: 'Subtitle',
          alignment: align,
          children: [new TextRun(meta.subtitle)],
        })
      );
    const metaLines = [meta.author, meta.institution, meta.course, meta.date].filter(
      Boolean
    ) as string[];
    if (metaLines.length) children.push(new Paragraph({ children: [], spacing: { before: 1600 } }));
    for (const line of metaLines) {
      children.push(
        new Paragraph({
          alignment: align,
          children: [new TextRun({ text: line, color: bare(c.muted) })],
          spacing: { after: 60 },
        })
      );
    }
    children.push(new Paragraph({ children: [new PageBreak()] }));
  }
  if (prepared.toc && prepared.blocks.some((b) => b.type === 'heading')) {
    children.push(new Paragraph({ style: 'TOCHeading', children: [new TextRun(labels.contents)] }));
    children.push(
      new TableOfContents(labels.contents, {
        hyperlink: true,
        headingStyleRange: '1-2',
        // Entries written in advance so readers that do not update fields
        // (LibreOffice, previews) still list them; Word refreshes page numbers on
        // open because the document sets updateFields.
        cachedEntries: tocEntries(prepared).map((e) => ({ title: e.text, level: e.level })),
        beginDirty: false,
      })
    );
    children.push(new Paragraph({ children: [new PageBreak()] }));
  }

  const blockToDocx = (block: PBlock): Array<Paragraph | Table> => {
    switch (block.type) {
      case 'heading':
        return [
          new Paragraph({
            heading: HEADINGS[Math.min(6, block.level) - 1],
            children: runs(block.inlines, footnoteIds),
          }),
        ];
      case 'paragraph':
        return [
          new Paragraph({
            children: runs(block.inlines, footnoteIds),
            ...(theme.indentParagraphs ? { indent: { firstLine: 720 } } : {}),
          }),
        ];
      case 'quote':
        return [
          new Paragraph({
            children: runs(
              block.inlines.map((r) => ({ ...r, italic: true })),
              footnoteIds,
              { color: bare(c.muted) }
            ),
            indent: { left: 720 },
            border: {
              left: { style: BorderStyle.SINGLE, size: 12, color: bare(c.rule), space: 8 },
            },
          }),
        ];
      case 'callout': {
        const warn = block.kind === 'warning' || block.kind === 'caution';
        return [
          new Paragraph({
            children: [
              new TextRun({
                text: `${labels.callout[block.kind].toUpperCase()}  `,
                bold: true,
                color: warn ? '8A4B08' : bare(c.accent),
                size: pt(theme.size - 2),
              }),
              ...runs(block.inlines, footnoteIds),
            ],
            shading: { type: ShadingType.CLEAR, fill: warn ? 'FDF6E7' : bare(c.calloutBg) },
            border: {
              left: {
                style: BorderStyle.SINGLE,
                size: 24,
                color: warn ? 'B45309' : bare(c.accent),
                space: 8,
              },
            },
            indent: { left: 200, right: 200 },
            spacing: { before: 120, after: 160 },
          }),
        ];
      }
      case 'code':
        return block.text.split('\n').map(
          (line) =>
            new Paragraph({
              children: [
                new TextRun({ text: line || ' ', font: MONO.office, size: pt(theme.size - 2) }),
              ],
              shading: { type: ShadingType.CLEAR, fill: bare(c.calloutBg) },
              spacing: { after: 0, line: 260 },
            })
        );
      case 'math':
        if (!mathWarned) {
          warnings.push(
            'equations are written as LaTeX source in the DOCX (Word does not read TeX)'
          );
          mathWarned = true;
        }
        return [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: block.tex, font: 'Cambria Math', italics: true })],
            spacing: { before: 120, after: 120 },
          }),
        ];
      case 'hr':
        return [
          new Paragraph({
            children: [],
            border: {
              bottom: { style: BorderStyle.SINGLE, size: 6, color: bare(c.rule), space: 1 },
            },
          }),
        ];
      case 'list': {
        const instance = block.ordered ? ++orderedInstances : 0;
        return block.items.map(
          (item) =>
            new Paragraph({
              children: runs(item.inlines, footnoteIds),
              ...(block.ordered
                ? { numbering: { reference: 'ordered', level: item.level, instance } }
                : { bullet: { level: item.level } }),
              spacing: { after: 60 },
            })
        );
      }
      case 'table': {
        const cols = Math.max(1, block.header.length);
        const cell = (inlines: Inline[], header: boolean, stripe: boolean) =>
          new TableCell({
            children: [
              new Paragraph({
                children: runs(
                  inlines,
                  footnoteIds,
                  header ? { bold: true, color: bare(c.tableHeadText) } : {}
                ),
                spacing: { after: 0 },
              }),
            ],
            shading: header
              ? { type: ShadingType.CLEAR, fill: bare(c.tableHeadBg) }
              : stripe
                ? { type: ShadingType.CLEAR, fill: bare(c.tableStripe) }
                : undefined,
            margins: { top: 60, bottom: 60, left: 100, right: 100 },
            width: { size: Math.floor(100 / cols), type: WidthType.PERCENTAGE },
          });
        const border = { style: BorderStyle.SINGLE, size: 4, color: bare(c.rule) };
        return [
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            borders: {
              top: border,
              bottom: border,
              left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
              right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
              insideHorizontal: border,
              insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
            },
            rows: [
              new TableRow({
                tableHeader: true,
                children: block.header.map((h) => cell(h, true, false)),
              }),
              ...block.rows.map(
                (row, i) =>
                  new TableRow({
                    cantSplit: true,
                    children: row.map((x) => cell(x, false, i % 2 === 1)),
                  })
              ),
            ],
          }),
          new Paragraph({ children: [] }),
        ];
      }
      case 'figure': {
        const { asset } = block;
        const width = Math.min(CONTENT_WIDTH_PX * 0.9, asset.width);
        let height = (width * asset.height) / asset.width;
        let w = width;
        if (height > 420) {
          height = 420;
          w = (height * asset.width) / asset.height;
        }
        const type =
          asset.mime === 'image/png' ? 'png' : asset.mime === 'image/gif' ? 'gif' : 'jpg';
        const caption = new Paragraph({
          style: 'Caption',
          alignment: theme.id === 'academico' ? AlignmentType.LEFT : AlignmentType.CENTER,
          children: [
            new TextRun({ text: `${labels.figure} ${block.n}. `, bold: true }),
            ...runs(block.caption, footnoteIds),
          ],
        });
        const image = new Paragraph({
          alignment: AlignmentType.CENTER,
          keepNext: theme.id !== 'academico',
          children: [
            new ImageRun({
              type,
              data: asset.data,
              transformation: { width: Math.round(w), height: Math.round(height) },
              altText: {
                name: `${labels.figure} ${block.n}`,
                title: `${labels.figure} ${block.n}`,
                description:
                  block.caption.map((r) => r.text).join('') || `${labels.figure} ${block.n}`,
              },
            }),
          ],
          spacing: { before: 160, after: 80 },
        });
        const credit = block.credit
          ? [
              new Paragraph({
                style: 'Caption',
                alignment: theme.id === 'academico' ? AlignmentType.LEFT : AlignmentType.CENTER,
                children: runs(block.credit, footnoteIds),
              }),
            ]
          : [];
        // APA puts the label + title above the figure.
        return theme.id === 'academico' ? [caption, image, ...credit] : [image, caption, ...credit];
      }
      case 'references':
        return block.items.map(
          (r) =>
            new Paragraph({
              children: runs(r.runs, footnoteIds),
              indent: { left: 720, hanging: 720 },
              spacing: { after: 120 },
            })
        );
      case 'refitem':
        return [
          new Paragraph({
            children: runs(block.inlines, footnoteIds),
            indent: { left: 720, hanging: 720 },
            spacing: { after: 120 },
          }),
        ];
    }
  };

  for (const block of prepared.blocks) children.push(...blockToDocx(block));
  if (children.length === 0) children.push(new Paragraph({ children: [] }));

  const pageNumberFooter = new Footer({
    children: [
      new Paragraph({
        alignment: theme.id === 'academico' ? AlignmentType.RIGHT : AlignmentType.CENTER,
        children: [
          new TextRun({ children: [PageNumber.CURRENT], size: pt(9), color: bare(c.muted) }),
        ],
      }),
    ],
  });

  const doc = new Document({
    creator: 'Roundtable',
    title: meta.title ?? undefined,
    ...(meta.author ? { lastModifiedBy: meta.author } : {}),
    features: { updateFields: Boolean(prepared.toc) },
    styles: {
      default: {
        document: {
          run: { font, size: pt(theme.size), color: bare(c.text) },
          paragraph: { spacing: { after: theme.indentParagraphs ? 0 : 140, line: lineSpacing } },
        },
        title: {
          run: {
            font: headFont,
            size: pt(theme.cover === 'apa' ? theme.size + 2 : 30),
            bold: true,
            color: bare(c.coverText === '#ffffff' ? c.heading : c.coverText),
          },
          paragraph: { spacing: { after: 200 } },
        },
        heading1: {
          run: {
            font: headFont,
            size: pt(theme.id === 'academico' ? theme.size : theme.size * 1.6),
            bold: true,
            color: bare(c.heading),
          },
          paragraph: {
            outlineLevel: 0,
            spacing: { before: 360, after: 120 },
            keepNext: true,
            ...(theme.headingAlign === 'center' ? { alignment: AlignmentType.CENTER } : {}),
          },
        },
        heading2: {
          run: {
            font: headFont,
            size: pt(theme.id === 'academico' ? theme.size : theme.size * 1.3),
            bold: true,
            color: bare(c.heading),
          },
          paragraph: {
            outlineLevel: 1,
            spacing: { before: 280, after: 100 },
            keepNext: true,
          },
        },
        heading3: {
          run: {
            font: headFont,
            size: pt(theme.id === 'academico' ? theme.size : theme.size * 1.12),
            bold: true,
            italics: theme.id === 'academico',
            color: bare(c.heading),
          },
          paragraph: {
            outlineLevel: 2,
            spacing: { before: 220, after: 80 },
            keepNext: true,
          },
        },
        hyperlink: {
          run: { color: bare(theme.id === 'academico' ? c.text : c.accent), underline: {} },
        },
      },
      paragraphStyles: [
        {
          id: 'Subtitle',
          name: 'Subtitle',
          basedOn: 'Normal',
          next: 'Normal',
          run: {
            font: headFont,
            size: pt(14),
            italics: theme.cover === 'centered',
            color: bare(c.muted),
          },
          paragraph: { spacing: { after: 200 } },
        },
        {
          id: 'Caption',
          name: 'Caption',
          basedOn: 'Normal',
          next: 'Normal',
          run: { size: pt(Math.max(8, theme.size - 1.5)), color: bare(c.muted) },
          paragraph: { spacing: { after: 200 } },
        },
        {
          id: 'TOCHeading',
          name: 'TOC Heading',
          basedOn: 'Normal',
          next: 'Normal',
          run: { font: headFont, size: pt(theme.size * 1.4), bold: true, color: bare(c.heading) },
          paragraph: { spacing: { after: 200 } },
        },
      ],
    },
    numbering: {
      config: [
        {
          reference: 'ordered',
          levels: [0, 1, 2, 3, 4].map((level) => ({
            level,
            format: level % 2 === 0 ? LevelFormat.DECIMAL : LevelFormat.LOWER_LETTER,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    footnotes: Object.fromEntries(
      prepared.footnotes.map((f) => [
        f.n,
        { children: [new Paragraph({ children: runs(f.inlines, new Map()) })] },
      ])
    ),
    sections: [
      {
        properties: {
          titlePage: Boolean(meta.title),
          page: { margin: { top: 1418, bottom: 1418, left: 1304, right: 1304 } },
        },
        footers: {
          default: pageNumberFooter,
          first: new Footer({ children: [new Paragraph({ children: [] })] }),
        },
        children,
      },
    ],
  });
  return { data: await Packer.toBuffer(doc), doc: prepared, warnings };
}
