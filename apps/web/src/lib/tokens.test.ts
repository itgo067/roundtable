import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The app's tokens must equal the refined design system's
 * (brand/design-system/refined/project/tokens.json): every colour, light and
 * dark, resolved through packages/brand/tokens.css (`--rt-<name>`) and the
 * spec names apps/web/src/index.css gives them (`--<name>`). The design
 * system lives in the private repo only; the public mirror skips this check.
 */
const ROOT = resolve(__dirname, '../../../..');
const SPEC = resolve(ROOT, 'brand/design-system/refined/project/tokens.json');
const BRAND = readFileSync(resolve(ROOT, 'packages/brand/tokens.css'), 'utf8');
const APP = readFileSync(resolve(ROOT, 'apps/web/src/index.css'), 'utf8');

type Vars = Record<string, string>;

/** Custom properties declared directly inside the first block that matches `selector`. */
function block(css: string, selector: string): Vars {
  const at = css.indexOf(`${selector} {`);
  if (at === -1) throw new Error(`no ${selector}`);
  let depth = 0;
  let end = at;
  for (let i = css.indexOf('{', at); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) {
      end = i;
      break;
    }
  }
  const body = css.slice(css.indexOf('{', at) + 1, end).replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Vars = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

/** Follows var() aliases until a literal value. */
function resolveVar(name: string, scopes: Vars[]): string {
  for (let hops = 0; hops < 10; hops++) {
    const value = scopes.map((s) => s[name]).find((v) => v !== undefined);
    if (value === undefined) throw new Error(`undefined ${name}`);
    const alias = /^var\((--[\w-]+)\)$/.exec(value);
    if (!alias) return value.toLowerCase();
    name = alias[1]!;
  }
  throw new Error(`alias loop at ${name}`);
}

const appRoot = block(APP, ':root');
const brandLight = block(BRAND, ':root');
const brandDark = block(BRAND, ":root[data-theme='dark']");
const light = (n: string) => resolveVar(n, [appRoot, brandLight]);
// Dark redefines only the brand layer; the app's names follow it.
const dark = (n: string) => resolveVar(n, [appRoot, brandDark, brandLight]);

describe.skipIf(!existsSync(SPEC))('tokens follow the refined design system', () => {
  const spec = existsSync(SPEC)
    ? (JSON.parse(readFileSync(SPEC, 'utf8')) as {
        color: { tokens: Array<{ name: string; value: { light: string; dark: string } }> };
        radius: { tokens: Array<{ name: string; value: string }> };
        duration: { tokens: Array<{ name: string; value: string }> };
      })
    : null;

  it('every spec colour exists under its own name with the same light and dark value', () => {
    for (const t of spec!.color.tokens) {
      expect([t.name, light(`--${t.name}`)]).toEqual([t.name, t.value.light.toLowerCase()]);
      expect([t.name, dark(`--${t.name}`)]).toEqual([t.name, t.value.dark.toLowerCase()]);
    }
  });

  it('the app semantic names point at the spec names', () => {
    const pairs: Array<[string, string]> = [
      ['--bg-app', '--paper'],
      ['--bg-surface', '--warm-neutral'],
      ['--bg-surface-2', '--warm-neutral-pressed'],
      ['--bg-elevated', '--elevated'],
      ['--border', '--hairline'],
      ['--border-strong', '--control-line'],
      ['--text-1', '--ink'],
      ['--text-2', '--ink-secondary'],
      ['--text-3', '--ink-meta'],
      ['--accent', '--cobalt'],
      ['--accent-hover', '--cobalt-press'],
      ['--accent-quiet', '--cobalt-wash'],
      ['--accent-line', '--cobalt-line'],
      ['--accent-text', '--cobalt-ink'],
      ['--on-accent', '--on-cobalt'],
      ['--model-1', '--voice-1'],
      ['--model-2', '--voice-2'],
      ['--model-3', '--voice-3'],
    ];
    for (const [app, name] of pairs) {
      expect([app, light(app)]).toEqual([app, light(name)]);
      expect([app, dark(app)]).toEqual([app, dark(name)]);
    }
  });

  it('radii and durations match', () => {
    for (const t of [...spec!.radius.tokens, ...spec!.duration.tokens]) {
      if (!(`--rt-${t.name}` in brandLight)) continue;
      expect([t.name, light(`--${t.name}`)]).toEqual([t.name, String(t.value).toLowerCase()]);
    }
    expect(light('--column')).toBe('46rem');
  });
});
