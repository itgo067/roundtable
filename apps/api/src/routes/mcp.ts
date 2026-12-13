import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { encrypt, maskKey } from '@chat/crypto';
import { checkOutboundUrl } from '@chat/sdk';
import type { McpServer, Prisma } from '@chat/db';
import { prisma } from '../lib/db';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { getMcpConfig } from '../lib/mcp/config';
import { toolStates } from '../lib/mcp/catalog';
import { decideApproval } from '../lib/mcp/approvals';
import { slugifyServerName, uniqueSlug } from '../lib/mcp/names';
import {
  buildAuthHeaders,
  isValidAuthHeaderName,
  probeMcpServer,
  readSecret,
  resolveEndpoint,
} from '../lib/mcp/service';
import { McpOAuthError, revokeGrant } from '../lib/mcp/oauth';
import { oauthDeps } from './mcp-oauth';

/**
 * Settings > Connectors (custom MCP connectors): per-user remote MCP servers. Every query filters by the
 * authenticated userId; secrets are encrypted with @chat/crypto and never
 * returned (only a masked preview). See docs/mcp.md.
 */
const router = Router();

// Connection tests reach out to third-party servers: keep them rate limited.
const probeLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: { error: 'Too many connection tests, slow down' },
});

const TransportSchema = z.enum(['auto', 'streamable-http', 'sse']);
const SecretSchema = z.string().trim().min(1).max(4096);
/** Same scheme + host + port (where a stored secret may be sent). */
export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

const AuthSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }).strict(),
  z.object({ type: z.literal('bearer'), secret: SecretSchema.optional() }).strict(),
  z
    .object({
      type: z.literal('header'),
      headerName: z.string().trim().refine(isValidAuthHeaderName, 'Invalid header name'),
      secret: SecretSchema.optional(),
    })
    .strict(),
]);
type AuthInput = z.infer<typeof AuthSchema>;

const NameSchema = z.string().trim().min(1).max(60);
const UrlSchema = z.string().trim().min(1).max(2048);

const CreateServerSchema = z
  .object({
    name: NameSchema,
    url: UrlSchema,
    transport: TransportSchema.default('auto'),
    auth: AuthSchema.default({ type: 'none' }),
  })
  .strict();

const UpdateServerSchema = z
  .object({
    name: NameSchema.optional(),
    url: UrlSchema.optional(),
    transport: TransportSchema.optional(),
    enabled: z.boolean().optional(),
    auth: AuthSchema.optional(),
  })
  .strict();

const TestSchema = z
  .object({
    url: UrlSchema,
    transport: TransportSchema.default('auto'),
    auth: AuthSchema.default({ type: 'none' }),
    /** When editing: reuse this server's stored secret if `auth.secret` is omitted. */
    serverId: z.string().uuid().optional(),
  })
  .strict();

const ToolToggleSchema = z
  .object({
    name: z.string().min(1).max(128),
    enabled: z.boolean().optional(),
    autoApprove: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.enabled !== undefined || v.autoApprove !== undefined, {
    message: 'Nothing to change',
  });

/** Public (secret-free) view of a server. */
export function serverView(row: McpServer) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    url: row.url,
    transport: row.transport,
    enabled: row.enabled,
    catalogId: row.catalogId ?? null,
    auth: {
      type: row.authType,
      headerName: row.authHeaderName,
      masked: row.maskedSecret,
    },
    toolsFetchedAt: row.toolsFetchedAt,
    lastError: row.lastError,
    tools: toolStates(row).map((t) => ({
      name: t.name,
      title: t.title ?? t.annotations?.title ?? null,
      description: t.description ?? null,
      exposedName: t.exposedName,
      readOnly: t.readOnly,
      destructive: t.destructive,
      enabled: t.enabled,
      autoApproved: t.autoApproved,
      offered: t.offered,
      needsApproval: t.needsApproval,
    })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function urlError(res: Response, url: string): boolean {
  const check = checkOutboundUrl(url, { allowPrivate: getMcpConfig().allowPrivateNetworks });
  if (check.ok) return false;
  res.status(400).json({ error: 'Invalid server URL', reason: check.reason });
  return true;
}

/** Columns derived from an auth input. `secret` absent = keep the stored one. */
function authColumns(auth: AuthInput, requireSecret: boolean) {
  if (auth.type === 'none') {
    return {
      authType: 'none',
      authHeaderName: null,
      encryptedSecret: null,
      maskedSecret: null,
    } as const;
  }
  const secret = auth.secret;
  if (!secret && requireSecret) return null;
  return {
    authType: auth.type,
    authHeaderName: auth.type === 'header' ? auth.headerName : null,
    ...(secret ? { encryptedSecret: encrypt(secret), maskedSecret: maskKey(secret) } : {}),
  };
}

async function findOwned(userId: string, id: string): Promise<McpServer | null> {
  return prisma.mcpServer.findFirst({ where: { id, userId } });
}

router.get('/servers', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await prisma.mcpServer.findMany({
      where: { userId: req.userId! },
      orderBy: { createdAt: 'asc' },
    });
    res.json({
      servers: rows.map(serverView),
      allowPrivateNetworks: getMcpConfig().allowPrivateNetworks,
    });
  } catch (err) {
    req.log.error({ err }, 'mcp: list failed');
    res.status(500).json({ error: 'Failed to list MCP servers' });
  }
});

router.post(
  '/servers',
  authMiddleware,
  validateBody(CreateServerSchema),
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const body = req.body as z.infer<typeof CreateServerSchema>;
    if (urlError(res, body.url)) return;
    const auth = authColumns(body.auth, true);
    if (!auth) {
      res.status(400).json({ error: 'A token or header value is required' });
      return;
    }
    try {
      const existing = await prisma.mcpServer.findMany({
        where: { userId },
        select: { slug: true },
      });
      if (existing.length >= getMcpConfig().maxServersPerUser) {
        res.status(409).json({ error: 'MCP server limit reached' });
        return;
      }
      const slug = uniqueSlug(
        slugifyServerName(body.name),
        new Set(existing.map((s: { slug: string }) => s.slug))
      );
      const created = await prisma.mcpServer.create({
        data: { userId, name: body.name, slug, url: body.url, transport: body.transport, ...auth },
      });
      res.status(201).json(serverView(created));
    } catch (err) {
      req.log.error({ err }, 'mcp: create failed');
      res.status(500).json({ error: 'Failed to save MCP server' });
    }
  }
);

router.patch(
  '/servers/:id',
  authMiddleware,
  validateBody(UpdateServerSchema),
  async (req: AuthenticatedRequest, res) => {
    const body = req.body as z.infer<typeof UpdateServerSchema>;
    try {
      const row = await findOwned(req.userId!, req.params.id!);
      if (!row) {
        res.status(404).json({ error: 'MCP server not found' });
        return;
      }
      if (body.url !== undefined && urlError(res, body.url)) return;
      if (row.authType === 'oauth' && body.url !== undefined && body.url !== row.url) {
        // Tokens are bound to this server (RFC 8707): connect the new URL instead.
        res.status(400).json({ error: 'An OAuth connector cannot change its URL' });
        return;
      }
      // A stored token never follows the connector to another host: it was
      // given for the old one. A new address needs the secret again.
      const keepsStoredSecret =
        !!row.encryptedSecret &&
        (body.auth ? body.auth.type !== 'none' && !body.auth.secret : row.authType !== 'none');
      if (body.url !== undefined && !sameOrigin(body.url, row.url) && keepsStoredSecret) {
        res.status(400).json({ error: 'Enter the token again for the new address' });
        return;
      }
      const data: Prisma.McpServerUpdateInput = {};
      if (body.name !== undefined) data.name = body.name;
      if (body.transport !== undefined) data.transport = body.transport;
      if (body.enabled !== undefined) data.enabled = body.enabled;
      if (body.url !== undefined && body.url !== row.url) {
        // A different endpoint may expose different tools: drop the cache.
        data.url = body.url;
        data.toolsCache = [];
        data.toolsFetchedAt = null;
      }
      if (body.auth) {
        const needsSecret = body.auth.type !== 'none' && !row.encryptedSecret;
        const auth = authColumns(body.auth, needsSecret);
        if (!auth) {
          res.status(400).json({ error: 'A token or header value is required' });
          return;
        }
        Object.assign(data, auth);
      }
      const updated = await prisma.mcpServer.update({ where: { id: row.id }, data });
      res.json(serverView(updated));
    } catch (err) {
      req.log.error({ err }, 'mcp: update failed');
      res.status(500).json({ error: 'Failed to update MCP server' });
    }
  }
);

router.delete('/servers/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const row = await findOwned(req.userId!, req.params.id!);
    if (row?.authType === 'oauth') {
      // Revoke at the provider first (best effort), then forget locally.
      const grant = await oauthDeps.store.getGrant(row.id);
      if (grant) await revokeGrant(grant, oauthDeps.store, { fetch: oauthDeps.fetch });
    }
    const result = await prisma.mcpServer.deleteMany({
      where: { id: req.params.id!, userId: req.userId! },
    });
    if (result.count === 0) {
      res.status(404).json({ error: 'MCP server not found' });
      return;
    }
    res.status(204).end();
  } catch (err) {
    req.log.error({ err }, 'mcp: delete failed');
    res.status(500).json({ error: 'Failed to delete MCP server' });
  }
});

/** Test the stored connection and refresh the cached tool list. */
router.post(
  '/servers/:id/refresh',
  authMiddleware,
  probeLimiter,
  async (req: AuthenticatedRequest, res) => {
    try {
      const row = await findOwned(req.userId!, req.params.id!);
      if (!row) {
        res.status(404).json({ error: 'MCP server not found' });
        return;
      }
      let endpoint;
      try {
        endpoint = await resolveEndpoint(row, { store: oauthDeps.store, fetch: oauthDeps.fetch });
      } catch (err) {
        if (!(err instanceof McpOAuthError)) throw err;
        const updated = await prisma.mcpServer.update({
          where: { id: row.id },
          data: { lastError: err.message },
        });
        res.json({ ok: false, error: err.message, reconnect: true, server: serverView(updated) });
        return;
      }
      const result = await probeMcpServer(endpoint, getMcpConfig(), { fetch: oauthDeps.fetch });
      const updated = await prisma.mcpServer.update({
        where: { id: row.id },
        data: result.ok
          ? {
              toolsCache: result.tools as unknown as Prisma.InputJsonValue,
              toolsFetchedAt: new Date(),
              lastError: null,
            }
          : { lastError: result.error },
      });
      res.json({
        ok: result.ok,
        ...(result.ok ? { transport: result.transport } : { error: result.error }),
        server: serverView(updated),
      });
    } catch (err) {
      req.log.error({ err }, 'mcp: refresh failed');
      res.status(500).json({ error: 'Failed to test MCP server' });
    }
  }
);

/** Test an unsaved configuration (add/edit form). Nothing is stored. */
router.post(
  '/test',
  authMiddleware,
  probeLimiter,
  validateBody(TestSchema),
  async (req: AuthenticatedRequest, res) => {
    const body = req.body as z.infer<typeof TestSchema>;
    if (urlError(res, body.url)) return;
    try {
      let headers: Record<string, string> = {};
      if (body.auth.type !== 'none') {
        let secret = body.auth.secret ?? null;
        if (!secret && body.serverId) {
          const row = await findOwned(req.userId!, body.serverId);
          // Only to the host it was given for (never to an address typed in the form).
          if (row && sameOrigin(body.url, row.url)) secret = readSecret(row);
        }
        headers = buildAuthHeaders(
          body.auth.type,
          body.auth.type === 'header' ? body.auth.headerName : null,
          secret
        );
      }
      const result = await probeMcpServer(
        { url: body.url, transport: body.transport, headers },
        getMcpConfig()
      );
      res.json(
        result.ok
          ? {
              ok: true,
              transport: result.transport,
              tools: result.tools.map((t) => ({
                name: t.name,
                description: t.description ?? null,
                readOnly: t.annotations?.readOnlyHint === true,
              })),
            }
          : { ok: false, error: result.error }
      );
    } catch (err) {
      req.log.error({ err }, 'mcp: test failed');
      res.status(500).json({ error: 'Failed to test MCP server' });
    }
  }
);

/** Enable/disable one tool, or toggle its auto-approval. */
router.patch(
  '/servers/:id/tools',
  authMiddleware,
  validateBody(ToolToggleSchema),
  async (req: AuthenticatedRequest, res) => {
    const body = req.body as z.infer<typeof ToolToggleSchema>;
    try {
      const row = await findOwned(req.userId!, req.params.id!);
      if (!row) {
        res.status(404).json({ error: 'MCP server not found' });
        return;
      }
      const toggle = (list: string[], add: boolean) =>
        add ? [...new Set([...list, body.name])] : list.filter((n) => n !== body.name);
      const data: Prisma.McpServerUpdateInput = {};
      if (body.enabled !== undefined) data.disabledTools = toggle(row.disabledTools, !body.enabled);
      if (body.autoApprove !== undefined) {
        data.autoApprovedTools = toggle(row.autoApprovedTools, body.autoApprove);
      }
      const updated = await prisma.mcpServer.update({ where: { id: row.id }, data });
      res.json(serverView(updated));
    } catch (err) {
      req.log.error({ err }, 'mcp: tool toggle failed');
      res.status(500).json({ error: 'Failed to update tool' });
    }
  }
);

const ApprovalDecisionSchema = z
  .object({
    approved: z.boolean(),
    /** Conversation of the turn; omitted for incognito turns. */
    conversationId: z.string().uuid().nullish(),
  })
  .strict();

/**
 * User's Allow / Deny for a pending MCP call (see lib/mcp/approvals.ts).
 * Scoped by authenticated user + conversation + call id; single use. Anything
 * unknown, expired, already decided, or owned by someone else answers 404.
 */
router.post(
  '/approvals/:callId',
  authMiddleware,
  validateBody(ApprovalDecisionSchema),
  (req: AuthenticatedRequest, res) => {
    const body = req.body as z.infer<typeof ApprovalDecisionSchema>;
    const ok = decideApproval({
      userId: req.userId!,
      conversationId: body.conversationId ?? null,
      callId: req.params.callId!,
      approved: body.approved,
    });
    if (!ok) {
      res.status(404).json({ error: 'Approval request not found or expired' });
      return;
    }
    res.json({ ok: true });
  }
);

export default router;
