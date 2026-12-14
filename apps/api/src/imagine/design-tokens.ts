import postcss from 'postcss';
import { makeCheck, type CheckClaim, type ImagineCheck } from './checks';
import { cssSources } from './static-checks';
import { extensionOf, type ProjectFile } from './workspace';

/**
 * The design-token contract (docs/imagine.md, «Tokens de diseño»). Diseña
 * answers with structured tokens (palette, fonts, radii, spacing,
 * breakpoints) besides its prose brief; Construye declares them as CSS custom
 * properties (`--color-<name>`, `--font-<name>`, `--radius-<name>`,
 * `--space-<name>`) and uses them through `var()`. The scan (postcss, parse
 * only) checks that every `var()` the app uses is declared and that the
 * Google Fonts the tokens name are loaded. How many tokens made it into the
 * CSS is a SCORE without a threshold: informational, never blocking.
 *
 * Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 */

export interface DesignTokens {
  palette: Record<string, string>;
  fonts: Record<string, string>;
  radii: Record<string, string>;
  spacing: Record<string, string>;
  breakpoints: Record<string, string>;
}

const GROUPS = ['palette', 'fonts', 'radii', 'spacing', 'breakpoints'] as const;
const PREFIX: Record<Exclude<(typeof GROUPS)[number], 'breakpoints'>, string> = {
  palette: '--color-',
  fonts: '--font-',
  radii: '--radius-',
  spacing: '--space-',
};

/** Families that never need loading. */
const SYSTEM_FONTS = new Set([
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  '-apple-system',
  'blinkmacsystemfont',
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'arial',
  'helvetica',
  'helvetica neue',
  'georgia',
  'times',
  'times new roman',
  'courier',
  'courier new',
  'verdana',
  'tahoma',
  'trebuchet ms',
  'segoe ui',
  'roboto mono',
  'menlo',
  'consolas',
]);

/** Diseña's `tokens` JSON → clean tokens, or null when there are none. */
export function readTokens(raw: unknown): DesignTokens | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out = {} as DesignTokens;
  let n = 0;
  for (const g of GROUPS) {
    out[g] = {};
    const group = r[g];
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
    for (const [k, v] of Object.entries(group as Record<string, unknown>).slice(0, 12)) {
      const key = k
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24);
      const value = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
      if (!key || !value || value.length > 80 || /[;{}<>]/.test(value)) continue;
      out[g][key] = value;
      n++;
    }
  }
  return n > 0 ? out : null;
}

/** The custom properties Construye must declare for these tokens. */
export function tokenVars(t: DesignTokens): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const g of ['palette', 'fonts', 'radii', 'spacing'] as const)
    for (const [k, v] of Object.entries(t[g])) out.push({ name: `${PREFIX[g]}${k}`, value: v });
  return out;
}

/** The tokens as the builder's contract (one line per group). */
export function tokensForPrompt(t: DesignTokens): string {
  const vars = tokenVars(t)
    .map((v) => `${v.name}: ${v.value}`)
    .join('; ');
  const bps = Object.entries(t.breakpoints)
    .map(([k, v]) => `${k} = ${v}`)
    .join(', ');
  return `Design tokens (declare EXACTLY these CSS custom properties in :root and use them with var(); load any named Google font from fonts.googleapis.com): ${vars}${bps ? `. Breakpoints for @media: ${bps}` : ''}.`;
}

function firstFamily(value: string): string {
  return (value.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, '');
}

/** The families loaded from Google Fonts (`family=Inter:wght@400` → «inter»). */
function googleFamilies(files: readonly ProjectFile[]): Set<string> {
  const out = new Set<string>();
  for (const f of files) {
    const ext = extensionOf(f.path);
    if (!['html', 'htm', 'css'].includes(ext)) continue;
    for (const m of f.content.matchAll(/fonts\.googleapis\.com\/css2?\?([^"')\s]+)/g)) {
      const query = m[1]!.replace(/&amp;/g, '&');
      for (const part of query.split('&')) {
        if (!part.startsWith('family=')) continue;
        for (const fam of decodeURIComponent(part.slice(7).replace(/\+/g, ' ')).split('|'))
          out.add(fam.split(':')[0]!.trim().toLowerCase());
      }
    }
  }
  return out;
}

/** The `tokens` check of a version (see the top of the file). */
export function tokensCheck(
  files: readonly ProjectFile[],
  tokens: DesignTokens | null,
  locale: 'es' | 'en' = 'es'
): ImagineCheck {
  const es = locale === 'es';
  const declared = new Map<string, string>();
  const used = new Set<string>();
  const media: string[] = [];
  for (const { css } of cssSources(files)) {
    let root: postcss.Root;
    try {
      root = postcss.parse(css, { from: undefined });
    } catch {
      continue; // reported by the static check (css-syntax)
    }
    root.walkDecls((d) => {
      if (d.prop.startsWith('--')) declared.set(d.prop, d.value.trim());
      for (const m of d.value.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g))
        if (!m[2]) used.add(m[1]!);
    });
    root.walkAtRules('media', (a) => {
      media.push(a.params);
    });
  }
  // Inline styles and scripts can use and set custom properties too.
  for (const f of files) {
    const ext = extensionOf(f.path);
    if (!['html', 'htm', 'js', 'mjs'].includes(ext)) continue;
    for (const m of f.content.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g))
      if (!m[2]) used.add(m[1]!);
    for (const m of f.content.matchAll(/setProperty\(\s*['"](--[A-Za-z0-9_-]+)['"]/g))
      declared.set(m[1]!, '');
    for (const m of f.content.matchAll(/style\s*=\s*"([^"]*)"/g))
      for (const d of m[1]!.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) declared.set(d[1]!, '');
  }

  const claims: CheckClaim[] = [];
  const undefinedVars = [...used].filter((v) => !declared.has(v)).sort();
  claims.push({
    id: 'vars-defined',
    title: es
      ? 'Cada var(--…) que usa el CSS está declarada'
      : 'Every var(--…) the CSS uses is declared',
    passed: undefinedVars.length === 0,
    detail:
      undefinedVars.length > 0
        ? (es ? 'Sin declarar: ' : 'Not declared: ') + undefinedVars.slice(0, 6).join(', ')
        : '',
  });

  if (!tokens) return makeCheck('tokens', claims);

  // Google Fonts named by the tokens are loaded.
  const loaded = googleFamilies(files);
  const missingFonts = [
    ...new Set(Object.values(tokens.fonts).map(firstFamily).filter(Boolean)),
  ].filter((f) => !SYSTEM_FONTS.has(f.toLowerCase()) && !loaded.has(f.toLowerCase()));
  claims.push({
    id: 'fonts-loaded',
    title: es ? 'Las fuentes del diseño se cargan' : 'The design fonts are loaded',
    passed: missingFonts.length === 0,
    detail:
      missingFonts.length > 0
        ? (es
            ? 'Falta cargar desde fonts.googleapis.com: '
            : 'Not loaded from fonts.googleapis.com: ') + missingFonts.join(', ')
        : '',
  });

  // Coverage: the share of tokens that made it into the CSS (non-blocking).
  const vars = tokenVars(tokens);
  const bps = Object.values(tokens.breakpoints);
  const covered =
    vars.filter((v) => declared.has(v.name)).length +
    bps.filter((b) => media.some((m) => m.replace(/\s+/g, '').includes(b.replace(/\s+/g, ''))))
      .length;
  const total = vars.length + bps.length;
  const unusedTokens = vars.filter((v) => declared.has(v.name) && !used.has(v.name));
  const missing = vars.filter((v) => !declared.has(v.name)).map((v) => v.name);
  const note = [
    missing.length > 0
      ? (es ? 'Sin declarar: ' : 'Not declared: ') + missing.slice(0, 4).join(', ')
      : '',
    unusedTokens.length > 0
      ? (es ? 'Declarados sin usar: ' : 'Declared, unused: ') +
        unusedTokens
          .slice(0, 4)
          .map((v) => v.name)
          .join(', ')
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return makeCheck('tokens', claims, {
    ...(total > 0 ? { score: Math.round((covered / total) * 100) / 100 } : {}),
    note,
  });
}
