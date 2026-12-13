import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import katex from 'katex';

/**
 * Server-side math with KaTeX (MIT): `$...$` and `$$...$$` in the model's
 * Markdown become typeset formulas in the HTML → PDF path (HTML + MathML with
 * KaTeX's CSS and fonts sent to Gotenberg) and MathML in `html` / `epub`
 * files. KaTeX never executes anything: `trust: false` blocks \href / \url /
 * \includegraphics and HTML extensions, and errors render as red source text
 * instead of throwing.
 */

export function renderMath(
  tex: string,
  display: boolean,
  output: 'htmlAndMathml' | 'mathml'
): string {
  return katex.renderToString(tex, {
    displayMode: display,
    output,
    throwOnError: false,
    trust: false,
    strict: 'ignore',
    maxSize: 20,
    maxExpand: 500,
  });
}

/** True when KaTeX can parse the expression (used to report bad formulas). */
export function isValidMath(tex: string): boolean {
  try {
    katex.renderToString(tex, {
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      maxExpand: 500,
    });
    return true;
  } catch {
    return false;
  }
}

let assets: { css: string; fonts: Array<{ name: string; data: Buffer }> } | undefined;

/** KaTeX CSS (font URLs flattened to sibling files) and its woff2 fonts. */
export function katexAssets(): { css: string; fonts: Array<{ name: string; data: Buffer }> } {
  if (assets) return assets;
  const dist = join(dirname(require.resolve('katex/package.json')), 'dist');
  const css = readFileSync(join(dist, 'katex.min.css'), 'utf8')
    // Only woff2 sources (Chromium); drop woff/ttf alternatives.
    .replace(/url\(fonts\/([\w-]+)\.woff2\)/g, 'url($1.woff2)')
    .replace(/,url\(fonts\/[\w-]+\.(woff|ttf)\) format\("(woff|truetype)"\)/g, '');
  const fonts = readdirSync(join(dist, 'fonts'))
    .filter((f) => f.endsWith('.woff2'))
    .map((name) => ({ name, data: readFileSync(join(dist, 'fonts', name)) }));
  assets = { css, fonts };
  return assets;
}
