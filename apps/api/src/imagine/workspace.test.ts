import { describe, expect, it } from 'vitest';
import {
  applyBuilderOutput,
  isValidSlug,
  normalizePath,
  parseBuilderOutput,
  slugify,
} from './workspace';
import { pickFile } from './serve';
import { projectZip } from './export-zip';
import { unzipSync, strFromU8 } from 'fflate';

describe('Imagine workspace', () => {
  it('accepts only safe relative paths of static file types', () => {
    expect(normalizePath('./index.html')).toBe('index.html');
    expect(normalizePath('styles/main.css')).toBe('styles/main.css');
    for (const bad of [
      '../x.html',
      '/etc/passwd.txt',
      'a\\b.js',
      '.env.js',
      'server.py',
      'a/../b.js',
      'x.php',
      '',
    ])
      expect(normalizePath(bad)).toBeNull();
  });

  it('parses the builder format: files, deletes, the change line; refuses bad paths', () => {
    const out = parseBuilderOutput(
      '<file path="index.html">\n```html\n<h1>Hola</h1>\n```\n</file>\n<file path="../evil.js">\nx\n</file>\n<delete path="old.js"/>\n<change>Creó la portada</change>'
    );
    expect(out.writes).toEqual([{ path: 'index.html', content: '<h1>Hola</h1>' }]);
    expect(out.deletes).toEqual(['old.js']);
    expect(out.change).toBe('Creó la portada');
    expect(out.refused).toEqual(['../evil.js']);
  });

  it('applies a pass and enforces the project limits', () => {
    const files = applyBuilderOutput([{ path: 'old.js', content: '1' }], {
      writes: [
        { path: 'app.js', content: '2' },
        { path: 'index.html', content: '<html>' },
      ],
      deletes: ['old.js'],
      change: null,
      refused: [],
    });
    expect(files.map((f) => f.path)).toEqual(['index.html', 'app.js']);
    const many = Array.from({ length: 41 }, (_, i) => ({ path: `f${i}.js`, content: '' }));
    expect(() =>
      applyBuilderOutput([], { writes: many, deletes: [], change: null, refused: [] })
    ).toThrow(/40 archivos/);
    const big = Array.from({ length: 4 }, (_, i) => ({
      path: `f${i}.js`,
      content: 'x'.repeat(190 * 1024),
    }));
    expect(() =>
      applyBuilderOutput([], { writes: big, deletes: [], change: null, refused: [] })
    ).toThrow(/KB/);
  });

  it('slugs: ascii, hyphens, reserved names refused', () => {
    expect(slugify('Turnos de la Peluquería Lola')).toBe('turnos-de-la-peluqueria-lola');
    expect(slugify('¡!')).toBe('app-nueva');
    expect(isValidSlug('turnos-lola')).toBe(true);
    expect(isValidSlug('cloud')).toBe(false);
    expect(isValidSlug('-x-')).toBe(false);
  });

  it('serves «» and «dir/» as index.html, «about» as about.html, never traversal', () => {
    const files = [
      { path: 'index.html', content: 'home' },
      { path: 'about.html', content: 'about' },
      { path: 'docs/index.html', content: 'docs' },
    ];
    expect(pickFile(files, '')?.content).toBe('home');
    expect(pickFile(files, 'docs/')?.content).toBe('docs');
    expect(pickFile(files, 'about')?.content).toBe('about');
    expect(pickFile(files, '../index.html')).toBeNull();
    expect(pickFile(files, '%2e%2e/index.html')).toBeNull();
    expect(pickFile(files, 'missing.js')).toBeNull();
  });

  it('exports a zip with the files and a README', () => {
    const zip = unzipSync(
      projectZip([{ path: 'index.html', content: '<h1>x</h1>' }], {
        title: 'Turnos',
        version: 3,
        url: 'https://turnos.r8e.org/',
      })
    );
    expect(Object.keys(zip).sort()).toEqual(['README.md', 'index.html']);
    expect(strFromU8(zip['README.md']!)).toContain('El código es tuyo.');
    expect(strFromU8(zip['README.md']!)).toContain('https://turnos.r8e.org/');
  });
});
