/**
 * Test fixture (imported only by *.test.ts): a mock OAuth 2.1 authorization
 * server AND a protected MCP server on one 127.0.0.1 port.
 *
 *   /.well-known/oauth-protected-resource[/mcp]   RFC 9728
 *   /.well-known/oauth-authorization-server       RFC 8414
 *   POST /register                                RFC 7591 (when `dcr`)
 *   GET  /authorize                               `approve(url)` simulates the user
 *   POST /token                                   code (+PKCE, +resource) and refresh grants
 *   POST /revoke                                  RFC 7009
 *   POST /mcp                                     MCP (Streamable HTTP), Bearer required
 */
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcp, readBody } from './mcp-server';

export interface OAuthFixture {
  base: string;
  mcpUrl: string;
  /** Simulates the user approving the consent screen: returns the code. */
  approve(authorizationUrl: string): string;
  registrations: Array<Record<string, unknown>>;
  revoked: string[];
  tokenRequests: Array<Record<string, string>>;
  /** Invalidate every issued token (the next MCP call answers 401). */
  expireAll(): void;
  /** Refuse refresh grants from now on. */
  refuseRefresh(): void;
  close(): Promise<void>;
}

async function readForm(req: IncomingMessage): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

export async function startOAuthFixture(opts: { dcr?: boolean } = {}): Promise<OAuthFixture> {
  const dcr = opts.dcr !== false;
  const codes = new Map<
    string,
    { challenge: string; clientId: string; redirectUri: string; resource: string | null }
  >();
  const access = new Set<string>();
  const refresh = new Set<string>();
  const registrations: Array<Record<string, unknown>> = [];
  const revoked: string[] = [];
  const tokenRequests: Array<Record<string, string>> = [];
  let refusing = false;
  let base = '';

  const issue = () => {
    const at = `at_${randomBytes(6).toString('hex')}`;
    const rt = `rt_${randomBytes(6).toString('hex')}`;
    access.add(at);
    refresh.add(rt);
    return { access_token: at, refresh_token: rt, token_type: 'Bearer', expires_in: 3600 };
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', base);
    const path = url.pathname;
    if (path.startsWith('/.well-known/oauth-protected-resource')) {
      return json(res, 200, {
        resource: `${base}/mcp`,
        authorization_servers: [base],
        scopes_supported: ['read', 'write'],
      });
    }
    if (path === '/.well-known/oauth-authorization-server') {
      return json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        revocation_endpoint: `${base}/revoke`,
        ...(dcr ? { registration_endpoint: `${base}/register` } : {}),
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (path === '/register' && req.method === 'POST' && dcr) {
      const body = (await readBody(req)) as Record<string, unknown>;
      registrations.push(body);
      return json(res, 201, { ...body, client_id: `client_${registrations.length}` });
    }
    if (path === '/token' && req.method === 'POST') {
      const form = await readForm(req);
      tokenRequests.push(form);
      if (form.grant_type === 'authorization_code') {
        const entry = codes.get(form.code ?? '');
        codes.delete(form.code ?? '');
        const challenge = createHash('sha256')
          .update(form.code_verifier ?? '')
          .digest('base64url');
        if (
          !entry ||
          entry.challenge !== challenge ||
          entry.clientId !== form.client_id ||
          entry.redirectUri !== form.redirect_uri ||
          (entry.resource ?? '') !== (form.resource ?? '')
        ) {
          return json(res, 400, { error: 'invalid_grant' });
        }
        return json(res, 200, issue());
      }
      if (form.grant_type === 'refresh_token') {
        if (refusing || !refresh.has(form.refresh_token ?? '')) {
          return json(res, 400, { error: 'invalid_grant' });
        }
        refresh.delete(form.refresh_token!);
        return json(res, 200, issue());
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    if (path === '/revoke' && req.method === 'POST') {
      const form = await readForm(req);
      revoked.push(form.token ?? '');
      access.delete(form.token ?? '');
      refresh.delete(form.token ?? '');
      return json(res, 200, {});
    }
    if (path === '/mcp') {
      const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (!access.has(token)) {
        res
          .writeHead(401, {
            'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
          })
          .end();
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      const body = await readBody(req);
      const server = buildMcp();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }
    res.writeHead(404).end();
  };

  const httpServer = http.createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  return {
    base,
    mcpUrl: `${base}/mcp`,
    approve(authorizationUrl) {
      const u = new URL(authorizationUrl);
      const code = `code_${randomBytes(6).toString('hex')}`;
      codes.set(code, {
        challenge: u.searchParams.get('code_challenge') ?? '',
        clientId: u.searchParams.get('client_id') ?? '',
        redirectUri: u.searchParams.get('redirect_uri') ?? '',
        resource: u.searchParams.get('resource'),
      });
      return code;
    },
    registrations,
    revoked,
    tokenRequests,
    expireAll: () => access.clear(),
    refuseRefresh: () => {
      refusing = true;
    },
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.closeAllConnections();
        httpServer.close(() => resolve());
      }),
  };
}

/** In-memory `McpOAuthStore` for tests. */
export function memoryOAuthStore() {
  let n = 0;
  const clients = new Map<string, import('../oauth').OAuthClientRow>();
  const flows = new Map<string, import('../oauth').OAuthFlowRow>();
  const grants = new Map<string, import('../oauth').OAuthGrantRow>();
  const store: import('../oauth').McpOAuthStore = {
    findClient: async (a, r) =>
      [...clients.values()].find((c) => c.authServerUrl === a && c.redirectUri === r) ?? null,
    getClient: async (id) => clients.get(id) ?? null,
    saveClient: async (row) => {
      const saved = { id: `cl${++n}`, ...row };
      clients.set(saved.id, saved);
      return saved;
    },
    deleteClient: async (id) => {
      clients.delete(id);
    },
    createFlow: async (row) => {
      flows.set(row.stateHash, { id: `fl${++n}`, ...row });
    },
    takeFlow: async (hash) => {
      const f = flows.get(hash) ?? null;
      flows.delete(hash);
      return f;
    },
    getGrant: async (serverId) => grants.get(serverId) ?? null,
    saveGrant: async (serverId, data) => {
      grants.set(serverId, { id: grants.get(serverId)?.id ?? `gr${++n}`, serverId, ...data });
    },
  };
  return { store, clients, flows, grants };
}
