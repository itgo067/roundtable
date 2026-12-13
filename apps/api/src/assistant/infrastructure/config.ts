/**
 * Worker / delivery configuration (see docs/worker.md).
 *
 * `REDIS_URL` is optional for the API: without it the API still starts, the
 * reminder/note tools and the Tasks view keep working, but nothing delivers
 * due reminders or daily briefings. Tool results and `GET /assistant/status`
 * say so explicitly instead of failing silently.
 */

export function redisUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.REDIS_URL?.trim();
  return raw ? raw : undefined;
}

/** True when a worker is expected to deliver reminders (REDIS_URL configured). */
export function isDeliveryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return redisUrl(env) !== undefined;
}

export function positiveIntEnv(
  key: string,
  fallback: number,
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env[key];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

export const DEFAULT_REMINDERS_INTERVAL_MS = 15_000;
export const DEFAULT_BRIEFING_INTERVAL_MS = 5 * 60_000;
