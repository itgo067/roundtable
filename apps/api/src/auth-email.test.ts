import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

// Email verification, password reset and linking OAuth from Settings
// (docs/email.md). The email provider is a mock: no real mail is ever sent.

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
process.env.WEB_URL = 'https://cloud.example.test';
// The edition this file assumes (the developer's .env may say cloud).
process.env.EDITION = 'self_host';
const TOKEN = jwt.sign({ userId: 'u1' }, process.env.JWT_SECRET);

const mockPrisma = {
  user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  emailToken: {
    findMany: vi.fn(),
    create: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  refreshToken: {
    create: vi.fn(),
    updateMany: vi.fn(() => Promise.resolve({ count: 2 })),
  },
  $transaction: vi.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  $queryRaw: vi.fn(),
};

vi.mock('@chat/db', () => ({ PrismaClient: vi.fn(() => mockPrisma) }));

const { gm } = vi.hoisted(() => ({ gm: { verifyIdToken: vi.fn() } }));
vi.mock('google-auth-library', () => ({
  OAuth2Client: vi.fn(() => ({ verifyIdToken: gm.verifyIdToken })),
}));
vi.mock('bcrypt', () => ({
  default: {
    hash: vi.fn(() => Promise.resolve('new-hash')),
    compare: vi.fn(() => Promise.resolve(true)),
  },
}));

const { app } = await import('./index');
const { setEmailProviderForTests, disabledEmailProvider } = await import('./lib/email');
const { hashEmailToken } = await import('./lib/email-tokens');
const { requestPasswordReset } = await import('./routes/auth-email');
const { mayLinkByEmail } = await import('./routes/auth');
const { accountEmailVerified, requiresEmailVerification } =
  await import('./lib/email-verification');

const sent: Array<{ to: string; subject: string; html: string; text: string }> = [];
const mockProvider = {
  name: 'resend' as const,
  enabled: true,
  send: vi.fn(async (m: { to: string; subject: string; html: string; text: string }) => {
    sent.push(m);
  }),
};

function linkToken(text: string): string {
  const m = /#token=([A-Za-z0-9_-]{43})/.exec(text);
  if (!m) throw new Error('no link in mail');
  return m[1]!;
}

const baseUser = {
  id: 'u1',
  email: 'ana@example.com',
  passwordHash: 'old-hash',
  googleId: null,
  githubId: null,
  emailVerifiedAt: null,
  name: null,
  language: 'es',
};

beforeEach(() => {
  vi.clearAllMocks();
  sent.length = 0;
  setEmailProviderForTests(mockProvider);
  mockPrisma.emailToken.findMany.mockResolvedValue([]);
  mockPrisma.emailToken.create.mockImplementation(async ({ data }) => ({ id: 't1', ...data }));
  mockPrisma.emailToken.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.refreshToken.create.mockResolvedValue({ id: 'rt' });
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve({ ok: false, status: 404 } as Response))
  );
});

afterEach(() => {
  setEmailProviderForTests(null);
});

describe('registration sends a verification link', () => {
  it('mails a 24 h link with the token in the URL fragment, stores only its hash', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue({ ...baseUser, language: null });
    const res = await request(app)
      .post('/auth/register')
      .send({ email: baseUser.email, password: 'password123', locale: 'es' });
    expect(res.status).toBe(201);
    await vi.waitFor(() => expect(mockProvider.send).toHaveBeenCalledTimes(1));
    const mail = sent[0]!;
    expect(mail.to).toBe(baseUser.email);
    expect(mail.subject).toBe('Confirma tu correo en Roundtable');
    expect(mail.text).toContain('https://cloud.example.test/verify-email#token=');
    const raw = linkToken(mail.text);
    const stored = mockPrisma.emailToken.create.mock.calls[0]![0].data;
    expect(stored.tokenHash).toBe(hashEmailToken(raw));
    expect(stored.purpose).toBe('verify');
    expect(JSON.stringify(stored)).not.toContain(raw);
  });

  it('with email disabled, sign-up works and nothing is sent', async () => {
    setEmailProviderForTests(disabledEmailProvider);
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue(baseUser);
    const res = await request(app)
      .post('/auth/register')
      .send({ email: baseUser.email, password: 'password123' });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(mockPrisma.emailToken.create).not.toHaveBeenCalled();
  });

  it('a failing provider never fails the sign-up', async () => {
    mockProvider.send.mockRejectedValueOnce(new Error('Resend responded 500'));
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue(baseUser);
    const res = await request(app)
      .post('/auth/register')
      .send({ email: baseUser.email, password: 'password123' });
    expect(res.status).toBe(201);
  });
});

describe('GET /auth/features', () => {
  it('reports whether email is available', async () => {
    expect((await request(app).get('/auth/features')).body).toEqual({ email: true });
    setEmailProviderForTests(disabledEmailProvider);
    expect((await request(app).get('/auth/features')).body).toEqual({ email: false });
  });
});

describe('POST /auth/verify-email', () => {
  const raw = 'a'.repeat(43);
  const row = (over: Record<string, unknown> = {}) => ({
    id: 't1',
    userId: 'u1',
    purpose: 'verify',
    tokenHash: hashEmailToken(raw),
    email: baseUser.email,
    expiresAt: new Date(Date.now() + 60_000),
    usedAt: null,
    ...over,
  });

  it('confirms the address once', async () => {
    mockPrisma.emailToken.findUnique.mockResolvedValue(row());
    mockPrisma.user.findUnique.mockResolvedValue(baseUser);
    mockPrisma.user.update.mockResolvedValue({ ...baseUser, emailVerifiedAt: new Date() });
    const res = await request(app).post('/auth/verify-email').send({ token: raw });
    expect(res.status).toBe(200);
    expect(res.body.verified).toBe(true);
    expect(mockPrisma.emailToken.findUnique).toHaveBeenCalledWith({
      where: { tokenHash: hashEmailToken(raw) },
    });
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { emailVerifiedAt: expect.any(Date) },
    });
  });

  it('expired → 400 expired; used → 400 used', async () => {
    mockPrisma.emailToken.findUnique.mockResolvedValue(
      row({ expiresAt: new Date(Date.now() - 1) })
    );
    let res = await request(app).post('/auth/verify-email').send({ token: raw });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('expired');
    mockPrisma.emailToken.findUnique.mockResolvedValue(row({ usedAt: new Date() }));
    res = await request(app).post('/auth/verify-email').send({ token: raw });
    expect(res.body.code).toBe('used');
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('a link for another address does not verify the current one', async () => {
    mockPrisma.emailToken.findUnique.mockResolvedValue(row({ email: 'old@example.com' }));
    mockPrisma.user.findUnique.mockResolvedValue(baseUser);
    const res = await request(app).post('/auth/verify-email').send({ token: raw });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid');
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
});

describe('POST /auth/verify-email/resend', () => {
  it('needs a session', async () => {
    expect((await request(app).post('/auth/verify-email/resend').send({})).status).toBe(401);
  });

  it('sends a new link', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(baseUser);
    const res = await request(app)
      .post('/auth/verify-email/resend')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({ locale: 'en' });
    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(true);
    expect(sent[0]!.subject).toBe('Confirm your email for Roundtable');
  });

  it('per-account throttle: 429 with Retry-After within 60 s of the last mail', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(baseUser);
    mockPrisma.emailToken.findMany.mockResolvedValue([
      { createdAt: new Date(Date.now() - 10_000) },
    ]);
    const res = await request(app)
      .post('/auth/verify-email/resend')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({});
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('throttled');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(mockProvider.send).not.toHaveBeenCalled();
  });

  it('already verified (also legacy OAuth-linked accounts) sends nothing', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...baseUser, googleId: 'g-1' });
    const res = await request(app)
      .post('/auth/verify-email/resend')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({});
    expect(res.body.alreadyVerified).toBe(true);
    expect(mockProvider.send).not.toHaveBeenCalled();
  });

  it('email disabled → 503 email_disabled', async () => {
    setEmailProviderForTests(disabledEmailProvider);
    mockPrisma.user.findUnique.mockResolvedValue(baseUser);
    const res = await request(app)
      .post('/auth/verify-email/resend')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({});
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('email_disabled');
  });
});

describe('password reset', () => {
  it('no enumeration: same status and body whether the email exists or not', async () => {
    mockPrisma.user.findUnique.mockResolvedValueOnce(baseUser);
    const known = await request(app).post('/auth/password/forgot').send({ email: baseUser.email });
    await vi.waitFor(() => expect(mockProvider.send).toHaveBeenCalledTimes(1));
    mockPrisma.user.findUnique.mockResolvedValueOnce(null);
    const unknown = await request(app)
      .post('/auth/password/forgot')
      .send({ email: 'nobody@example.com' });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual(known.body);
    expect(unknown.headers['content-length']).toBe(known.headers['content-length']);
    expect(unknown.headers['set-cookie']).toBeUndefined();
    expect(known.headers['set-cookie']).toBeUndefined();
    // Only the real account got a mail, with a 1 h reset link.
    expect(mockProvider.send).toHaveBeenCalledTimes(1);
    expect(sent[0]!.text).toContain('/reset-password#token=');
    expect(mockPrisma.emailToken.create.mock.calls[0]![0].data.purpose).toBe('reset');
  });

  it('background outcomes: unknown, throttled, disabled', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    expect(await requestPasswordReset('x@example.com', 'es')).toBe('unknown');
    mockPrisma.user.findUnique.mockResolvedValue(baseUser);
    mockPrisma.emailToken.findMany.mockResolvedValue([{ createdAt: new Date() }]);
    expect(await requestPasswordReset(baseUser.email, 'es')).toBe('throttled');
    setEmailProviderForTests(disabledEmailProvider);
    expect(await requestPasswordReset(baseUser.email, 'es')).toBe('disabled');
    expect(mockProvider.send).not.toHaveBeenCalled();
  });

  const raw = 'b'.repeat(43);
  const resetRow = (over: Record<string, unknown> = {}) => ({
    id: 't9',
    userId: 'u1',
    purpose: 'reset',
    tokenHash: hashEmailToken(raw),
    email: baseUser.email,
    expiresAt: new Date(Date.now() + 60_000),
    usedAt: null,
    ...over,
  });

  it('sets the new password, proves the email and revokes every session', async () => {
    mockPrisma.emailToken.findUnique.mockResolvedValue(resetRow());
    mockPrisma.user.findUnique.mockResolvedValue(baseUser);
    mockPrisma.user.update.mockResolvedValue(baseUser);
    const res = await request(app)
      .post('/auth/password/reset')
      .send({ token: raw, password: 'brand-new-pass' });
    expect(res.status).toBe(200);
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { passwordHash: 'new-hash', emailVerifiedAt: expect.any(Date) },
    });
    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    // The token is claimed (single use) and other open reset links are retired.
    expect(mockPrisma.emailToken.updateMany).toHaveBeenCalledWith({
      where: { id: 't9', usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
    expect(mockPrisma.emailToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', purpose: 'reset', usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
  });

  it('expired or verify-purpose tokens do not reset', async () => {
    mockPrisma.emailToken.findUnique.mockResolvedValue(resetRow({ expiresAt: new Date(0) }));
    let res = await request(app)
      .post('/auth/password/reset')
      .send({ token: raw, password: 'brand-new-pass' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('expired');
    mockPrisma.emailToken.findUnique.mockResolvedValue(resetRow({ purpose: 'verify' }));
    res = await request(app)
      .post('/auth/password/reset')
      .send({ token: raw, password: 'brand-new-pass' });
    expect(res.body.code).toBe('invalid');
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a short password before touching the token', async () => {
    const res = await request(app)
      .post('/auth/password/reset')
      .send({ token: raw, password: 'short' });
    expect(res.status).toBe(400);
    expect(mockPrisma.emailToken.findUnique).not.toHaveBeenCalled();
  });
});

describe('profile reports verification and sign-in methods', () => {
  it('legacy password-only accounts are unverified; no gate by default', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(baseUser);
    const res = await request(app).get('/auth/profile').set('Authorization', `Bearer ${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      email: baseUser.email,
      emailVerified: false,
      hasPassword: true,
      googleLinked: false,
      githubLinked: false,
      emailEnabled: true,
      verificationRequired: false,
    });
    expect(res.body.passwordHash).toBeUndefined();
  });

  it('REQUIRE_EMAIL_VERIFICATION=true reports the gate', async () => {
    const saved = process.env.REQUIRE_EMAIL_VERIFICATION;
    process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
    try {
      mockPrisma.user.findUnique.mockResolvedValue(baseUser);
      const res = await request(app).get('/auth/profile').set('Authorization', `Bearer ${TOKEN}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ emailVerified: false, verificationRequired: true });
    } finally {
      if (saved === undefined) delete process.env.REQUIRE_EMAIL_VERIFICATION;
      else process.env.REQUIRE_EMAIL_VERIFICATION = saved;
    }
  });
});

describe('verification gate', () => {
  const realEdition = process.env.EDITION;
  const realRequire = process.env.REQUIRE_EMAIL_VERIFICATION;
  afterEach(() => {
    if (realEdition === undefined) delete process.env.EDITION;
    else process.env.EDITION = realEdition;
    if (realRequire === undefined) delete process.env.REQUIRE_EMAIL_VERIFICATION;
    else process.env.REQUIRE_EMAIL_VERIFICATION = realRequire;
  });

  it('accountEmailVerified: emailVerifiedAt, or a Google/GitHub link (legacy rows)', () => {
    expect(accountEmailVerified({})).toBe(false);
    expect(accountEmailVerified({ emailVerifiedAt: new Date() })).toBe(true);
    expect(accountEmailVerified({ googleId: 'g' })).toBe(true);
    expect(accountEmailVerified({ githubId: '1' })).toBe(true);
  });

  it('REQUIRE_EMAIL_VERIFICATION=true: unverified accounts are gated, verified ones are not', async () => {
    process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
    mockPrisma.user.findUnique.mockResolvedValueOnce(baseUser);
    expect(await requiresEmailVerification('u1')).toBe(true);
    mockPrisma.user.findUnique.mockResolvedValueOnce({ ...baseUser, emailVerifiedAt: new Date() });
    expect(await requiresEmailVerification('u1')).toBe(false);
    mockPrisma.user.findUnique.mockResolvedValueOnce({ ...baseUser, githubId: '7' });
    expect(await requiresEmailVerification('u1')).toBe(false);
    // Fails closed.
    mockPrisma.user.findUnique.mockRejectedValueOnce(new Error('db down'));
    expect(await requiresEmailVerification('u1')).toBe(true);
  });

  it('without REQUIRE_EMAIL_VERIFICATION no edition gates (no lookup at all)', async () => {
    for (const flag of [undefined, '', 'false']) {
      if (flag === undefined) delete process.env.REQUIRE_EMAIL_VERIFICATION;
      else process.env.REQUIRE_EMAIL_VERIFICATION = flag;
      for (const edition of ['self_host', 'desktop', '']) {
        process.env.EDITION = edition;
        expect(await requiresEmailVerification('u1')).toBe(false);
      }
    }
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('a verified password account may now be linked by an OAuth sign-in (H1 kept for unverified)', () => {
    expect(mayLinkByEmail({ passwordHash: 'h' })).toBe(false);
    expect(mayLinkByEmail({ passwordHash: 'h', emailVerifiedAt: new Date() })).toBe(true);
  });
});

describe('OAuth sign-in proves the email', () => {
  const payload = { sub: 'g-5', email: 'ana@example.com', email_verified: true, name: 'Ana' };

  it('an existing Google user with the same email gets emailVerifiedAt once', async () => {
    gm.verifyIdToken.mockResolvedValue({ getPayload: () => payload });
    mockPrisma.user.findUnique.mockResolvedValueOnce({ ...baseUser, googleId: 'g-5' });
    const res = await request(app).post('/auth/google').send({ credential: 'c' });
    expect(res.status).toBe(200);
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { emailVerifiedAt: expect.any(Date) },
    });
  });

  it('a new Google user is created verified', async () => {
    gm.verifyIdToken.mockResolvedValue({ getPayload: () => payload });
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue({ ...baseUser, googleId: 'g-5' });
    await request(app).post('/auth/google').send({ credential: 'c' });
    expect(mockPrisma.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ emailVerifiedAt: expect.any(Date) }),
    });
  });
});

describe('POST /auth/link/google (from Settings)', () => {
  const googlePayload = {
    sub: 'g-123',
    email: 'Ana@Example.com',
    email_verified: true,
    name: 'Ana',
  };

  it('needs a session', async () => {
    const res = await request(app).post('/auth/link/google').send({ credential: 'x' });
    expect(res.status).toBe(401);
  });

  it('links the same, Google-verified email and marks the account verified', async () => {
    gm.verifyIdToken.mockResolvedValue({ getPayload: () => googlePayload });
    mockPrisma.user.findUnique.mockResolvedValueOnce(baseUser).mockResolvedValueOnce(null);
    mockPrisma.user.update.mockResolvedValue({
      ...baseUser,
      googleId: 'g-123',
      emailVerifiedAt: new Date(),
    });
    const res = await request(app)
      .post('/auth/link/google')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({ credential: 'cred' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ linked: true, emailVerified: true, googleLinked: true });
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { googleId: 'g-123', emailVerifiedAt: expect.any(Date), name: 'Ana' },
    });
  });

  it('refuses a Google account with another email', async () => {
    gm.verifyIdToken.mockResolvedValue({
      getPayload: () => ({ ...googlePayload, email: 'other@example.com' }),
    });
    mockPrisma.user.findUnique.mockResolvedValueOnce(baseUser);
    const res = await request(app)
      .post('/auth/link/google')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({ credential: 'cred' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('email_mismatch');
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses a Google identity already linked to another account', async () => {
    gm.verifyIdToken.mockResolvedValue({ getPayload: () => googlePayload });
    mockPrisma.user.findUnique
      .mockResolvedValueOnce(baseUser)
      .mockResolvedValueOnce({ ...baseUser, id: 'someone-else', googleId: 'g-123' });
    const res = await request(app)
      .post('/auth/link/google')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({ credential: 'cred' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('identity_in_use');
  });

  it('refuses an unverified Google email', async () => {
    gm.verifyIdToken.mockResolvedValue({
      getPayload: () => ({ ...googlePayload, email_verified: false }),
    });
    const res = await request(app)
      .post('/auth/link/google')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({ credential: 'cred' });
    expect(res.status).toBe(401);
  });
});

describe('GitHub linking from Settings', () => {
  const ORIGINAL = { id: process.env.GITHUB_CLIENT_ID, secret: process.env.GITHUB_CLIENT_SECRET };
  beforeEach(() => {
    process.env.GITHUB_CLIENT_ID = 'gh-id';
    process.env.GITHUB_CLIENT_SECRET = 'gh-secret';
  });
  afterEach(() => {
    if (ORIGINAL.id === undefined) delete process.env.GITHUB_CLIENT_ID;
    else process.env.GITHUB_CLIENT_ID = ORIGINAL.id;
    if (ORIGINAL.secret === undefined) delete process.env.GITHUB_CLIENT_SECRET;
    else process.env.GITHUB_CLIENT_SECRET = ORIGINAL.secret;
  });

  function stubGitHub(emails: Array<{ email: string; verified: boolean; primary: boolean }>) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const json = (b: unknown) =>
          new Response(JSON.stringify(b), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        if (url === 'https://github.com/login/oauth/access_token')
          return json({ access_token: 'gho_x', token_type: 'bearer', scope: 'user:email' });
        if (url === 'https://api.github.com/user')
          return json({ id: 42, login: 'ana', name: 'Ana', email: null });
        if (url === 'https://github.com/user')
          return json({ id: 42, login: 'ana', name: 'Ana', email: null });
        if (url.endsWith('/user/emails')) return json(emails);
        return new Response('{}', { status: 404 });
      })
    );
  }

  async function startAndGetCookies(): Promise<string[]> {
    const start = await request(app)
      .post('/auth/link/github/start')
      .set('Authorization', `Bearer ${TOKEN}`);
    expect(start.status).toBe(204);
    const linkCookie = ([] as string[])
      .concat(start.headers['set-cookie'] ?? [])
      .find((c) => c.startsWith('github_oauth_link='));
    expect(linkCookie).toMatch(/HttpOnly/i);
    return [linkCookie!.split(';')[0]!, 'github_oauth_state=s1'];
  }

  it('start needs a session', async () => {
    expect((await request(app).post('/auth/link/github/start')).status).toBe(401);
  });

  it('links when GitHub verified the account email; no new session is created', async () => {
    stubGitHub([
      { email: 'ana@work.example', verified: true, primary: true },
      { email: 'ANA@example.com', verified: true, primary: false },
    ]);
    const cookies = await startAndGetCookies();
    mockPrisma.user.findUnique.mockResolvedValueOnce(baseUser).mockResolvedValueOnce(null);
    mockPrisma.user.update.mockResolvedValue({ ...baseUser, githubId: '42' });
    const res = await request(app)
      .get('/auth/github/callback?code=c&state=s1')
      .set('Cookie', cookies.join('; '));
    expect(res.status).toBe(200);
    expect(res.text).toContain('"oauth-success"');
    expect(res.text).toContain('"linked":true');
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { githubId: '42', emailVerifiedAt: expect.any(Date) },
    });
    expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('refuses when the account email is not a verified GitHub email', async () => {
    stubGitHub([
      { email: 'ana@work.example', verified: true, primary: true },
      { email: 'ana@example.com', verified: false, primary: false },
    ]);
    const cookies = await startAndGetCookies();
    mockPrisma.user.findUnique.mockResolvedValueOnce(baseUser).mockResolvedValueOnce(null);
    const res = await request(app)
      .get('/auth/github/callback?code=c&state=s1')
      .set('Cookie', cookies.join('; '));
    expect(res.status).toBe(409);
    expect(res.text).toContain('email_mismatch');
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('a forged link cookie is ignored (falls back to a normal sign-in)', async () => {
    stubGitHub([{ email: 'ana@example.com', verified: true, primary: true }]);
    const forged = jwt.sign({ userId: 'u1', scope: 'github-link' }, process.env.JWT_SECRET!);
    // Normal sign-in path: githubId unknown, email belongs to an unproven password account.
    mockPrisma.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(baseUser);
    const res = await request(app)
      .get('/auth/github/callback?code=c&state=s1')
      .set('Cookie', `github_oauth_link=${forged}; github_oauth_state=s1`);
    expect(res.status).toBe(409);
    expect(res.text).not.toContain('"linked":true');
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('a plain sign-in start clears any stale link cookie', async () => {
    const res = await request(app).get('/auth/github');
    const cleared = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .find((c) => c.startsWith('github_oauth_link='));
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});

describe('email endpoints rate limit (per IP)', () => {
  const realNodeEnv = process.env.NODE_ENV;
  beforeEach(() => {
    process.env.NODE_ENV = 'development';
  });
  afterEach(() => {
    process.env.NODE_ENV = realNodeEnv;
  });

  it('blocks /auth/password/forgot past 10 requests per window', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await request(app).post('/auth/password/forgot').send({ email: 'x@example.com' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 202)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('does not limit GET /auth/features', async () => {
    for (let i = 0; i < 12; i++) {
      expect((await request(app).get('/auth/features')).status).toBe(200);
    }
  });
});
