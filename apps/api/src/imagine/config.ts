/**
 * Imagine configuration (docs/imagine.md). Everything is read at call time so
 * tests and tooling can set the env first.
 *
 *   IMAGINE_ENABLED            "true" turns the mode on (default off)
 *   IMAGINE_PUBLISH_DOMAIN     e.g. "r8e.org": published apps live at
 *                              https://<slug>.<domain>/ (wildcard DNS + a vhost
 *                              proxying to the API). Unset: /api/s/<slug>/.
 *   IMAGINE_MONTHLY_MINUTES    cloud-BROWSER time per user per month (legacy name:
 *                              Imagine itself is never metered); unset = no limit
 *                              (desktop / self-host). Checked BEFORE a run
 *                              starts, never in the middle of one.
 */

export function isImagineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.IMAGINE_ENABLED === 'true';
}

/** Hard limits of a project (static web app). */
export const IMAGINE_LIMITS = {
  /** Files in one version. */
  maxFiles: 40,
  /** Bytes of one file. */
  maxFileBytes: 200 * 1024,
  /** Bytes of one version (all files). */
  maxProjectBytes: 512 * 1024,
  /** Versions kept per project (the oldest unpublished go first). */
  maxVersions: 30,
  /** Times Revisa can send work back to Construye in one run. */
  maxReviewRounds: 2,
  /** Follow-up messages queued while a run works. */
  maxQueued: 5,
  /** Characters of one follow-up message. */
  maxFollowUpChars: 2000,
  /** Working-time budget of one run (ms; time waiting for an answer does not count). */
  maxRunMs: 15 * 60 * 1000,
  /** Questions the team may ask in one run (only when a detail changes the result). */
  maxQuestions: 2,
  /** How long a question waits; then the team goes on with sensible defaults. */
  maxAnswerWaitMs: 20 * 60 * 1000,
  /** Characters of one answer. */
  maxAnswerChars: 1000,
} as const;

/**
 * Timings the tests shorten (mutable on purpose; production never changes
 * them). `probeWaitMs`: how long a run waits for the preview's runtime reports.
 */
export const imagineTiming = { probeWaitMs: 5_000, selftestWaitMs: 12_000 };

/** «Solo preguntar»: characters of a question, Q&As kept per project, Q&As a run reads. */
export const IMAGINE_ASK = { maxChars: 1000, keep: 10, background: 3 } as const;

/** Bytes of one runtime report from the preview (probe or self-test). */
export const IMAGINE_PROBE_MAX_BYTES = 16 * 1024;

export function publishDomain(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.IMAGINE_PUBLISH_DOMAIN ?? '').trim().toLowerCase();
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(raw) ? raw : null;
}

/** Last two labels of a host («cloud.r8e.org» → «r8e.org»). Good enough for
 * the hosts we deploy on; a multi-label public suffix (co.uk) only makes the
 * check stricter (it then compares more of the name). */
function siteOf(host: string): string {
  return host.split('.').slice(-2).join('.');
}

/**
 * Published apps may keep their own browser storage only when they live on a
 * DIFFERENT site than the instance (e.g. the app on cloud.r8e.org, published
 * apps on <slug>.r8e.app). On the same site (<slug>.r8e.org next to
 * cloud.r8e.org) an app with a real origin could set cookies for the whole
 * site («cookie tossing») and interfere with the instance's sessions, so the
 * sandbox stays opaque there. Fails closed on any missing / unparsable value.
 */
export function publishedStorageAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  const domain = publishDomain(env);
  if (!domain) return false;
  const origins = [env.WEB_URL, env.FRONTEND_URL].filter((v): v is string => !!v);
  if (origins.length === 0) return false;
  for (const raw of origins) {
    let host: string;
    try {
      host = new URL(raw).hostname.toLowerCase();
    } catch {
      return false;
    }
    if (siteOf(host) === siteOf(domain)) return false;
  }
  return true;
}

/** Monthly cloud-time limit in ms, or null (no limit on this instance). */
export function monthlyLimitMs(env: NodeJS.ProcessEnv = process.env): number | null {
  const n = Number(env.IMAGINE_MONTHLY_MINUTES);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 60_000) : null;
}

/**
 * Subdomains a project can never take (they belong to the instance or are
 * confusing). The host middleware also never serves them.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'www',
  'api',
  'app',
  'cloud',
  'admin',
  'mail',
  'smtp',
  'imap',
  'ftp',
  'static',
  'assets',
  'cdn',
  'status',
  'docs',
  'help',
  'support',
  'blog',
  'login',
  'auth',
  'oauth',
  'dev',
  'staging',
  'preview',
  'roundtable',
  'r8e',
  'wonder',
  'security',
  'billing',
]);
