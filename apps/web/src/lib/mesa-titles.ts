import { apiPost } from './api-client';
import type { ActivityItem } from './conversation-feed';

/**
 * A mesa still titled with the raw start of its first request («puedes
 * ayudarme con un pdf de la hi…») needs a real title. True when the title is
 * the request itself or a truncated prefix of it.
 */
export function needsTitle(item: Pick<ActivityItem, 'title' | 'request'>): boolean {
  const title = (item.title ?? '')
    .replace(/(…|\.\.\.)$/, '')
    .trim()
    .toLowerCase();
  const request = (item.request ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!title || !request || request.length < 24) return false;
  return request.startsWith(title) && title.length >= Math.min(20, request.length - 1);
}

const ATTEMPTED_KEY = 'r8e:retitled';
const MAX_PER_LOAD = 3;

function attempted(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(ATTEMPTED_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

/**
 * Asks the API to auto-title up to three untitled mesas (POST
 * /conversations/:id/retitle), once per mesa per session. Resolves true when
 * at least one title changed.
 */
export async function repairTitles(items: readonly ActivityItem[]): Promise<boolean> {
  const done = attempted();
  const todo = items
    .filter((i) => !i.running && needsTitle(i) && !done.has(i.id))
    .slice(0, MAX_PER_LOAD);
  if (todo.length === 0) return false;
  for (const i of todo) done.add(i.id);
  try {
    sessionStorage.setItem(ATTEMPTED_KEY, JSON.stringify([...done]));
  } catch {
    /* session storage unavailable: at worst we retry next load */
  }
  let changed = false;
  for (const i of todo) {
    try {
      await apiPost(`/conversations/${encodeURIComponent(i.id)}/retitle`, {});
      changed = true;
    } catch {
      /* the title stays; nothing to show */
    }
  }
  return changed;
}
