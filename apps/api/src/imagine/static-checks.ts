import { parse as parseJs } from 'acorn';
import postcss from 'postcss';
import { IMAGINE_LIMITS } from './config';
import { makeCheck, type CheckClaim, type ImagineCheck } from './checks';
import { kindChecksFor, type ImagineKind } from './kinds';
import {
  CDN_HOSTS,
  FONT_STYLE_HOSTS,
  extensionOf,
  totalBytes,
  type ProjectFile,
} from './workspace';

/**
 * Deterministic checks of a version: PARSE ONLY, nothing is ever executed on
 * the server. JavaScript is parsed with acorn and CSS with postcss; HTML is
 * scanned. Each claim says what holds, and when it fails, exactly where and
 * what to change (Construye gets these lines verbatim in «Ronda 0»).
 *
 * Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 */

type Locale = 'es' | 'en';

const TITLES: Record<string, { es: string; en: string }> = {
  entry: {
    es: 'Hay una página de entrada (index.html)',
    en: 'There is an entry page (index.html)',
  },
  'local-refs': {
    es: 'Los enlaces y archivos locales existen',
    en: 'Local links and files exist',
  },
  'cdn-allowlist': {
    es: 'Scripts y estilos externos vienen de CDN permitidos',
    en: 'External scripts and styles come from allowed CDNs',
  },
  'js-syntax': {
    es: 'El JavaScript no tiene errores de sintaxis',
    en: 'JavaScript parses cleanly',
  },
  'css-syntax': { es: 'El CSS no tiene errores de sintaxis', en: 'CSS parses cleanly' },
  imports: {
    es: 'Los import apuntan a archivos del proyecto o a CDN permitidos',
    en: 'Imports point to project files or allowed CDNs',
  },
  'dom-targets': {
    es: 'Los elementos que busca el código existen',
    en: 'Elements the code looks up exist',
  },
  storage: {
    es: 'No depende de almacenamiento que el entorno bloquea',
    en: 'Does not rely on storage the sandbox blocks',
  },
  network: {
    es: 'No pide datos a servidores bloqueados',
    en: 'Does not request data from blocked servers',
  },
  forms: {
    es: 'Los formularios no intentan enviar a un servidor',
    en: 'Forms do not try to post to a server',
  },
  viewport: { es: 'Se adapta al móvil (meta viewport)', en: 'Fits phones (meta viewport)' },
  lang: { es: 'Declara el idioma de la página', en: 'Declares the page language' },
  'img-alt': { es: 'Las imágenes tienen texto alternativo', en: 'Images have alternative text' },
  headroom: {
    es: 'Queda margen en el tamaño del proyecto',
    en: 'The project has room to grow',
  },
  heading: { es: 'Tiene un título principal (h1)', en: 'Has a main heading (h1)' },
  cta: { es: 'Tiene una llamada a la acción', en: 'Has a call to action' },
  'numeric-input': { es: 'Tiene campos numéricos', en: 'Has numeric inputs' },
  'answer-options': {
    es: 'Ofrece opciones para responder',
    en: 'Offers options to answer',
  },
  'table-or-chart': { es: 'Muestra una tabla o un gráfico', en: 'Shows a table or a chart' },
  'form-labels': { es: 'Cada campo tiene su etiqueta', en: 'Every field has a label' },
  'has-canvas': { es: 'Dibuja en un lienzo (canvas)', en: 'Draws on a canvas' },
  'slides-nav': {
    es: 'Se navega con las flechas del teclado',
    en: 'Arrow keys navigate the slides',
  },
  'selftest-file': {
    es: 'Incluye su autoprueba (selftest.js)',
    en: 'Includes its self-test (selftest.js)',
  },
};

/** Claims that must hold: a failure is a defect (it triggers «Ronda 0»). */
const MUST = new Set([
  'entry',
  'local-refs',
  'cdn-allowlist',
  'js-syntax',
  'css-syntax',
  'imports',
  'dom-targets',
  'storage',
  'network',
  'forms',
  'selftest-file',
]);

/** Checks a kind can register (kinds.json `checks`). */
export const KIND_CHECKS = [
  'heading',
  'cta',
  'numeric-input',
  'answer-options',
  'table-or-chart',
  'form-labels',
  'has-canvas',
  'slides-nav',
] as const;

// ─── HTML scanning ───────────────────────────────────────────────────────────

interface Tag {
  name: string;
  attrs: Record<string, string>;
  index: number;
}

function stripComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length));
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of raw.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
    attrs[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return attrs;
}

function tagsOf(html: string, names: string): Tag[] {
  const re = new RegExp(`<(${names})\\b([^>]*)>`, 'gi');
  return [...html.matchAll(re)].map((m) => ({
    name: m[1]!.toLowerCase(),
    attrs: parseAttrs(m[2]!),
    index: m.index!,
  }));
}

interface Script {
  /** The file it lives in (an HTML file for inline scripts). */
  file: string;
  code: string;
  module: boolean;
  inline: boolean;
}

const JS_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript']);

function dirOf(path: string): string {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
}

/** «a/b/../c.js» relative to a directory → a normalized project path, or null. */
function resolveLocal(dir: string, ref: string): string | null {
  const clean = ref.split(/[?#]/)[0]!;
  const parts = (clean.startsWith('/') ? clean.slice(1) : dir + clean).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '' || p === '.') continue;
    if (p === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(p);
  }
  return out.join('/');
}

function exists(paths: ReadonlySet<string>, target: string): boolean {
  if (paths.has(target)) return true;
  if (!extensionOf(target)) return paths.has(`${target}.html`) || paths.has(`${target}/index.html`);
  return false;
}

const isUrl = (s: string) => /^https?:\/\//i.test(s) || s.startsWith('//');
const absUrl = (s: string) => (s.startsWith('//') ? `https:${s}` : s);
const fromHosts = (url: string, hosts: readonly string[]) =>
  hosts.some((h) => absUrl(url).startsWith(`${h}/`));
/** A CDN URL with a fixed version (`pkg@1.2.3`, cdnjs `/libs/x/1.2.3/`). */
const pinned = (url: string) => /@\d+(\.\d+)*/.test(url) || /\/ajax\/libs\/[^/]+\/\d/.test(url);

// ─── JS walking ──────────────────────────────────────────────────────────────

interface JsNode {
  type: string;
  start: number;
  end: number;
  [k: string]: unknown;
}

function walk(node: JsNode, visit: (n: JsNode, ancestors: JsNode[]) => void, anc: JsNode[] = []) {
  visit(node, anc);
  anc.push(node);
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
    const v = node[key];
    if (Array.isArray(v)) {
      for (const c of v)
        if (c && typeof c === 'object' && typeof (c as JsNode).type === 'string')
          walk(c as JsNode, visit, anc);
    } else if (v && typeof v === 'object' && typeof (v as JsNode).type === 'string') {
      walk(v as JsNode, visit, anc);
    }
  }
  anc.pop();
}

function literal(n: unknown): string | null {
  const node = n as JsNode | null;
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && (node.expressions as unknown[]).length === 0)
    return ((node.quasis as Array<{ value: { cooked: string } }>)[0]?.value.cooked ?? '') as string;
  return null;
}

function propName(n: unknown): string | null {
  const node = n as JsNode | null;
  if (!node) return null;
  if (node.type === 'Identifier') return node.name as string;
  return literal(node);
}

interface JsFacts {
  imports: Array<{ spec: string; file: string }>;
  lookups: Array<{ id: string; file: string }>;
  madeIds: Set<string>;
  storage: Array<{ what: string; file: string; guarded: boolean }>;
  requests: Array<{ url: string | null; file: string }>;
  strings: string[];
}

function parseScript(s: Script): { ast: JsNode | null; error: string | null } {
  const opts = { ecmaVersion: 'latest' as const, allowHashBang: true, locations: true };
  const first = s.module ? 'module' : 'script';
  try {
    return {
      ast: parseJs(s.code, { ...opts, sourceType: first }) as unknown as JsNode,
      error: null,
    };
  } catch (err) {
    if (!s.module) {
      // A classic file with import/export may still be loaded as a module.
      try {
        return {
          ast: parseJs(s.code, { ...opts, sourceType: 'module' }) as unknown as JsNode,
          error: null,
        };
      } catch {
        /* report the first error */
      }
    }
    const e = err as { message?: string };
    return { ast: null, error: String(e.message ?? 'syntax error').slice(0, 160) };
  }
}

const STORAGE = new Set(['localStorage', 'sessionStorage', 'indexedDB']);
const GLOBALS = new Set(['window', 'globalThis', 'self']);

function collect(ast: JsNode, file: string, facts: JsFacts): void {
  walk(ast, (n, anc) => {
    switch (n.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'ExportNamedDeclaration':
      case 'ImportExpression': {
        const spec = literal(n.source);
        if (spec !== null) facts.imports.push({ spec, file });
        break;
      }
      case 'CallExpression': {
        const callee = n.callee as JsNode;
        const args = n.arguments as JsNode[];
        const name =
          callee.type === 'Identifier'
            ? (callee.name as string)
            : callee.type === 'MemberExpression'
              ? propName(callee.property)
              : null;
        const arg0 = literal(args[0]);
        if (name === 'getElementById' && arg0) facts.lookups.push({ id: arg0, file });
        if ((name === 'querySelector' || name === 'querySelectorAll') && arg0) {
          const m = /^#([A-Za-z_][\w-]*)$/.exec(arg0.trim());
          if (m) facts.lookups.push({ id: m[1]!, file });
        }
        if (name === 'setAttribute' && arg0 === 'id') {
          const v = literal(args[1]);
          if (v) facts.madeIds.add(v);
        }
        const isFetch =
          (callee.type === 'Identifier' && callee.name === 'fetch') ||
          (callee.type === 'MemberExpression' &&
            propName(callee.property) === 'fetch' &&
            (callee.object as JsNode).type === 'Identifier' &&
            GLOBALS.has((callee.object as JsNode).name as string)) ||
          (callee.type === 'MemberExpression' && propName(callee.property) === 'sendBeacon');
        if (isFetch) facts.requests.push({ url: literal(args[0]), file });
        break;
      }
      case 'NewExpression': {
        const callee = n.callee as JsNode;
        if (
          callee.type === 'Identifier' &&
          (callee.name === 'WebSocket' || callee.name === 'EventSource')
        )
          facts.requests.push({ url: literal((n.arguments as JsNode[])[0]), file });
        break;
      }
      case 'AssignmentExpression': {
        const left = n.left as JsNode;
        if (left.type === 'MemberExpression' && propName(left.property) === 'id') {
          const v = literal(n.right);
          if (v) facts.madeIds.add(v);
        }
        break;
      }
      case 'MemberExpression': {
        const obj = n.object as JsNode;
        const prop = propName(n.property);
        let what: string | null = null;
        if (obj.type === 'Identifier' && STORAGE.has(obj.name as string)) what = obj.name as string;
        else if (
          obj.type === 'Identifier' &&
          GLOBALS.has(obj.name as string) &&
          prop &&
          STORAGE.has(prop)
        )
          what = prop;
        else if (obj.type === 'Identifier' && obj.name === 'document' && prop === 'cookie')
          what = 'document.cookie';
        if (what) {
          const guarded = anc.some((a) => {
            if (a.type !== 'TryStatement') return false;
            const block = a.block as JsNode;
            return n.start >= block.start && n.end <= block.end;
          });
          facts.storage.push({ what, file, guarded });
        }
        break;
      }
      case 'Literal':
        if (typeof n.value === 'string') facts.strings.push(n.value);
        break;
      case 'TemplateElement':
        facts.strings.push(String((n.value as { cooked?: string }).cooked ?? ''));
        break;
    }
  });
}

// ─── The checks ──────────────────────────────────────────────────────────────

export interface StaticOptions {
  locale?: Locale;
  kind?: ImagineKind | null;
  /**
   * What the app is meant to do (the request, the title and the plan steps):
   * decides the kind's conditional checks (kinds.json `when`).
   */
  intent?: string;
}

/**
 * Every deterministic claim about a version (plus the kind's own). Returns the
 * `static` check; `note` carries warnings (unpinned CDN versions, URLs the
 * scan could not read).
 */
export function staticChecks(
  files: readonly ProjectFile[],
  opts: StaticOptions = {}
): ImagineCheck {
  const L: Locale = opts.locale ?? 'es';
  const es = L === 'es';
  const paths = new Set(files.map((f) => f.path));
  const claims: CheckClaim[] = [];
  const notes: string[] = [];
  const claim = (id: string, problems: string[], okDetail = '') =>
    claims.push({
      id,
      title: TITLES[id]?.[L] ?? id,
      passed: problems.length === 0,
      detail: problems.length > 0 ? [...new Set(problems)].slice(0, 4).join(' · ') : okDetail,
      ...(MUST.has(id) ? { must: true } : {}),
    });

  const html = files.filter((f) => ['html', 'htm'].includes(extensionOf(f.path)));
  const index = files.find((f) => f.path === 'index.html');
  const scanned = html.map((f) => ({ file: f, text: stripComments(f.content) }));

  // Entry page.
  claim('entry', index ? [] : [es ? 'Falta index.html.' : 'index.html is missing.']);

  // Local references, external assets, scripts, import maps.
  const refProblems: string[] = [];
  const cdnProblems: string[] = [];
  const scripts: Script[] = [];
  const importMap = new Map<string, string>();
  const moduleFiles = new Set<string>();
  const ids = new Set<string>();
  for (const { file, text } of scanned) {
    const dir = dirOf(file.path);
    for (const m of text.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)) ids.add(m[1]!.trim());
    for (const t of tagsOf(text, 'script|link|img|a|source|iframe|audio|video')) {
      const ref = (t.attrs.src ?? t.attrs.href ?? '').trim();
      if (!ref || ref.startsWith('#') || /^(data|mailto|tel|javascript|blob):/i.test(ref)) continue;
      if (isUrl(ref)) {
        const asset =
          t.name === 'script' ||
          (t.name === 'link' && /stylesheet|modulepreload/i.test(t.attrs.rel ?? ''));
        if (asset && !fromHosts(ref, [...CDN_HOSTS, ...FONT_STYLE_HOSTS]))
          cdnProblems.push(
            es
              ? `${file.path} carga ${absUrl(ref)}: el entorno aislado solo permite ${CDN_HOSTS.map((h) => h.replace('https://', '')).join(', ')}.`
              : `${file.path} loads ${absUrl(ref)}: the sandbox only allows ${CDN_HOSTS.map((h) => h.replace('https://', '')).join(', ')}.`
          );
        else if (asset && t.name === 'script' && fromHosts(ref, CDN_HOSTS) && !pinned(ref))
          notes.push(es ? `Sin versión fija: ${absUrl(ref)}` : `Unpinned: ${absUrl(ref)}`);
        continue;
      }
      const target = resolveLocal(dir, ref);
      if (target === null || (target && !exists(paths, target)))
        refProblems.push(
          es
            ? `${file.path} enlaza ${ref}, que no existe.`
            : `${file.path} links ${ref}, which does not exist.`
        );
      if (t.name === 'script' && target && (t.attrs.type ?? '').toLowerCase() === 'module')
        moduleFiles.add(target);
    }
    for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const attrs = parseAttrs(m[1]!);
      const type = (attrs.type ?? '').trim().toLowerCase();
      if (type === 'importmap') {
        try {
          const map = JSON.parse(m[2]!) as { imports?: Record<string, unknown> };
          for (const [k, v] of Object.entries(map.imports ?? {}))
            if (typeof v === 'string') importMap.set(k, v);
        } catch {
          cdnProblems.push(
            es
              ? `${file.path}: el importmap no es JSON válido.`
              : `${file.path}: the importmap is not valid JSON.`
          );
        }
        continue;
      }
      if (attrs.src !== undefined || !JS_TYPES.has(type) || !m[2]!.trim()) continue;
      scripts.push({ file: file.path, code: m[2]!, module: type === 'module', inline: true });
    }
  }
  for (const f of files)
    if (['js', 'mjs'].includes(extensionOf(f.path)))
      scripts.push({
        file: f.path,
        code: f.content,
        module: extensionOf(f.path) === 'mjs' || moduleFiles.has(f.path),
        inline: false,
      });
  claim('local-refs', refProblems);
  claim('cdn-allowlist', cdnProblems);

  // JavaScript: syntax, then facts from the ASTs.
  const facts: JsFacts = {
    imports: [],
    lookups: [],
    madeIds: new Set(),
    storage: [],
    requests: [],
    strings: [],
  };
  const syntax: string[] = [];
  for (const s of scripts) {
    const { ast, error } = parseScript(s);
    if (error) {
      syntax.push(
        s.inline
          ? es
            ? `${s.file} (script en línea): ${error}`
            : `${s.file} (inline script): ${error}`
          : `${s.file}: ${error}`
      );
      continue;
    }
    collect(ast!, s.file, facts);
  }
  claim('js-syntax', syntax);

  // CSS: syntax (postcss).
  const cssProblems: string[] = [];
  for (const { file, css } of cssSources(files)) {
    try {
      postcss.parse(css, { from: undefined });
    } catch (err) {
      const e = err as { reason?: string; line?: number; column?: number };
      cssProblems.push(
        `${file}${e.line ? `:${e.line}:${e.column ?? 0}` : ''}: ${e.reason ?? 'error'}`
      );
    }
  }
  claim('css-syntax', cssProblems);

  // Imports: project files, allowed CDNs, or an import-map entry.
  const importProblems: string[] = [];
  for (const { spec, file } of facts.imports) {
    if (/^(data|blob):/i.test(spec)) continue;
    if (isUrl(spec)) {
      if (!fromHosts(spec, CDN_HOSTS))
        importProblems.push(
          es
            ? `${file} importa ${spec}: ese host está bloqueado.`
            : `${file} imports ${spec}: that host is blocked.`
        );
      else if (!pinned(spec)) notes.push(es ? `Sin versión fija: ${spec}` : `Unpinned: ${spec}`);
      continue;
    }
    if (spec.startsWith('.') || spec.startsWith('/')) {
      // Inline scripts resolve against their page, files against themselves:
      // both are «the directory of `file`».
      const target = resolveLocal(dirOf(file), spec);
      if (!target || !paths.has(target))
        importProblems.push(
          es
            ? `${file} importa ${spec}, que no existe.`
            : `${file} imports ${spec}, which does not exist.`
        );
      continue;
    }
    const mapped =
      importMap.get(spec) ??
      [...importMap.entries()].find(([k]) => k.endsWith('/') && spec.startsWith(k))?.[1];
    if (!mapped)
      importProblems.push(
        es
          ? `${file} importa «${spec}» sin URL: usa https://esm.sh/${spec}@<versión>.`
          : `${file} imports «${spec}» without a URL: use https://esm.sh/${spec}@<version>.`
      );
    else if (!fromHosts(mapped, CDN_HOSTS))
      importProblems.push(
        es
          ? `El importmap apunta «${spec}» a un host bloqueado.`
          : `The importmap points «${spec}» to a blocked host.`
      );
  }
  claim('imports', importProblems);

  // Elements the code looks up by id.
  const known = new Set([...ids, ...facts.madeIds]);
  for (const s of facts.strings)
    for (const m of s.matchAll(/\bid\s*=\s*\\?["']([^"'\\]+)\\?["']/g)) known.add(m[1]!.trim());
  const lookupProblems = facts.lookups
    .filter((l) => !known.has(l.id))
    .map((l) =>
      es
        ? `${l.file} busca #${l.id}, que no existe en el HTML ni se crea en el código.`
        : `${l.file} looks up #${l.id}, which is not in the HTML nor created by the code.`
    );
  claim('dom-targets', lookupProblems);

  // Storage the sandbox blocks (opaque origin): it throws.
  claim(
    'storage',
    facts.storage
      .filter((s) => !s.guarded)
      .map((s) =>
        es
          ? `${s.file} usa ${s.what} sin try/catch: el entorno aislado lo bloquea y lanza un error. Guarda el estado en memoria o envuelve el acceso en try/catch y sigue sin él.`
          : `${s.file} uses ${s.what} without try/catch: the sandbox blocks it and it throws. Keep state in memory, or wrap the access in try/catch and carry on without it.`
      )
  );

  // Requests: connect-src allows only the CDNs (not even the app's own files).
  const netProblems: string[] = [];
  for (const r of facts.requests) {
    if (r.url === null) {
      notes.push(
        es
          ? `${r.file}: una petición con URL calculada no se pudo comprobar.`
          : `${r.file}: a request with a computed URL could not be checked.`
      );
      continue;
    }
    if (isUrl(r.url) && fromHosts(r.url, CDN_HOSTS)) continue;
    netProblems.push(
      isUrl(r.url) || /^wss?:/i.test(r.url)
        ? es
          ? `${r.file} pide ${r.url}: el entorno aislado bloquea ese servidor; usa datos de ejemplo en la página.`
          : `${r.file} requests ${r.url}: the sandbox blocks that server; use sample data in the page.`
        : es
          ? `${r.file} lee ${r.url} con fetch: el entorno aislado lo bloquea; pon esos datos en un módulo JS e impórtalo.`
          : `${r.file} reads ${r.url} with fetch: the sandbox blocks it; put the data in a JS module and import it.`
    );
  }
  claim('network', netProblems);

  // Forms: form-action 'none' blocks every submission navigation.
  const formProblems: string[] = [];
  let forms = 0;
  for (const { file, text } of scanned)
    for (const t of tagsOf(text, 'form')) {
      forms++;
      const action = (t.attrs.action ?? '').trim();
      if (action && !action.startsWith('#') && !/^javascript:/i.test(action))
        formProblems.push(
          es
            ? `${file.path}: un formulario envía a ${action}; el entorno aislado bloquea los envíos. Manéjalo en JS con preventDefault.`
            : `${file.path}: a form posts to ${action}; the sandbox blocks submissions. Handle it in JS with preventDefault.`
        );
    }
  const allJs = scripts.map((s) => s.code).join('\n');
  if (forms > 0 && formProblems.length === 0 && !/preventDefault/.test(allJs))
    formProblems.push(
      es
        ? 'Hay formularios pero ningún código llama a preventDefault al enviar: el envío se bloquea y no pasa nada.'
        : 'There are forms but no code calls preventDefault on submit: the submission is blocked and nothing happens.'
    );
  claim('forms', formProblems);

  // Phones, language, alt text (index.html and every page).
  if (index) {
    const text = stripComments(index.content);
    const vp = tagsOf(text, 'meta').some(
      (t) =>
        (t.attrs.name ?? '').toLowerCase() === 'viewport' &&
        /width\s*=\s*device-width/i.test(t.attrs.content ?? '')
    );
    claim(
      'viewport',
      vp
        ? []
        : [
            es
              ? 'index.html no tiene <meta name="viewport" content="width=device-width, initial-scale=1">.'
              : 'index.html lacks <meta name="viewport" content="width=device-width, initial-scale=1">.',
          ]
    );
    const lang = tagsOf(text, 'html')[0]?.attrs.lang?.trim();
    claim(
      'lang',
      lang
        ? []
        : [
            es
              ? 'Falta lang en <html> (por ejemplo lang="es").'
              : 'Missing lang on <html> (e.g. lang="en").',
          ]
    );
  }
  const noAlt: string[] = [];
  for (const { file, text } of scanned)
    for (const t of tagsOf(text, 'img'))
      if (t.attrs.alt === undefined)
        noAlt.push(
          es
            ? `${file.path}: <img src="${(t.attrs.src ?? '').slice(0, 60)}"> sin alt.`
            : `${file.path}: <img src="${(t.attrs.src ?? '').slice(0, 60)}"> without alt.`
        );
  claim('img-alt', noAlt);

  // Headroom: warn before the project hits its limits.
  const bytes = totalBytes(files);
  const room: string[] = [];
  if (files.length > IMAGINE_LIMITS.maxFiles * 0.85)
    room.push(
      es
        ? `${files.length} de ${IMAGINE_LIMITS.maxFiles} archivos.`
        : `${files.length} of ${IMAGINE_LIMITS.maxFiles} files.`
    );
  if (bytes > IMAGINE_LIMITS.maxProjectBytes * 0.85)
    room.push(
      `${Math.round(bytes / 1024)} ${es ? 'de' : 'of'} ${Math.round(IMAGINE_LIMITS.maxProjectBytes / 1024)} KB.`
    );
  claim('headroom', room, `${files.length} · ${Math.round(bytes / 1024)} KB`);

  // The kind's own claims.
  const kind = opts.kind ?? null;
  if (kind) {
    const allHtml = scanned.map((s) => s.text).join('\n');
    const strings = facts.strings.join('\n');
    const both = `${allHtml}\n${allJs}`;
    for (const id of kindChecksFor(kind, opts.intent ?? '')) {
      const fail = (es_: string, en_: string) => claim(id, [es ? es_ : en_]);
      switch (id) {
        case 'heading':
          if (/<h1\b/i.test(both)) claim(id, []);
          else
            fail(
              'No hay un <h1> con la promesa principal.',
              'There is no <h1> with the main promise.'
            );
          break;
        case 'cta':
          if (
            tagsOf(allHtml, 'a|button').length > 0 ||
            /createElement\(\s*['"](a|button)['"]/.test(allJs)
          )
            claim(id, []);
          else
            fail('No hay un botón ni un enlace de acción.', 'There is no action button or link.');
          break;
        case 'numeric-input':
          if (
            /type\s*=\s*["']?(number|range)|inputmode\s*=\s*["']?(decimal|numeric)/i.test(
              `${both}\n${strings}`
            )
          )
            claim(id, []);
          else
            fail(
              'No hay campos numéricos (type="number" o inputmode="decimal").',
              'There are no numeric inputs (type="number" or inputmode="decimal").'
            );
          break;
        case 'answer-options':
          // A quiz answers with buttons, radio / checkbox inputs or a select.
          if (
            tagsOf(allHtml, 'button|select').length > 0 ||
            /type\s*=\s*["']?(radio|checkbox)/i.test(`${both}\n${strings}`) ||
            /createElement\(\s*['"](button|select)['"]/.test(allJs) ||
            /<(button|select)\b/i.test(strings)
          )
            claim(id, []);
          else
            fail(
              'No hay opciones para responder (botones, radio o casillas).',
              'There are no options to answer with (buttons, radio or checkboxes).'
            );
          break;
        case 'table-or-chart':
          if (
            /<(table|canvas|svg)\b/i.test(`${both}\n${strings}`) ||
            /createElement\(\s*['"](table|canvas)['"]/.test(allJs) ||
            facts.imports.some((i) => /chart|d3|plot|echarts/i.test(i.spec))
          )
            claim(id, []);
          else fail('No hay tabla ni gráfico.', 'There is no table or chart.');
          break;
        case 'form-labels':
          claim(id, unlabeled(scanned, es));
          break;
        case 'has-canvas':
          if (/<canvas\b/i.test(allHtml) || /createElement\(\s*['"]canvas['"]/.test(allJs))
            claim(id, []);
          else fail('No hay un <canvas> para el juego.', 'There is no <canvas> for the game.');
          break;
        case 'slides-nav':
          if (/ArrowRight/.test(allJs) && /key(down|up)/.test(allJs)) claim(id, []);
          else
            fail(
              'No se escucha keydown con ArrowRight / ArrowLeft.',
              'No keydown listener for ArrowRight / ArrowLeft.'
            );
          break;
      }
    }
    if (kind.interactive && kind.selftest.es.length > 0) {
      const has = paths.has('selftest.js');
      const linked =
        !!index && /<script\b[^>]*src\s*=\s*["'](\.\/)?selftest\.js["']/i.test(index.content);
      claim(
        'selftest-file',
        has && linked
          ? []
          : [
              es
                ? 'Falta selftest.js o index.html no lo carga con <script type="module" src="selftest.js">.'
                : 'selftest.js is missing or index.html does not load it with <script type="module" src="selftest.js">.',
            ]
      );
    }
  }

  return makeCheck('static', claims, { note: [...new Set(notes)].slice(0, 3).join(' · ') });
}

/** Inputs without an accessible label (label[for], wrapping <label>, aria-*, title). */
function unlabeled(scanned: Array<{ file: ProjectFile; text: string }>, es: boolean): string[] {
  const out: string[] = [];
  for (const { file, text } of scanned) {
    const fors = new Set(
      tagsOf(text, 'label')
        .map((t) => t.attrs.for)
        .filter(Boolean)
    );
    const ranges: Array<[number, number]> = [];
    for (const m of text.matchAll(/<label\b[\s\S]*?<\/label>/gi))
      ranges.push([m.index!, m.index! + m[0].length]);
    for (const t of tagsOf(text, 'input|select|textarea')) {
      const type = (t.attrs.type ?? '').toLowerCase();
      if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
      const ok =
        t.attrs['aria-label'] ||
        t.attrs['aria-labelledby'] ||
        t.attrs.title ||
        (t.attrs.id && fors.has(t.attrs.id)) ||
        ranges.some(([a, b]) => t.index > a && t.index < b);
      if (!ok)
        out.push(
          es
            ? `${file.path}: <${t.name}${t.attrs.name ? ` name="${t.attrs.name}"` : ''}> sin etiqueta.`
            : `${file.path}: <${t.name}${t.attrs.name ? ` name="${t.attrs.name}"` : ''}> without a label.`
        );
    }
  }
  return out;
}

/** Every stylesheet of the version: .css files and <style> blocks. */
export function cssSources(files: readonly ProjectFile[]): Array<{ file: string; css: string }> {
  const out: Array<{ file: string; css: string }> = [];
  for (const f of files) {
    const ext = extensionOf(f.path);
    if (ext === 'css') out.push({ file: f.path, css: f.content });
    else if (ext === 'html' || ext === 'htm')
      for (const m of stripComments(f.content).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
        out.push({ file: `${f.path} <style>`, css: m[1]! });
  }
  return out;
}
