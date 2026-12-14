import type { Request, Response, NextFunction } from 'express';

/**
 * In-memory counters of server errors (HTTP 5xx) for an operator summary:
 * only the method, the ROUTE TEMPLATE (`/conversations/:id`, never the real
 * path or query) and the status are kept, for 24 hours. No user, no IP, no
 * message: nothing personal. Single API process, like the StreamHub.
 */

interface ErrorHit {
  at: number;
  route: string;
  status: number;
}

const WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_HITS = 5000;
let hits: ErrorHit[] = [];
let requests = 0;
let since = Date.now();

function prune(now = Date.now()): void {
  if (hits.length && hits[0]!.at < now - WINDOW_MS)
    hits = hits.filter((h) => h.at >= now - WINDOW_MS);
}

/** The route template of a finished request (falls back to the mount point). */
function routeOf(req: Request): string {
  const route = (req.route as { path?: unknown } | undefined)?.path;
  const tail = typeof route === 'string' ? route : '';
  const base = req.baseUrl || '';
  const template = `${base}${tail}` || '(unmatched)';
  return `${req.method} ${template}`.slice(0, 120);
}

export function recordServerError(route: string, status: number, now = Date.now()): void {
  hits.push({ at: now, route, status });
  if (hits.length > MAX_HITS) hits = hits.slice(-MAX_HITS);
  prune(now);
}

/** Express middleware: counts requests and records the 5xx ones. */
export function opsStatsMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.on('finish', () => {
    requests++;
    if (res.statusCode >= 500) recordServerError(routeOf(req), res.statusCode);
  });
  next();
}

export interface ErrorSummary {
  windowHours: number;
  total: number;
  requestsSinceStart: number;
  startedAt: string;
  byRoute: Array<{ route: string; status: number; count: number; lastAt: string }>;
}

export function errorSummary(now = Date.now()): ErrorSummary {
  prune(now);
  const map = new Map<string, { route: string; status: number; count: number; lastAt: number }>();
  for (const h of hits) {
    const k = `${h.route}|${h.status}`;
    const e = map.get(k) ?? { route: h.route, status: h.status, count: 0, lastAt: 0 };
    e.count++;
    e.lastAt = Math.max(e.lastAt, h.at);
    map.set(k, e);
  }
  return {
    windowHours: 24,
    total: hits.length,
    requestsSinceStart: requests,
    startedAt: new Date(since).toISOString(),
    byRoute: [...map.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 20)
      .map((e) => ({ ...e, lastAt: new Date(e.lastAt).toISOString() })),
  };
}

/** Test helper. */
export function resetOpsStats(): void {
  hits = [];
  requests = 0;
  since = Date.now();
}
