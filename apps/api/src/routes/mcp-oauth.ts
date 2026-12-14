import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { checkOutboundUrl } from '@chat/sdk';
import type { Prisma } from '@chat/db';
import { prisma } from '../lib/db';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { getMcpConfig } from '../lib/mcp/config';
import { findDirectoryEntry, type DirectoryEntry } from '../lib/mcp/directory';
import { allDirectoryEntries, resolveDirectoryEntry } from '../lib/mcp/registry';
import { slugifyServerName, uniqueSlug } from '../lib/mcp/names';
import {
  completeOAuth,
  MCP_OAUTH_COOKIE,
  McpOAuthError,
  OAUTH_FLOW_TTL_MS,
  oauthCookiePath,
  startOAuth,
  type McpOAuthStore,
} from '../lib/mcp/oauth';
import { prismaOAuthStore } from '../lib/mcp/oauth-store';
import { probeMcpServer, resolveEndpoint } from '../lib/mcp/service';
import type { FetchLike } from '../lib/mcp/guarded-fetch';
import { webBaseUrl } from '../integrations/google/config';
import { toolStates } from '../lib/mcp/catalog';

/**
 * Connectors directory + OAuth for remote MCP servers (docs/connectors.md).
 *
 *   GET  /mcp/directory      curated catalog + MCP Registry entries
 *                            (search, filter, pages), with the caller's connections
 *   POST /mcp/oauth/start    { catalogId } | { url, name } | { serverId } → { authorizationUrl }
 *   GET  /mcp/oauth/callback popup redirect target (unauthenticated; bound to the
 *                            user by the stored flow and to the browser by a cookie)
 *
 * The stored servers are ordinary `McpServer` rows with `authType = "oauth"`,
 * so tools, per-tool approval and the SSRF guard are the same as any MCP server.
 */

/** Test seams. */
export const oauthDeps: { store: McpOAuthStore; fetch?: FetchLike } = {
  store: prismaOAuthStore,
};

const router = Router();

const startLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: { error: 'Too many connection attempts, slow down' },
});

const DirectoryQuerySchema = z.object({
  q: z.string().trim().max(100).optional().default(''),
  category: z.string().trim().max(32).optional().default(''),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional().default(0),
  /** Opaque paging token (`nextCursor` of the previous page); wins over `offset`. */
  cursor: z
    .string()
    .regex(/^\d{1,7}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(60),
});

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/** Case- and accent-insensitive text for search. */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function matchesQuery(
  entry: { name: string; description: { es: string; en: string } },
  words: string[]
): boolean {
  if (words.length === 0) return true;
  const hay = fold(`${entry.name} ${entry.description.es} ${entry.description.en}`);
  return words.every((w) => hay.includes(w));
}

/**
 * GET /mcp/directory?q=&category=&limit=&cursor= (or &offset=)
 *
 * Curated entries first (in their order), then the caller's connected
 * registry entries, then every other MCP Registry entry that passed the
 * probe, alphabetically. `q` searches
 * name and description (case and accents ignored), `category` filters; the
 * page is `entries`, `total` counts every match, `nextCursor` asks for the
 * next page and `categories` counts the whole directory (filter chips).
 * `unlisted` = catalog ids of the caller's servers no longer in the
 * directory (the web shows them with the other connectors).
 */
router.get('/directory', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = DirectoryQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid query' });
    return;
  }
  const { q, category, offset, cursor, limit } = parsed.data;
  try {
    const rows = await prisma.mcpServer.findMany({
      where: { userId: req.userId!, catalogId: { not: null } },
      select: {
        id: true,
        catalogId: true,
        toolsCache: true,
        disabledTools: true,
        autoApprovedTools: true,
        slug: true,
        name: true,
        lastError: true,
      },
    });
    const listed = await allDirectoryEntries();
    const byCatalog = new Map(rows.map((r) => [r.catalogId!, r]));
    const view = (entry: DirectoryEntry) => {
      const row = byCatalog.get(entry.id);
      const tools = row ? toolStates(row) : [];
      return {
        id: entry.id,
        name: entry.name,
        mark: entry.mark,
        category: entry.category,
        description: entry.description,
        url: entry.url,
        docs: entry.docs,
        adminApproval: entry.adminApproval === true,
        source: entry.source ?? 'curated',
        ...(entry.publisher ? { publisher: entry.publisher } : {}),
        auth: entry.auth ?? 'oauth',
        ...(entry.logo ? { logo: entry.logo } : {}),
        serverId: row?.id ?? null,
        toolCount: tools.length,
        enabledToolCount: tools.filter((t) => t.enabled).length,
        lastError: row?.lastError ?? null,
      };
    };
    type View = ReturnType<typeof view>;
    const curated: View[] = [];
    const rest: View[] = [];
    for (const entry of listed) (entry.source === 'registry' ? rest : curated).push(view(entry));
    // Curated first; then the caller's connected registry entries;
    // then everything else, alphabetically.
    rest.sort(
      (a, b) =>
        Number(b.serverId !== null) - Number(a.serverId !== null) ||
        collator.compare(a.name, b.name)
    );
    const all = [...curated, ...rest];
    const known = new Set(all.map((e) => e.id));
    const categories: Record<string, number> = {};
    for (const e of all) categories[e.category] = (categories[e.category] ?? 0) + 1;
    const words = fold(q).split(/\s+/).filter(Boolean);
    const matching = all.filter(
      (e) => (!category || e.category === category) && matchesQuery(e, words)
    );
    const start = cursor ? Number.parseInt(cursor, 10) || 0 : offset;
    const next = start + limit < matching.length ? start + limit : null;
    res.json({
      entries: matching.slice(start, start + limit),
      total: matching.length,
      offset: start,
      nextCursor: next === null ? null : String(next),
      categories,
      unlisted: rows.map((r) => r.catalogId!).filter((id) => !known.has(id)),
    });
  } catch (err) {
    req.log.error({ err }, 'mcp: directory failed');
    res.status(500).json({ error: 'Failed to load the connectors directory' });
  }
});

/**
 * «Conectar» on a registry entry that needs no sign-in (probe answered the
 * MCP request without auth; listed only with MCP_REGISTRY_INCLUDE_OPEN=true):
 * saves an ordinary `authType = "none"` server and lists its tools. Answers
 * `{ connected: true, serverId, name }` instead of an authorization URL.
 */
async function connectOpen(
  req: AuthenticatedRequest,
  res: Response,
  entry: DirectoryEntry,
  existingId: string | null
): Promise<void> {
  const userId = req.userId!;
  try {
    let server = existingId
      ? await prisma.mcpServer.findFirst({ where: { id: existingId, userId } })
      : null;
    if (!server) {
      const existing = await prisma.mcpServer.findMany({
        where: { userId },
        select: { slug: true },
      });
      if (existing.length >= getMcpConfig().maxServersPerUser) {
        res.status(409).json({ error: 'MCP server limit reached' });
        return;
      }
      const slug = uniqueSlug(slugifyServerName(entry.name), new Set(existing.map((s) => s.slug)));
      server = await prisma.mcpServer.create({
        data: {
          userId,
          name: entry.name,
          slug,
          url: entry.url,
          transport: 'auto',
          authType: 'none',
          catalogId: entry.id,
        },
      });
    }
    const probe = await probeMcpServer(
      { url: server.url, transport: 'auto', headers: {} },
      getMcpConfig(),
      { fetch: oauthDeps.fetch }
    );
    await prisma.mcpServer.update({
      where: { id: server.id },
      data: probe.ok
        ? {
            toolsCache: probe.tools as unknown as Prisma.InputJsonValue,
            toolsFetchedAt: new Date(),
            lastError: null,
            enabled: true,
          }
        : { lastError: probe.error },
    });
    res.json({ connected: true, serverId: server.id, name: server.name });
  } catch (err) {
    req.log.error({ err }, 'mcp: open connect failed');
    res.status(500).json({ error: 'Failed to start the connection' });
  }
}

const StartSchema = z.union([
  z.object({ catalogId: z.string().min(1).max(64) }).strict(),
  z
    .object({ url: z.string().trim().min(1).max(2048), name: z.string().trim().min(1).max(60) })
    .strict(),
  z.object({ serverId: z.string().uuid() }).strict(),
]);

router.post(
  '/oauth/start',
  authMiddleware,
  startLimiter,
  validateBody(StartSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body as z.infer<typeof StartSchema>;
    const userId = req.userId!;
    let target: { name: string; url: string; catalogId: string | null; scopes: string[] };
    let serverId: string | null = null;
    if ('catalogId' in body) {
      const entry = await resolveDirectoryEntry(body.catalogId);
      if (!entry) {
        res.status(404).json({ error: 'Unknown connector' });
        return;
      }
      const existing = await prisma.mcpServer.findFirst({
        where: { userId, catalogId: entry.id },
        select: { id: true },
      });
      serverId = existing?.id ?? null;
      if (entry.auth === 'none') {
        // Registry server that needs no sign-in: no popup, connect directly.
        await connectOpen(req, res, entry, serverId);
        return;
      }
      target = { name: entry.name, url: entry.url, catalogId: entry.id, scopes: entry.scopes };
    } else if ('serverId' in body) {
      const row = await prisma.mcpServer.findFirst({
        where: { id: body.serverId, userId, authType: 'oauth' },
      });
      if (!row) {
        res.status(404).json({ error: 'MCP server not found' });
        return;
      }
      serverId = row.id;
      const entry = row.catalogId ? findDirectoryEntry(row.catalogId) : undefined;
      target = {
        name: row.name,
        url: row.url,
        catalogId: row.catalogId,
        scopes: entry?.scopes ?? [],
      };
    } else {
      const check = checkOutboundUrl(body.url, {
        allowPrivate: getMcpConfig().allowPrivateNetworks,
      });
      if (!check.ok) {
        res.status(400).json({ error: 'Invalid server URL', reason: check.reason });
        return;
      }
      target = { name: body.name, url: body.url, catalogId: null, scopes: [] };
    }
    if (!serverId) {
      const count = await prisma.mcpServer.count({ where: { userId } });
      if (count >= getMcpConfig().maxServersPerUser) {
        res.status(409).json({ error: 'MCP server limit reached' });
        return;
      }
    }
    try {
      const started = await startOAuth(
        {
          userId,
          name: target.name,
          serverUrl: target.url,
          catalogId: target.catalogId,
          scopes: target.scopes,
          serverId,
        },
        oauthDeps.store,
        { fetch: oauthDeps.fetch }
      );
      res.cookie(MCP_OAUTH_COOKIE, started.state, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax', // sent on the top-level GET redirect back from the provider
        path: oauthCookiePath(),
        maxAge: OAUTH_FLOW_TTL_MS,
      });
      res.json({ authorizationUrl: started.authorizationUrl });
    } catch (err) {
      if (err instanceof McpOAuthError) {
        res.status(400).json({ error: err.message, code: err.code });
        return;
      }
      req.log.error({ err }, 'mcp: oauth start failed');
      res.status(500).json({ error: 'Failed to start the connection' });
    }
  }
);

export type OAuthPopupResult =
  | { type: 'mcp-oauth'; ok: true; serverId: string; name: string }
  | { type: 'mcp-oauth'; ok: false; error: string };

/**
 * Tiny page the popup lands on: posts the result to the opener (only to the
 * web app's origin) and closes. No inline-script exemption is needed: the
 * page carries its own CSP with the script's hash. Without an opener (popup
 * blocked, opened as a tab) it links back to Settings.
 */
export function popupHtml(result: OAuthPopupResult): { html: string; csp: string } {
  const target = new URL(webBaseUrl()).origin;
  const json = JSON.stringify(result).replace(/</g, '\\u003c');
  const script = `(function(){var m=${json};if(window.opener){try{window.opener.postMessage(m,${JSON.stringify(
    target
  )});}catch(e){}window.close();}})();`;
  const hash = createHash('sha256').update(script).digest('base64');
  const back = `${webBaseUrl()}/settings?tab=connectors`;
  const text = result.ok
    ? 'Conectado. Ya puedes cerrar esta ventana.'
    : `No se pudo conectar: ${result.error.replace(/[<>&"]/g, '')}`;
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Roundtable</title></head><body style="font-family:system-ui,sans-serif;padding:24px"><p>${text}</p><p><a href="${back}">Volver a Ajustes</a></p><script>${script}</script></body></html>`;
  return {
    html,
    csp: `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}

export function sendPopup(res: Response, status: number, result: OAuthPopupResult): void {
  const { html, csp } = popupHtml(result);
  res.setHeader('Content-Security-Policy', csp);
  // helmet's COOP `same-origin` would cut the popup off from its opener.
  res.setHeader('Cross-Origin-Opener-Policy', 'unsafe-none');
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).type('html').send(html);
}

export function readCookie(req: Request, name: string): string {
  const header = req.headers.cookie;
  if (!header) return '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return '';
      }
    }
  }
  return '';
}

const ERROR_TEXT: Record<string, string> = {
  access_denied: 'cancelaste el permiso',
  invalid_state: 'la autorización no es válida o ya se usó',
  expired: 'la autorización tardó demasiado',
  missing_code: 'el servicio no devolvió un código',
  exchange_failed: 'el servicio rechazó el intercambio del código',
};

router.get('/oauth/callback', async (req: Request, res: Response) => {
  const q = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string) : '');
  const cookieState = readCookie(req, MCP_OAUTH_COOKIE);
  res.clearCookie(MCP_OAUTH_COOKIE, { path: oauthCookiePath() });
  if (q('error')) {
    // Burn the flow so the state cannot be replayed.
    const state = q('state');
    if (state)
      await completeOAuth({ state, code: '', cookieState }, oauthDeps.store).catch(() => undefined);
    const reason = q('error') === 'access_denied' ? 'access_denied' : 'exchange_failed';
    sendPopup(res, 400, { type: 'mcp-oauth', ok: false, error: ERROR_TEXT[reason]! });
    return;
  }
  let completed;
  try {
    completed = await completeOAuth(
      { state: q('state'), code: q('code'), cookieState },
      oauthDeps.store,
      {
        fetch: oauthDeps.fetch,
      }
    );
  } catch (err) {
    const code = err instanceof McpOAuthError ? err.code : 'exchange_failed';
    if (!(err instanceof McpOAuthError)) req.log?.error?.({ err }, 'mcp: oauth callback failed');
    sendPopup(res, 400, {
      type: 'mcp-oauth',
      ok: false,
      error: ERROR_TEXT[code] ?? 'error inesperado',
    });
    return;
  }
  const { flow, grant } = completed;
  try {
    let server = flow.serverId
      ? await prisma.mcpServer.findFirst({ where: { id: flow.serverId, userId: flow.userId } })
      : null;
    if (!server) {
      const existing = await prisma.mcpServer.findMany({
        where: { userId: flow.userId },
        select: { slug: true },
      });
      const slug = uniqueSlug(slugifyServerName(flow.name), new Set(existing.map((s) => s.slug)));
      server = await prisma.mcpServer.create({
        data: {
          userId: flow.userId,
          name: flow.name,
          slug,
          url: flow.serverUrl,
          transport: 'auto',
          authType: 'oauth',
          catalogId: flow.catalogId,
        },
      });
    } else if (server.authType !== 'oauth') {
      server = await prisma.mcpServer.update({
        where: { id: server.id },
        data: {
          authType: 'oauth',
          authHeaderName: null,
          encryptedSecret: null,
          maskedSecret: null,
        },
      });
    }
    await oauthDeps.store.saveGrant(server.id, grant);
    // List the tools right away so the directory shows how many it exposes.
    const endpoint = await resolveEndpoint(server, {
      store: oauthDeps.store,
      fetch: oauthDeps.fetch,
    });
    const probe = await probeMcpServer(endpoint, getMcpConfig(), { fetch: oauthDeps.fetch });
    await prisma.mcpServer.update({
      where: { id: server.id },
      data: probe.ok
        ? {
            toolsCache: probe.tools as unknown as Prisma.InputJsonValue,
            toolsFetchedAt: new Date(),
            lastError: null,
            enabled: true,
          }
        : { lastError: probe.error },
    });
    sendPopup(res, 200, { type: 'mcp-oauth', ok: true, serverId: server.id, name: server.name });
  } catch (err) {
    req.log?.error?.({ err }, 'mcp: oauth save failed');
    sendPopup(res, 500, { type: 'mcp-oauth', ok: false, error: 'no se pudo guardar la conexión' });
  }
});

export default router;
