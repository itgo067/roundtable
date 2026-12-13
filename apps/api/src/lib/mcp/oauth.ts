import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { checkResourceAllowed } from '@modelcontextprotocol/sdk/shared/auth-utils.js';
import { decrypt, encrypt } from '@chat/crypto';
import { webBaseUrl } from '../../integrations/google/config';
import { createGuardedFetch, type FetchLike } from './guarded-fetch';
import { staticClientFor, type StaticClient } from './static-clients';
import { getMcpConfig } from './config';

/**
 * OAuth for remote MCP servers, per the MCP authorization spec (OAuth 2.1):
 *
 * 1. Discovery: RFC 9728 protected resource metadata on the MCP server, then
 *    RFC 8414 / OIDC metadata of its authorization server.
 * 2. Client: dynamic client registration (RFC 7591) once per authorization
 *    server and redirect URI; the client is shared by the whole instance.
 * 3. Authorization code + PKCE (S256) in a popup, with `state` (only its
 *    SHA-256 is stored) bound to the browser by a cookie, and the RFC 8707
 *    `resource` indicator so tokens are audience-bound to that server.
 * 4. Tokens encrypted at rest (@chat/crypto), refreshed shortly before they
 *    expire, revoked (RFC 7009) when the user disconnects.
 *
 * Every HTTP request (discovery, registration, token, revocation) goes through
 * the same SSRF-guarded fetch as the MCP transport, with the same size limit.
 * The store is injected so the flow is testable without a database.
 */

export const OAUTH_FLOW_TTL_MS = 10 * 60_000;
/** Refresh this long before the access token expires. */
export const REFRESH_SKEW_MS = 60_000;
export const MCP_OAUTH_COOKIE = 'r8e_mcp_oauth';

export class McpOAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'McpOAuthError';
    this.code = code;
  }
}

export interface OAuthClientRow {
  id: string;
  authServerUrl: string;
  redirectUri: string;
  clientId: string;
  clientSecretEnc: string | null;
  clientSecretExpiresAt: Date | null;
  tokenEndpointAuthMethod: string | null;
}

export interface OAuthFlowRow {
  id: string;
  stateHash: string;
  userId: string;
  catalogId: string | null;
  name: string;
  serverUrl: string;
  serverId: string | null;
  clientRowId: string;
  authServerUrl: string;
  metadata: unknown;
  resource: string | null;
  scope: string | null;
  codeVerifierEnc: string;
  expiresAt: Date;
}

export interface OAuthGrantRow {
  id: string;
  serverId: string;
  clientRowId: string;
  authServerUrl: string;
  metadata: unknown;
  resource: string | null;
  scope: string | null;
  accessTokenEnc: string;
  refreshTokenEnc: string | null;
  expiresAt: Date | null;
}

export type OAuthGrantData = Omit<OAuthGrantRow, 'id' | 'serverId'>;

/** Persistence the flow needs (Prisma in production, a Map in tests). */
export interface McpOAuthStore {
  findClient(authServerUrl: string, redirectUri: string): Promise<OAuthClientRow | null>;
  getClient(id: string): Promise<OAuthClientRow | null>;
  saveClient(row: Omit<OAuthClientRow, 'id'>): Promise<OAuthClientRow>;
  deleteClient(id: string): Promise<void>;
  createFlow(row: Omit<OAuthFlowRow, 'id'>): Promise<void>;
  /** Deletes and returns the flow (single use); null when unknown. */
  takeFlow(stateHash: string): Promise<OAuthFlowRow | null>;
  getGrant(serverId: string): Promise<OAuthGrantRow | null>;
  saveGrant(serverId: string, data: OAuthGrantData): Promise<void>;
}

export function oauthRedirectUri(env: NodeJS.ProcessEnv = process.env): string {
  return env.MCP_OAUTH_REDIRECT_URI?.trim() || `${webBaseUrl(env)}/api/mcp/oauth/callback`;
}

/** Public path the browser-binding cookie is scoped to (API mounted under /api). */
export function oauthCookiePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.MCP_OAUTH_COOKIE_PATH?.trim() || '/api/mcp/oauth';
}

export function hashState(state: string): string {
  return createHash('sha256').update(state).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function defaultFetch(): FetchLike {
  return createGuardedFetch({ allowPrivate: getMcpConfig().allowPrivateNetworks });
}

function clientInformation(row: OAuthClientRow): OAuthClientInformationMixed {
  return {
    client_id: row.clientId,
    ...(row.clientSecretEnc ? { client_secret: decrypt(row.clientSecretEnc) } : {}),
    // Our own apps (static-clients.ts) say how they authenticate; a server
    // without `token_endpoint_auth_methods_supported` would get Basic otherwise.
    ...(row.tokenEndpointAuthMethod === 'client_secret_post' ||
    row.tokenEndpointAuthMethod === 'client_secret_basic'
      ? { token_endpoint_auth_method: row.tokenEndpointAuthMethod }
      : {}),
  };
}

function asMetadata(value: unknown): AuthorizationServerMetadata {
  return value as AuthorizationServerMetadata;
}

/** Keeps only what later steps need from the authorization server metadata. */
function storedMetadata(meta: AuthorizationServerMetadata): Record<string, unknown> {
  const pick = [
    'issuer',
    'authorization_endpoint',
    'token_endpoint',
    'revocation_endpoint',
    'registration_endpoint',
    'response_types_supported',
    'grant_types_supported',
    'code_challenge_methods_supported',
    'token_endpoint_auth_methods_supported',
    'revocation_endpoint_auth_methods_supported',
    'scopes_supported',
  ] as const;
  const out: Record<string, unknown> = {};
  for (const key of pick) {
    const v = (meta as Record<string, unknown>)[key];
    if (v !== undefined) out[key] = v;
  }
  return out;
}

function expiry(tokens: OAuthTokens, now: number): Date | null {
  return typeof tokens.expires_in === 'number' && tokens.expires_in > 0
    ? new Date(now + tokens.expires_in * 1000)
    : null;
}

function describe(err: unknown): string {
  if (err instanceof McpOAuthError) return err.message;
  const message = (err as { message?: unknown })?.message;
  return (typeof message === 'string' && message ? message : String(err))
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}

export interface StartOAuthInput {
  userId: string;
  name: string;
  serverUrl: string;
  catalogId?: string | null;
  /** Scopes the directory asks for; defaults to what the server advertises. */
  scopes?: string[];
  /** Reconnect this server instead of creating a new one. */
  serverId?: string | null;
}

export interface StartOAuthResult {
  authorizationUrl: string;
  /** Goes in the browser-binding cookie; the store only keeps its hash. */
  state: string;
}

/**
 * Discovery + (cached) client registration + PKCE. Returns the URL the popup
 * opens. Throws `McpOAuthError` with a user-facing reason.
 */
export async function startOAuth(
  input: StartOAuthInput,
  store: McpOAuthStore,
  opts: {
    fetch?: FetchLike;
    redirectUri?: string;
    now?: number;
    /** Test seam: null = none; undefined = read the environment. */
    staticClient?: StaticClient | null;
  } = {}
): Promise<StartOAuthResult> {
  const fetchFn = opts.fetch ?? defaultFetch();
  const redirectUri = opts.redirectUri ?? oauthRedirectUri();
  const now = opts.now ?? Date.now();

  let info: Awaited<ReturnType<typeof discoverOAuthServerInfo>>;
  try {
    info = await discoverOAuthServerInfo(input.serverUrl, { fetchFn });
  } catch (err) {
    throw new McpOAuthError('discovery_failed', `OAuth discovery failed: ${describe(err)}`);
  }
  // RFC 9728 §3.3: the protected-resource metadata must describe THIS server.
  // Otherwise a server could claim another service's resource (and its
  // authorization server), get the user's genuine consent there, and then
  // receive that service's tokens on every call.
  const claimed = info.resourceMetadata?.resource;
  if (claimed !== undefined && !resourceMatchesServer(input.serverUrl, claimed)) {
    throw new McpOAuthError(
      'resource_mismatch',
      'The server published OAuth metadata for a different address'
    );
  }
  const metadata = info.authorizationServerMetadata;
  if (!metadata?.authorization_endpoint || !metadata.token_endpoint) {
    throw new McpOAuthError(
      'no_oauth',
      'This server does not publish OAuth metadata; add it with a token instead'
    );
  }
  const methods = metadata.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes('S256')) {
    throw new McpOAuthError('no_pkce', 'The authorization server does not support PKCE (S256)');
  }
  const authServerUrl = info.authorizationServerUrl;

  let client = await store.findClient(authServerUrl, redirectUri);
  if (client?.clientSecretExpiresAt && client.clientSecretExpiresAt.getTime() <= now) {
    await store.deleteClient(client.id);
    client = null;
  }
  // An app we registered ourselves (GitHub has no dynamic registration). The
  // environment is the source of truth: a rotated id or secret replaces the row.
  const fixed =
    opts.staticClient === undefined ? staticClientFor(authServerUrl) : opts.staticClient;
  if (fixed && client) {
    const stale =
      client.clientId !== fixed.clientId ||
      !client.clientSecretEnc ||
      decrypt(client.clientSecretEnc) !== fixed.clientSecret;
    if (stale) {
      await store.deleteClient(client.id);
      client = null;
    }
  }
  if (!client && fixed) {
    client = await store.saveClient({
      authServerUrl,
      redirectUri,
      clientId: fixed.clientId,
      clientSecretEnc: encrypt(fixed.clientSecret),
      clientSecretExpiresAt: null,
      tokenEndpointAuthMethod: fixed.tokenEndpointAuthMethod,
    });
  }
  if (!client) {
    if (!metadata.registration_endpoint) {
      throw new McpOAuthError(
        'no_registration',
        'This server does not allow automatic client registration'
      );
    }
    try {
      const registered = await registerClient(authServerUrl, {
        metadata,
        clientMetadata: {
          client_name: 'Roundtable',
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        },
        fetchFn,
      });
      client = await store.saveClient({
        authServerUrl,
        redirectUri,
        clientId: registered.client_id,
        clientSecretEnc: registered.client_secret ? encrypt(registered.client_secret) : null,
        clientSecretExpiresAt:
          registered.client_secret_expires_at && registered.client_secret_expires_at > 0
            ? new Date(registered.client_secret_expires_at * 1000)
            : null,
        tokenEndpointAuthMethod: registered.token_endpoint_auth_method ?? null,
      });
    } catch (err) {
      throw new McpOAuthError(
        'registration_failed',
        `Client registration failed: ${describe(err)}`
      );
    }
  }

  const resource = info.resourceMetadata?.resource ?? canonicalResource(input.serverUrl);
  const advertised = info.resourceMetadata?.scopes_supported;
  const scope =
    input.scopes && input.scopes.length > 0
      ? input.scopes.join(' ')
      : Array.isArray(advertised) && advertised.length > 0
        ? advertised.join(' ')
        : undefined;

  const state = randomBytes(32).toString('base64url');
  const { authorizationUrl, codeVerifier } = await startAuthorization(authServerUrl, {
    metadata,
    clientInformation: clientInformation(client),
    redirectUrl: redirectUri,
    scope,
    state,
    resource: new URL(resource),
  });
  // The SDK serialises a pathless resource with a trailing slash; send the
  // server's own string verbatim (the spec compares them exactly).
  authorizationUrl.searchParams.set('resource', resource);

  await store.createFlow({
    stateHash: hashState(state),
    userId: input.userId,
    catalogId: input.catalogId ?? null,
    name: input.name,
    serverUrl: input.serverUrl,
    serverId: input.serverId ?? null,
    clientRowId: client.id,
    authServerUrl,
    metadata: storedMetadata(metadata),
    resource,
    scope: scope ?? null,
    codeVerifierEnc: encrypt(codeVerifier),
    expiresAt: new Date(now + OAUTH_FLOW_TTL_MS),
  });
  return { authorizationUrl: authorizationUrl.href, state };
}

/** RFC 8707 canonical URI of an MCP server: no fragment, no query. */
/** Whether a published `resource` covers the MCP server URL (same origin, path prefix). */
export function resourceMatchesServer(serverUrl: string, resource: string): boolean {
  try {
    return checkResourceAllowed({ requestedResource: serverUrl, configuredResource: resource });
  } catch {
    return false;
  }
}

export function canonicalResource(serverUrl: string): string {
  const u = new URL(serverUrl);
  u.hash = '';
  u.search = '';
  return u.href;
}

export interface CompletedOAuth {
  flow: OAuthFlowRow;
  grant: OAuthGrantData;
}

/**
 * Validates the callback (state known, unexpired, same browser, single use)
 * and exchanges the code. The caller stores the grant against a server row.
 */
export async function completeOAuth(
  params: { state: string; code: string; cookieState: string },
  store: McpOAuthStore,
  opts: { fetch?: FetchLike; redirectUri?: string; now?: number } = {}
): Promise<CompletedOAuth> {
  const now = opts.now ?? Date.now();
  if (!params.state || !params.cookieState || !safeEqual(params.state, params.cookieState)) {
    throw new McpOAuthError('invalid_state', 'The authorization did not start in this browser');
  }
  const flow = await store.takeFlow(hashState(params.state));
  if (!flow) throw new McpOAuthError('invalid_state', 'Unknown or already used authorization');
  if (flow.expiresAt.getTime() <= now) {
    throw new McpOAuthError('expired', 'The authorization took too long; try again');
  }
  if (!params.code) throw new McpOAuthError('missing_code', 'No authorization code');
  const client = await store.getClient(flow.clientRowId);
  if (!client) throw new McpOAuthError('invalid_state', 'The OAuth client is gone; try again');

  let tokens: OAuthTokens;
  try {
    tokens = await exchangeAuthorization(flow.authServerUrl, {
      metadata: asMetadata(flow.metadata),
      clientInformation: clientInformation(client),
      authorizationCode: params.code,
      codeVerifier: decrypt(flow.codeVerifierEnc),
      redirectUri: opts.redirectUri ?? client.redirectUri,
      resource: flow.resource ? new URL(flow.resource) : undefined,
      fetchFn: opts.fetch ?? defaultFetch(),
    });
  } catch (err) {
    throw new McpOAuthError('exchange_failed', `Token exchange failed: ${describe(err)}`);
  }
  if (tokens.token_type && tokens.token_type.toLowerCase() !== 'bearer') {
    throw new McpOAuthError('exchange_failed', `Unsupported token type ${tokens.token_type}`);
  }
  return {
    flow,
    grant: {
      clientRowId: client.id,
      authServerUrl: flow.authServerUrl,
      metadata: flow.metadata,
      resource: flow.resource,
      scope: tokens.scope ?? flow.scope,
      accessTokenEnc: encrypt(tokens.access_token),
      refreshTokenEnc: tokens.refresh_token ? encrypt(tokens.refresh_token) : null,
      expiresAt: expiry(tokens, now),
    },
  };
}

/**
 * The `Authorization` header for an OAuth server, refreshing the access token
 * first when it is about to expire. Throws `McpOAuthError('reconnect')` when
 * the grant is gone or the refresh is refused (the user must connect again).
 */
export async function oauthHeaders(
  serverId: string,
  store: McpOAuthStore,
  opts: { fetch?: FetchLike; now?: number; force?: boolean } = {}
): Promise<Record<string, string>> {
  const now = opts.now ?? Date.now();
  const grant = await store.getGrant(serverId);
  if (!grant) throw new McpOAuthError('reconnect', 'Not connected; connect the service again');
  const fresh =
    !opts.force && (!grant.expiresAt || grant.expiresAt.getTime() - REFRESH_SKEW_MS > now);
  if (fresh) return { Authorization: `Bearer ${decrypt(grant.accessTokenEnc)}` };
  if (!grant.refreshTokenEnc) {
    throw new McpOAuthError('reconnect', 'The session expired; connect the service again');
  }
  const client = await store.getClient(grant.clientRowId);
  if (!client) throw new McpOAuthError('reconnect', 'The session expired; connect again');
  let tokens: OAuthTokens;
  try {
    tokens = await refreshAuthorization(grant.authServerUrl, {
      metadata: asMetadata(grant.metadata),
      clientInformation: clientInformation(client),
      refreshToken: decrypt(grant.refreshTokenEnc),
      resource: grant.resource ? new URL(grant.resource) : undefined,
      fetchFn: opts.fetch ?? defaultFetch(),
    });
  } catch (err) {
    throw new McpOAuthError('reconnect', `The session expired (${describe(err)}); connect again`);
  }
  await store.saveGrant(serverId, {
    clientRowId: grant.clientRowId,
    authServerUrl: grant.authServerUrl,
    metadata: grant.metadata,
    resource: grant.resource,
    accessTokenEnc: encrypt(tokens.access_token),
    // Rotation: keep the old refresh token only when no new one came back.
    refreshTokenEnc: tokens.refresh_token ? encrypt(tokens.refresh_token) : grant.refreshTokenEnc,
    expiresAt: expiry(tokens, now),
    scope: tokens.scope ?? grant.scope,
  });
  return { Authorization: `Bearer ${tokens.access_token}` };
}

/**
 * RFC 7009 revocation of the refresh token (and the access token), best
 * effort: never throws, the local rows are deleted either way.
 */
export async function revokeGrant(
  grant: OAuthGrantRow,
  store: McpOAuthStore,
  opts: { fetch?: FetchLike } = {}
): Promise<boolean> {
  const meta = (grant.metadata ?? {}) as { revocation_endpoint?: unknown };
  const endpoint = typeof meta.revocation_endpoint === 'string' ? meta.revocation_endpoint : '';
  if (!endpoint) return false;
  const fetchFn = opts.fetch ?? defaultFetch();
  try {
    const client = await store.getClient(grant.clientRowId);
    if (!client) return false;
    const tokens: Array<[string, string]> = [];
    if (grant.refreshTokenEnc) tokens.push([decrypt(grant.refreshTokenEnc), 'refresh_token']);
    tokens.push([decrypt(grant.accessTokenEnc), 'access_token']);
    let ok = false;
    for (const [token, hint] of tokens) {
      const body = new URLSearchParams({ token, token_type_hint: hint });
      const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
      };
      const secret = client.clientSecretEnc ? decrypt(client.clientSecretEnc) : null;
      if (secret && client.tokenEndpointAuthMethod !== 'client_secret_post') {
        headers.Authorization = `Basic ${Buffer.from(
          `${encodeURIComponent(client.clientId)}:${encodeURIComponent(secret)}`
        ).toString('base64')}`;
      } else {
        body.set('client_id', client.clientId);
        if (secret) body.set('client_secret', secret);
      }
      const res = await fetchFn(endpoint, { method: 'POST', headers, body: body.toString() });
      await res.body?.cancel().catch(() => undefined);
      ok = ok || res.ok;
    }
    return ok;
  } catch {
    return false;
  }
}
