import type { ComputerClient } from '../lib/computer/client';
import { computerClient } from '../lib/computer/provider';
import {
  ComputerHoursExhaustedError,
  ComputerUnavailableError,
  wakeComputer,
} from '../lib/computer/service';
import type { ProjectFile } from './workspace';

/**
 * «Guardar en mi directorio»: writes a version's files to the user's own
 * computer, under /home/dev/imagine/<name>/. Works with publishing off (the
 * default without IMAGINE_PUBLISH_DOMAIN) and on. When the user has no
 * computer (not configured, no plan, email not verified, hours used up) it
 * reports why, and the app offers the .zip export instead.
 */

export const SAVE_ROOT = '/home/dev/imagine';

export type SaveResult =
  | { ok: true; path: string; files: number }
  | {
      ok: false;
      reason: 'not_configured' | 'no_plan' | 'email_unverified' | 'hours_exhausted' | 'failed';
    };

/** A folder name from the slug or title: lowercase letters, digits and dashes. */
export function folderName(raw: string): string {
  const s = raw
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || 'app';
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A stored file path that stays inside the folder (no absolute, no `..`). */
function safeRelative(p: string): string | null {
  const parts = p.split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.some((x) => x === '..' || x.includes('\0'))) return null;
  return parts.join('/');
}

export async function saveToComputer({
  userId,
  name,
  files,
  client = computerClient(),
  wake = wakeComputer,
}: {
  userId: string;
  name: string;
  files: ProjectFile[];
  client?: ComputerClient | null;
  wake?: (userId: string) => Promise<unknown>;
}): Promise<SaveResult> {
  if (!client) return { ok: false, reason: 'not_configured' };
  const dir = `${SAVE_ROOT}/${folderName(name)}`;
  const entries = files
    .map((f) => ({ rel: safeRelative(f.path), content: f.content }))
    .filter((f): f is { rel: string; content: string } => f.rel !== null);
  try {
    const state = await client.state(userId);
    // wakeComputer also checks the plan, the verified email and the hours.
    if (state.state !== 'running') await wake(userId);
    const dirs = new Set([dir]);
    for (const f of entries) {
      const i = f.rel.lastIndexOf('/');
      if (i > 0) dirs.add(`${dir}/${f.rel.slice(0, i)}`);
    }
    const mk = await client.exec(userId, {
      command: `mkdir -p ${[...dirs].map(quote).join(' ')}`,
      timeoutMs: 30_000,
    });
    if (mk.exitCode !== 0) return { ok: false, reason: 'failed' };
    for (const f of entries) {
      await client.writeFile(userId, `${dir}/${f.rel}`, Buffer.from(f.content, 'utf8'));
    }
    return { ok: true, path: dir, files: entries.length };
  } catch (err) {
    if (err instanceof ComputerHoursExhaustedError) return { ok: false, reason: 'hours_exhausted' };
    if (err instanceof ComputerUnavailableError) return { ok: false, reason: err.reason };
    return { ok: false, reason: 'failed' };
  }
}
