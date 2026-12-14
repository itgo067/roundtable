import { describe, expect, it } from 'vitest';
import { parse } from 'acorn';
import { readTokens, tokensCheck, tokensForPrompt, tokenVars } from './design-tokens';
import { detectKind, kindById, kindChecksFor, KINDS, kindSection, resolveKind } from './kinds';
import {
  injectProbe,
  PROBE_SOURCE,
  ProbeReportSchema,
  runtimeCheck,
  selftestCheck,
  SelftestReportSchema,
} from './probe';
import { isGood } from './checks';

describe('design-token contract', () => {
  const tokens = readTokens({
    palette: { bg: '#fffdf8', Ink: '#1b1b1b', 'bad;': '#000', accent: 'red; } body {' },
    fonts: { heading: 'Fraunces, serif', body: 'system-ui' },
    radii: { md: '8px' },
    spacing: {},
    breakpoints: { md: '720px' },
  })!;

  it('reads clean tokens (names normalized, unsafe values dropped)', () => {
    expect(tokens.palette).toEqual({ bg: '#fffdf8', ink: '#1b1b1b', bad: '#000' });
    expect(tokenVars(tokens).map((v) => v.name)).toEqual([
      '--color-bg',
      '--color-ink',
      '--color-bad',
      '--font-heading',
      '--font-body',
      '--radius-md',
    ]);
    expect(tokensForPrompt(tokens)).toContain('--color-bg: #fffdf8');
    expect(readTokens({})).toBeNull();
    expect(readTokens('x')).toBeNull();
  });

  it('checks declared/used custom properties and loaded fonts; coverage is a non-blocking score', () => {
    const files = [
      {
        path: 'index.html',
        content:
          '<link href="https://fonts.googleapis.com/css2?family=Fraunces:wght@600&display=swap" rel="stylesheet"><div style="--x: 1"></div>',
      },
      {
        path: 'styles.css',
        content:
          ':root{--color-bg:#fffdf8;--color-ink:#1b1b1b;--font-heading:Fraunces}\nbody{background:var(--color-bg);color:var(--color-ink);font-family:var(--font-heading);padding:var(--x)}\n@media (min-width: 720px){body{margin:0}}',
      },
    ];
    const c = tokensCheck(files, tokens);
    expect(c.claims.every((x) => x.passed)).toBe(true);
    // 3 of 6 vars + the breakpoint: 4 / 7.
    expect(c.score).toBe(0.57);
    expect(c.threshold).toBeUndefined();
    expect(isGood(c)).toBe(true);
    expect(c.note).toContain('--color-bad');
  });

  it('an undeclared var() and an unloaded font fail their claims', () => {
    const c = tokensCheck(
      [{ path: 'a.css', content: 'a{color:var(--color-acent);border:var(--line, 1px)}' }],
      tokens,
      'en'
    );
    const byId = Object.fromEntries(c.claims.map((x) => [x.id, x]));
    expect(byId['vars-defined']).toMatchObject({
      passed: false,
      detail: 'Not declared: --color-acent',
    });
    expect(byId['fonts-loaded']).toMatchObject({ passed: false });
    expect(byId['fonts-loaded']!.detail).toContain('Fraunces');
    // Without tokens there is only the var() claim.
    expect(tokensCheck([], null).claims.map((x) => x.id)).toEqual(['vars-defined']);
  });
});

describe('kinds as data', () => {
  it('detects ES / EN phrases on whole words', () => {
    expect(detectKind('Hazme una calculadora de propinas')!.id).toBe('tool');
    expect(detectKind('A booking form for my salon')!.id).toBe('form');
    expect(detectKind('Un juego de memoria')!.id).toBe('game');
    expect(detectKind('Presentación de 10 diapositivas')!.id).toBe('slides');
    expect(detectKind('Dashboard de métricas de ventas')!.id).toBe('dashboard');
    expect(detectKind('information about my format')).toBeNull();
    expect(detectKind('Guía de estudio sobre la jornada electoral')!.id).toBe('quiz');
    expect(detectKind('A trivia quiz about rivers')!.id).toBe('quiz');
  });

  it('conditional kind checks apply only when the intent calls for them', () => {
    const tool = kindById('tool');
    expect(kindChecksFor(tool, 'Generador de nombres para mi perro')).toEqual([]);
    expect(kindChecksFor(tool, 'Conversor de monedas')).toEqual(['numeric-input']);
    expect(kindChecksFor(tool, 'Tip calculator for my team')).toEqual(['numeric-input']);
    expect(kindChecksFor(kindById('landing'), '')).toEqual(['heading', 'cta']);
    expect(kindChecksFor(null, 'calculadora')).toEqual([]);
  });

  it('Planifica’s kind wins; an explicit null means none; unknown falls back to phrases', () => {
    expect(resolveKind('landing', 'una calculadora')!.id).toBe('landing');
    expect(resolveKind(null, 'una calculadora', true)).toBeNull();
    expect(resolveKind('cohete', 'una calculadora')!.id).toBe('tool');
    expect(resolveKind(undefined, 'una calculadora', false)!.id).toBe('tool');
  });

  it('every library is pinned and from an allowed CDN; prompt sections name the self-test', () => {
    for (const k of KINDS)
      for (const lib of k.libs)
        expect(lib.url).toMatch(/^https:\/\/(esm\.sh|cdn\.jsdelivr\.net)\/.+@\d+\.\d+\.\d+/);
    const build = kindSection(kindById('form'), 'build', 'es');
    expect(build).toContain('selftest.js');
    expect(build).toContain("location.hash === '#selftest'");
    expect(build).toContain('r8e-selftest');
    expect(kindSection(kindById('landing'), 'build', 'es')).not.toContain('selftest');
    expect(kindSection(null, 'build', 'es')).toBe('');
  });
});

describe('runtime probe', () => {
  it('is valid JavaScript with no globals (one IIFE) that only listens and posts', () => {
    const ast = parse(PROBE_SOURCE, { ecmaVersion: 'latest', sourceType: 'script' }) as unknown as {
      body: Array<{ type: string; expression?: { type: string } }>;
    };
    expect(ast.body).toHaveLength(1);
    expect(ast.body[0]!.type).toBe('ExpressionStatement');
    expect(ast.body[0]!.expression!.type).toBe('CallExpression');
    expect(PROBE_SOURCE).toContain("type:'r8e-probe'");
    // It never writes to the DOM.
    expect(PROBE_SOURCE).not.toMatch(/innerHTML|appendChild|setAttribute|style\./);
  });

  it('goes first in <head>, else after <html>, else after the doctype', () => {
    const tag = `<script>${PROBE_SOURCE}</script>`;
    expect(injectProbe('<html><head><title>x</title></head></html>')).toBe(
      `<html><head>${tag}<title>x</title></head></html>`
    );
    expect(injectProbe('<!doctype html><html lang="es"><body>x</body></html>')).toBe(
      `<!doctype html><html lang="es">${tag}<body>x</body></html>`
    );
    expect(injectProbe('<!DOCTYPE html><p>x</p>')).toBe(`<!DOCTYPE html>${tag}<p>x</p>`);
    expect(injectProbe('<p>x</p>')).toBe(`${tag}<p>x</p>`);
  });

  it('reports become claims; no report is an unknown, never a pass', () => {
    const r = ProbeReportSchema.parse({
      type: 'r8e-probe',
      errors: [],
      failed: ['https://evil.example/a.js (script-src-elem)'],
      overflow: true,
      width: 390,
      unnamed: ['button.icon'],
    });
    const c = runtimeCheck(r);
    expect(c.claims.map((x) => [x.id, x.passed])).toEqual([
      ['no-errors', true],
      ['resources', false],
      ['no-overflow', false],
      ['names', false],
    ]);
    expect(c.claims[2]!.title).toBe('No se desborda a lo ancho (390px)');
    expect(runtimeCheck(null)).toMatchObject({ unknowns: ['No se pudo observar en ejecución'] });
    expect(isGood(runtimeCheck(null))).toBe(false);
    expect(
      ProbeReportSchema.safeParse({ type: 'r8e-probe', errors: Array(11).fill('x') }).success
    ).toBe(false);
  });

  it('self-test steps become claims; missing is an unknown', () => {
    const s = SelftestReportSchema.parse({
      type: 'r8e-selftest',
      steps: [
        { name: 'Completar el formulario', passed: true },
        { name: 'Enviar y ver la confirmación', passed: false, detail: 'No apareció' },
      ],
    });
    const c = selftestCheck(s);
    expect(c.claims).toEqual([
      { id: 'step-1', title: 'Completar el formulario', passed: true, detail: '' },
      { id: 'step-2', title: 'Enviar y ver la confirmación', passed: false, detail: 'No apareció' },
    ]);
    expect(selftestCheck(null, 'en').unknowns).toEqual([
      'Could not verify the self-test: it sent no results in time',
    ]);
    expect(selftestCheck(null).unknowns).toEqual([
      'No se pudo verificar la autoprueba: no envió resultados a tiempo',
    ]);
    expect(SelftestReportSchema.safeParse({ type: 'r8e-selftest', steps: [] }).success).toBe(false);
  });
});
