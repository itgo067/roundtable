import { readFileSync } from 'node:fs';
import type { Inline } from './markdown';
import { katexAssets, renderMath } from './math';
import { tocEntries, type Asset, type PBlock, type PreparedDocument } from './prepare';
import { MONO, themeFontPath, type FontFamily, type Theme } from './themes';

/**
 * Prepared document → print HTML (the PDF path through Gotenberg/Chromium,
 * and the `html` / `epub` deliverables).
 *
 * Every piece of text is escaped here: the model's Markdown never reaches the
 * output as raw HTML, so the result is sanitized by construction. Links are
 * limited to http(s)/mailto. Images and charts come from `Asset`s already
 * fetched and validated by prepare.ts.
 */

export interface HtmlFile {
  name: string;
  data: Buffer;
}

export interface HtmlBuildOptions {
  /** `files`: fonts/images as sibling files (Gotenberg); `inline`: data URIs. */
  assets: 'files' | 'inline';
  /** `cover`: cover page only; `body`: everything after it; `all`: both. */
  part: 'cover' | 'body' | 'all';
  /** Page of each heading id (table of contents numbers). */
  tocPages?: Map<string, number>;
  /** Invisible per-heading markers used to locate headings in a first pass. */
  markers?: boolean;
  /** Embed the theme fonts (false keeps `html` deliverables small). */
  embedFonts?: boolean;
  /** Force MathML output (EPUB). */
  mathml?: boolean;
}

/** Body blocks as an HTML fragment (EPUB chapters). Assets go to `files`. */
export function blocksToHtml(
  doc: PreparedDocument,
  blocks: PBlock[],
  files: Map<string, HtmlFile>
): string {
  mathOutput = 'mathml';
  const opts: HtmlBuildOptions = { assets: 'files', part: 'body' };
  return blocks.map((b) => blockHtml(b, doc, opts, files)).join('\n');
}

/** Stylesheet of a theme without font files (EPUB readers use their own fonts). */
export function themeCss(theme: Theme): string {
  return css(theme, '');
}

const SAFE_URL_RE = /^(https?:|mailto:)/i;

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );
}

/** Math output of the build in progress (builds are synchronous). */
let mathOutput: 'htmlAndMathml' | 'mathml' = 'mathml';

export function inlinesToHtml(inlines: Inline[]): string {
  return inlines
    .map((r) => {
      if (r.math) return renderMath(r.text, Boolean(r.display), mathOutput);
      let html = escapeHtml(r.text);
      if (r.sup)
        return `<sup class="fn-ref"><a href="#fn-${escapeHtml(r.footnote ?? r.text)}">${html}</a></sup>`;
      if (r.code) html = `<code>${html}</code>`;
      if (r.bold) html = `<strong>${html}</strong>`;
      if (r.italic) html = `<em>${html}</em>`;
      if (r.link && SAFE_URL_RE.test(r.link)) html = `<a href="${escapeHtml(r.link)}">${html}</a>`;
      return html;
    })
    .join('');
}

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

function fontFaces(
  family: FontFamily,
  mode: 'files' | 'inline',
  files: Map<string, HtmlFile>
): string {
  const rules: string[] = [];
  const add = (file: string, weight: number, style: string, range?: string) => {
    const format = file.endsWith('.woff') ? 'woff' : 'truetype';
    let src: string;
    if (mode === 'files') {
      if (!files.has(file))
        files.set(file, { name: file, data: readFileSync(themeFontPath(file)) });
      src = `url('${file}') format('${format}')`;
    } else {
      const mime = format === 'woff' ? 'font/woff' : 'font/ttf';
      src = `url(data:${mime};base64,${readFileSync(themeFontPath(file)).toString('base64')}) format('${format}')`;
    }
    rules.push(
      `@font-face{font-family:'${family.css}';src:${src};font-weight:${weight};font-style:${style};${range ? `unicode-range:${range};` : ''}}`
    );
  };
  const f = family.files;
  add(f.regular, 400, 'normal');
  add(f.bold, 700, 'normal');
  if (f.italic) add(f.italic, 400, 'italic');
  if (f.boldItalic) add(f.boldItalic, 700, 'italic');
  for (const e of f.extra ?? []) add(e.file, e.weight, e.style, e.range);
  return rules.join('\n');
}

function css(theme: Theme, fontsCss: string): string {
  const c = theme.colors;
  const body = `'${theme.body.css}', ${theme.body.fallback}`;
  const heading = `'${theme.heading.css}', ${theme.heading.fallback}`;
  const mono = `'${MONO.css}', ${MONO.fallback}`;
  const apa = theme.id === 'academico';
  return `${fontsCss}
@page { size: A4; margin: 24mm 22mm 22mm 22mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: ${body}; font-size: ${theme.size}pt; line-height: ${theme.lineHeight}; color: ${c.text}; background: #fff; font-kerning: normal; font-variant-ligatures: common-ligatures; orphans: 3; widows: 3; }
main { max-width: 100%; }
h1, h2, h3, h4, h5, h6 { font-family: ${heading}; color: ${c.heading}; line-height: 1.25; break-after: avoid; page-break-after: avoid; position: relative; }
h1 { font-size: ${apa ? theme.size : theme.size * 1.75}pt; margin: ${apa ? '1.2em 0 0.6em' : '1.6em 0 0.5em'}; text-align: ${theme.headingAlign}; font-weight: 700; ${theme.id === 'moderno' || theme.id === 'roundtable' ? `letter-spacing: -0.01em;` : ''} }
h2 { font-size: ${apa ? theme.size : theme.size * 1.35}pt; margin: 1.4em 0 0.4em; font-weight: 700; }
h3 { font-size: ${apa ? theme.size : theme.size * 1.12}pt; margin: 1.2em 0 0.3em; font-weight: 700; ${apa ? 'font-style: italic;' : ''} }
h4, h5, h6 { font-size: ${theme.size}pt; margin: 1em 0 0.3em; font-weight: 700; }
${theme.id === 'clasico' ? `h1 { border-bottom: 0.6pt solid ${c.rule}; padding-bottom: 0.25em; }` : ''}
${theme.id === 'moderno' ? `h1::before { content: ''; display: block; width: 28pt; height: 3pt; background: ${c.accent}; margin-bottom: 8pt; }` : ''}
${theme.id === 'roundtable' ? `h1 { color: ${c.text}; } h2 { color: ${c.text}; } h1::after { content: ''; display: block; width: 18pt; height: 2pt; background: ${c.accent}; margin-top: 6pt; }` : ''}
p { margin: ${theme.indentParagraphs ? '0' : '0 0 0.7em'}; ${theme.indentParagraphs ? 'text-indent: 0.5in;' : ''} }
a { color: ${c.accent}; text-decoration: none; }
${apa ? 'a { color: inherit; }' : ''}
strong { font-weight: 700; }
code { font-family: ${mono}; font-size: 0.86em; background: ${c.calloutBg}; padding: 0.05em 0.3em; border-radius: 2pt; }
pre { font-family: ${mono}; font-size: ${Math.max(8, theme.size - 2)}pt; line-height: 1.45; background: ${c.calloutBg}; padding: 9pt 11pt; border-radius: 3pt; white-space: pre-wrap; word-break: break-word; margin: 0 0 1em; break-inside: avoid; }
pre code { background: none; padding: 0; font-size: 1em; }
ul, ol { margin: 0 0 0.8em; padding-left: 1.4em; }
li { margin: 0.15em 0; }
li::marker { color: ${c.accent}; }
blockquote { margin: 1em 0; padding: 0 0 0 1.1em; border-left: 2pt solid ${c.rule}; color: ${c.muted}; font-style: italic; }
blockquote p { text-indent: 0; }
.callout { margin: 1em 0; padding: 9pt 12pt; background: ${c.calloutBg}; border-left: 3pt solid ${c.accent}; border-radius: 0 3pt 3pt 0; break-inside: avoid; }
.callout.warning, .callout.caution { border-left-color: #b45309; background: #fdf6e7; }
.callout .label { display: block; font-family: ${heading}; font-weight: 700; font-size: 0.82em; letter-spacing: 0.04em; text-transform: uppercase; color: ${c.accent}; margin-bottom: 2pt; }
.callout.warning .label, .callout.caution .label { color: #8a4b08; }
.callout p { margin: 0; text-indent: 0; }
hr { border: 0; border-top: 0.6pt solid ${c.rule}; margin: 1.6em 0; }
table { width: 100%; border-collapse: collapse; margin: 0.6em 0 1.2em; font-size: ${Math.max(8, theme.size - 1)}pt; line-height: 1.35; ${apa ? `border-top: 1pt solid #000; border-bottom: 1pt solid #000;` : ''} }
thead { display: table-header-group; }
th { text-align: left; font-family: ${heading}; font-weight: 700; background: ${c.tableHeadBg}; color: ${c.tableHeadText}; padding: 5pt 7pt; ${apa ? 'border-bottom: 0.6pt solid #000;' : ''} }
td { padding: 4.5pt 7pt; vertical-align: top; border-bottom: ${apa ? '0' : `0.5pt solid ${c.rule}`}; }
tbody tr:nth-child(even) td { background: ${c.tableStripe}; }
tr { break-inside: avoid; }
figure { margin: 1.2em 0 1.4em; break-inside: avoid; text-align: center; }
figure img, figure svg { max-width: 100%; max-height: 120mm; height: auto; display: block; margin: 0 auto; }
figcaption { font-size: ${Math.max(8, theme.size - 1.5)}pt; color: ${c.muted}; margin-top: 6pt; text-align: ${apa ? 'left' : 'center'}; line-height: 1.4; }
figcaption .fig-label { font-weight: 700; color: ${c.text}; }
${apa ? `figure { text-align: left; } figcaption.apa-top { margin: 0 0 6pt; color: #000; font-size: ${theme.size}pt; } figcaption.apa-top .fig-title { display: block; font-style: italic; } ` : ''}
figcaption .credit { display: block; font-size: 0.92em; margin-top: 2pt; }
.references p, p.refitem { padding-left: 0.5in; text-indent: -0.5in; margin: 0 0 0.55em; ${apa ? '' : 'font-size: 0.95em;'} }
.references a, p.refitem a { word-break: break-all; }
.notes { margin-top: 2em; border-top: 0.6pt solid ${c.rule}; padding-top: 0.6em; font-size: ${Math.max(8, theme.size - 1.5)}pt; }
.notes h2 { font-size: ${theme.size}pt; margin-top: 0; }
.notes ol { padding-left: 1.4em; }
sup.fn-ref { font-size: 0.7em; line-height: 0; }
sup.fn-ref a { color: ${c.accent}; }
.toc { break-after: page; }
.toc h2 { margin-top: 0; font-size: ${theme.size * 1.4}pt; ${apa ? 'text-align: center;' : ''} }
.toc ol { list-style: none; padding: 0; margin: 0; }
.toc li { display: flex; align-items: baseline; margin: 0.35em 0; }
.toc li.l2 { padding-left: 1.4em; font-size: 0.95em; color: ${c.muted}; }
.toc .t { flex: 0 1 auto; }
.toc .dots { flex: 1 1 auto; border-bottom: 0.8pt dotted ${c.rule}; margin: 0 6pt; transform: translateY(-3pt); min-width: 12pt; }
.toc .pg { flex: 0 0 2.4em; text-align: right; font-variant-numeric: tabular-nums; }
.toc a { color: inherit; }
.math { margin: 0.8em 0 1em; text-align: center; overflow-x: auto; break-inside: avoid; }
.katex { font-size: 1.08em; }
.rt-mark { position: absolute; left: 0; top: 0; font-size: 1px; color: #ffffff; line-height: 1; }
.cover { height: 251mm; position: relative; break-after: page; overflow: hidden; }
.cover .title { font-family: ${heading}; font-weight: 700; line-height: 1.12; margin: 0; }
.cover .subtitle { margin: 10pt 0 0; line-height: 1.35; }
.cover .meta p { margin: 0 0 3pt; text-indent: 0; }
${coverCss(theme)}
`;
}

function coverCss(theme: Theme): string {
  const c = theme.colors;
  switch (theme.cover) {
    case 'centered':
      return `.cover { display: flex; flex-direction: column; justify-content: center; text-align: center; }
.cover .rule { width: 60%; margin: 0 auto; border-top: 0.8pt solid ${c.rule}; }
.cover .title { font-size: 30pt; color: ${c.coverText}; margin: 22pt 0 0; }
.cover .subtitle { font-size: 14pt; font-style: italic; color: ${c.muted}; margin-bottom: 22pt; }
.cover .meta { position: absolute; bottom: 10mm; left: 0; right: 0; font-size: 11pt; color: ${c.muted}; }`;
    case 'band':
      return `.cover .band { position: absolute; left: -22mm; right: -22mm; top: -24mm; height: 150mm; background: ${c.coverBg}; padding: 0 22mm 18mm; display: flex; flex-direction: column; justify-content: flex-end; }
.cover .kicker { width: 36pt; height: 4pt; background: ${c.accent === c.coverBg ? '#ffffff' : '#7fd1c7'}; margin-bottom: 14pt; }
.cover .title { font-size: 32pt; color: ${c.coverText}; letter-spacing: -0.015em; }
.cover .subtitle { font-size: 14pt; color: rgba(255,255,255,0.86); }
.cover .meta { position: absolute; top: 140mm; left: 0; font-size: 11pt; color: ${c.muted}; }
.cover .meta .author { color: ${c.text}; font-weight: 700; }`;
    case 'apa':
      return `.cover { text-align: center; }
.cover .inner { padding-top: 62mm; }
.cover .title { font-size: ${theme.size}pt; line-height: ${theme.lineHeight}; }
.cover .subtitle { font-size: ${theme.size}pt; font-weight: 700; margin: 0; }
.cover .meta { margin-top: ${theme.size * theme.lineHeight}pt; font-size: ${theme.size}pt; line-height: ${theme.lineHeight}; }
.cover .meta p { margin: 0; }`;
    case 'left':
      return `.cover .panel { position: absolute; left: -22mm; right: -22mm; top: -24mm; bottom: -22mm; background: ${c.coverBg}; padding: 30mm 22mm 26mm; display: flex; flex-direction: column; justify-content: flex-end; }
.cover .mark { position: absolute; top: 26mm; left: 22mm; width: 14pt; height: 14pt; border-radius: 50%; border: 2.4pt solid ${c.accent}; }
.cover .title { font-size: 34pt; color: ${c.coverText}; letter-spacing: -0.02em; max-width: 150mm; }
.cover .subtitle { font-size: 14pt; color: ${c.muted}; max-width: 140mm; }
.cover .meta { margin-top: 26pt; padding-top: 10pt; border-top: 0.8pt solid ${c.rule}; font-size: 10.5pt; color: ${c.muted}; }`;
    case 'minimal':
      return `.cover .inner { padding-top: 40mm; }
.cover .title { font-size: 26pt; font-weight: 600; color: ${c.coverText}; letter-spacing: -0.01em; }
.cover .subtitle { font-size: 13pt; color: ${c.muted}; }
.cover .meta { position: absolute; bottom: 10mm; left: 0; font-size: 9.5pt; color: ${c.muted}; text-transform: none; }`;
  }
}

function coverHtml(doc: PreparedDocument): string {
  const { meta, theme } = doc;
  if (!meta.title) return '';
  const title = `<h1 class="title">${escapeHtml(meta.title)}</h1>`;
  const subtitle = meta.subtitle ? `<p class="subtitle">${escapeHtml(meta.subtitle)}</p>` : '';
  const metaLines = [
    meta.author ? `<p class="author">${escapeHtml(meta.author)}</p>` : '',
    meta.institution ? `<p>${escapeHtml(meta.institution)}</p>` : '',
    meta.course ? `<p>${escapeHtml(meta.course)}</p>` : '',
    meta.date ? `<p>${escapeHtml(meta.date)}</p>` : '',
  ].join('');
  const metaBlock = `<div class="meta">${metaLines}</div>`;
  switch (theme.cover) {
    case 'centered':
      return `<section class="cover"><div class="rule"></div>${title}${subtitle}<div class="rule"></div>${metaBlock}</section>`;
    case 'band':
      return `<section class="cover"><div class="band"><div class="kicker"></div>${title}${subtitle}</div>${metaBlock}</section>`;
    case 'apa':
      return `<section class="cover"><div class="inner">${title}${subtitle}${metaBlock}</div></section>`;
    case 'left':
      return `<section class="cover"><div class="panel"><div class="mark"></div>${title}${subtitle}${metaBlock}</div></section>`;
    case 'minimal':
      return `<section class="cover"><div class="inner">${title}${subtitle}</div>${metaBlock}</section>`;
  }
}

function assetSrc(asset: Asset, mode: 'files' | 'inline', files: Map<string, HtmlFile>): string {
  if (mode === 'inline') return `data:${asset.mime};base64,${asset.data.toString('base64')}`;
  const name = `${asset.key}.${EXT[asset.mime]}`;
  files.set(name, { name, data: asset.data });
  return name;
}

function figureHtml(
  block: Extract<PBlock, { type: 'figure' }>,
  doc: PreparedDocument,
  mode: 'files' | 'inline',
  files: Map<string, HtmlFile>
): string {
  const alt = escapeHtml(
    block.caption.map((r) => r.text).join('') || `${doc.labels.figure} ${block.n}`
  );
  const media =
    block.asset.kind === 'chart'
      ? block.asset.data.toString('utf8').replace('<svg ', `<svg role="img" aria-label="${alt}" `)
      : `<img src="${assetSrc(block.asset, mode, files)}" alt="${alt}" width="${block.asset.width}" height="${block.asset.height}">`;
  const credit = block.credit ? `<span class="credit">${inlinesToHtml(block.credit)}</span>` : '';
  const caption = inlinesToHtml(block.caption);
  if (doc.theme.id === 'academico') {
    // APA 7: bold label and italic title above, note below.
    return `<figure><figcaption class="apa-top"><span class="fig-label">${doc.labels.figure} ${block.n}</span>${caption ? `<span class="fig-title">${caption}</span>` : ''}</figcaption>${media}${credit ? `<figcaption>${credit}</figcaption>` : ''}</figure>`;
  }
  return `<figure>${media}<figcaption><span class="fig-label">${doc.labels.figure} ${block.n}.</span> ${caption}${credit}</figcaption></figure>`;
}

function blockHtml(
  block: PBlock,
  doc: PreparedDocument,
  opts: HtmlBuildOptions,
  files: Map<string, HtmlFile>
): string {
  switch (block.type) {
    case 'heading': {
      const level = Math.min(6, block.level);
      const marker = opts.markers ? `<span class="rt-mark">RTMK${block.id}KM</span>` : '';
      return `<h${level} id="${block.id}">${marker}${inlinesToHtml(block.inlines)}</h${level}>`;
    }
    case 'paragraph':
      return `<p>${inlinesToHtml(block.inlines)}</p>`;
    case 'quote':
      return `<blockquote><p>${inlinesToHtml(block.inlines)}</p></blockquote>`;
    case 'callout':
      return `<div class="callout ${block.kind}"><span class="label">${escapeHtml(doc.labels.callout[block.kind])}</span><p>${inlinesToHtml(block.inlines)}</p></div>`;
    case 'code':
      return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
    case 'hr':
      return '<hr>';
    case 'math':
      return `<div class="math">${renderMath(block.tex, true, mathOutput)}</div>`;
    case 'list': {
      // Nested lists from indentation levels.
      let html = '';
      const stack: number[] = [];
      const tag = block.ordered ? 'ol' : 'ul';
      const open = (first: boolean) =>
        `<${tag}${first && block.ordered && block.start !== 1 ? ` start="${block.start}"` : ''}>`;
      block.items.forEach((item, idx) => {
        while (stack.length && stack[stack.length - 1]! > item.level) {
          html += `</li></${tag}>`;
          stack.pop();
        }
        if (!stack.length || stack[stack.length - 1]! < item.level) {
          html += open(idx === 0);
          stack.push(item.level);
        } else html += '</li>';
        html += `<li>${inlinesToHtml(item.inlines)}`;
      });
      while (stack.length) {
        html += `</li></${tag}>`;
        stack.pop();
      }
      return html;
    }
    case 'table':
      return `<table><thead><tr>${block.header.map((h) => `<th>${inlinesToHtml(h)}</th>`).join('')}</tr></thead><tbody>${block.rows
        .map((row) => `<tr>${row.map((c) => `<td>${inlinesToHtml(c)}</td>`).join('')}</tr>`)
        .join('')}</tbody></table>`;
    case 'figure':
      return figureHtml(block, doc, opts.assets, files);
    case 'references':
      return `<div class="references">${block.items.map((r) => `<p>${inlinesToHtml(r.runs)}</p>`).join('')}</div>`;
    case 'refitem':
      return `<p class="refitem">${inlinesToHtml(block.inlines)}</p>`;
  }
}

function tocHtml(doc: PreparedDocument, pages?: Map<string, number>): string {
  const entries = tocEntries(doc);
  if (!doc.toc || entries.length === 0) return '';
  const items = entries
    .map(
      (e) =>
        `<li class="l${e.level}"><a class="t" href="#${e.id}">${escapeHtml(e.text)}</a><span class="dots"></span><span class="pg">${pages?.get(e.id) ?? ''}</span></li>`
    )
    .join('');
  return `<nav class="toc"><h2>${escapeHtml(doc.labels.contents)}</h2><ol>${items}</ol></nav>`;
}

export function notesHtml(doc: PreparedDocument): string {
  if (doc.footnotes.length === 0) return '';
  return `<section class="notes"><h2>${escapeHtml(doc.labels.notes)}</h2><ol>${doc.footnotes
    .map((f) => `<li id="fn-${escapeHtml(f.id)}" value="${f.n}">${inlinesToHtml(f.inlines)}</li>`)
    .join('')}</ol></section>`;
}

/** Builds the HTML document (and its sibling files in `files` mode). */
export function buildDocumentHtml(
  doc: PreparedDocument,
  opts: HtmlBuildOptions
): { html: string; files: HtmlFile[] } {
  const files = new Map<string, HtmlFile>();
  const hasMath = doc.blocks.some(
    (b) =>
      b.type === 'math' ||
      ('inlines' in b && b.inlines.some((r) => r.math)) ||
      (b.type === 'list' && b.items.some((it) => it.inlines.some((r) => r.math))) ||
      (b.type === 'table' &&
        [b.header, ...b.rows].some((row) => row.some((c) => c.some((r) => r.math))))
  );
  // Gotenberg gets KaTeX's HTML rendering + its fonts; standalone files use MathML.
  mathOutput = opts.assets === 'files' && hasMath && !opts.mathml ? 'htmlAndMathml' : 'mathml';
  let mathCss = '';
  if (mathOutput === 'htmlAndMathml') {
    const k = katexAssets();
    mathCss = k.css;
    for (const f of k.fonts) files.set(f.name, f);
  }
  const fonts =
    opts.embedFonts === false
      ? ''
      : [
          fontFaces(doc.theme.body, opts.assets, files),
          doc.theme.heading !== doc.theme.body
            ? fontFaces(doc.theme.heading, opts.assets, files)
            : '',
          fontFaces(MONO, opts.assets, files),
        ].join('\n');
  const parts: string[] = [];
  if (opts.part !== 'body') parts.push(coverHtml(doc));
  if (opts.part !== 'cover') {
    parts.push(tocHtml(doc, opts.tocPages));
    parts.push('<main>');
    for (const block of doc.blocks) parts.push(blockHtml(block, doc, opts, files));
    parts.push(notesHtml(doc), '</main>');
  }
  const title = escapeHtml(doc.meta.title ?? doc.labels.contents);
  const html = [
    '<!doctype html>',
    `<html lang="${doc.lang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    doc.meta.author ? `<meta name="author" content="${escapeHtml(doc.meta.author)}">` : '',
    '<meta name="generator" content="Roundtable">',
    `<style>${mathCss}${css(doc.theme, fonts)}${opts.part === 'all' && opts.assets === 'inline' ? screenCss(doc.theme) : ''}</style>`,
    '</head>',
    '<body>',
    ...parts,
    '</body>',
    '</html>',
    '',
  ]
    .filter((l) => l !== '')
    .join('\n');
  return { html, files: [...files.values()] };
}

/** Screen layout for the downloadable `html` file (a readable page, not print). */
function screenCss(theme: Theme): string {
  return `
@media screen {
  body { max-width: 46rem; margin: 0 auto; padding: 3rem 1.25rem 4rem; background: #fff; }
  .cover { height: auto; min-height: 0; padding: 0 0 2.5rem; margin-bottom: 2rem; border-bottom: 1px solid ${theme.colors.rule}; overflow: visible; }
  .cover .band, .cover .panel { position: static; margin: 0 0 1rem; padding: 2rem; border-radius: 6px; height: auto; }
  .cover .meta { position: static; margin-top: 1.5rem; }
  .cover .inner { padding-top: 0; }
  .toc { margin-bottom: 2rem; }
  .toc .dots, .toc .pg { display: none; }
}`;
}

/** Gotenberg footer (page numbers). Chromium draws it outside the page CSS. */
export function footerHtml(doc: PreparedDocument): string {
  const c = doc.theme.colors;
  const align = doc.theme.id === 'academico' ? 'right' : 'center';
  return `<!doctype html><html><head><style>
html, body { margin: 0; padding: 0; -webkit-print-color-adjust: exact; }
body { width: 100%; font-family: ${doc.theme.body.fallback}; font-size: 8.5pt; color: ${c.muted}; }
.f { margin: 0 22mm; text-align: ${align}; }
</style></head><body><div class="f"><span class="pageNumber"></span></div></body></html>`;
}
