import { posix } from 'node:path';

/**
 * Path confinement of the factory runtime. Every tool works inside ONE
 * project dir of the user's computer, `/home/dev/imagine/<slug>/`. Paths the
 * model sends are relative to it (or absolute inside it); `..`, NUL, `~` and
 * anything that lands outside are refused before any call reaches the
 * computer.
 */

export const FACTORY_ROOT = '/home/dev/imagine';

/** Internal folder of the runtime inside the project (procs, captures). */
export const FACTORY_DIR = '.factory';

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export class PathError extends Error {
  constructor(
    readonly code: 'bad_path' | 'outside_project' | 'protected_path',
    readonly path: string
  ) {
    super(`${code}: ${path}`);
    this.name = 'PathError';
  }
}

export function isValidSlug(slug: string): boolean {
  return SLUG.test(slug);
}

/** `/home/dev/imagine/<slug>`; throws on a slug that is not a plain folder name. */
export function projectDirFor(slug: string): string {
  if (!isValidSlug(slug)) throw new PathError('bad_path', slug);
  return `${FACTORY_ROOT}/${slug}`;
}

/** True when `dir` is exactly `/home/dev/imagine/<slug>`. */
export function isProjectDir(dir: string): boolean {
  if (!dir.startsWith(`${FACTORY_ROOT}/`)) return false;
  return isValidSlug(dir.slice(FACTORY_ROOT.length + 1));
}

/**
 * The absolute path of `raw` inside `projectDir`. Relative paths resolve
 * from the project; absolute paths must already be inside it. Refuses `..`
 * segments outright (even ones that would stay inside), `~`, NUL and control
 * characters.
 */
export function resolveInProject(projectDir: string, raw: string): string {
  if (!isProjectDir(projectDir)) throw new PathError('bad_path', projectDir);
  const p = String(raw ?? '').trim();
  // eslint-disable-next-line no-control-regex
  if (p.length > 1024 || /[\u0000-\u001f]/.test(p) || p.startsWith('~')) {
    throw new PathError('bad_path', p);
  }
  if (p.split(/[/\\]/).some((seg) => seg === '..')) throw new PathError('outside_project', p);
  const abs = p.startsWith('/') ? posix.normalize(p) : posix.normalize(`${projectDir}/${p || '.'}`);
  const clean = abs.length > 1 && abs.endsWith('/') ? abs.slice(0, -1) : abs;
  if (clean !== projectDir && !clean.startsWith(`${projectDir}/`)) {
    throw new PathError('outside_project', p);
  }
  return clean;
}

/** The path relative to the project (for messages to the model). */
export function relativeToProject(projectDir: string, abs: string): string {
  return abs === projectDir ? '.' : abs.slice(projectDir.length + 1);
}

/**
 * Writes into `.git/` would let a task rewrite the checkpoints, so they are
 * refused for the file tools (git itself goes through git_checkpoint).
 */
export function assertWritable(projectDir: string, abs: string): void {
  const rel = relativeToProject(projectDir, abs);
  if (rel === '.git' || rel.startsWith('.git/')) throw new PathError('protected_path', rel);
}

/** Single-quoted for bash (the only safe way to pass text to `bash -lc`). */
export function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Commands that start the app on fixed ports to test it (Playwright, Cypress, e2e scripts). */
const E2E_RUNNER = /\b(playwright|cypress)\b|\be2e\b/i;

/**
 * One end-to-end run at a time per project: two of them (a builder testing
 * its fix while QA checks) start the app on the same fixed ports and the
 * second fails with «port already used». Waits on a lock folder in
 * `.factory/` (portable: mkdir is atomic on Linux and macOS); a lock older
 * than ~15 min is taken as stale. Other commands pass through unchanged.
 */
export function oneE2eAtATime(command: string, projectDir: string): string {
  if (!E2E_RUNNER.test(command)) return command;
  const lock = sq(`${projectDir}/${FACTORY_DIR}/e2e.lock`);
  return [
    `( L=${lock}; mkdir -p "$(dirname "$L")"; n=0`,
    `until mkdir "$L" 2>/dev/null; do n=$((n+1)); [ "$n" -gt 450 ] && rm -rf "$L"; sleep 2; done`,
    `trap 'rm -rf "$L"' EXIT`,
    `${command}`,
    `)`,
  ].join('\n');
}

/**
 * A URL path segment the parser would treat as «.» / «..» (also «%2e», and
 * «\» as a separator): it would climb out of `/preview/<port>` into the
 * computer service's other routes. Same rule as routes/computer.ts.
 */
export function pathEscapes(path: string): boolean {
  return path.split(/[/\\]/).some((seg) => /^(?:\.|%2e){1,2}$/i.test(seg));
}
