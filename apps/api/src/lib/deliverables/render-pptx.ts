import { DeliverableInputError } from './errors';
import PptxGenJS from 'pptxgenjs';
import { inlineText, parseInline, parseMarkdown, type Block, type Inline } from './markdown';
import { prepareDocument, type Asset, type PreparedDocument, type PrepareOptions } from './prepare';
import { ensureRasterFigures } from './raster';
import type { DeliverableInput, SlideSpec } from './spec';
import { bare, type Theme } from './themes';

/**
 * Presentations with `pptxgenjs` (MIT): 16:9 decks with themed title,
 * section, content, image, two-column and quote slides, slide numbers and
 * speaker notes. Slides come from the structured `slides` argument or are
 * derived from Markdown (H1 = title / section, H2 = content slide, lists =
 * bullets, a lone image = image slide, a quote = quote slide, a paragraph
 * starting "Notas:" / "Notes:" = speaker notes).
 *
 * Images reuse the document pipeline (prepare.ts): same SSRF-guarded fetch,
 * same failure reporting; charts are rasterized to PNG through Gotenberg.
 */

export interface PptxRenderResult {
  data: Buffer;
  slides: number;
  theme: Theme;
  report: PreparedDocument['report'];
  warnings: string[];
}

const W = 13.333;
const H = 7.5;

/** Derives slides from Markdown when no structured `slides` were given. */
export function slidesFromMarkdown(
  markdown: string,
  title?: string,
  subtitle?: string
): SlideSpec[] {
  const blocks = parseMarkdown(markdown);
  const slides: SlideSpec[] = [];
  let current: SlideSpec | undefined;
  const textOf = (inl: Inline[]) =>
    inl
      .map((r) => (r.bold ? `**${r.text}**` : r.italic ? `*${r.text}*` : r.image ? '' : r.text))
      .join('')
      .trim();
  const push = () => {
    if (current) slides.push(current);
    current = undefined;
  };
  const ensure = () => (current ??= { layout: 'content' });
  let first = true;
  for (const b of blocks as Block[]) {
    if (b.type === 'heading') {
      const text = inlineText(b.inlines).trim();
      push();
      if (b.level === 1 && first && !slides.length)
        current = { layout: 'title', title: title ?? text, subtitle };
      else if (b.level === 1) current = { layout: 'section', title: text };
      else current = { layout: 'content', title: text };
      first = false;
      continue;
    }
    if (b.type === 'hr') {
      push();
      continue;
    }
    const s = ensure();
    if (b.type === 'list') {
      s.bullets = [
        ...(s.bullets ?? []),
        ...b.items.map((it) => `${'  '.repeat(it.level)}${textOf(it.inlines)}`),
      ];
    } else if (b.type === 'paragraph') {
      const img = b.inlines.find((r) => r.image);
      const text = textOf(b.inlines);
      const note = /^(notas?|notes?|speaker notes)\s*:\s*/i.exec(inlineText(b.inlines));
      if (note)
        s.notes = `${s.notes ? `${s.notes}\n` : ''}${inlineText(b.inlines).slice(note[0].length)}`;
      else if (img) {
        s.layout = s.layout === 'content' && !s.bullets && !s.body ? 'image' : s.layout;
        s.image = img.image!.src;
        s.caption = img.text.trim() || undefined;
        if (text) s.body = `${s.body ? `${s.body}\n\n` : ''}${text}`;
      } else if (s.layout === 'title' && !s.subtitle) s.subtitle = inlineText(b.inlines);
      else s.body = `${s.body ? `${s.body}\n\n` : ''}${text}`;
    } else if (b.type === 'quote' || b.type === 'callout') {
      if (!s.bullets && !s.body && s.layout === 'content') s.layout = 'quote';
      const text = inlineText(b.inlines).trim();
      const m = /^(.*?)\s+[—–-]\s+([^—–-]{2,80})$/.exec(text);
      if (s.layout === 'quote') {
        s.quote = m ? m[1] : text;
        if (m) s.attribution = m[2];
      } else s.body = `${s.body ? `${s.body}\n\n` : ''}${text}`;
    } else if (b.type === 'code') {
      s.body = `${s.body ? `${s.body}\n\n` : ''}${b.text}`;
    } else if (b.type === 'table') {
      s.bullets = [
        ...(s.bullets ?? []),
        ...b.rows.map((row) => row.map((c) => inlineText(c)).join(' · ')),
      ];
    }
  }
  push();
  if (title && !slides.some((s) => s.layout === 'title'))
    slides.unshift({ layout: 'title', title, subtitle });
  return slides;
}

type TextRun = PptxGenJS.TextProps;

function richText(md: string, theme: Theme, size: number): TextRun[] {
  const out: TextRun[] = [];
  const paragraphs = md.split(/\n{2,}|\n(?=\s*[-*+]\s)/);
  paragraphs.forEach((para, pi) => {
    const bullet = /^\s*[-*+]\s+/.exec(para);
    const text = bullet ? para.slice(bullet[0].length) : para.replace(/\n/g, ' ');
    const inl = parseInline(text.trim());
    inl.forEach((r, ri) => {
      out.push({
        text: r.math ? r.text : r.text,
        options: {
          bold: r.bold,
          italic: r.italic || r.math,
          fontFace: r.code ? 'Consolas' : theme.body.office,
          fontSize: size,
          color: bare(r.link ? theme.colors.accent : theme.colors.text),
          ...(r.link && /^https?:/i.test(r.link) ? { hyperlink: { url: r.link } } : {}),
          ...(ri === inl.length - 1 && pi < paragraphs.length - 1 ? { breakLine: true } : {}),
          ...(ri === 0 && bullet ? { bullet: { indent: 18 } } : {}),
          ...(ri === 0 ? { paraSpaceAfter: 8 } : {}),
        },
      });
    });
  });
  return out;
}

function bulletRuns(bullets: string[], theme: Theme, size: number): TextRun[] {
  const out: TextRun[] = [];
  bullets.forEach((b, bi) => {
    const level = Math.min(3, Math.floor((/^\s*/.exec(b)?.[0].length ?? 0) / 2));
    const inl = parseInline(b.trim().replace(/^[-*+]\s+/, ''));
    inl.forEach((r, ri) => {
      out.push({
        text: r.text,
        options: {
          bold: r.bold,
          italic: r.italic || r.math,
          fontFace: r.code ? 'Consolas' : theme.body.office,
          fontSize: level ? size - 2 : size,
          color: bare(level ? theme.colors.muted : theme.colors.text),
          ...(ri === 0
            ? {
                bullet: { indent: 20, ...(level ? {} : {}) },
                indentLevel: level,
                paraSpaceAfter: 10,
              }
            : {}),
          ...(ri === inl.length - 1 && bi < bullets.length - 1 ? { breakLine: true } : {}),
        },
      });
    });
  });
  return out;
}

function fit(asset: Asset, boxW: number, boxH: number): { w: number; h: number } {
  const ratio = asset.width / asset.height;
  let w = boxW;
  let h = w / ratio;
  if (h > boxH) {
    h = boxH;
    w = h * ratio;
  }
  return { w, h };
}

export async function renderPptx(
  input: DeliverableInput,
  opts: PrepareOptions = {}
): Promise<PptxRenderResult> {
  const warnings: string[] = [];
  const slides = input.slides?.length
    ? input.slides
    : slidesFromMarkdown(input.content ?? '', input.title, input.subtitle);
  if (slides.length === 0) throw new DeliverableInputError('the presentation has no slides');

  // Resolve every slide image through the document pipeline.
  const srcs = [...new Set(slides.map((s) => s.image).filter((s): s is string => Boolean(s)))];
  const prepared = await ensureRasterFigures(
    await prepareDocument(
      {
        content: srcs.map((s) => `![](${s})`).join('\n\n'),
        images: input.images?.filter((i) => srcs.includes(`image:${i.id}`) || srcs.includes(i.url)),
        charts: input.charts?.filter((c) => srcs.includes(`chart:${c.id}`)),
        theme: input.theme,
        documentType: input.documentType,
        language: input.language,
      },
      { ...opts, family: 'presentation' }
    ),
    ['image/png', 'image/jpeg', 'image/gif'],
    opts.signal
  );
  const theme = prepared.theme;
  const c = theme.colors;
  const assetFor = (src: string): Asset | undefined => {
    const entry = prepared.report.imagesEmbedded.find((e) =>
      src.startsWith('image:')
        ? e.kind === 'image' && e.id === src.slice(6)
        : src.startsWith('chart:')
          ? e.kind === 'chart' && e.id === src.slice(6)
          : e.url === src
    );
    const fig = entry && prepared.blocks.find((b) => b.type === 'figure' && b.n === entry.figure);
    return fig && fig.type === 'figure' ? fig.asset : undefined;
  };

  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = input.author ?? 'Roundtable';
  pptx.company = 'Roundtable';
  if (input.title) pptx.title = input.title;
  const headFont = theme.heading.office;
  const darkCover = theme.colors.coverBg !== '#ffffff' && theme.id !== 'roundtable';

  const addTitle = (slide: PptxGenJS.Slide, text: string) => {
    slide.addText(text, {
      x: 0.6,
      y: 0.42,
      w: W - 1.2,
      h: 0.95,
      fontFace: headFont,
      fontSize: 30,
      bold: true,
      color: bare(c.heading),
      valign: 'bottom',
      fit: 'shrink',
    });
    slide.addShape('rect', {
      x: 0.62,
      y: 1.45,
      w: 0.7,
      h: 0.06,
      fill: { color: bare(c.accent) },
      line: { color: bare(c.accent), width: 0 },
    });
  };

  slides.forEach((spec, i) => {
    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    const numbered = spec.layout !== 'title';
    switch (spec.layout) {
      case 'title': {
        slide.background = {
          color: bare(darkCover ? c.coverBg : theme.id === 'roundtable' ? c.coverBg : '#ffffff'),
        };
        const ink = darkCover ? 'FFFFFF' : bare(c.coverText);
        slide.addShape('rect', {
          x: 0.8,
          y: 2.3,
          w: 0.9,
          h: 0.08,
          fill: { color: darkCover ? '7FD1C7' : bare(c.accent) },
          line: { width: 0, color: bare(c.accent) },
        });
        slide.addText(spec.title ?? input.title ?? '', {
          x: 0.8,
          y: 2.5,
          w: W - 1.6,
          h: 1.8,
          fontFace: headFont,
          fontSize: 44,
          bold: true,
          color: ink,
          valign: 'top',
          fit: 'shrink',
        });
        if (spec.subtitle ?? input.subtitle) {
          slide.addText(spec.subtitle ?? input.subtitle ?? '', {
            x: 0.8,
            y: 4.35,
            w: W - 1.6,
            h: 0.8,
            fontFace: theme.body.office,
            fontSize: 20,
            color: darkCover ? 'E6F0F1' : bare(c.muted),
            valign: 'top',
          });
        }
        const meta = [input.author, input.institution, input.date].filter(Boolean).join('  ·  ');
        if (meta)
          slide.addText(meta, {
            x: 0.8,
            y: H - 1.1,
            w: W - 1.6,
            h: 0.5,
            fontFace: theme.body.office,
            fontSize: 14,
            color: darkCover ? 'E6F0F1' : bare(c.muted),
          });
        break;
      }
      case 'section':
        slide.background = { color: bare(theme.id === 'minimal' ? '#f6f6f6' : c.tableStripe) };
        slide.addText(
          String(slides.slice(0, i + 1).filter((s) => s.layout === 'section').length).padStart(
            2,
            '0'
          ),
          {
            x: 0.8,
            y: 2.0,
            w: 3,
            h: 0.8,
            fontFace: headFont,
            fontSize: 24,
            bold: true,
            color: bare(c.accent),
          }
        );
        slide.addText(spec.title ?? '', {
          x: 0.8,
          y: 2.8,
          w: W - 1.6,
          h: 1.6,
          fontFace: headFont,
          fontSize: 40,
          bold: true,
          color: bare(c.heading),
          valign: 'top',
          fit: 'shrink',
        });
        if (spec.subtitle)
          slide.addText(spec.subtitle, {
            x: 0.8,
            y: 4.4,
            w: W - 1.6,
            h: 0.8,
            fontFace: theme.body.office,
            fontSize: 18,
            color: bare(c.muted),
          });
        break;
      case 'quote':
        slide.addText('“', {
          x: 0.7,
          y: 0.6,
          w: 1.5,
          h: 1.6,
          fontFace: 'Georgia',
          fontSize: 120,
          color: bare(c.accent),
        });
        slide.addText(spec.quote ?? spec.body ?? '', {
          x: 1.4,
          y: 1.8,
          w: W - 2.8,
          h: 3.4,
          fontFace: theme.id === 'clasico' || theme.id === 'academico' ? headFont : 'Georgia',
          fontSize: 30,
          italic: true,
          color: bare(c.text),
          valign: 'middle',
          fit: 'shrink',
        });
        if (spec.attribution)
          slide.addText(`— ${spec.attribution}`, {
            x: 1.4,
            y: 5.4,
            w: W - 2.8,
            h: 0.6,
            fontFace: theme.body.office,
            fontSize: 16,
            color: bare(c.muted),
          });
        break;
      case 'two-column': {
        if (spec.title) addTitle(slide, spec.title);
        const colW = (W - 1.2 - 0.6) / 2;
        slide.addText(richText(spec.left ?? '', theme, 18), {
          x: 0.6,
          y: 1.8,
          w: colW,
          h: H - 2.6,
          valign: 'top',
          fit: 'shrink',
        });
        slide.addShape('line', {
          x: 0.6 + colW + 0.3,
          y: 1.9,
          w: 0,
          h: H - 2.9,
          line: { color: bare(c.rule), width: 1 },
        });
        slide.addText(richText(spec.right ?? '', theme, 18), {
          x: 0.6 + colW + 0.6,
          y: 1.8,
          w: colW,
          h: H - 2.6,
          valign: 'top',
          fit: 'shrink',
        });
        break;
      }
      case 'image':
      case 'content': {
        if (spec.title) addTitle(slide, spec.title);
        const asset = spec.image ? assetFor(spec.image) : undefined;
        if (spec.image && !asset)
          warnings.push(`slide ${i + 1}: image "${spec.image}" was not embedded`);
        const hasText = Boolean(spec.bullets?.length || spec.body);
        const top = spec.title ? 1.8 : 0.6;
        const textBox = asset && hasText ? { x: 0.6, w: 5.6 } : { x: 0.6, w: W - 1.2 };
        if (hasText) {
          const runs = spec.bullets?.length ? bulletRuns(spec.bullets, theme, 20) : [];
          if (spec.body) runs.push(...richText(spec.body, theme, spec.bullets?.length ? 16 : 20));
          slide.addText(runs, {
            ...textBox,
            y: top,
            h: H - top - 0.8,
            valign: 'top',
            fit: 'shrink',
            paraSpaceAfter: 6,
          });
        }
        if (asset) {
          const box = hasText
            ? { x: 6.6, y: top, w: W - 7.2, h: H - top - 1.2 }
            : { x: 0.8, y: top, w: W - 1.6, h: H - top - 1.25 };
          const { w, h } = fit(asset, box.w, box.h);
          slide.addImage({
            data: `${asset.mime};base64,${asset.data.toString('base64')}`,
            x: box.x + (box.w - w) / 2,
            y: box.y + (box.h - h) / 2,
            w,
            h,
            altText: spec.caption ?? spec.title ?? '',
          });
          const fig = prepared.blocks.find((b) => b.type === 'figure' && b.asset === asset);
          const credit = fig && fig.type === 'figure' && fig.credit ? inlineText(fig.credit) : '';
          const caption = [spec.caption, credit].filter(Boolean).join(' — ');
          if (caption)
            slide.addText(caption, {
              x: box.x,
              y: box.y + box.h + 0.05,
              w: box.w,
              h: 0.45,
              fontFace: theme.body.office,
              fontSize: 11,
              color: bare(c.muted),
              align: 'center',
            });
        }
        break;
      }
    }
    // A real slide-number field (renumbers when slides are reordered).
    if (numbered)
      slide.slideNumber = {
        x: W - 1.1,
        y: H - 0.55,
        w: 0.6,
        h: 0.35,
        fontFace: theme.body.office,
        fontSize: 10,
        color: bare(c.muted),
        align: 'right',
      };
    if (spec.notes) slide.addNotes(spec.notes);
  });

  const data = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;
  return {
    data: Buffer.from(data),
    slides: slides.length,
    theme,
    report: prepared.report,
    warnings,
  };
}
