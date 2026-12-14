import { zipSync, strToU8 } from 'fflate';
import type { Inline } from './markdown';
import { parseInline } from './markdown';
import type { PBlock, PreparedDocument } from './prepare';
import type { ReferenceSpec, SlideSpec } from './spec';
import { bare, type Theme } from './themes';

/**
 * LaTeX output.
 *
 * - `tex`: one compilable `main.tex` (the `.bib` travels inside it through
 *   `filecontents*`, so it compiles on its own; figures are referenced under
 *   `figures/` and need the project zip).
 * - `latex`: the project as a zip — `main.tex`, `references.bib`, `figures/`.
 * - `pdf` with `engine: "latex"`: that project compiled by the internal
 *   LaTeX service (LATEX_URL; docker/latex).
 *
 * Article (default), report (documentType report/business: chapters) or
 * beamer (when `slides` are given). Citations use biblatex-apa (`\parencite`),
 * equations stay LaTeX, footnotes are real `\footnote`s. Every piece of text
 * is escaped; math is the model's TeX, compiled with shell escape disabled.
 */

const SPECIAL: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '^': '\\textasciicircum{}',
  _: '\\_',
  '%': '\\%',
  '~': '\\textasciitilde{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
  '|': '\\textbar{}',
};

export function texEscape(text: string): string {
  return text
    .replace(/[\\{}$&#^_%~<>|]/g, (c) => SPECIAL[c]!)
    .replace(/[“”]/g, '"')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
}

function urlEscape(url: string): string {
  return url.replace(/([%#\\{}])/g, '\\$1');
}

interface TexCtx {
  doc: PreparedDocument;
  footnotes: Map<string, Inline[]>;
}

function inlines(runs: Inline[], ctx: TexCtx): string {
  return runs
    .map((r) => {
      if (r.math) return r.display ? `\\[${r.text}\\]` : `$${r.text}$`;
      if (r.cite) {
        if (r.cite.length === 1) {
          const c = r.cite[0]!;
          return c.locator
            ? `\\parencite[${texEscape(c.locator)}]{${c.id}}`
            : `\\parencite{${c.id}}`;
        }
        return `\\parencites${r.cite.map((c) => (c.locator ? `[${texEscape(c.locator)}]` : '') + `{${c.id}}`).join('')}`;
      }
      if (r.sup && r.footnote)
        return `\\footnote{${inlines(ctx.footnotes.get(r.footnote) ?? [], ctx)}}`;
      let t = texEscape(r.text);
      if (r.code) t = `\\texttt{${t}}`;
      if (r.bold) t = `\\textbf{${t}}`;
      if (r.italic) t = `\\emph{${t}}`;
      if (r.link && /^(https?:|mailto:)/i.test(r.link)) {
        t =
          r.text === r.link ? `\\url{${urlEscape(r.link)}}` : `\\href{${urlEscape(r.link)}}{${t}}`;
      }
      return t;
    })
    .join('');
}

const FIG_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg' };

function blocks(list: PBlock[], ctx: TexCtx, chapters: boolean): string {
  const out: string[] = [];
  const sections = chapters
    ? ['chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph']
    : ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'subparagraph'];
  for (const b of list) {
    switch (b.type) {
      case 'heading': {
        const cmd = sections[Math.min(6, b.level) - 1]!;
        if (
          /^(referencias|references|bibliograf)/i.test(b.text) &&
          list.some((x) => x.type === 'references')
        )
          break;
        out.push(`\\${cmd}{${inlines(b.inlines, ctx)}}\\label{${b.id}}`);
        break;
      }
      case 'paragraph':
        out.push(inlines(b.inlines, ctx));
        break;
      case 'quote':
        out.push(`\\begin{quote}\n\\itshape ${inlines(b.inlines, ctx)}\n\\end{quote}`);
        break;
      case 'callout':
        out.push(
          `\\begin{rtcallout}{${texEscape(ctx.doc.labels.callout[b.kind])}}\n${inlines(b.inlines, ctx)}\n\\end{rtcallout}`
        );
        break;
      case 'code':
        out.push(
          `\\begin{verbatim}\n${b.text.replace(/\\end\{verbatim\}/g, '\\end {verbatim}')}\n\\end{verbatim}`
        );
        break;
      case 'math':
        out.push(`\\begin{equation}\n${b.tex}\n\\end{equation}`);
        break;
      case 'hr':
        out.push('\\medskip\\noindent\\rule{\\linewidth}{0.4pt}\\medskip');
        break;
      case 'list': {
        const env = b.ordered ? 'enumerate' : 'itemize';
        const stack: number[] = [];
        const lines: string[] = [];
        for (const item of b.items) {
          while (stack.length && stack[stack.length - 1]! > item.level) {
            lines.push(`\\end{${env}}`);
            stack.pop();
          }
          if (!stack.length || stack[stack.length - 1]! < item.level) {
            lines.push(`\\begin{${env}}`);
            stack.push(item.level);
          }
          lines.push(`  \\item ${inlines(item.inlines, ctx)}`);
        }
        while (stack.length) {
          lines.push(`\\end{${env}}`);
          stack.pop();
        }
        out.push(lines.join('\n'));
        break;
      }
      case 'table': {
        const cols = Math.max(1, b.header.length);
        const row = (cells: Inline[][]) => cells.map((c) => inlines(c, ctx)).join(' & ');
        out.push(
          [
            '\\begin{table}[htbp]',
            '\\centering\\small',
            `\\begin{tabularx}{\\linewidth}{${'>{\\raggedright\\arraybackslash}X'.repeat(cols)}}`,
            '\\toprule',
            `${row(b.header.map((h) => h.map((r) => ({ ...r, bold: true }))))} \\\\`,
            '\\midrule',
            ...b.rows.map((r) => `${row(r)} \\\\`),
            '\\bottomrule',
            '\\end{tabularx}',
            '\\end{table}',
          ].join('\n')
        );
        break;
      }
      case 'figure': {
        const ext = FIG_EXT[b.asset.mime];
        if (!ext) break;
        const caption = inlines(b.caption, ctx);
        const credit = b.credit
          ? `\n\\par\\vspace{2pt}{\\footnotesize ${inlines(b.credit, ctx)}\\par}`
          : '';
        out.push(
          [
            '\\begin{figure}[htbp]',
            '\\centering',
            `\\includegraphics[width=0.85\\linewidth,height=0.45\\textheight,keepaspectratio]{figures/${b.asset.key}.${ext}}`,
            `\\caption{${caption || `${texEscape(ctx.doc.labels.figure)} ${b.n}`}}\\label{fig:${b.n}}${credit}`,
            '\\end{figure}',
          ].join('\n')
        );
        break;
      }
      case 'references':
        out.push(`\\printbibliography[title={${texEscape(ctx.doc.labels.references)}}]`);
        break;
      case 'refitem':
        out.push(`\\noindent\\hangindent=0.5in ${inlines(b.inlines, ctx)}`);
        break;
    }
  }
  return out.join('\n\n');
}

/** BibTeX / biblatex entries from the structured references. */
export function renderBib(refs: ReferenceSpec[]): string {
  const field = (k: string, v: string | undefined) => (v ? `  ${k} = {${texEscape(v)}},\n` : '');
  return refs
    .map((r) => {
      const type =
        r.type === 'article'
          ? 'article'
          : r.type === 'chapter'
            ? 'incollection'
            : r.type === 'web'
              ? 'online'
              : r.type === 'report'
                ? 'report'
                : r.container && r.volume
                  ? 'article'
                  : 'book';
      const authors = (r.authors ?? [])
        .map((a) => (a.includes(',') ? texEscape(a) : `{${texEscape(a)}}`))
        .join(' and ');
      return (
        `@${type}{${r.id.replace(/[^\w:.-]/g, '')},\n` +
        (authors ? `  author = {${authors}},\n` : '') +
        field('title', r.title) +
        (r.year !== undefined ? `  date = {${String(r.year).replace(/[^\w-]/g, '')}},\n` : '') +
        field(
          type === 'article'
            ? 'journaltitle'
            : type === 'incollection'
              ? 'booktitle'
              : type === 'online'
                ? 'organization'
                : 'note',
          r.container
        ) +
        field('publisher', r.publisher) +
        field('volume', r.volume) +
        field('number', r.issue) +
        field('pages', r.pages?.replace(/[–-]/, '--')) +
        field('edition', r.edition) +
        (r.doi
          ? `  doi = {${r.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/[{}\\%]/g, '')}},\n`
          : '') +
        (r.url && /^https?:\/\//i.test(r.url) ? `  url = {${urlEscape(r.url)}},\n` : '') +
        '}\n'
      );
    })
    .join('\n');
}

function fontPackages(theme: Theme): string {
  switch (theme.id) {
    case 'clasico':
      return '\\usepackage{tgpagella}';
    case 'academico':
      return '\\usepackage{mathptmx}';
    case 'moderno':
      return '\\usepackage[scaled=0.92]{helvet}\n\\renewcommand{\\familydefault}{\\sfdefault}';
    case 'minimal':
      return '\\usepackage{tgheros}\n\\renewcommand{\\familydefault}{\\sfdefault}';
    case 'roundtable':
      return '\\usepackage{tgadventor}\n\\renewcommand{\\familydefault}{\\sfdefault}';
  }
}

function preamble(doc: PreparedDocument, cls: string, hasBib: boolean): string[] {
  const t = doc.theme;
  const babel =
    doc.lang === 'es'
      ? '\\usepackage[spanish,es-noshorthands,es-tabla]{babel}'
      : '\\usepackage[english]{babel}';
  return [
    `\\documentclass[${t.id === 'academico' ? '12pt' : '11pt'},a4paper${cls === 'article' && doc.meta.title ? ',titlepage' : ''}]{${cls}}`,
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    babel,
    fontPackages(t),
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage[a4paper,margin=2.5cm]{geometry}',
    '\\usepackage{graphicx}',
    '\\usepackage[table]{xcolor}',
    '\\usepackage{booktabs,tabularx,array}',
    '\\usepackage{csquotes}',
    '\\usepackage[font=small,labelfont=bf]{caption}',
    '\\usepackage{microtype}',
    t.id === 'academico' ? '\\usepackage{setspace}\n\\doublespacing' : '\\usepackage{parskip}',
    `\\definecolor{rtaccent}{HTML}{${bare(t.colors.accent)}}`,
    `\\definecolor{rtheading}{HTML}{${bare(t.colors.heading)}}`,
    `\\definecolor{rtcallout}{HTML}{${bare(t.colors.calloutBg)}}`,
    '\\usepackage{sectsty}',
    t.id === 'academico'
      ? '\\allsectionsfont{\\normalsize\\bfseries}'
      : '\\allsectionsfont{\\color{rtheading}}',
    '\\newsavebox{\\rtbox}',
    '\\newenvironment{rtcallout}[1]{\\par\\medskip\\noindent\\begin{lrbox}{\\rtbox}\\begin{minipage}{\\dimexpr\\linewidth-2\\fboxsep\\relax}\\textbf{\\color{rtaccent}#1.}\\ }{\\end{minipage}\\end{lrbox}\\colorbox{rtcallout}{\\usebox{\\rtbox}}\\par\\medskip}',
    ...(hasBib
      ? ['\\usepackage[style=apa,backend=biber]{biblatex}', '\\addbibresource{references.bib}']
      : []),
    `\\usepackage[colorlinks=true,linkcolor=${t.id === 'academico' ? 'black' : 'rtaccent'},urlcolor=rtaccent,citecolor=${t.id === 'academico' ? 'black' : 'rtaccent'}]{hyperref}`,
    '\\urlstyle{same}',
  ];
}

function titleBlock(doc: PreparedDocument): string[] {
  const m = doc.meta;
  if (!m.title) return [];
  const authorLines = [m.author, m.institution, m.course].filter(Boolean).map((l) => texEscape(l!));
  return [
    `\\title{${texEscape(m.title)}${m.subtitle ? `\\\\[0.6em]\\large ${texEscape(m.subtitle)}` : ''}}`,
    `\\author{${authorLines.join('\\\\')}}`,
    `\\date{${texEscape(m.date)}}`,
  ];
}

export interface LatexProject {
  mainTex: string;
  bib?: string;
  figures: Array<{ name: string; data: Buffer }>;
}

export function buildLatexProject(
  doc: PreparedDocument,
  refs: ReferenceSpec[],
  documentType?: string
): LatexProject {
  const hasBib = refs.length > 0;
  const chapters = documentType === 'report' || documentType === 'business';
  const cls = chapters ? 'report' : 'article';
  const ctx: TexCtx = { doc, footnotes: new Map(doc.footnotes.map((f) => [f.id, f.inlines])) };
  const body = blocks(doc.blocks, ctx, chapters);
  const needsBibPrint = hasBib && !doc.blocks.some((b) => b.type === 'references');
  const lines = [
    '% Generated by Roundtable (https://github.com/Synesis-Corp/roundtable).',
    '% Compile: latexmk -pdf main.tex   (biber runs automatically for the references)',
    ...preamble(doc, cls, hasBib),
    ...titleBlock(doc),
    '',
    '\\begin{document}',
    ...(doc.meta.title ? ['\\maketitle'] : []),
    ...(doc.toc ? ['\\tableofcontents', '\\clearpage'] : []),
    '',
    body,
    '',
    ...(needsBibPrint ? [`\\printbibliography[title={${texEscape(doc.labels.references)}}]`] : []),
    '\\end{document}',
    '',
  ];
  const figures = doc.blocks
    .filter(
      (b): b is Extract<PBlock, { type: 'figure' }> =>
        b.type === 'figure' && Boolean(FIG_EXT[b.asset.mime])
    )
    .map((b) => ({ name: `figures/${b.asset.key}.${FIG_EXT[b.asset.mime]}`, data: b.asset.data }));
  return { mainTex: lines.join('\n'), bib: hasBib ? renderBib(refs) : undefined, figures };
}

/** Beamer deck from slide specs (images resolved by the caller as figure assets). */
export function buildBeamerProject(
  doc: PreparedDocument,
  slides: SlideSpec[],
  imageFor: (src: string) => { name: string; data: Buffer } | undefined
): LatexProject {
  const t = doc.theme;
  const figures = new Map<string, Buffer>();
  const md = (text: string) => inlines(parseInline(text), { doc, footnotes: new Map() });
  const frames: string[] = [];
  for (const s of slides) {
    const notes = s.notes ? `\n\\note{${texEscape(s.notes)}}` : '';
    switch (s.layout) {
      case 'title':
        frames.push(`\\begin{frame}\n\\titlepage${notes}\n\\end{frame}`);
        break;
      case 'section':
        frames.push(
          `\\section{${texEscape(s.title ?? '')}}\n\\begin{frame}\n\\sectionpage${notes}\n\\end{frame}`
        );
        break;
      case 'quote':
        frames.push(
          `\\begin{frame}\n\\begin{quote}\\Large\\itshape ${texEscape(s.quote ?? s.body ?? '')}\\end{quote}${s.attribution ? `\n\\hfill--- ${texEscape(s.attribution)}` : ''}${notes}\n\\end{frame}`
        );
        break;
      case 'two-column':
        frames.push(
          `\\begin{frame}{${texEscape(s.title ?? '')}}\n\\begin{columns}[T]\n\\begin{column}{0.48\\textwidth}\n${md(s.left ?? '')}\n\\end{column}\n\\begin{column}{0.48\\textwidth}\n${md(s.right ?? '')}\n\\end{column}\n\\end{columns}${notes}\n\\end{frame}`
        );
        break;
      default: {
        const parts: string[] = [];
        if (s.bullets?.length)
          parts.push(
            `\\begin{itemize}\n${s.bullets.map((b) => `  \\item ${md(b.trim())}`).join('\n')}\n\\end{itemize}`
          );
        if (s.body) parts.push(md(s.body));
        const img = s.image ? imageFor(s.image) : undefined;
        if (img) {
          figures.set(img.name, img.data);
          parts.push(
            `\\begin{center}\\includegraphics[width=0.8\\linewidth,height=0.62\\textheight,keepaspectratio]{${img.name}}${s.caption ? `\\\\[2pt]{\\footnotesize ${texEscape(s.caption)}}` : ''}\\end{center}`
          );
        }
        frames.push(
          `\\begin{frame}{${texEscape(s.title ?? '')}}\n${parts.join('\n')}${notes}\n\\end{frame}`
        );
      }
    }
  }
  const babel =
    doc.lang === 'es'
      ? '\\usepackage[spanish,es-noshorthands]{babel}'
      : '\\usepackage[english]{babel}';
  const main = [
    '% Generated by Roundtable. Compile: latexmk -pdf main.tex',
    '\\documentclass[aspectratio=169,11pt]{beamer}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    babel,
    fontPackages(t),
    '\\usepackage{amsmath,amssymb,graphicx}',
    '\\usetheme{default}',
    '\\setbeamertemplate{navigation symbols}{}',
    '\\setbeamertemplate{footline}[frame number]',
    `\\definecolor{rtaccent}{HTML}{${bare(t.colors.accent)}}`,
    `\\definecolor{rtheading}{HTML}{${bare(t.colors.heading)}}`,
    '\\setbeamercolor{frametitle}{fg=rtheading}',
    '\\setbeamercolor{title}{fg=rtheading}',
    '\\setbeamercolor{structure}{fg=rtaccent}',
    ...titleBlock(doc),
    '\\begin{document}',
    ...frames,
    '\\end{document}',
    '',
  ].join('\n');
  return { mainTex: main, figures: [...figures.entries()].map(([name, data]) => ({ name, data })) };
}

/** Single-file `.tex`: the bibliography travels inside through filecontents*. */
export function singleTex(project: LatexProject): string {
  if (!project.bib) return project.mainTex;
  return `\\begin{filecontents*}[overwrite]{references.bib}\n${project.bib}\\end{filecontents*}\n${project.mainTex}`;
}

export function zipProject(project: LatexProject): Buffer {
  const files: Record<string, Uint8Array> = { 'main.tex': strToU8(project.mainTex) };
  if (project.bib) files['references.bib'] = strToU8(project.bib);
  for (const f of project.figures) files[f.name] = new Uint8Array(f.data);
  return Buffer.from(zipSync(files, { level: 6 }));
}

/** Compiles a project zip with the internal LaTeX service (LATEX_URL). */
export async function compileLatex(projectZip: Buffer, signal?: AbortSignal): Promise<Buffer> {
  const base = process.env.LATEX_URL?.trim().replace(/\/+$/, '');
  if (!base) throw new LatexUnavailableError('LATEX_URL is not set');
  const timeout = AbortSignal.timeout(120_000);
  let res: Response;
  try {
    res = await fetch(`${base}/compile`, {
      method: 'POST',
      body: new Uint8Array(projectZip),
      headers: { 'content-type': 'application/zip' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (err) {
    throw new LatexUnavailableError(`the LaTeX service is unreachable: ${(err as Error).message}`);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new LatexCompileError(body.error ?? `LaTeX service answered ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

export class LatexUnavailableError extends Error {}
export class LatexCompileError extends Error {}

export function latexAvailable(): boolean {
  return Boolean(process.env.LATEX_URL?.trim());
}
