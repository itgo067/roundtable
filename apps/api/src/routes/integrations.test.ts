import { createHash } from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
process.env.ENCRYPTION_SECRET = 'test-encryption-secret-at-least-32-chars';
process.env.ENCRYPTION_SALT = 'test-salt-16-chars-min';

const mockPrisma = vi.hoisted(() => ({
  googleConnection: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
  },
  user: { findUnique: vi.fn() },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));

const { default: integrationRoutes } = await import('./integrations');
const { decrypt, encrypt } = await import('@chat/crypto');

const app = express();
app.use(express.json());
app.use('/integrations', integrationRoutes);

const auth = { Authorization: `Bearer ${jwt.sign({ userId: 'user-a' }, process.env.JWT_SECRET!)}` };
const CAL = 'https://www.googleapis.com/auth/calendar.events';
const ENV_KEYS = [
  'GOOGLE_INTEGRATION_ENABLED',
  'GOOGLE_GMAIL_ENABLED',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'WEB_URL',
] as const;
const saved: Record<string, string | undefined> = {};
const ORIGINAL_FETCH = globalThis.fetch;

function enable(gmail = false) {
  process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
  process.env.GOOGLE_CLIENT_ID = 'cid.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'secret';
  if (gmail) process.env.GOOGLE_GMAIL_ENABLED = 'true';
}

/** Starts a flow like the browser does: POST /connect, keep its cookie and state. */
async function startFlow() {
  const res = await request(app).post('/integrations/google/connect').set(auth);
  const url = new URL(res.body.url);
  const state = url.searchParams.get('state')!;
  const setCookie = (res.headers['set-cookie'] as unknown as string[])[0]!;
  return {
    url,
    state,
    setCookie,
    cookie: setCookie.split(';')[0]!,
    callback: (extra = 'code=abc') =>
      request(app).get(`/integrations/google/callback?${extra}&state=${encodeURIComponent(state)}`),
  };
}

describe('integrations routes (Google)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    process.env.WEB_URL = 'https://r8e.test';
  });
  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('requires authentication', async () => {
    expect((await request(app).get('/integrations/google')).status).toBe(401);
    expect((await request(app).post('/integrations/google/connect')).status).toBe(401);
    expect((await request(app).delete('/integrations/google')).status).toBe(401);
  });

  it('reports "not available" when the instance has not enabled it', async () => {
    mockPrisma.googleConnection.findUnique.mockResolvedValue(null);
    const res = await request(app).get('/integrations/google').set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: false, gmailAvailable: false, connected: false });
    expect(mockPrisma.googleConnection.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a' } })
    );
    const connect = await request(app).post('/integrations/google/connect').set(auth);
    expect(connect.status).toBe(503);
  });

  it('reports the connection and asks to reconnect when Gmail was enabled later', async () => {
    enable(true);
    mockPrisma.googleConnection.findUnique.mockResolvedValue({
      googleEmail: 'a@gmail.com',
      scopes: `openid email ${CAL}`,
      connectedAt: new Date('2026-11-08T00:00:00Z'),
    });
    const res = await request(app).get('/integrations/google').set(auth);
    expect(res.body).toEqual({
      available: true,
      gmailAvailable: true,
      connected: true,
      email: 'a@gmail.com',
      connectedAt: '2026-11-08T00:00:00.000Z',
      calendar: true,
      gmail: false,
      needsReconnect: true,
    });
    // Never leaks tokens.
    expect(JSON.stringify(res.body)).not.toContain('Enc');
  });

  it('returns a Google consent URL bound to the user', async () => {
    enable();
    const res = await request(app).post('/integrations/google/connect').set(auth);
    expect(res.status).toBe(200);
    const url = new URL(res.body.url);
    expect(url.hostname).toBe('accounts.google.com');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://r8e.test/api/integrations/google/callback'
    );
    expect(url.searchParams.get('scope')).not.toContain('gmail');
    const state = url.searchParams.get('state')!;
    const payload = JSON.parse(Buffer.from(state.split('.')[0]!, 'base64url').toString());
    expect(payload).toMatchObject({ v: 1, uid: 'user-a' });
  });

  it('binds the flow to the browser: nonce cookie (httpOnly, Lax, scoped) + PKCE S256', async () => {
    enable();
    const flow = await startFlow();
    const nonce = JSON.parse(Buffer.from(flow.state.split('.')[0]!, 'base64url').toString()).n;
    expect(flow.cookie).toBe(`r8e_google_oauth=${nonce}`);
    expect(flow.setCookie).toMatch(/HttpOnly/i);
    expect(flow.setCookie).toMatch(/SameSite=Lax/i);
    expect(flow.setCookie).toContain('Path=/api/integrations/google');
    expect(flow.setCookie).toMatch(/Max-Age=600/);
    expect(flow.url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(flow.url.searchParams.get('code_challenge')).toBeTruthy();
  });

  it('sends the PKCE verifier matching the challenge at the token exchange', async () => {
    enable();
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-a' });
    const bodies: URLSearchParams[] = [];
    globalThis.fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes('/token')) {
        bodies.push(init!.body as URLSearchParams);
        return Response.json({
          access_token: 'a',
          refresh_token: 'r',
          expires_in: 1,
          scope: `openid ${CAL}`,
        });
      }
      return Response.json({ email: 'a@gmail.com' });
    }) as unknown as typeof fetch;
    const flow = await startFlow();
    await flow.callback().set('Cookie', flow.cookie);
    const verifier = bodies[0]!.get('code_verifier')!;
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      flow.url.searchParams.get('code_challenge')
    );
  });

  it('rejects a callback from a browser without the flow cookie (login CSRF)', async () => {
    enable();
    const flow = await startFlow();
    const res = await flow.callback();
    expect(res.headers.location).toContain('reason=invalid_state');
    expect(mockPrisma.googleConnection.upsert).not.toHaveBeenCalled();
    expect(globalThis.fetch).toBe(ORIGINAL_FETCH);
  });

  it('rejects a cookie that belongs to a different flow', async () => {
    enable();
    const mine = await startFlow();
    const attackers = await startFlow();
    const res = await attackers.callback().set('Cookie', mine.cookie);
    expect(res.headers.location).toContain('reason=invalid_state');
    expect(mockPrisma.googleConnection.upsert).not.toHaveBeenCalled();
  });

  it('is single use: a replayed state is refused and the cookie is cleared', async () => {
    enable();
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-a' });
    globalThis.fetch = vi.fn(async (url: string | URL) =>
      String(url).includes('/token')
        ? Response.json({
            access_token: 'a',
            refresh_token: 'r',
            expires_in: 1,
            scope: `openid ${CAL}`,
          })
        : Response.json({ email: 'a@gmail.com' })
    ) as unknown as typeof fetch;
    const flow = await startFlow();
    const first = await flow.callback().set('Cookie', flow.cookie);
    expect(first.headers.location).toContain('google=connected');
    expect(String(first.headers['set-cookie'])).toContain('r8e_google_oauth=;');
    const second = await flow.callback().set('Cookie', flow.cookie);
    expect(second.headers.location).toContain('reason=invalid_state');
    expect(mockPrisma.googleConnection.upsert).toHaveBeenCalledTimes(1);
  });

  it('rejects a forged state without touching the database', async () => {
    enable();
    const res = await request(app).get('/integrations/google/callback?code=c&state=bogus.sig');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(
      'https://r8e.test/settings?tab=connectors&google=error&reason=invalid_state'
    );
    expect(mockPrisma.googleConnection.upsert).not.toHaveBeenCalled();
  });

  it('maps a user cancel to access_denied', async () => {
    enable();
    const flow = await startFlow();
    const res = await flow.callback('error=access_denied').set('Cookie', flow.cookie);
    expect(res.headers.location).toContain('reason=access_denied');
  });

  it('stores encrypted tokens for the user in the state', async () => {
    enable();
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-a' });
    globalThis.fetch = vi.fn(async (url: string | URL) => {
      if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
        return Response.json({
          access_token: 'at-123',
          refresh_token: 'rt-456',
          expires_in: 3600,
          scope: `openid ${CAL} email`,
        });
      }
      return Response.json({ email: 'a@gmail.com' });
    }) as unknown as typeof fetch;

    const flow = await startFlow();
    const res = await flow.callback().set('Cookie', flow.cookie);
    expect(res.headers.location).toBe('https://r8e.test/settings?tab=connectors&google=connected');
    const call = mockPrisma.googleConnection.upsert.mock.calls[0]![0];
    expect(call.where).toEqual({ userId: 'user-a' });
    expect(call.create.userId).toBe('user-a');
    expect(call.create.accessTokenEnc).not.toContain('at-123');
    expect(decrypt(call.create.accessTokenEnc)).toBe('at-123');
    expect(decrypt(call.create.refreshTokenEnc)).toBe('rt-456');
    expect(call.create.googleEmail).toBe('a@gmail.com');
  });

  it('refuses a grant without the Calendar permission', async () => {
    enable();
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-a' });
    globalThis.fetch = vi.fn(async (url: string | URL) =>
      String(url).includes('/token')
        ? Response.json({ access_token: 'a', refresh_token: 'r', expires_in: 1, scope: 'openid' })
        : new Response(null, { status: 200 })
    ) as unknown as typeof fetch;
    const flow = await startFlow();
    const res = await flow.callback().set('Cookie', flow.cookie);
    expect(res.headers.location).toContain('reason=scope_denied');
    expect(mockPrisma.googleConnection.upsert).not.toHaveBeenCalled();
  });

  it('disconnects: revokes at Google and deletes only the user row', async () => {
    mockPrisma.googleConnection.findUnique.mockResolvedValue({ refreshTokenEnc: encrypt('rt-1') });
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const res = await request(app).delete('/integrations/google').set(auth);
    expect(res.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
      .body as URLSearchParams;
    expect(body.get('token')).toBe('rt-1');
    expect(mockPrisma.googleConnection.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-a' },
    });
  });
});
