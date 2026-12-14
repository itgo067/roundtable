import { createHash } from 'node:crypto';
import { discoverOAuthServerInfo } from '@modelcontextprotocol/sdk/client/auth.js';
import { CONNECTOR_DIRECTORY, type DirectoryCategory } from './directory';
import { createGuardedFetch, type FetchLike } from './guarded-fetch';
import { resourceMatchesServer } from './oauth';

/**
 * Connectors directory, automatic part («capa 1»): pages through the official
 * MCP Registry (GET /v0.1/servers?version=latest), keeps servers with a
 * remote (streamable-http or sse) endpoint and probes each one the way the
 * curated list was checked:
 *
 *   unauthenticated request → 401 → protected resource metadata (RFC 9728)
 *   → authorization server metadata (RFC 8414) with `registration_endpoint`
 *
 * exactly as `startOAuth` will do it later, so an entry that passes can be
 * connected in the popup with no keys. Servers that answer the MCP request
 * without any auth are kept too, flagged `auth: 'none'`.
 *
 * Registry content is untrusted data: names and descriptions are sanitised
 * and capped, every URL must be https (no credentials, no templates),
 * servers that need a header (API key) are dropped, entries are deduped by
 * URL and the curated directory wins for the same host or vendor domain.
 * Every outbound call goes through the SSRF-guarded fetch, with a per-request
 * timeout, bounded concurrency and a generic User-Agent.
 *
 * Pure of Prisma: the caller injects the store (registry.ts in production).
 */

export const DEFAULT_REGISTRY_URL = 'https://registry.modelcontextprotocol.io';
export const SYNC_USER_AGENT = 'Roundtable-Connectors/1.0 (MCP directory sync)';
export const MAX_NAME = 60;
export const MAX_DESCRIPTION = 300;
const MAX_URL = 2048;
const MAX_ICON_URL = 512;
const PAGE_LIMIT = 100;
const MAX_PAGES = 2_000;
const MAX_HTML_BYTES = 256 * 1024;

export type RegistryCategory = DirectoryCategory;

export interface RegistryRemote {
  url: string;
  transport: 'streamable-http' | 'sse';
}

/** One registry server after filtering and sanitising (not probed yet). */
export interface RegistryCandidate {
  id: string;
  registryName: string;
  name: string;
  description: string;
  category: RegistryCategory;
  /** Usable remotes, preferred first (streamable-http before sse); 1 or 2. */
  remotes: RegistryRemote[];
  websiteUrl: string | null;
  iconUrl: string | null;
  version: string | null;
}

/** What the store keeps per server (table McpRegistryServer). */
export interface RegistryRow {
  id: string;
  registryName: string;
  name: string;
  description: string;
  category: string;
  url: string;
  transport: string;
  auth: string | null;
  websiteUrl: string | null;
  iconUrl: string | null;
  version: string | null;
  ok: boolean;
  lastError: string | null;
  checkedAt: Date | null;
  lastOkAt: Date | null;
}

export interface RegistryStore {
  list(): Promise<RegistryRow[]>;
  /** Atomically replaces every row (servers gone from the registry disappear). */
  replaceAll(rows: RegistryRow[]): Promise<void>;
}

// ---------------------------------------------------------------- sanitising

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const asString = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Plain one-line text: no control or format characters (bidi overrides,
 * zero-width), no angle brackets (no markup), collapsed whitespace, capped
 * with an ellipsis on a word boundary when possible.
 */
export function sanitizeText(value: unknown, max: number): string {
  const clean = asString(value)
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** An https URL without credentials or templates, or null. */
export function httpsUrl(value: unknown, max = MAX_URL): string | null {
  const raw = asString(value).trim();
  if (!raw || raw.length > max || /[{}\s]/.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) {
    return null;
  }
  u.hash = '';
  return u.href;
}

/** Dedupe key: lower-case host, no default port, no trailing slash, no query/hash. */
export function urlKey(url: string): string {
  const u = new URL(url);
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.host.toLowerCase()}${path}`;
}

/** Last two labels of a host (`mcp.notion.com` → `notion.com`). */
export function vendorDomain(host: string): string {
  return host.toLowerCase().split('.').slice(-2).join('.');
}

/** Stable directory id from the registry name: `reg:<slug>`, ≤ 64 chars. */
export function registryId(registryName: string): string {
  let slug = registryName
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  if (!slug || slug.length > 52) {
    const hash = createHash('sha256').update(registryName).digest('hex').slice(0, 8);
    slug = `${slug.slice(0, 43).replace(/[-.]+$/, '')}-${hash}`.replace(/^-/, '');
  }
  return `reg:${slug}`;
}

/** First letters for the fallback mark. */
export function markFor(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length >= 2) return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
  const w = words[0] ?? '?';
  return w.length > 1 ? `${w[0]!.toUpperCase()}${w[1]!.toLowerCase()}` : w.toUpperCase();
}

/**
 * The registry has no category field: map from its own text (title,
 * description, name). First match wins; nothing → 'other'.
 */
const CATEGORY_RULES: Array<[RegistryCategory, RegExp]> = [
  [
    'payments',
    /\b(payments?|invoic\w*|billing|checkout|accounting|bookkeeping|bank(ing)?|finance|financial|stripe|paypal)\b/i,
  ],
  [
    'design',
    /\b(design|designs|figma|whiteboard|diagrams?|mockups?|illustrations?|brand assets?|ui kit)\b/i,
  ],
  ['automation', /\b(automat\w*|workflows?|zapier|n8n|make\.com|no-code|integrations platform)\b/i],
  [
    'projects',
    /\b(project management|projects?|issues?|tickets?|tasks?|to-?dos?|kanban|sprints?|jira|backlog)\b/i,
  ],
  [
    'data',
    /\b(databases?|sql|postgres\w*|mysql|mongo\w*|analytics|datasets?|data warehouse|bigquery|spreadsheets?|metrics|bi)\b/i,
  ],
  [
    'web',
    /\b(websites?|web pages?|cms|wordpress|seo|scrap\w*|crawl\w*|web search|search the web|browser)\b/i,
  ],
  [
    'dev',
    /\b(code|coding|developers?|github|gitlab|git|deploy\w*|devops|ci\/cd|kubernetes|cloud|apis?|sdk|logs?|monitoring|observability|errors?)\b/i,
  ],
  [
    'docs',
    /\b(notes?|documents?|docs|documentation|wiki|knowledge base|knowledge|pdfs?|files?|drive)\b/i,
  ],
  [
    'productivity',
    /\b(calendar|e-?mail|inbox|meetings?|crm|contacts?|chat|messag\w*|schedul\w*|productivity|forms?|surveys?)\b/i,
  ],
];

export function mapCategory(...texts: string[]): RegistryCategory {
  const text = texts.join(' ');
  for (const [category, re] of CATEGORY_RULES) if (re.test(text)) return category;
  return 'other';
}

function pickRemotes(raw: unknown): RegistryRemote[] {
  if (!Array.isArray(raw)) return [];
  const out: RegistryRemote[] = [];
  for (const item of raw) {
    const r = asRecord(item);
    if (!r) continue;
    const type = r.type;
    if (type !== 'streamable-http' && type !== 'sse') continue;
    // A required header is an API key or tenant value: not a no-keys connector.
    const headers = Array.isArray(r.headers) ? r.headers : [];
    if (headers.some((h) => asRecord(h)?.isRequired === true)) continue;
    if (asRecord(r.variables) && Object.keys(asRecord(r.variables)!).length > 0) continue;
    const url = httpsUrl(r.url);
    if (!url) continue;
    out.push({ url, transport: type });
  }
  out.sort((a, b) =>
    a.transport === b.transport ? 0 : a.transport === 'streamable-http' ? -1 : 1
  );
  return out.slice(0, 2);
}

/** An https raster icon from the registry `icons` array (no SVG: it can carry script). */
export function pickIcon(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  const icons = raw
    .map(asRecord)
    .filter((i): i is Record<string, unknown> => i !== null)
    .map((i) => ({
      src: httpsUrl(i.src, MAX_ICON_URL),
      mime: asString(i.mimeType).toLowerCase(),
      theme: asString(i.theme),
    }))
    .filter(
      (i): i is { src: string; mime: string; theme: string } =>
        i.src !== null && i.mime !== 'image/svg+xml' && !/\.svgz?$/i.test(new URL(i.src).pathname)
    );
  // Light-background (or any-theme) icons first: the tile is light by default.
  icons.sort((a, b) => Number(a.theme === 'dark') - Number(b.theme === 'dark'));
  return icons[0]?.src ?? null;
}

/**
 * One `ServerResponse` of the registry → a candidate, or null when it is not
 * usable (no https remote, deprecated/deleted, not the latest version, no
 * readable name).
 */
export function parseRegistryServer(raw: unknown): RegistryCandidate | null {
  const item = asRecord(raw);
  const server = asRecord(item?.server);
  if (!server) return null;
  const official = asRecord(asRecord(item?._meta)?.['io.modelcontextprotocol.registry/official']);
  if (official) {
    if (official.status !== undefined && official.status !== 'active') return null;
    if (official.isLatest === false) return null;
  }
  const registryName = asString(server.name).trim();
  if (!registryName || registryName.length > 200 || !/^[\w.-]+\/[\w./-]+$/.test(registryName)) {
    return null;
  }
  const remotes = pickRemotes(server.remotes);
  if (remotes.length === 0) return null;
  const fallbackName = registryName.split('/').pop() ?? registryName;
  const name =
    sanitizeText(server.title, MAX_NAME) ||
    sanitizeText(fallbackName.replace(/[-_]+/g, ' '), MAX_NAME);
  if (!/[\p{L}\p{N}]/u.test(name)) return null;
  const description = sanitizeText(server.description, MAX_DESCRIPTION);
  const websiteUrl =
    httpsUrl(server.websiteUrl) ?? httpsUrl(asRecord(server.repository)?.url) ?? null;
  return {
    id: registryId(registryName),
    registryName,
    name,
    description,
    category: mapCategory(name, description, registryName),
    remotes,
    websiteUrl,
    iconUrl: pickIcon(server.icons),
    version: sanitizeText(server.version, 64) || null,
  };
}

/** Most registry servers one publisher domain may list before it counts as a gateway. */
export const MAX_PER_HOST = 3;

/**
 * Well-known brands and the domains that really belong to them. A registry
 * server whose name leads with one of these words but lives elsewhere
 * («Google Ads» on some-reseller.ai) would pass as the official service, so
 * it is dropped unless the name says it is a third party («… for HubSpot»,
 * «… by Acme»). The owner's own server still enters.
 */
const PROTECTED_BRANDS: Record<string, string[]> = {
  google: ['google.com', 'googleapis.com', 'gstatic.com'],
  gmail: ['google.com'],
  youtube: ['youtube.com', 'google.com'],
  microsoft: ['microsoft.com', 'office.com', 'azure.com', 'cloud.microsoft'],
  outlook: ['microsoft.com', 'office.com', 'outlook.com'],
  onedrive: ['microsoft.com', 'live.com'],
  teams: ['microsoft.com', 'office.com'],
  azure: ['azure.com', 'microsoft.com'],
  github: ['github.com', 'githubcopilot.com'],
  slack: ['slack.com'],
  strava: ['strava.com'],
  notion: ['notion.com', 'notion.so'],
  linear: ['linear.app'],
  stripe: ['stripe.com'],
  shopify: ['shopify.com'],
  salesforce: ['salesforce.com'],
  hubspot: ['hubspot.com'],
  figma: ['figma.com'],
  apple: ['apple.com'],
  amazon: ['amazon.com', 'aws.amazon.com'],
  aws: ['amazon.com', 'amazonaws.com'],
  meta: ['meta.com', 'facebook.com'],
  facebook: ['facebook.com', 'meta.com'],
  instagram: ['instagram.com', 'meta.com'],
  whatsapp: ['whatsapp.com', 'meta.com'],
  linkedin: ['linkedin.com'],
  openai: ['openai.com'],
  chatgpt: ['openai.com', 'chatgpt.com'],
  anthropic: ['anthropic.com'],
  claude: ['anthropic.com', 'claude.ai'],
  paypal: ['paypal.com'],
  dropbox: ['dropbox.com'],
  zoom: ['zoom.us', 'zoom.com'],
  atlassian: ['atlassian.com'],
  jira: ['atlassian.com'],
  confluence: ['atlassian.com'],
  spotify: ['spotify.com'],
  airtable: ['airtable.com'],
  asana: ['asana.com'],
  canva: ['canva.com'],
  zendesk: ['zendesk.com'],
  intercom: ['intercom.com', 'intercom.io'],
  twilio: ['twilio.com'],
  quickbooks: ['intuit.com'],
  xero: ['xero.com'],
  trello: ['trello.com', 'atlassian.com'],
  discord: ['discord.com'],
  telegram: ['telegram.org'],
};

/** True when the name presents itself as a brand it does not belong to. */
export function impersonatesBrand(name: string, url: string): boolean {
  const lower = name.toLowerCase();
  // A third party that says so is fine: «Revenue Analyst for HubSpot», «box by Simular».
  if (/\b(for|by|para|de|via|vía|with|con)\b/.test(lower)) return false;
  const first = /^[\p{L}\p{N}]+/u.exec(lower)?.[0];
  const owned = first ? PROTECTED_BRANDS[first] : undefined;
  if (!owned) return false;
  const domain = vendorDomain(new URL(url).hostname);
  return !owned.some((d) => domain === d || domain.endsWith(`.${d}`) || d.endsWith(domain));
}

export interface SelectOptions {
  curatedUrls?: string[];
  maxPerHost?: number;
}

/**
 * The quality gate before any probe (registry content is untrusted and, in
 * late 2026, tens of thousands of entries):
 *
 * - documented: a website or repository URL is required (the curated rule
 *   asks for vendor documentation too);
 * - no impersonation: a name that leads with a well-known brand on a domain
 *   that is not the brand's (`impersonatesBrand`);
 * - no gateways: a publisher domain with more than `maxPerHost` servers (one
 *   per path: API marketplaces, per-integration resellers, generated
 *   fleets) is dropped entirely (still addable with «Agregar por URL»);
 * - curated wins: same host, or same vendor domain (`mcp.notion.com` vs
 *   `api.notion.com`), as any curated entry;
 * - dedupe by URL (first registry name wins, sorted, so the result is stable).
 */
export function selectCandidates(
  list: RegistryCandidate[],
  opts: SelectOptions = {}
): RegistryCandidate[] {
  const curatedUrls = opts.curatedUrls ?? CONNECTOR_DIRECTORY.map((e) => e.url);
  const maxPerHost = opts.maxPerHost ?? MAX_PER_HOST;
  const curatedHosts = new Set(curatedUrls.map((u) => new URL(u).host.toLowerCase()));
  const curatedDomains = new Set(curatedUrls.map((u) => vendorDomain(new URL(u).hostname)));
  // Counted per publisher domain, not per host: one domain with a subdomain
  // per server (`google-ads.reseller.ai`, `google-news.reseller.ai`) is a fleet.
  const hostOf = (c: RegistryCandidate) => vendorDomain(new URL(c.remotes[0]!.url).hostname);
  const perHost = new Map<string, number>();
  for (const c of list) perHost.set(hostOf(c), (perHost.get(hostOf(c)) ?? 0) + 1);
  const seenUrls = new Set<string>();
  const seenIds = new Set<string>();
  const out: RegistryCandidate[] = [];
  for (const c of [...list].sort((a, b) => a.registryName.localeCompare(b.registryName))) {
    if (seenIds.has(c.id) || !c.websiteUrl) continue;
    if (impersonatesBrand(c.name, c.remotes[0]!.url)) continue;
    if ((perHost.get(hostOf(c)) ?? 0) > maxPerHost) continue;
    const keys = c.remotes.map((r) => urlKey(r.url));
    if (keys.some((k) => seenUrls.has(k))) continue;
    const curated = c.remotes.some((r) => {
      const u = new URL(r.url);
      return curatedHosts.has(u.host.toLowerCase()) || curatedDomains.has(vendorDomain(u.hostname));
    });
    if (curated) continue;
    keys.forEach((k) => seenUrls.add(k));
    seenIds.add(c.id);
    out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------- network

/** Adds the User-Agent and a per-request timeout to a fetch. */
export function politeFetch(fetchFn: FetchLike, timeoutMs: number): FetchLike {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    if (!headers.has('user-agent')) headers.set('User-Agent', SYNC_USER_AGENT);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    return fetchFn(input, { ...init, headers, signal });
  };
}

export interface ListResult {
  servers: RegistryCandidate[];
  /** Server entries returned by the registry (all of them, before filtering). */
  seen: number;
}

/**
 * Every page of `GET {base}/v0.1/servers?version=latest`. Throws when a page
 * fails: a partial listing must not replace the stored snapshot.
 */
export async function listRegistryServers(opts: {
  fetch: FetchLike;
  baseUrl?: string;
  maxPages?: number;
}): Promise<ListResult> {
  const base = (opts.baseUrl ?? DEFAULT_REGISTRY_URL).replace(/\/+$/, '');
  const servers: RegistryCandidate[] = [];
  let seen = 0;
  let cursor: string | undefined;
  for (let page = 0; page < (opts.maxPages ?? MAX_PAGES); page++) {
    const url = new URL(`${base}/v0.1/servers`);
    url.searchParams.set('limit', String(PAGE_LIMIT));
    url.searchParams.set('version', 'latest');
    if (cursor) url.searchParams.set('cursor', cursor);
    const res = await opts.fetch(url.href, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`registry answered ${res.status}`);
    }
    const body = asRecord(await res.json());
    const items = Array.isArray(body?.servers) ? body.servers : [];
    seen += items.length;
    for (const item of items) {
      const parsed = parseRegistryServer(item);
      if (parsed) servers.push(parsed);
    }
    const next = asString(asRecord(body?.metadata)?.nextCursor);
    if (!next || items.length === 0 || next === cursor) return { servers, seen };
    cursor = next;
  }
  throw new Error('registry listing exceeded the page limit');
}

export type ProbeResult = { ok: true; auth: 'oauth' | 'none' } | { ok: false; error: string };

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'Roundtable-Connectors', version: '1.0' },
  },
});

function short(err: unknown): string {
  const message = (err as { message?: unknown })?.message;
  return (typeof message === 'string' && message ? message : String(err))
    .replace(/\s+/g, ' ')
    .slice(0, 200);
}

/**
 * The same checks `startOAuth` makes before it opens the popup: discovery
 * (RFC 9728 then RFC 8414 / OIDC), the published resource covers this
 * server, authorization + token endpoints over https, PKCE S256 and dynamic
 * client registration.
 */
async function probeOAuth(
  url: string,
  fetchFn: FetchLike,
  requireHttps: boolean
): Promise<ProbeResult> {
  let info: Awaited<ReturnType<typeof discoverOAuthServerInfo>>;
  try {
    info = await discoverOAuthServerInfo(url, { fetchFn });
  } catch (err) {
    return { ok: false, error: `discovery: ${short(err)}` };
  }
  const claimed = info.resourceMetadata?.resource;
  if (claimed !== undefined && !resourceMatchesServer(url, claimed)) {
    return { ok: false, error: 'resource_mismatch' };
  }
  const meta = info.authorizationServerMetadata;
  if (!meta?.authorization_endpoint || !meta.token_endpoint) {
    return { ok: false, error: 'no_oauth_metadata' };
  }
  const secure = (u: unknown) => !requireHttps || httpsUrl(u) !== null;
  if (!secure(meta.authorization_endpoint) || !secure(meta.token_endpoint)) {
    return { ok: false, error: 'endpoints_not_https' };
  }
  const methods = meta.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes('S256')) return { ok: false, error: 'no_pkce' };
  if (!meta.registration_endpoint || !secure(meta.registration_endpoint)) {
    return { ok: false, error: 'no_registration' };
  }
  return { ok: true, auth: 'oauth' };
}

/**
 * Unauthenticated request to the endpoint; then OAuth discovery on a 401.
 * `requireHttps: false` is a test seam (local fixtures speak plain http).
 */
export async function probeRemote(
  remote: RegistryRemote,
  fetchFn: FetchLike,
  opts: { requireHttps?: boolean } = {}
): Promise<ProbeResult> {
  let res: Response;
  try {
    res =
      remote.transport === 'sse'
        ? await fetchFn(remote.url, { method: 'GET', headers: { Accept: 'text/event-stream' } })
        : await fetchFn(remote.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
            },
            body: INITIALIZE,
          });
  } catch (err) {
    return { ok: false, error: `unreachable: ${short(err)}` };
  }
  const status = res.status;
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  // Never read the body: an open server may stream forever.
  await res.body?.cancel().catch(() => undefined);
  if (status === 401) return probeOAuth(remote.url, fetchFn, opts.requireHttps !== false);
  if (status >= 200 && status < 300) {
    const mcpLike =
      remote.transport === 'sse'
        ? type.includes('text/event-stream')
        : type.includes('application/json') || type.includes('text/event-stream');
    return mcpLike ? { ok: true, auth: 'none' } : { ok: false, error: `unexpected_type ${type}` };
  }
  return { ok: false, error: `http_${status}` };
}

/**
 * An icon the server's website declares (`<link rel="icon" | "apple-touch-icon">`),
 * https and not SVG. Best effort: null on anything unexpected.
 */
export async function findWebsiteIcon(
  websiteUrl: string,
  fetchFn: FetchLike
): Promise<string | null> {
  try {
    const res = await fetchFn(websiteUrl, { headers: { Accept: 'text/html' } });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.includes('text/html')) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const html = (await res.text()).slice(0, MAX_HTML_BYTES);
    const head = html.split(/<\/head>/i)[0] ?? html;
    const links = head.match(/<link\b[^>]*>/gi) ?? [];
    const found: Array<{ href: string; score: number }> = [];
    for (const tag of links) {
      const rel = /\brel\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1]?.toLowerCase() ?? '';
      if (!/\b(icon|apple-touch-icon)\b/.test(rel)) continue;
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
      if (!href) continue;
      let abs: string | null;
      try {
        abs = httpsUrl(new URL(href.replace(/&amp;/g, '&'), websiteUrl).href, MAX_ICON_URL);
      } catch {
        abs = null;
      }
      if (!abs || /\.svgz?$/i.test(new URL(abs).pathname) || /svg/i.test(tag)) continue;
      found.push({ href: abs, score: rel.includes('apple-touch-icon') ? 2 : 1 });
    }
    found.sort((a, b) => b.score - a.score);
    return found[0]?.href ?? null;
  } catch {
    return null;
  }
}

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------------------------------------------------------------- sync

export interface SyncOptions {
  store: RegistryStore;
  /** Defaults to the SSRF-guarded fetch, private networks always refused. */
  fetch?: FetchLike;
  baseUrl?: string;
  concurrency?: number;
  timeoutMs?: number;
  /**
   * Most servers probed per run. Never-probed servers (or a changed URL) go
   * first, then the ones checked longest ago, so the whole set is covered
   * over a few days without hammering anyone.
   */
  maxProbes?: number;
  maxPerHost?: number;
  now?: () => Date;
  /** Probe and report but keep the stored snapshot. */
  dryRun?: boolean;
  curatedUrls?: string[];
  maxPages?: number;
}

export interface SyncSummary {
  /** Server entries the registry returned. */
  seen: number;
  /** With a usable https remote. */
  remote: number;
  /** After the quality gate (documented, no gateways, dedupe, curated precedence). */
  candidates: number;
  /** Probed in this run. */
  probed: number;
  /** Probes of this run that passed, by kind. */
  passed: number;
  oauth: number;
  none: number;
  failed: number;
  /** Passed in this run and with an icon. */
  withIcon: number;
  /** Rows currently passing (this run or a previous one). */
  listedOauth: number;
  listedNone: number;
  /** Reasons of this run's failed probes, counted. */
  failures: Record<string, number>;
  rows: RegistryRow[];
}

/** The stored state of a candidate before this run's probe. */
function carryOver(c: RegistryCandidate, prev: RegistryRow | undefined): RegistryRow {
  const kept = prev ? c.remotes.find((r) => r.url === prev.url) : undefined;
  const remote = kept ?? c.remotes[0]!;
  return {
    id: c.id,
    registryName: c.registryName,
    name: c.name,
    description: c.description,
    category: c.category,
    url: remote.url,
    transport: remote.transport,
    auth: kept ? prev!.auth : null,
    websiteUrl: c.websiteUrl,
    iconUrl: c.iconUrl ?? (kept ? prev!.iconUrl : null),
    version: c.version,
    ok: kept ? prev!.ok : false,
    lastError: kept ? prev!.lastError : null,
    checkedAt: kept ? prev!.checkedAt : null,
    lastOkAt: kept ? prev!.lastOkAt : null,
  };
}

export async function syncRegistry(opts: SyncOptions): Promise<SyncSummary> {
  const now = opts.now ?? (() => new Date());
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const base =
    opts.fetch ?? createGuardedFetch({ allowPrivate: false, maxResponseBytes: 2 * 1024 * 1024 });
  const listFetch = politeFetch(base, Math.max(timeoutMs, 30_000));
  const probeFetch = politeFetch(base, timeoutMs);

  const listed = await listRegistryServers({
    fetch: listFetch,
    baseUrl: opts.baseUrl,
    maxPages: opts.maxPages,
  });
  const candidates = selectCandidates(listed.servers, {
    curatedUrls: opts.curatedUrls,
    maxPerHost: opts.maxPerHost,
  });
  const previous = new Map((await opts.store.list()).map((r) => [r.registryName, r]));
  const rows = candidates.map((c) => carryOver(c, previous.get(c.registryName)));

  // Probe order: never checked (or URL changed) first, then the stalest.
  const order = rows
    .map((row, i) => ({ i, at: row.checkedAt?.getTime() ?? 0 }))
    .sort((a, b) => a.at - b.at)
    .slice(0, opts.maxProbes ?? 3_000)
    .map((x) => x.i);

  const probed = await mapPool(order, opts.concurrency ?? 8, async (i) => {
    const c = candidates[i]!;
    const prev = rows[i]!;
    let result: ProbeResult = { ok: false, error: 'no_remote' };
    let chosen = c.remotes[0]!;
    for (const remote of c.remotes) {
      result = await probeRemote(remote, probeFetch);
      chosen = remote;
      if (result.ok) break;
    }
    const sameUrl = prev.url === chosen.url;
    let iconUrl = c.iconUrl;
    if (result.ok && !iconUrl && c.websiteUrl) {
      iconUrl =
        sameUrl && prev.iconUrl ? prev.iconUrl : await findWebsiteIcon(c.websiteUrl, probeFetch);
    }
    const checkedAt = now();
    rows[i] = {
      ...prev,
      url: chosen.url,
      transport: chosen.transport,
      auth: result.ok ? result.auth : sameUrl ? prev.auth : null,
      iconUrl: iconUrl ?? (sameUrl ? prev.iconUrl : null),
      ok: result.ok,
      lastError: result.ok ? null : result.error,
      checkedAt,
      // Keep the last good probe so a short outage does not hide the entry.
      lastOkAt: result.ok ? checkedAt : sameUrl ? prev.lastOkAt : null,
    };
    return result;
  });

  if (!opts.dryRun) await opts.store.replaceAll(rows);

  const failures: Record<string, number> = {};
  for (const r of probed) {
    if (r.ok) continue;
    const reason = r.error.split(/[:\s]/)[0]!;
    failures[reason] = (failures[reason] ?? 0) + 1;
  }
  const passedIdx = order.filter((_, k) => probed[k]!.ok);
  const passed = probed.filter((r): r is { ok: true; auth: 'oauth' | 'none' } => r.ok);
  return {
    seen: listed.seen,
    remote: listed.servers.length,
    candidates: candidates.length,
    probed: probed.length,
    passed: passed.length,
    oauth: passed.filter((r) => r.auth === 'oauth').length,
    none: passed.filter((r) => r.auth === 'none').length,
    failed: probed.length - passed.length,
    withIcon: passedIdx.filter((i) => rows[i]!.iconUrl).length,
    listedOauth: rows.filter((r) => r.ok && r.auth === 'oauth').length,
    listedNone: rows.filter((r) => r.ok && r.auth === 'none').length,
    failures,
    rows,
  };
}
