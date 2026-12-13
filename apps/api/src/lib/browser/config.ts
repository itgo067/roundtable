/**
 * Browser agent configuration (docs/browser-agent.md). Read at call time so
 * tests and tooling can set the env first.
 *
 *   BROWSER_AGENT_ENABLED        "true" offers the `browse` tool (default off)
 *   BROWSER_PROVIDER             who runs the browsers: `self` (default, our
 *                                browser service) | `cloudflare` | `steel` |
 *                                `browserbase` (managed fallbacks: the seam
 *                                exists, the adapters are not built yet)
 *   BROWSER_SERVICE_URL          `self`: one URL per replica, comma-separated
 *                                (compose: http://browser:3000; production: the
 *                                worker box's PRIVATE addresses)
 *   BROWSER_SERVICE_TOKEN        `self`: shared secret with the service (32+ chars)
 *   BROWSER_RUN_CEILING_HOURS    technical safety ceiling of ONE session, in
 *                                hours (default 6, 1 to 24). Not a product
 *                                limit: it only stops a runaway session; keep
 *                                the service's BROWSER_SESSION_MAX_MS at least
 *                                as long.
 *   BROWSER_RUNS_PER_HOUR        new runs per user per hour (default 10)
 *   BROWSER_CONCURRENT_PER_USER  runs at the same time per user (default 1)
 *
 * No step cap and no per-run minutes (owner decision 2026-11-11: «el
 * navegador no debe tener límites de 20 pasos ni 15 minutos»). A run is
 * bounded by the user's plan time (the cloud-time meter, checked before AND
 * during the run, lib/cloud-time.ts), by «Detener» at any time, by the loop
 * guard for identical repeated calls (tools/guards.ts), by the turn's tool
 * steps (BROWSER_TURN_MAX_TOOL_STEPS, lib/agent-turn.ts) and by the ceiling
 * above. `BROWSER_MAX_STEPS` / `BROWSER_MAX_RUN_MINUTES` are no longer read.
 * No prices live here.
 */

export const BROWSER_PROVIDERS = ['self', 'cloudflare', 'steel', 'browserbase'] as const;

const HOUR_MS = 60 * 60_000;
/** Default safety ceiling of one browser session: hours, never minutes. */
export const DEFAULT_RUN_CEILING_HOURS = 6;
export type BrowserProviderId = (typeof BROWSER_PROVIDERS)[number];

export interface BrowserAgentConfig {
  provider: BrowserProviderId;
  /** `self`: the replicas of the browser service (one session each by default). */
  serviceUrls: string[];
  token: string;
  /** Technical ceiling of one session (runaway guard, not a product limit). */
  runCeilingMs: number;
  runsPerHour: number;
  concurrentPerUser: number;
  /** Time to wait for one action from the service (navigation + settle + screenshot). */
  actionTimeoutMs: number;
  /** A run without any call for this long is closed (the service kills at 2 min too). */
  idleMs: number;
  /** Minimum time between two live frames sent to the browser. */
  frameIntervalMs: number;
}

const num = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(n) && n >= min && n <= max
    ? n
    : fallback;
};

export function isBrowserAgentEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BROWSER_AGENT_ENABLED === 'true';
}

export function browserProviderId(env: NodeJS.ProcessEnv = process.env): BrowserProviderId {
  const raw = (env.BROWSER_PROVIDER ?? 'self').trim().toLowerCase();
  return (BROWSER_PROVIDERS as readonly string[]).includes(raw)
    ? (raw as BrowserProviderId)
    : 'self';
}

/** The settings, or null when the agent is off or its provider is not configured. */
export function getBrowserAgentConfig(
  env: NodeJS.ProcessEnv = process.env
): BrowserAgentConfig | null {
  if (!isBrowserAgentEnabled(env)) return null;
  const provider = browserProviderId(env);
  const serviceUrls = (env.BROWSER_SERVICE_URL ?? '')
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter((u) => /^https?:\/\/[^\s]+$/.test(u));
  const token = env.BROWSER_SERVICE_TOKEN ?? '';
  if (provider === 'self' && (serviceUrls.length === 0 || token.length < 32)) return null;
  return {
    provider,
    serviceUrls,
    token,
    runCeilingMs: num(env.BROWSER_RUN_CEILING_HOURS, DEFAULT_RUN_CEILING_HOURS, 1, 24) * HOUR_MS,
    runsPerHour: num(env.BROWSER_RUNS_PER_HOUR, 10, 1, 200),
    concurrentPerUser: num(env.BROWSER_CONCURRENT_PER_USER, 1, 1, 10),
    actionTimeoutMs: 45_000,
    idleMs: 120_000,
    frameIntervalMs: 1_200,
  };
}
