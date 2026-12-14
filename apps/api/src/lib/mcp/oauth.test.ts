import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decrypt, encrypt } from '@chat/crypto';
import {
  startOAuthFixture,
  memoryOAuthStore,
  type OAuthFixture,
} from './__fixtures__/oauth-server';
import {
  completeOAuth,
  hashState,
  McpOAuthError,
  oauthHeaders,
  resourceMatchesServer,
  revokeGrant,
  startOAuth,
} from './oauth';
import { createGuardedFetch } from './guarded-fetch';
import { probeMcpServer, resolveEndpoint } from './service';
import { getMcpConfig } from './config';
import { CONNECTOR_DIRECTORY } from './directory';

process.env.ENCRYPTION_SECRET = 'test-encryption-secret-at-least-32-chars';
process.env.ENCRYPTION_SALT = 'test-salt-16-chars-min';

const REDIRECT = 'http://localhost:3000/api/mcp/oauth/callback';
const fetchFn = createGuardedFetch({ allowPrivate: true });

let fx: OAuthFixture;
let mem: ReturnType<typeof memoryOAuthStore>;

async function connect() {
  const started = await startOAuth(
    { userId: 'u1', name: 'Fixture', serverUrl: fx.mcpUrl },
    mem.store,
    { fetch: fetchFn, redirectUri: REDIRECT }
  );
  const state = new URL(started.authorizationUrl).searchParams.get('state')!;
  const code = fx.approve(started.authorizationUrl);
  const done = await completeOAuth({ state, code, cookieState: started.state }, mem.store, {
    fetch: fetchFn,
  });
  await mem.store.saveGrant('srv1', done.grant);
  return { started, done };
}

describe('MCP OAuth (authorization spec)', () => {
  beforeEach(async () => {
    fx = await startOAuthFixture();
    mem = memoryOAuthStore();
  });
  afterEach(async () => {
    await fx.close();
  });

  it('discovers, registers a client once and builds a PKCE authorization URL', async () => {
    const started = await startOAuth(
      { userId: 'u1', name: 'Fixture', serverUrl: fx.mcpUrl },
      mem.store,
      { fetch: fetchFn, redirectUri: REDIRECT }
    );
    const u = new URL(started.authorizationUrl);
    expect(u.origin + u.pathname).toBe(`${fx.base}/authorize`);
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(u.searchParams.get('resource')).toBe(fx.mcpUrl);
    expect(u.searchParams.get('scope')).toBe('read write');
    expect(u.searchParams.get('state')).toBe(started.state);
    expect(fx.registrations).toHaveLength(1);
    expect(fx.registrations[0]).toMatchObject({
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
    });
    // Only the hash of the state is stored; the verifier is encrypted.
    const flow = [...mem.flows.values()][0]!;
    expect(flow.stateHash).toBe(hashState(started.state));
    expect(flow.stateHash).not.toContain(started.state);
    expect(decrypt(flow.codeVerifierEnc)).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);

    await startOAuth({ userId: 'u2', name: 'F', serverUrl: fx.mcpUrl }, mem.store, {
      fetch: fetchFn,
      redirectUri: REDIRECT,
    });
    expect(fx.registrations).toHaveLength(1); // the client is reused
  });

  it('exchanges the code with the verifier and stores tokens encrypted', async () => {
    const { done } = await connect();
    expect(done.flow.userId).toBe('u1');
    expect(done.grant.accessTokenEnc).not.toMatch(/^at_/);
    expect(decrypt(done.grant.accessTokenEnc)).toMatch(/^at_/);
    expect(decrypt(done.grant.refreshTokenEnc!)).toMatch(/^rt_/);
    expect(done.grant.expiresAt!.getTime()).toBeGreaterThan(Date.now());
    const exchange = fx.tokenRequests.find((r) => r.grant_type === 'authorization_code')!;
    expect(exchange.resource).toBe(fx.mcpUrl);
  });

  it('refuses another browser, a replayed state and an expired flow', async () => {
    const started = await startOAuth({ userId: 'u1', name: 'F', serverUrl: fx.mcpUrl }, mem.store, {
      fetch: fetchFn,
      redirectUri: REDIRECT,
    });
    const code = fx.approve(started.authorizationUrl);
    await expect(
      completeOAuth({ state: started.state, code, cookieState: 'other' }, mem.store, {
        fetch: fetchFn,
      })
    ).rejects.toMatchObject({ code: 'invalid_state' });
    await completeOAuth({ state: started.state, code, cookieState: started.state }, mem.store, {
      fetch: fetchFn,
    });
    await expect(
      completeOAuth({ state: started.state, code, cookieState: started.state }, mem.store, {
        fetch: fetchFn,
      })
    ).rejects.toMatchObject({ code: 'invalid_state' });

    const late = await startOAuth({ userId: 'u1', name: 'F', serverUrl: fx.mcpUrl }, mem.store, {
      fetch: fetchFn,
      redirectUri: REDIRECT,
    });
    await expect(
      completeOAuth(
        { state: late.state, code: fx.approve(late.authorizationUrl), cookieState: late.state },
        mem.store,
        { fetch: fetchFn, now: Date.now() + 11 * 60_000 }
      )
    ).rejects.toMatchObject({ code: 'expired' });
  });

  it('lists tools on the protected MCP server with the access token', async () => {
    await connect();
    const row = {
      id: 'srv1',
      url: fx.mcpUrl,
      transport: 'auto',
      authType: 'oauth',
      authHeaderName: null,
      encryptedSecret: null,
    };
    const endpoint = await resolveEndpoint(row, { store: mem.store, fetch: fetchFn });
    expect(endpoint.headers.Authorization).toMatch(/^Bearer at_/);
    const probe = await probeMcpServer(endpoint, { ...getMcpConfig(), allowPrivateNetworks: true });
    expect(probe.ok && probe.tools.map((t) => t.name)).toContain('echo');
  });

  it('refreshes an expiring token (rotation) and asks to reconnect when refused', async () => {
    await connect();
    const before = mem.grants.get('srv1')!;
    mem.grants.set('srv1', { ...before, expiresAt: new Date(Date.now() + 10_000) });
    const headers = await oauthHeaders('srv1', mem.store, { fetch: fetchFn });
    const after = mem.grants.get('srv1')!;
    expect(headers.Authorization).toBe(`Bearer ${decrypt(after.accessTokenEnc)}`);
    expect(decrypt(after.refreshTokenEnc!)).not.toBe(decrypt(before.refreshTokenEnc!));
    expect(fx.tokenRequests.some((r) => r.grant_type === 'refresh_token')).toBe(true);

    fx.refuseRefresh();
    await expect(oauthHeaders('srv1', mem.store, { fetch: fetchFn, force: true })).rejects.toThrow(
      McpOAuthError
    );
    await expect(oauthHeaders('missing', mem.store)).rejects.toMatchObject({ code: 'reconnect' });
  });

  it('revokes both tokens on disconnect', async () => {
    await connect();
    const grant = mem.grants.get('srv1')!;
    expect(await revokeGrant(grant, mem.store, { fetch: fetchFn })).toBe(true);
    expect(fx.revoked).toEqual([decrypt(grant.refreshTokenEnc!), decrypt(grant.accessTokenEnc)]);
  });

  it('fails clearly without dynamic client registration or OAuth metadata', async () => {
    const noDcr = await startOAuthFixture({ dcr: false });
    try {
      await expect(
        startOAuth({ userId: 'u1', name: 'F', serverUrl: noDcr.mcpUrl }, mem.store, {
          fetch: fetchFn,
          redirectUri: REDIRECT,
        })
      ).rejects.toMatchObject({ code: 'no_registration' });
    } finally {
      await noDcr.close();
    }
  });

  it('signs in with our own app when the server has no dynamic registration (GitHub)', async () => {
    const noDcr = await startOAuthFixture({ dcr: false });
    try {
      const fixed = {
        clientId: 'Iv23-own-app',
        clientSecret: 'own-secret',
        tokenEndpointAuthMethod: 'client_secret_post' as const,
      };
      const first = await startOAuth(
        { userId: 'u1', name: 'GitHub', serverUrl: noDcr.mcpUrl },
        mem.store,
        { fetch: fetchFn, redirectUri: REDIRECT, staticClient: fixed }
      );
      expect(new URL(first.authorizationUrl).searchParams.get('client_id')).toBe('Iv23-own-app');
      const [row] = [...mem.clients.values()];
      expect(row).toMatchObject({
        clientId: 'Iv23-own-app',
        tokenEndpointAuthMethod: 'client_secret_post',
      });
      expect(decrypt(row!.clientSecretEnc!)).toBe('own-secret');

      // A rotated secret in the environment replaces the stored client.
      await startOAuth({ userId: 'u1', name: 'GitHub', serverUrl: noDcr.mcpUrl }, mem.store, {
        fetch: fetchFn,
        redirectUri: REDIRECT,
        staticClient: { ...fixed, clientSecret: 'rotated' },
      });
      expect(mem.clients.size).toBe(1);
      expect(decrypt([...mem.clients.values()][0]!.clientSecretEnc!)).toBe('rotated');
    } finally {
      await noDcr.close();
    }
  });

  it('keeps the SSRF guard: a private server is refused on a shared instance', async () => {
    await expect(
      startOAuth({ userId: 'u1', name: 'F', serverUrl: fx.mcpUrl }, mem.store, {
        fetch: createGuardedFetch({ allowPrivate: false }),
        redirectUri: REDIRECT,
      })
    ).rejects.toMatchObject({ code: expect.stringMatching(/discovery_failed|no_oauth/) });
    expect(fx.registrations).toHaveLength(0);
  });

  it('the directory lists only https endpoints with unique ids and a doc source', () => {
    const ids = new Set<string>();
    for (const e of CONNECTOR_DIRECTORY) {
      expect(e.url.startsWith('https://')).toBe(true);
      expect(e.docs.startsWith('https://')).toBe(true);
      expect(ids.has(e.id)).toBe(false);
      ids.add(e.id);
      expect(e.mark.length).toBeLessThanOrEqual(2);
    }
    // encrypt is wired (sanity for the env above)
    expect(decrypt(encrypt('x'))).toBe('x');
  });
});

describe('MCP OAuth resource binding (RFC 9728)', () => {
  it('accepts metadata for the same server (or a parent path)', () => {
    expect(
      resourceMatchesServer('https://mcp.example.com/mcp', 'https://mcp.example.com/mcp')
    ).toBe(true);
    expect(resourceMatchesServer('https://mcp.example.com/mcp', 'https://mcp.example.com/')).toBe(
      true
    );
  });
  it('refuses metadata that claims another service (token theft)', () => {
    expect(resourceMatchesServer('https://evil.example/mcp', 'https://mcp.notion.com/mcp')).toBe(
      false
    );
    expect(resourceMatchesServer('https://mcp.example.com/a', 'https://mcp.example.com/b')).toBe(
      false
    );
    expect(resourceMatchesServer('https://mcp.example.com/mcp', 'not a url')).toBe(false);
  });
});
