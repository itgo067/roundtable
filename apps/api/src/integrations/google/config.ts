/**
 * Google integration (Calendar / Gmail) configuration.
 *
 * This is NOT "Sign in with Google": login only needs GOOGLE_CLIENT_ID (ID
 * token verification). The integration runs the OAuth authorization-code flow
 * with offline access, so it also needs GOOGLE_CLIENT_SECRET, and it is opt-in
 * per instance:
 *
 *   GOOGLE_INTEGRATION_ENABLED=true   Calendar (list + create events)
 *   GOOGLE_GMAIL_ENABLED=true         + Gmail readonly (RESTRICTED scope)
 *
 * Read from process.env at call time (not at import) so tests can flip it and
 * so a missing variable just hides the feature instead of crashing the API.
 * See docs/google-integration.md.
 */

export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const IDENTITY_SCOPES = ['openid', 'email'];

export interface GoogleIntegrationConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Base URL of the web app; the callback redirects back to its settings page. */
  webUrl: string;
  /** Gmail readonly is requested and the read_email tool is offered. */
  gmailEnabled: boolean;
}

function flag(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** First WEB_URL entry (it may be a comma-separated CORS list). */
export function webBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.WEB_URL || env.FRONTEND_URL || 'http://localhost:3000';
  return trimSlash(raw.split(',')[0]!.trim());
}

/**
 * Returns the integration config, or null when it is disabled or incomplete
 * (then every Google endpoint answers "not configured" and the UI hides it).
 */
export function getGoogleIntegrationConfig(
  env: NodeJS.ProcessEnv = process.env
): GoogleIntegrationConfig | null {
  if (!flag(env.GOOGLE_INTEGRATION_ENABLED)) return null;
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const webUrl = webBaseUrl(env);
  const redirectUri =
    env.GOOGLE_INTEGRATION_REDIRECT_URI?.trim() || `${webUrl}/api/integrations/google/callback`;
  return {
    clientId,
    clientSecret,
    redirectUri,
    webUrl,
    gmailEnabled: flag(env.GOOGLE_GMAIL_ENABLED),
  };
}

/** Scopes requested on connect, given the instance config. */
export function requestedScopes(config: Pick<GoogleIntegrationConfig, 'gmailEnabled'>): string[] {
  return [
    CALENDAR_SCOPE,
    ...(config.gmailEnabled ? [GMAIL_READONLY_SCOPE] : []),
    ...IDENTITY_SCOPES,
  ];
}

/** Space-separated granted scopes → capability booleans. */
export function grantedCapabilities(scopes: string | null | undefined): {
  calendar: boolean;
  gmail: boolean;
} {
  const set = new Set((scopes ?? '').split(/\s+/).filter(Boolean));
  return { calendar: set.has(CALENDAR_SCOPE), gmail: set.has(GMAIL_READONLY_SCOPE) };
}

/** Name of the cookie that binds an OAuth flow to the browser that started it. */
export const GOOGLE_OAUTH_COOKIE = 'r8e_google_oauth';

/**
 * Public path the OAuth binding cookie is scoped to, as the browser sees it
 * (the proxy mounts the API under /api, like `REFRESH_COOKIE_PATH`).
 */
export function googleCookiePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.GOOGLE_INTEGRATION_COOKIE_PATH?.trim() || '/api/integrations/google';
}
