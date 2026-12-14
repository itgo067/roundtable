import { describe, expect, it } from 'vitest';
import { KIND_CHECKS, staticChecks } from './static-checks';
import { KINDS, kindById, kindCheckId } from './kinds';
import type { ProjectFile } from './workspace';

const HEAD =
  '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>';
const page = (body: string) => `${HEAD}${body}</body></html>`;

function failing(files: ProjectFile[], opts = {}) {
  const c = staticChecks(files, opts);
  return Object.fromEntries(c.claims.filter((x) => !x.passed).map((x) => [x.id, x.detail]));
}

describe('deterministic checks (parse only)', () => {
  it('a clean app passes every claim', () => {
    const c = staticChecks([
      {
        path: 'index.html',
        content: page('<h1 id="t">Hola</h1><script type="module" src="app.js"></script>'),
      },
      {
        path: 'app.js',
        content:
          "import { h } from 'https://esm.sh/preact@10.19.3';\nimport { x } from './lib/x.js';\ndocument.getElementById('t').textContent = h + x;",
      },
      { path: 'lib/x.js', content: 'export const x = 1;' },
    ]);
    expect(c.claims.filter((x) => !x.passed)).toEqual([]);
    expect(c.passed).toBe(true);
    expect(c.note).toBe('');
  });

  it('entry page, local references and the CDN allowlist (must hold)', () => {
    const f = failing([
      {
        path: 'app.html',
        content:
          '<script src="missing.js"></script><script src="https://evil.example/a.js"></script><a href="about">x</a><a href="#top">t</a><img src="data:image/png;base64,AA" alt="">',
      },
      { path: 'about.html', content: 'a' },
    ]);
    expect(f.entry).toBe('Falta index.html.');
    expect(f['local-refs']).toContain('missing.js, que no existe');
    expect(f['local-refs']).not.toContain('about');
    expect(f['cdn-allowlist']).toContain('evil.example');
    const c = staticChecks([{ path: 'x.html', content: '' }]);
    expect(c.claims.find((x) => x.id === 'entry')!.must).toBe(true);
  });

  it('JavaScript syntax via the parser, in files and inline scripts', () => {
    const f = failing([
      {
        path: 'index.html',
        content: page('<script>let a = ;</script><script type="module" src="app.js"></script>'),
      },
      { path: 'app.js', content: 'export const y = () => { return 1 ' },
    ]);
    expect(f['js-syntax']).toMatch(/index\.html \(script en línea\): Unexpected token \(1:8\)/);
    expect(f['js-syntax']).toMatch(/app\.js: Unexpected token/);
  });

  it('CSS syntax via postcss', () => {
    const f = failing([
      { path: 'index.html', content: page('<style>a { color: red; </style>') },
      { path: 'x.css', content: 'b { color: red }' },
    ]);
    expect(f['css-syntax']).toMatch(/index\.html <style>:1:1: Unclosed block/);
  });

  it('imports: project files, the allowlist or the import map; unpinned is a warning', () => {
    const c = staticChecks([
      {
        path: 'index.html',
        content: page(
          '<script type="importmap">{"imports":{"preact":"https://esm.sh/preact@10.19.3"}}</script><script type="module" src="app.js"></script>'
        ),
      },
      {
        path: 'app.js',
        content: [
          "import { h } from 'preact';",
          "import React from 'react';",
          "import x from './nope.js';",
          "import y from 'https://evil.example/y.js';",
          "import z from 'https://esm.sh/zod';",
          "const w = await import('./later.js');",
        ].join('\n'),
      },
    ]);
    const imports = c.claims.find((x) => x.id === 'imports')!;
    expect(imports.passed).toBe(false);
    expect(imports.detail).toContain('«react» sin URL');
    expect(imports.detail).toContain('nope.js, que no existe');
    expect(imports.detail).toContain('evil.example');
    expect(imports.detail).toContain('later.js');
    expect(imports.detail).not.toContain('preact');
    expect(c.note).toContain('Sin versión fija: https://esm.sh/zod');
  });

  it('getElementById / querySelector("#…") targets exist (or are created by the code)', () => {
    const f = failing([
      { path: 'index.html', content: page('<div id="app"></div><script src="app.js"></script>') },
      {
        path: 'app.js',
        content: [
          "document.getElementById('app');",
          "document.querySelector('#made');",
          "document.querySelector('#tpl');",
          "document.querySelector('.cls');",
          "document.getElementById('ghost');",
          "const d = document.createElement('div'); d.id = 'made';",
          'document.body.innerHTML = `<p id="tpl"></p>`;',
        ].join('\n'),
      },
    ]);
    expect(f['dom-targets']).toBe(
      'app.js busca #ghost, que no existe en el HTML ni se crea en el código.'
    );
  });

  it('storage the sandbox blocks: fails with guidance unless guarded by try/catch', () => {
    const f = failing([
      { path: 'index.html', content: page('<script src="a.js"></script>') },
      {
        path: 'a.js',
        content: [
          "try { localStorage.setItem('a', '1'); } catch {}",
          "sessionStorage.getItem('x');",
          'const db = window.indexedDB;',
          'document.cookie = "a=1";',
        ].join('\n'),
      },
    ]);
    expect(f.storage).toContain('sessionStorage sin try/catch');
    expect(f.storage).toContain('indexedDB');
    expect(f.storage).toContain('document.cookie');
    expect(f.storage).not.toContain('localStorage');
    expect(f.storage).toContain('Guarda el estado en memoria');
  });

  it('requests outside connect-src (even the app’s own files) fail; computed URLs are a note', () => {
    const c = staticChecks([
      { path: 'index.html', content: page('<script src="a.js"></script>') },
      {
        path: 'a.js',
        content: [
          "fetch('https://api.example.com/x');",
          "fetch('data.json');",
          "fetch('https://cdn.jsdelivr.net/npm/x@1/data.json');",
          'fetch(url);',
          "new WebSocket('wss://live.example');",
        ].join('\n'),
      },
    ]);
    const net = c.claims.find((x) => x.id === 'network')!;
    expect(net.detail).toContain('api.example.com');
    expect(net.detail).toContain('lee data.json con fetch');
    expect(net.detail).toContain('wss://live.example');
    expect(net.detail).not.toContain('jsdelivr');
    expect(c.note).toContain('URL calculada');
  });

  it('forms: posting anywhere is blocked; a form needs preventDefault', () => {
    expect(
      failing([
        {
          path: 'index.html',
          content: page('<form action="https://x.example/send" method="post"></form>'),
        },
      ]).forms
    ).toContain('envía a https://x.example/send');
    expect(failing([{ path: 'index.html', content: page('<form></form>') }]).forms).toContain(
      'preventDefault'
    );
    expect(
      failing([
        {
          path: 'index.html',
          content: page('<form></form><script>onsubmit = (e) => e.preventDefault()</script>'),
        },
      ]).forms
    ).toBeUndefined();
  });

  it('viewport, lang and alt text', () => {
    const f = failing([
      { path: 'index.html', content: '<html><body><img src="data:,"></body></html>' },
    ]);
    expect(f.viewport).toContain('meta name="viewport"');
    expect(f.lang).toContain('lang');
    expect(f['img-alt']).toContain('sin alt');
  });

  it('headroom warns before the project hits its limits (should, not must)', () => {
    const files = Array.from({ length: 36 }, (_, i) => ({ path: `f${i}.txt`, content: 'x' }));
    files.push({ path: 'index.html', content: page('') });
    const c = staticChecks(files);
    const room = c.claims.find((x) => x.id === 'headroom')!;
    expect(room).toMatchObject({ passed: false, detail: '37 de 40 archivos.' });
    expect(room.must).toBeUndefined();
  });

  it('English titles and details', () => {
    const c = staticChecks([{ path: 'x.html', content: '' }], { locale: 'en' });
    expect(c.claims.find((x) => x.id === 'entry')).toMatchObject({
      title: 'There is an entry page (index.html)',
      detail: 'index.html is missing.',
    });
  });
});

describe('checks registered per kind', () => {
  it('every kind check in kinds.json exists', () => {
    for (const k of KINDS)
      for (const rule of k.checks) expect(KIND_CHECKS).toContain(kindCheckId(rule));
  });

  it('a form needs labels and, being interactive, its self-test file', () => {
    const f = failing(
      [
        {
          path: 'index.html',
          content: page(
            '<form><label for="n">Nombre</label><input id="n"><label>Correo <input type="email"></label><input name="tel"><input type="submit"></form><script>e.preventDefault()</script>'
          ),
        },
      ],
      { kind: kindById('form') }
    );
    expect(f['form-labels']).toBe('index.html: <input name="tel"> sin etiqueta.');
    expect(f['selftest-file']).toContain('selftest.js');
  });

  it('a game needs a canvas; slides need arrow keys; a landing a heading and an action', () => {
    expect(
      failing([{ path: 'index.html', content: page('') }], { kind: kindById('game') })['has-canvas']
    ).toBeDefined();
    expect(
      failing(
        [
          {
            path: 'index.html',
            content: page('<canvas></canvas><script type="module" src="selftest.js"></script>'),
          },
          { path: 'selftest.js', content: '' },
        ],
        {
          kind: kindById('game'),
        }
      )
    ).toEqual({});
    expect(
      failing([{ path: 'index.html', content: page('') }], { kind: kindById('slides') })[
        'slides-nav'
      ]
    ).toBeDefined();
    const landing = failing([{ path: 'index.html', content: page('<p>x</p>') }], {
      kind: kindById('landing'),
    });
    expect(Object.keys(landing).sort()).toEqual(['cta', 'heading']);
  });

  it('a tool asks for numeric inputs only when the request or plan computes numbers', () => {
    const files = [
      {
        path: 'index.html',
        content: page(
          '<h1>Jornada Electoral</h1><button>Empezar</button><script type="module" src="selftest.js"></script>'
        ),
      },
      { path: 'selftest.js', content: '' },
    ];
    const tool = kindById('tool');
    // A study guide planned as a «tool»: no number field is expected.
    const guide = staticChecks(files, {
      kind: tool,
      intent: 'Guía de estudio sobre la jornada electoral\nRepasar las etapas del día',
    });
    expect(guide.claims.map((c) => c.id)).not.toContain('numeric-input');
    // A calculator does need them.
    const calc = failing(files, { kind: tool, intent: 'Calculadora de propinas' });
    expect(calc['numeric-input']).toContain('type="number"');
  });

  it('a quiz offers options to answer', () => {
    const quiz = kindById('quiz');
    const without = failing(
      [
        {
          path: 'index.html',
          content: page('<p>¿Quién vota?</p><script type="module" src="selftest.js"></script>'),
        },
        { path: 'selftest.js', content: '' },
      ],
      { kind: quiz }
    );
    expect(without['answer-options']).toBeDefined();
    const withOptions = failing(
      [
        {
          path: 'index.html',
          content: page(
            '<p>¿Quién vota?</p><label><input type="radio" name="a"> Todos</label><script type="module" src="selftest.js"></script>'
          ),
        },
        { path: 'selftest.js', content: '' },
      ],
      { kind: quiz }
    );
    expect(withOptions).toEqual({});
  });
});
