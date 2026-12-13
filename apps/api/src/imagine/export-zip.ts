import { strToU8, zipSync } from 'fflate';
import type { ProjectFile } from './workspace';

/**
 * «Exportar» (GitHub card, v1): the project as a .zip with a README, ready
 * to push to a repository or drop on any static host. The code is the
 * user's. «Conectar repo» (GitHub OAuth with repo scope, push on approval)
 * is the next step (docs/imagine.md); no GitHub token is handled today.
 */
export function projectReadme(title: string, version: number, url: string | null): string {
  return `# ${title}

Hecha con Imagine en Roundtable (versión ${version}).${url ? `\n\nPublicada en ${url}` : ''}

## Cómo usarla

Es una app web estática (HTML, CSS y JavaScript): no necesita servidor ni
instalación.

- Ábrela: abre \`index.html\` en tu navegador, o sirve la carpeta con
  cualquier servidor estático (por ejemplo \`npx serve .\`).
- Publícala: súbela tal cual a GitHub Pages, Netlify, Cloudflare Pages o
  cualquier hosting estático.

Las librerías se cargan como módulos ES desde una CDN (esm.sh, jsDelivr,
unpkg o cdnjs) cuando la app las usa.

El código es tuyo.
`;
}

export function projectZip(
  files: readonly ProjectFile[],
  meta: { title: string; version: number; url: string | null }
): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) entries[f.path] = strToU8(f.content);
  if (!entries['README.md'])
    entries['README.md'] = strToU8(projectReadme(meta.title, meta.version, meta.url));
  return zipSync(entries, { level: 6, mtime: new Date('2026-01-01T00:00:00Z') });
}
