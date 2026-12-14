import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { route } from '@chat/router';
import { getProvider } from './lib/provider-registry';

// Must be set before importing the app: auth resolves JWT_SECRET lazily and
// rejects anything shorter than 32 chars (no insecure fallback exists anymore).
process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';
process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
const TEST_TOKEN = jwt.sign({ userId: 'test-user' }, process.env.JWT_SECRET);
const TEST_TOKEN_2 = jwt.sign({ userId: 'test-user-2' }, process.env.JWT_SECRET);

/** Parse raw SSE text into an array of JSON payloads. */
function parseSSE(text: string): Array<Record<string, unknown>> {
  const lines = text.split('\n');
  const events: Array<Record<string, unknown>> = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('data: ')) {
      const payload = trimmed.slice(6);
      if (payload === '[DONE]') continue;
      try {
        events.push(JSON.parse(payload));
      } catch {
        // ignore malformed lines
      }
    }
  }
  return events;
}

/** Default `getProvider` mock factory — returns a single OpenAI-shaped
 *  provider that yields a tiny "Hello!" response. Re-applied in
 *  `afterEach` of the defensive Council/Mixin tests so the per-id
 *  `mockImplementation` they swap in does not leak into neighboring
 *  tests (`vi.clearAllMocks` clears call history but not the
 *  implementation). */
function mockDefaultGetProvider(): void {
  vi.mocked(getProvider).mockReset();
  vi.mocked(getProvider).mockImplementation(
    () =>
      ({
        chat: vi.fn(() =>
          Promise.resolve({
            content: 'Hello!',
            model: 'gpt-4o',
            provider: 'openai',
            tokensUsed: 10,
            inputTokens: 4,
            outputTokens: 6,
            latencyMs: 100,
          })
        ),
        streamChat: vi.fn(async function* () {
          yield { token: 'Hello', model: 'gpt-4o', provider: 'openai', isFinished: false };
          yield {
            token: '!',
            model: 'gpt-4o',
            provider: 'openai',
            isFinished: true,
            usage: { inputTokens: 4, outputTokens: 6, totalTokens: 10 },
          };
        }),
        chatStructured: vi.fn(),
        getCapabilities: vi.fn(() => []),
      }) as never
  );
}

const mockPrisma = {
  user: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
  },
  providerConfig: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    upsert: vi.fn(),
    updateMany: vi.fn(() => Promise.resolve({ count: 1 })),
    deleteMany: vi.fn(() => Promise.resolve({ count: 0 })),
  },
  message: {
    create: vi.fn(),
    update: vi.fn(),
    groupBy: vi.fn(),
    findFirst: vi.fn(),
  },
  usageEvent: {
    create: vi.fn(() => Promise.resolve({ id: 'usage-1' })),
    groupBy: vi.fn(),
    count: vi.fn(),
    aggregate: vi.fn(),
  },
  conversation: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  refreshToken: {
    create: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(() => Promise.resolve({ count: 0 })),
  },
  councilTurn: {
    create: vi.fn(),
  },
  councilVoice: {
    create: vi.fn(),
  },
  councilConfig: {
    findUnique: vi.fn(() => Promise.resolve(null)),
    upsert: vi.fn(),
    deleteMany: vi.fn(() => Promise.resolve({ count: 0 })),
  },
  activeModelsConfig: {
    findMany: vi.fn(() => Promise.resolve([])),
    findUnique: vi.fn(() => Promise.resolve(null)),
    upsert: vi.fn(),
    deleteMany: vi.fn(() => Promise.resolve({ count: 0 })),
  },
  capabilityEntry: {
    findMany: vi.fn(() => Promise.resolve([])),
    deleteMany: vi.fn(() => Promise.resolve({ count: 0 })),
    createMany: vi.fn(() => Promise.resolve({ count: 0 })),
  },
  $transaction: vi.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  $queryRaw: vi.fn(),
  $queryRawUnsafe: vi.fn(),
  $executeRawUnsafe: vi.fn(),
};

vi.mock('@chat/db', () => ({
  PrismaClient: vi.fn(() => mockPrisma),
}));

vi.mock('@chat/router', () => ({
  route: vi.fn(() => ({
    primary: { provider: 'openai', modelId: 'gpt-4o' },
    fallbacks: [],
  })),
  registerModel: vi.fn(),
  getAllModels: vi.fn(() => []),
  // Router learning constants (real values; the logic lives in services/router-learning).
  TASK_TYPES: [
    'chat',
    'writing',
    'documents',
    'coding',
    'reasoning',
    'research',
    'data',
    'vision',
    'assistant',
    'translation',
    'summarization',
  ],
  ROUTER_STATS_HALF_LIFE_MS: 14 * 24 * 60 * 60 * 1000,
  setRouterStats: vi.fn(),
  turnIncrements: vi.fn(() => ({})),
  explainAutoChoice: vi.fn(() => undefined),
  isCouncilEligible: vi.fn((provider: string, modelId: string) => {
    // Mirror the matrix: openai excludes dall-e-3, gpt-image-1, whisper-1, tts-1, embeddings
    if (provider === 'openai') {
      return !['dall-e-3', 'gpt-image-1', 'whisper-1', 'tts-1', 'text-embedding-3-small'].includes(
        modelId
      );
    }
    return true;
  }),
  isUseCaseEligible: vi.fn((provider: string, modelId: string) => {
    // Non-chat openai models are excluded from every use case in the real matrix.
    if (provider === 'openai') {
      return !['dall-e-3', 'gpt-image-1', 'whisper-1', 'tts-1', 'text-embedding-3-small'].includes(
        modelId
      );
    }
    return true;
  }),
  defaultTierFor: vi.fn((provider: string) => {
    if (provider === 'groq' || provider === 'perplexity' || provider === 'opencode') return 'light';
    return 'strong';
  }),
  findCapableModels: vi.fn((modalities: string[] = ['text']) => {
    // Surface multiple capabilities so the Council mode can pick at least 2
    // models during tests.
    if (modalities.includes('text')) {
      return [
        {
          provider: 'openai',
          modelId: 'gpt-4o',
          modalities: ['text', 'image'],
          features: ['tool-use', 'reasoning', 'vision'],
          contextWindow: 128000,
        },
        {
          provider: 'deepseek',
          modelId: 'deepseek-chat',
          modalities: ['text'],
          features: ['tool-use', 'reasoning'],
          contextWindow: 64000,
        },
      ];
    }
    return [];
  }),
  getEffortSpec: vi.fn((provider: string, _modelId: string, metadata?: { reasoning?: boolean }) => {
    if (provider !== 'openai' || !metadata?.reasoning) return null;
    return {
      variants: [
        { id: 'low', label: 'low', options: { reasoningEffort: 'low' } },
        { id: 'high', label: 'high', options: { reasoningEffort: 'high' } },
      ],
    };
  }),
  getModel: vi.fn(),
}));

vi.mock('@chat/crypto', () => ({
  encrypt: vi.fn((s: string) => `enc:${s}`),
  decrypt: vi.fn((s: string) => s.replace('enc:', '')),
  maskKey: vi.fn((s: string) => s.slice(0, 4) + '...' + s.slice(-4)),
}));

vi.mock('@chat/providers', () => ({
  fetchModelsDev: vi.fn(() => Promise.resolve()),
  getModelsDevCache: vi.fn(() => null),
  getModelsDevFetchError: vi.fn(() => null),
  estimateCostUsd: vi.fn(() => undefined),
}));

const { gm } = vi.hoisted(() => {
  const gm = { verifyIdToken: vi.fn() };
  return { gm };
});
vi.mock('google-auth-library', () => ({
  OAuth2Client: vi.fn(() => ({ verifyIdToken: gm.verifyIdToken })),
}));

vi.mock('bcrypt', () => ({
  default: {
    hash: vi.fn(() => Promise.resolve('hashed-password')),
    compare: vi.fn(() => Promise.resolve(true)),
  },
}));

vi.mock('./lib/provider-registry', () => ({
  getProvider: vi.fn(() => ({
    chat: vi.fn(() =>
      Promise.resolve({
        content: 'Hello!',
        model: 'gpt-4o',
        provider: 'openai',
        tokensUsed: 10,
        inputTokens: 4,
        outputTokens: 6,
        latencyMs: 100,
      })
    ),
    streamChat: vi.fn(async function* () {
      yield { token: 'Hello', model: 'gpt-4o', provider: 'openai', isFinished: false };
      yield {
        token: '!',
        model: 'gpt-4o',
        provider: 'openai',
        isFinished: true,
        usage: { inputTokens: 4, outputTokens: 6, totalTokens: 10 },
      };
    }),
    chatStructured: vi.fn(() =>
      Promise.resolve({
        object: { vote: 'gpt-4o', reason: 'best balance', improvement: 'add a table' },
        model: 'gpt-4o',
        provider: 'openai',
        tokensUsed: 10,
        inputTokens: 4,
        outputTokens: 6,
        latencyMs: 100,
      })
    ),
    getCapabilities: vi.fn(() => [
      {
        modelId: 'gpt-4o',
        provider: 'openai',
        modalities: ['text', 'image'],
        features: ['tool-use', 'vision'],
        contextWindow: 128000,
      },
    ]),
  })),
}));

// Dynamic import app after mocks are set up
const { app } = await import('./index');
// Same — provider-health pulls in lib/db, so import it after the @chat/db mock.
const { providerHealthCache } = await import('./lib/provider-health');

// Block unexpected outbound network calls during integration tests.
// /usage triggers model-pricing which would otherwise hit OpenRouter.
vi.stubGlobal(
  'fetch',
  vi.fn(() => Promise.resolve({ ok: false, status: 404 } as Response))
);

describe('API Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('GET /health returns ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('trusts the configured reverse-proxy hop count (default 1) for client IP / proto', () => {
    // Regression guard: without trust proxy, express-rate-limit keys every
    // request to the nginx IP (one global bucket) and `req.secure` is wrong
    // behind TLS termination. Hop count is env-driven (TRUST_PROXY) so the same
    // image is portable; with no env set the default is 1 (no IP spoofing).
    expect(app.get('trust proxy')).toBe(1);
  });

  it('POST /auth/register creates a user', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue({
      id: 'user-1',
      email: 'test@example.com',
    });

    const res = await request(app).post('/auth/register').send({
      email: 'test@example.com',
      password: 'password123',
    });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeDefined();
    expect(res.body.user.email).toBe('test@example.com');
  });

  it('POST /auth/register rejects password shorter than 8 characters', async () => {
    const res = await request(app).post('/auth/register').send({
      email: 'test@example.com',
      password: 'short',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
    expect(res.body.details?.password?.[0]).toContain('at least 8');
  });

  it('POST /auth/login returns token', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'login@example.com',
      passwordHash: 'hashed-password',
    });

    const res = await request(app).post('/auth/login').send({
      email: 'login@example.com',
      password: 'password123',
    });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
  });

  it('runs a password comparison for unknown emails (timing-safe enumeration guard)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    const res = await request(app).post('/auth/login').send({
      email: 'ghost@example.com',
      password: 'whatever',
    });

    expect(res.status).toBe(401);
    // The bcrypt comparison must still run for a non-existent account so the
    // response time can't reveal whether the email is registered.
    expect(bcrypt.compare).toHaveBeenCalledTimes(1);
  });

  describe('POST /auth/lazycat', () => {
    beforeEach(() => {
      delete process.env.LAZYCAT_AUTH_ENABLED;
      mockPrisma.refreshToken.create.mockResolvedValue({ id: 'rt-lazycat' });
    });

    it('is disabled unless LAZYCAT_AUTH_ENABLED=true', async () => {
      const res = await request(app).post('/auth/lazycat').set('X-HC-User-ID', 'mint');

      expect(res.status).toBe(404);
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('returns 401 when enabled but Lazycat user headers are missing', async () => {
      process.env.LAZYCAT_AUTH_ENABLED = 'true';

      const res = await request(app).post('/auth/lazycat');

      expect(res.status).toBe(401);
      expect(res.body.error).toBe('Missing Lazycat user header');
    });

    it('creates a local user from the Lazycat gateway identity and returns a token', async () => {
      process.env.LAZYCAT_AUTH_ENABLED = 'true';
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'lazycat-user-1',
        email: 'lazycat-hash@lazycat.local',
        name: 'mint',
        displayName: 'mint',
      });

      const res = await request(app)
        .post('/auth/lazycat')
        .set('X-HC-User-ID', 'mint')
        .set('X-HC-User-Role', 'ADMIN');

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();
      expect(res.body.created).toBe(true);
      expect(res.body.lazycat).toEqual({ uid: 'mint', role: 'ADMIN' });
      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: expect.stringMatching(/^lazycat-mint-[a-f0-9]{16}@lazycat\.local$/),
            name: 'mint',
            displayName: 'mint',
          }),
        })
      );
    });

    it('accepts SAFE_UID headers and reuses an existing local user', async () => {
      process.env.LAZYCAT_AUTH_ENABLED = 'true';
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'lazycat-user-1',
        email: 'lazycat-existing@lazycat.local',
        name: 'mint',
        displayName: 'mint',
      });

      const res = await request(app)
        .post('/auth/lazycat')
        .set('SAFE_UID', 'mint')
        .set('SAFE_USER_GROUPS', 'NORMAL');

      expect(res.status).toBe(200);
      expect(res.body.created).toBe(false);
      expect(res.body.lazycat).toEqual({ uid: 'mint', role: 'NORMAL' });
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });
  });

  describe('Lazycat OIDC sign-in', () => {
    const originalEnv = {
      LAZYCAT_AUTH_ENABLED: process.env.LAZYCAT_AUTH_ENABLED,
      LAZYCAT_AUTH_OIDC_CLIENT_ID: process.env.LAZYCAT_AUTH_OIDC_CLIENT_ID,
      LAZYCAT_AUTH_OIDC_CLIENT_SECRET: process.env.LAZYCAT_AUTH_OIDC_CLIENT_SECRET,
      LAZYCAT_AUTH_OIDC_AUTH_URI: process.env.LAZYCAT_AUTH_OIDC_AUTH_URI,
      LAZYCAT_AUTH_OIDC_TOKEN_URI: process.env.LAZYCAT_AUTH_OIDC_TOKEN_URI,
      LAZYCAT_AUTH_OIDC_USERINFO_URI: process.env.LAZYCAT_AUTH_OIDC_USERINFO_URI,
      WEB_URL: process.env.WEB_URL,
      FRONTEND_URL: process.env.FRONTEND_URL,
      REFRESH_COOKIE_PATH: process.env.REFRESH_COOKIE_PATH,
    };

    beforeEach(() => {
      process.env.LAZYCAT_AUTH_ENABLED = 'true';
      process.env.LAZYCAT_AUTH_OIDC_CLIENT_ID = 'lazycat-client-id';
      process.env.LAZYCAT_AUTH_OIDC_CLIENT_SECRET = 'lazycat-client-secret';
      process.env.LAZYCAT_AUTH_OIDC_AUTH_URI = 'https://box.example/sys/oauth/auth';
      process.env.LAZYCAT_AUTH_OIDC_TOKEN_URI = 'https://box.example/sys/oauth/token';
      process.env.LAZYCAT_AUTH_OIDC_USERINFO_URI = 'https://box.example/sys/oauth/userinfo';
      process.env.WEB_URL = 'https://roundtable.example';
      delete process.env.FRONTEND_URL;
      delete process.env.REFRESH_COOKIE_PATH;
      mockPrisma.refreshToken.create.mockResolvedValue({ id: 'rt-lazycat-oidc' });
    });

    afterEach(() => {
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    it('reports OIDC as available only when Lazycat and OIDC env vars are configured', async () => {
      const enabled = await request(app).get('/auth/lazycat/oidc/config');
      expect(enabled.status).toBe(200);
      expect(enabled.body).toEqual({ enabled: true });

      delete process.env.LAZYCAT_AUTH_OIDC_CLIENT_SECRET;
      const disabled = await request(app).get('/auth/lazycat/oidc/config');
      expect(disabled.status).toBe(200);
      expect(disabled.body).toEqual({ enabled: false });
    });

    it('redirects to Lazycat authorize endpoint with a state cookie', async () => {
      process.env.REFRESH_COOKIE_PATH = '/api/auth';
      const res = await request(app).get('/auth/lazycat/oidc/start');

      expect(res.status).toBe(302);
      const redirect = new URL(res.headers.location);
      expect(`${redirect.origin}${redirect.pathname}`).toBe('https://box.example/sys/oauth/auth');
      expect(redirect.searchParams.get('response_type')).toBe('code');
      expect(redirect.searchParams.get('client_id')).toBe('lazycat-client-id');
      expect(redirect.searchParams.get('redirect_uri')).toBe(
        'https://roundtable.example/api/auth/lazycat/oidc/callback'
      );
      expect(redirect.searchParams.get('scope')).toBe('openid email profile groups');
      const cookies = Array.isArray(res.headers['set-cookie'])
        ? res.headers['set-cookie']
        : [res.headers['set-cookie']];
      const stateCookie = cookies.find((c: string) => c.startsWith('lazycat_oidc_state='));
      expect(stateCookie).toBeDefined();
      expect(stateCookie).toMatch(/HttpOnly/);
      expect(stateCookie).toMatch(/Path=\/api\/auth/);
      expect(redirect.searchParams.get('state')).toBe(stateCookie!.split(';')[0].split('=')[1]);
    });

    it('exchanges the callback code, creates a Chinese-default local user, and redirects with the app token', async () => {
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url === 'https://box.example/sys/oauth/token') {
          return new Response(JSON.stringify({ access_token: 'lazycat-access-token' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === 'https://box.example/sys/oauth/userinfo') {
          return new Response(
            JSON.stringify({
              sub: 'mint',
              preferred_username: 'mint',
              name: 'Mint User',
              groups: ['ADMIN'],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'lazycat-oidc-user-1',
        email: 'lazycat-oidc-mint@example.local',
        name: 'Mint User',
        displayName: 'Mint User',
        language: 'zh',
      });

      const res = await request(app)
        .get('/auth/lazycat/oidc/callback?code=valid-code&state=mystate')
        .set('Cookie', 'lazycat_oidc_state=mystate');

      expect(res.status).toBe(303);
      expect(res.headers.location).toMatch(
        /^\/lazycat-callback#token=eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/
      );
      expect(fetchMock).toHaveBeenCalledWith(
        'https://box.example/sys/oauth/token',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: expect.stringMatching(/^Basic /),
            'Content-Type': 'application/x-www-form-urlencoded',
          }),
          body: expect.any(URLSearchParams),
        })
      );
      expect(mockPrisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: expect.stringMatching(/^lazycat-oidc-mint-[a-f0-9]{16}@lazycat\.local$/),
            name: 'Mint User',
            displayName: 'Mint User',
            language: 'zh',
          }),
        })
      );
    });

    it('rejects callbacks with an invalid state', async () => {
      const res = await request(app)
        .get('/auth/lazycat/oidc/callback?code=valid-code&state=other')
        .set('Cookie', 'lazycat_oidc_state=mystate');

      expect(res.status).toBe(303);
      expect(res.headers.location).toBe('/lazycat-callback#error=Invalid+OIDC+state');
      expect(mockPrisma.user.create).not.toHaveBeenCalled();
    });
  });

  // ─── Multipart Image Upload Tests ───────────────────────────────────────

  describe('POST /chat (multipart)', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.providerConfig.findUnique.mockResolvedValue({
        id: 'config-1',
        providerId: 'openai',
        userId: 'test-user',
        encryptedApiKey: 'enc:test-api-key',
      });
      mockPrisma.conversation.create.mockResolvedValue({
        id: 'conv-1',
        userId: 'test-user',
        title: 'Analyze this:',
        modelUsed: 'gpt-4o',
      });
      mockPrisma.message.create.mockResolvedValue({ id: 'msg-1' });
    });

    it('accepts multipart form-data with file and messages', async () => {
      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .field('messages', JSON.stringify([{ role: 'user', content: 'Describe this' }]))
        .attach('files', Buffer.from('fake-png-data'), 'test.png');

      expect(res.status).toBe(200);
      expect(res.body.content).toBe('Hello!');
      expect(res.body.provider).toBe('openai');
    });

    it("defaults content to 'Analyze this:' when user message has no text", async () => {
      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .field('messages', JSON.stringify([{ role: 'user', content: '' }]))
        .attach('files', Buffer.from('fake-png-data'), 'test.png');

      expect(res.status).toBe(200);
      expect(res.body.content).toBe('Hello!');
    });

    it('returns 400 when messages field is missing in multipart', async () => {
      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .attach('files', Buffer.from('fake-png-data'), 'test.png');

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Missing 'messages'");
    });

    it('returns 400 when messages JSON is invalid', async () => {
      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .field('messages', 'not-valid-json')
        .attach('files', Buffer.from('fake-png-data'), 'test.png');

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Invalid JSON');
    });

    it('returns 400 when messages is an empty array', async () => {
      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .field('messages', '[]')
        .attach('files', Buffer.from('fake-png-data'), 'test.png');

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('non-empty array');
    });

    it("returns 404 when user tries to write to another user's conversation", async () => {
      // user-2 tries to write to a conversation owned by test-user
      mockPrisma.conversation.findFirst.mockResolvedValue(null);

      const otherAuthHeader = { Authorization: `Bearer ${TEST_TOKEN_2}` };
      const res = await request(app)
        .post('/chat')
        .set(otherAuthHeader)
        .set('Content-Type', 'application/json')
        .send({
          messages: [{ role: 'user', content: 'Hello' }],
          conversationId: 'conv-owned-by-test-user',
        });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Conversation not found');
      // Verify no messages were persisted
      expect(mockPrisma.message.create).not.toHaveBeenCalled();
      // Refused before any model call or tool (which would link to that conversation).
      expect(mockPrisma.usageEvent.create).not.toHaveBeenCalled();
    });
  });

  describe('POST /chat/stream (multipart)', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.providerConfig.findUnique.mockResolvedValue({
        id: 'config-1',
        providerId: 'openai',
        userId: 'test-user',
        encryptedApiKey: 'enc:test-api-key',
      });
      mockPrisma.conversation.create.mockResolvedValue({
        id: 'conv-1',
        userId: 'test-user',
        title: 'Analyze this:',
        modelUsed: 'gpt-4o',
      });
      mockPrisma.message.create.mockResolvedValue({ id: 'msg-1' });
    });

    it('streams SSE via multipart with file', async () => {
      const res = await request(app)
        .post('/chat/stream')
        .set(authHeader)
        .field('messages', JSON.stringify([{ role: 'user', content: 'Hi' }]))
        .attach('files', Buffer.from('fake-png-data'), 'photo.png')
        .buffer(true)
        .parse((res, cb) => {
          let data = '';
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          res.on('end', () => {
            cb(null, data);
          });
        });

      expect(res.status).toBe(200);
      expect(res.body).toContain('data: ');
      expect(res.body).toContain('Hello');
    });

    it("returns 404 when user tries to stream to another user's conversation", async () => {
      // user-2 tries to write to a conversation owned by test-user
      mockPrisma.conversation.findFirst.mockResolvedValue(null);

      const otherAuthHeader = { Authorization: `Bearer ${TEST_TOKEN_2}` };
      const res = await request(app)
        .post('/chat/stream')
        .set(otherAuthHeader)
        .set('Content-Type', 'application/json')
        .send({
          messages: [{ role: 'user', content: 'Hello' }],
          conversationId: 'conv-owned-by-test-user',
        });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Conversation not found');
    });

    it('propagates provider stream error as SSE error event', async () => {
      vi.mocked(getProvider).mockReturnValueOnce({
        chat: vi.fn(() =>
          Promise.resolve({
            content: 'Hello!',
            model: 'gpt-4o',
            provider: 'openai',
            tokensUsed: 10,
            latencyMs: 100,
          })
        ),
        streamChat: vi.fn(async function* () {
          yield { token: 'Hel', model: 'gpt-4o', provider: 'openai', isFinished: false };
          throw new Error('Provider API failure');
        }),
      } as never);

      const res = await request(app)
        .post('/chat/stream')
        .set(authHeader)
        .set('Content-Type', 'application/json')
        .send({ messages: [{ role: 'user', content: 'Hi' }] })
        .buffer(true)
        .parse((res, cb) => {
          let data = '';
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          res.on('end', () => {
            cb(null, data);
          });
        });

      expect(res.status).toBe(200);
      const events = parseSSE(res.body as string);
      const errorEvent = events.find((e) => e.error);
      expect(errorEvent).toBeDefined();
      expect(errorEvent?.error).toBe('Provider API failure');
    });

    it('auto-retries with the next candidate when the upstream rejects the primary on iteration (Post-deploy #1 v2)', async () => {
      // The router ranks a phantom primary (gpt-5.2-pro — known to Models.dev
      // but not actually released) ahead of a real fallback. The upstream 404 /
      // "not a chat model" surfaces while CONSUMING the async-generator stream,
      // NOT when streamChat() is invoked — so the retry must fire from inside
      // the for-await. (The previous fix only wrapped the synchronous call,
      // which never throws for async generators: it was dead code.)
      vi.mocked(route).mockReturnValueOnce({
        primary: { provider: 'openai', modelId: 'gpt-5.2-pro' },
        fallbacks: [{ provider: 'openai', modelId: 'gpt-4o' }],
      } as never);

      // First resolution (primary) → a stream that rejects on first .next()
      // before emitting any token. Second (fallback) → streams a real answer.
      vi.mocked(getProvider)
        .mockReturnValueOnce({
          id: 'openai',
          streamChat: vi.fn(async function* () {
            await Promise.reject(
              new Error(
                'This is not a chat model and thus not supported in the v1/chat/completions endpoint. Did you mean to use v1/completions?'
              )
            );
            yield { token: '', model: 'gpt-5.2-pro', provider: 'openai', isFinished: true };
          }),
        } as never)
        .mockReturnValueOnce({
          id: 'openai',
          streamChat: vi.fn(async function* () {
            yield { token: 'Real', model: 'gpt-4o', provider: 'openai', isFinished: false };
            yield {
              token: ' answer',
              model: 'gpt-4o',
              provider: 'openai',
              isFinished: true,
              usage: { inputTokens: 4, outputTokens: 6, totalTokens: 10 },
            };
          }),
        } as never);

      const res = await request(app)
        .post('/chat/stream')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Hola' }],
          preferences: { incognito: true },
        })
        .buffer(true)
        .parse((response, cb) => {
          let data = '';
          response.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          response.on('end', () => cb(null, data));
        });

      expect(res.status).toBe(200);
      const events = parseSSE(res.body as string);
      // No error event surfaced to the user: the retry swapped models cleanly.
      expect(events.find((event) => event.error)).toBeUndefined();
      // The fallback model's real answer reached the client.
      const text = events.map((event) => event.token ?? '').join('');
      expect(text).toContain('Real answer');
    });

    it('announces the resolved model up front and forwards tool.preparing before tool.call', async () => {
      vi.mocked(getProvider).mockReturnValueOnce({
        id: 'deepseek',
        streamChat: vi.fn(async function* () {
          const base = { token: '', model: 'deepseek-reasoner', provider: 'deepseek' };
          yield { ...base, toolPreparing: { id: 'c1', name: 'create_file' }, isFinished: false };
          yield {
            ...base,
            toolPreparing: { id: 'c1', name: 'create_file', filename: 'ensayo.pdf', format: 'pdf' },
            isFinished: false,
          };
          yield {
            ...base,
            toolCall: { id: 'c1', name: 'create_file', args: { filename: 'ensayo.pdf' } },
            isFinished: false,
          };
          yield { ...base, token: 'Listo', isFinished: true };
        }),
      } as never);

      const res = await request(app)
        .post('/chat/stream')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Ensayo' }], preferences: { incognito: true } })
        .buffer(true)
        .parse((response, cb) => {
          let data = '';
          response.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          response.on('end', () => cb(null, data));
        });

      const events = parseSSE(res.body as string);
      const types = events.map((e) => e.type).filter(Boolean);
      const selected = events.find((e) => e.type === 'model.selected');
      expect(selected).toMatchObject({ type: 'model.selected', provider: 'deepseek' });
      expect(typeof selected?.model).toBe('string');
      // Before any tool or token event.
      expect(types.indexOf('model.selected')).toBeLessThan(types.indexOf('tool.preparing'));
      const preparing = events.filter((e) => e.type === 'tool.preparing');
      expect(preparing).toEqual([
        { type: 'tool.preparing', toolCallId: 'c1', name: 'create_file' },
        {
          type: 'tool.preparing',
          toolCallId: 'c1',
          name: 'create_file',
          filename: 'ensayo.pdf',
          format: 'pdf',
        },
      ]);
      expect(types.indexOf('tool.call')).toBeGreaterThan(types.lastIndexOf('tool.preparing'));
      expect(events.find((e) => e.type === 'tool.call')).toMatchObject({
        name: 'create_file',
        toolCallId: 'c1',
      });
      // The raw chunk is never published as-is (no payload leak, no token).
      expect(events.some((e) => 'toolPreparing' in e)).toBe(false);
    });

    it('does NOT retry once tokens have already streamed (avoids duplicated output)', async () => {
      // If the model emits content and THEN errors, retrying would duplicate
      // what the user already saw. The guard must surface the error instead.
      vi.mocked(route).mockReturnValueOnce({
        primary: { provider: 'openai', modelId: 'gpt-4o' },
        fallbacks: [{ provider: 'openai', modelId: 'deepseek-chat' }],
      } as never);

      vi.mocked(getProvider)
        .mockReturnValueOnce({
          id: 'openai',
          streamChat: vi.fn(async function* () {
            yield { token: 'Half', model: 'gpt-4o', provider: 'openai', isFinished: false };
            throw new Error('model gpt-4o does not exist');
          }),
        } as never)
        .mockReturnValueOnce({
          id: 'deepseek',
          streamChat: vi.fn(async function* () {
            yield {
              token: 'SHOULD-NOT-APPEAR',
              model: 'deepseek-chat',
              provider: 'deepseek',
              isFinished: true,
            };
          }),
        } as never);

      const res = await request(app)
        .post('/chat/stream')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Hola' }],
          preferences: { incognito: true },
        })
        .buffer(true)
        .parse((response, cb) => {
          let data = '';
          response.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          response.on('end', () => cb(null, data));
        });

      expect(res.status).toBe(200);
      const events = parseSSE(res.body as string);
      // The partial token is kept; the error is surfaced; no swap to the fallback.
      const text = events.map((event) => event.token ?? '').join('');
      expect(text).toContain('Half');
      expect(text).not.toContain('SHOULD-NOT-APPEAR');
      expect(events.find((event) => event.error)).toBeDefined();
    });

    it('auto-retries with the next candidate when the primary hits a quota error (2026-06-20)', async () => {
      // New Auto-fallback trigger: a quota / rate-limit error on the primary
      // should swap to the next candidate silently, just like the 404 case
      // above. The user MUST see the fallback's response, NOT the raw
      // "Failed after 3 attempts. Last error: …" wrapper from the AI SDK.
      vi.mocked(route).mockReturnValueOnce({
        primary: { provider: 'openai', modelId: 'gpt-5.2-pro' },
        fallbacks: [{ provider: 'openai', modelId: 'gpt-4o' }],
      } as never);

      // First resolution (primary) → stream that throws the quota error
      // before emitting any token. Second (fallback) → streams a real answer.
      vi.mocked(getProvider)
        .mockReturnValueOnce({
          id: 'openai',
          name: 'OpenAI',
          streamChat: vi.fn(async function* () {
            await Promise.reject(
              new Error(
                'Failed after 3 attempts. Last error: You exceeded your current quota, please check your plan and billing details.'
              )
            );
            yield { token: '', model: 'gpt-5.2-pro', provider: 'openai', isFinished: true };
          }),
        } as never)
        .mockReturnValueOnce({
          id: 'openai',
          name: 'OpenAI',
          streamChat: vi.fn(async function* () {
            yield { token: 'Fallback', model: 'gpt-4o', provider: 'openai', isFinished: false };
            yield {
              token: ' answer',
              model: 'gpt-4o',
              provider: 'openai',
              isFinished: true,
              usage: { inputTokens: 4, outputTokens: 6, totalTokens: 10 },
            };
          }),
        } as never);

      const res = await request(app)
        .post('/chat/stream')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Hola' }],
          preferences: { incognito: true },
        })
        .buffer(true)
        .parse((response, cb) => {
          let data = '';
          response.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          response.on('end', () => cb(null, data));
        });

      expect(res.status).toBe(200);
      const events = parseSSE(res.body as string);
      // No error event surfaced to the user: the retry swapped models cleanly.
      expect(events.find((event) => event.error)).toBeUndefined();
      // The fallback model's real answer reached the client.
      const text = events.map((event) => event.token ?? '').join('');
      expect(text).toContain('Fallback answer');
    });

    it('does NOT swap on a generic 5xx error (2026-06-20)', async () => {
      // Per design.md decision 4 + spec REQ-4: a 5xx sustained after the
      // AI SDK's internal retries is treated as TERMINAL. Swapping would
      // hide the infra problem. The error event MUST carry
      // `errorKind: 'other'` so the frontend falls back to the legacy
      // "Error: ${message}" literal.
      vi.mocked(route).mockReturnValueOnce({
        primary: { provider: 'openai', modelId: 'gpt-4o' },
        fallbacks: [{ provider: 'openai', modelId: 'gpt-4o-mini' }],
      } as never);

      const fallbackStreamChat = vi.fn(async function* () {
        yield {
          token: 'SHOULD-NOT-APPEAR',
          model: 'gpt-4o-mini',
          provider: 'openai',
          isFinished: true,
        };
      });
      vi.mocked(getProvider)
        .mockReturnValueOnce({
          id: 'openai',
          name: 'OpenAI',
          streamChat: vi.fn(async function* () {
            await Promise.reject(
              new Error('Failed after 3 attempts. Last error: Provider returned 500')
            );
            yield { token: '', model: 'gpt-4o', provider: 'openai', isFinished: true };
          }),
        } as never)
        .mockReturnValueOnce({
          id: 'openai',
          name: 'OpenAI',
          streamChat: fallbackStreamChat,
        } as never);

      const res = await request(app)
        .post('/chat/stream')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Hola' }],
          preferences: { incognito: true },
        })
        .buffer(true)
        .parse((response, cb) => {
          let data = '';
          response.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          response.on('end', () => cb(null, data));
        });

      expect(res.status).toBe(200);
      const events = parseSSE(res.body as string);
      const errorEvent = events.find((event) => event.error);
      expect(errorEvent).toBeDefined();
      expect(errorEvent?.errorKind).toBe('other');
      // Fallback was NOT tried.
      expect(fallbackStreamChat).not.toHaveBeenCalled();
    });

    it('persists the partial answer when the stream breaks mid-way (P.2)', async () => {
      vi.mocked(getProvider).mockReturnValueOnce({
        chat: vi.fn(() =>
          Promise.resolve({
            content: 'Hello!',
            model: 'gpt-4o',
            provider: 'openai',
            tokensUsed: 10,
            latencyMs: 100,
          })
        ),
        streamChat: vi.fn(async function* () {
          yield { token: 'Partial answer', model: 'gpt-4o', provider: 'openai', isFinished: false };
          throw new Error('Provider API failure');
        }),
      } as never);

      const res = await request(app)
        .post('/chat/stream')
        .set(authHeader)
        .set('Content-Type', 'application/json')
        .send({ messages: [{ role: 'user', content: 'Hi' }] })
        .buffer(true)
        .parse((res, cb) => {
          let data = '';
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          res.on('end', () => {
            cb(null, data);
          });
        });

      expect(res.status).toBe(200);
      // The assistant placeholder is created empty, then updated with whatever
      // was generated before the break — never left blank.
      const flushedPartial = mockPrisma.message.update.mock.calls.some(
        (call) => call[0]?.data?.content === 'Partial answer'
      );
      expect(flushedPartial).toBe(true);
    });
  });

  describe('Stream resume (P.1)', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    it('GET /chat/stream/:id/live reports inactive when nothing is generating', async () => {
      const res = await request(app)
        .get('/chat/stream/conv-not-running/live')
        .set(authHeader)
        .buffer(true)
        .parse((res, cb) => {
          let data = '';
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          res.on('end', () => {
            cb(null, data);
          });
        });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      const events = parseSSE(res.body as string);
      expect(events.find((e) => e.type === 'stream.inactive')).toBeDefined();
    });

    it('POST /chat/stream/:id/stop returns 404 when no stream is active', async () => {
      const res = await request(app).post('/chat/stream/conv-not-running/stop').set(authHeader);
      expect(res.status).toBe(404);
    });

    it('GET /chat/stream/:id/live requires authentication', async () => {
      const res = await request(app)
        .get('/chat/stream/conv-x/live')
        .buffer(true)
        .parse((res, cb) => {
          let data = '';
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          res.on('end', () => {
            cb(null, data);
          });
        });
      expect(res.status).toBe(401);
    });
  });

  describe('JSON backward compatibility', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.providerConfig.findUnique.mockResolvedValue({
        id: 'config-1',
        providerId: 'openai',
        userId: 'test-user',
        encryptedApiKey: 'enc:test-api-key',
      });
      mockPrisma.conversation.create.mockResolvedValue({
        id: 'conv-1',
        userId: 'test-user',
        title: 'Hello',
        modelUsed: 'gpt-4o',
      });
      mockPrisma.message.create.mockResolvedValue({ id: 'msg-1' });
    });

    it('POST /chat with JSON works unchanged', async () => {
      const res = await request(app)
        .post('/chat')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Hello' }] });

      expect(res.status).toBe(200);
      expect(res.body.content).toBe('Hello!');
    });

    it('POST /chat records exactly one single-mode UsageEvent from provider metadata', async () => {
      const res = await request(app)
        .post('/chat')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Track this turn' }] });

      expect(res.status).toBe(200);
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(1);
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledWith({
        data: {
          userId: 'test-user',
          providerId: 'openai',
          modelId: 'gpt-4o',
          inputTokens: 4,
          outputTokens: 6,
          latencyMs: 100,
          mode: 'single',
        },
      });
    });

    it('POST /chat still succeeds when UsageEvent persistence fails', async () => {
      mockPrisma.usageEvent.create.mockRejectedValueOnce(new Error('metrics unavailable'));

      const res = await request(app)
        .post('/chat')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Do not couple delivery to metrics' }] });

      expect(res.status).toBe(200);
      expect(res.body.content).toBe('Hello!');
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(1);
      expect(mockPrisma.message.create).toHaveBeenCalled();
    });

    it('POST /chat/stream with JSON works unchanged', async () => {
      const res = await request(app)
        .post('/chat/stream')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Hello' }] })
        .buffer(true)
        .parse((res, cb) => {
          let data = '';
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          res.on('end', () => {
            cb(null, data);
          });
        });

      expect(res.status).toBe(200);
      expect(res.body).toContain('data: ');
    });

    it('POST /chat/stream records exactly one single-mode UsageEvent on completion', async () => {
      const res = await request(app)
        .post('/chat/stream')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Track this stream' }] })
        .buffer(true)
        .parse((res, cb) => {
          let data = '';
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          res.on('end', () => cb(null, data));
        });

      expect(res.status).toBe(200);
      // The run's receipt goes live (before the end) and onto the reply.
      const events = parseSSE(String(res.body));
      const receipt = events.find((e) => e.type === 'run.receipt')?.receipt as {
        models: Array<{ provider: string; modelId: string; inputTokens: number }>;
        durationMs: number;
      };
      expect(receipt.models).toEqual([
        expect.objectContaining({ provider: 'openai', modelId: 'gpt-4o', inputTokens: 4 }),
      ]);
      expect(receipt.durationMs).toEqual(expect.any(Number));
      expect(events.findIndex((e) => e.type === 'run.receipt')).toBeLessThan(
        events.map((e) => e.isFinished === true).lastIndexOf(true)
      );
      const update = mockPrisma.message.update.mock.calls.at(-1)?.[0] as {
        data: { receipt?: unknown };
      };
      expect(update.data.receipt).toEqual(receipt);
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(1);
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledWith({
        data: {
          userId: 'test-user',
          providerId: 'openai',
          modelId: 'gpt-4o',
          inputTokens: 4,
          outputTokens: 6,
          latencyMs: expect.any(Number),
          mode: 'single',
        },
      });
    });

    it('JSON with pre-encoded base64 attachments still works', async () => {
      const res = await request(app)
        .post('/chat')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [
            {
              role: 'user',
              content: 'Describe this',
              attachments: [
                {
                  type: 'image',
                  base64: 'data:image/png;base64,iVBORw0KGgo=',
                  mimeType: 'image/png',
                  name: 'legacy.png',
                },
              ],
            },
          ],
        });

      expect(res.status).toBe(200);
      expect(res.body.content).toBe('Hello!');
    });

    it('JSON request without files uses application/json path', async () => {
      const res = await request(app)
        .post('/chat')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Test' }] });

      // Should succeed — JSON path doesn't trigger multer parsing
      expect(res.status).toBe(200);
    });
  });

  describe('Edge cases', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.providerConfig.findUnique.mockResolvedValue({
        id: 'config-1',
        providerId: 'openai',
        userId: 'test-user',
        encryptedApiKey: 'enc:test-api-key',
      });
    });

    it('returns 400 when preferences JSON is invalid in multipart', async () => {
      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .field('messages', JSON.stringify([{ role: 'user', content: 'Hi' }]))
        .field('preferences', '{invalid}')
        .attach('files', Buffer.from('fake-data'), 'test.png');

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Invalid JSON in 'preferences'");
    });

    it('returns 401 without auth token', async () => {
      const res = await request(app)
        .post('/chat')
        .field('messages', JSON.stringify([{ role: 'user', content: 'Hi' }]));

      expect(res.status).toBe(401);
    });

    it('handles multipart with zero files gracefully', async () => {
      mockPrisma.message.create.mockResolvedValue({ id: 'msg-1' });
      mockPrisma.conversation.create.mockResolvedValue({
        id: 'conv-1',
        userId: 'test-user',
        title: 'Test',
        modelUsed: 'gpt-4o',
      });

      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .field('messages', JSON.stringify([{ role: 'user', content: 'Test' }]))
        // No .attach() call — only text fields
        .set('Content-Type', 'multipart/form-data');

      // Should work — messages field is parsed, no files attached
      expect(res.status).toBe(200);
    });
  });

  describe('Incognito mode', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.providerConfig.findUnique.mockResolvedValue({
        id: 'config-1',
        providerId: 'openai',
        userId: 'test-user',
        encryptedApiKey: 'enc:test-api-key',
      });
      mockPrisma.providerConfig.findMany.mockResolvedValue([
        {
          id: 'config-1',
          providerId: 'openai',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key',
          isActive: true,
        },
        {
          id: 'config-2',
          providerId: 'deepseek',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key-2',
          isActive: true,
        },
      ]);
      mockPrisma.conversation.create.mockResolvedValue({
        id: 'conv-should-not-exist',
        userId: 'test-user',
        title: 'Should not persist',
        modelUsed: 'gpt-4o',
      });
      mockPrisma.message.create.mockResolvedValue({ id: 'msg-should-not-exist' });
      mockPrisma.councilTurn.create.mockResolvedValue({ id: 'turn-should-not-exist' });
    });

    it('rejects a non-boolean incognito flag in JSON preferences', async () => {
      const res = await request(app)
        .post('/chat')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Private question' }],
          preferences: { incognito: 'true' },
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('incognito');
      expect(mockPrisma.usageEvent.create).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
      expect(mockPrisma.message.create).not.toHaveBeenCalled();
    });

    it('rejects a non-boolean incognito flag in multipart preferences', async () => {
      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .field('messages', JSON.stringify([{ role: 'user', content: 'Private upload' }]))
        .field('preferences', JSON.stringify({ incognito: 1 }))
        .attach('files', Buffer.from('fake-png-data'), 'private.png');

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('incognito');
      expect(mockPrisma.usageEvent.create).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
      expect(mockPrisma.message.create).not.toHaveBeenCalled();
    });

    it('answers a JSON single chat and records usage without any conversation or message writes', async () => {
      const res = await request(app)
        .post('/chat')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Do not remember this' }],
          conversationId: 'existing-persisted-conversation',
          preferences: { incognito: true },
        });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        content: 'Hello!',
        provider: 'openai',
        incognito: true,
      });
      expect(res.body.conversationId).toBeUndefined();
      expect(mockPrisma.conversation.findFirst).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.update).not.toHaveBeenCalled();
      expect(mockPrisma.message.create).not.toHaveBeenCalled();
      expect(mockPrisma.message.update).not.toHaveBeenCalled();
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(1);
    });

    it('rejects a non-boolean incognito flag for Council before any execution or persistence', async () => {
      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Invalid private council question' }],
          preferences: { incognito: 'yes' },
        });

      expect(res.status).toBe(200);
      const events = parseSSE(res.text);
      expect(events.find((event) => event.type === 'turn.error')?.message).toContain('incognito');
      expect(mockPrisma.providerConfig.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.usageEvent.create).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
      expect(mockPrisma.message.create).not.toHaveBeenCalled();
      expect(mockPrisma.councilTurn.create).not.toHaveBeenCalled();
    });

    it('answers a multipart single chat and records usage without persistence', async () => {
      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .field('messages', JSON.stringify([{ role: 'user', content: 'Private image' }]))
        .field('preferences', JSON.stringify({ incognito: true }))
        .field('conversationId', 'existing-persisted-conversation')
        .attach('files', Buffer.from('fake-png-data'), 'private.png');

      expect(res.status).toBe(200);
      expect(res.body.incognito).toBe(true);
      expect(res.body.conversationId).toBeUndefined();
      expect(mockPrisma.conversation.findFirst).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
      expect(mockPrisma.message.create).not.toHaveBeenCalled();
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(1);
    });

    it('streams single chat through an ephemeral StreamHub id without persistence or title generation', async () => {
      const res = await request(app)
        .post('/chat/stream')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Ephemeral stream' }],
          conversationId: 'existing-persisted-conversation',
          preferences: { incognito: true },
        })
        .buffer(true)
        .parse((response, cb) => {
          let data = '';
          response.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          response.on('end', () => cb(null, data));
        });

      expect(res.status).toBe(200);
      const events = parseSSE(res.body as string);
      const streamEvent = events.find((event) => event.type === 'stream.created');
      expect(streamEvent).toMatchObject({ incognito: true });
      expect(String(streamEvent?.streamId)).toMatch(/^incognito-/);
      expect(events.some((event) => event.type === 'conversation.created')).toBe(false);
      expect(events.some((event) => event.type === 'title.updated')).toBe(false);
      expect(events.at(-1)).toMatchObject({ incognito: true, isFinished: true });
      expect(events.at(-1)?.conversationId).toBeUndefined();
      expect(mockPrisma.conversation.findFirst).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.update).not.toHaveBeenCalled();
      expect(mockPrisma.message.create).not.toHaveBeenCalled();
      expect(mockPrisma.message.update).not.toHaveBeenCalled();
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(1);

      const replay = await request(app)
        .get(`/chat/stream/${String(streamEvent?.streamId)}/live`)
        .set(authHeader)
        .buffer(true)
        .parse((response, cb) => {
          let data = '';
          response.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          response.on('end', () => cb(null, data));
        });
      const replayEvents = parseSSE(replay.body as string);
      expect(replay.status).toBe(200);
      expect(replayEvents.find((event) => event.type === 'stream.created')).toMatchObject({
        streamId: streamEvent?.streamId,
        incognito: true,
      });
      expect(replayEvents.some((event) => event.type === 'conversation.created')).toBe(false);
    });

    it('runs Council SSE and real usage accounting without Conversation, Message, CouncilTurn, or CouncilVoice writes', async () => {
      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Private council question' }],
          conversationId: 'existing-persisted-conversation',
          preferences: { incognito: true },
        });

      expect(res.status).toBe(200);
      const events = parseSSE(res.text);
      expect(events.some((event) => event.type === 'council.start')).toBe(true);
      expect(events.some((event) => event.type === 'council.answer.done')).toBe(true);
      const streamEvent = events.find((event) => event.type === 'stream.created');
      expect(streamEvent).toMatchObject({ incognito: true });
      expect(String(streamEvent?.streamId)).toMatch(/^incognito-/);
      expect(events.some((event) => event.type === 'conversation.created')).toBe(false);
      expect(events.some((event) => event.type === 'title.updated')).toBe(false);
      expect(events.at(-1)).toMatchObject({ incognito: true, isFinished: true });
      expect(events.at(-1)?.conversationId).toBeUndefined();
      expect(mockPrisma.conversation.findFirst).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.create).not.toHaveBeenCalled();
      expect(mockPrisma.conversation.update).not.toHaveBeenCalled();
      expect(mockPrisma.message.create).not.toHaveBeenCalled();
      expect(mockPrisma.message.update).not.toHaveBeenCalled();
      expect(mockPrisma.councilTurn.create).not.toHaveBeenCalled();
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(8);
    });
  });

  describe('POST /chat/multi (multipart)', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.providerConfig.findMany.mockResolvedValue([
        {
          id: 'config-1',
          providerId: 'openai',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key',
          isActive: true,
        },
        {
          id: 'config-2',
          providerId: 'deepseek',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key-2',
          isActive: true,
        },
      ]);
      mockPrisma.conversation.create.mockResolvedValue({
        id: 'conv-1',
        userId: 'test-user',
        title: 'Test',
        modelUsed: 'council',
      });
      mockPrisma.message.create.mockResolvedValue({ id: 'msg-1' });
      mockPrisma.councilTurn.create.mockResolvedValue({ id: 'turn-1' });
      mockPrisma.activeModelsConfig.findMany.mockResolvedValue([]);
    });

    it('accepts multipart form-data on /chat/multi with file (Council mode)', async () => {
      const res = await request(app)
        .post('/chat/multi')
        .set(authHeader)
        .field('messages', JSON.stringify([{ role: 'user', content: 'Analyze this image' }]))
        .attach('files', Buffer.from('fake-png-data'), 'photo.png');

      // Council is always SSE; parse the event stream for council events
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      const events = parseSSE(res.text);
      const startEvent = events.find((e) => e.type === 'council.start');
      expect(startEvent).toBeDefined();
      expect(startEvent?.members).toBeDefined();
    });

    it('accepts JSON on /chat/multi (Council mode)', async () => {
      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Test' }] });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      const events = parseSSE(res.text);
      const startEvent = events.find((e) => e.type === 'council.start');
      expect(startEvent).toBeDefined();
      expect(startEvent?.members).toBeDefined();
    });

    it('uses manual config when valid (Council mode)', async () => {
      mockPrisma.councilConfig.findUnique.mockResolvedValue({
        id: 'cc-1',
        userId: 'test-user',
        modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat'],
        mode: 'manual',
      });

      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Test with manual config' }] });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      const events = parseSSE(res.text);
      const startEvent = events.find((e) => e.type === 'council.start');
      expect(startEvent).toBeDefined();
      expect(startEvent?.members).toBeDefined();
    });

    it("a mesa's own seats (preferences.councilModelIds) win over the default config", async () => {
      mockPrisma.councilConfig.findUnique.mockClear();
      mockPrisma.councilConfig.findUnique.mockResolvedValue({
        id: 'cc-1',
        userId: 'test-user',
        modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat'],
        mode: 'manual',
      });
      const { findCapableModels } = await import('@chat/router');
      vi.mocked(findCapableModels).mockReturnValueOnce([
        { provider: 'openai', modelId: 'gpt-4o', modalities: ['text'], features: [] },
        { provider: 'openai', modelId: 'gpt-4o-mini', modalities: ['text'], features: [] },
        { provider: 'deepseek', modelId: 'deepseek-chat', modalities: ['text'], features: [] },
        { provider: 'deepseek', modelId: 'deepseek-reasoner', modalities: ['text'], features: [] },
      ] as never);

      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Seated in this mesa' }],
          preferences: { councilModelIds: ['openai:gpt-4o-mini', 'deepseek:deepseek-reasoner'] },
        });

      expect(res.status).toBe(200);
      const start = parseSSE(res.text).find((e) => e.type === 'council.start');
      const ids = (start?.members as Array<{ modelId: string }>).map((m) => m.modelId);
      expect(ids.sort()).toEqual(['deepseek-reasoner', 'gpt-4o-mini']);
      // The default config is not even read.
      expect(mockPrisma.councilConfig.findUnique).not.toHaveBeenCalled();
    });

    it('falls back to auto-selection when manual config is invalid', async () => {
      // Config references a disconnected provider — should fall back
      mockPrisma.councilConfig.findUnique.mockResolvedValue({
        id: 'cc-1',
        userId: 'test-user',
        modelIds: ['openai:gpt-4o', 'anthropic:claude-3-sonnet'],
        mode: 'manual',
      });

      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Test fallback' }] });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      const events = parseSSE(res.text);
      const startEvent = events.find((e) => e.type === 'council.start');
      expect(startEvent).toBeDefined();
      expect(startEvent?.members).toBeDefined();
    });

    it('respects active-models allow-list when auto-selecting council members', async () => {
      // Three capable models are available, but the allow-list keeps only two.
      // gpt-4o should be filtered out.
      mockPrisma.providerConfig.findMany.mockResolvedValue([
        {
          id: 'config-1',
          providerId: 'openai',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key',
          isActive: true,
        },
        {
          id: 'config-2',
          providerId: 'deepseek',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key-2',
          isActive: true,
        },
        {
          id: 'config-3',
          providerId: 'anthropic',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key-3',
          isActive: true,
        },
      ]);
      const { findCapableModels } = await import('@chat/router');
      vi.mocked(findCapableModels).mockReturnValueOnce([
        {
          provider: 'openai',
          modelId: 'gpt-4o',
          modalities: ['text'],
          features: ['tool-use', 'reasoning'],
          contextWindow: 128000,
        },
        {
          provider: 'deepseek',
          modelId: 'deepseek-chat',
          modalities: ['text'],
          features: ['tool-use', 'reasoning'],
          contextWindow: 64000,
        },
        {
          provider: 'anthropic',
          modelId: 'claude-3-sonnet',
          modalities: ['text'],
          features: ['tool-use', 'reasoning'],
          contextWindow: 200000,
        },
      ]);
      mockPrisma.activeModelsConfig.findMany.mockResolvedValue([
        { providerId: 'openai', modelIds: ['gpt-4o-mini'] },
        { providerId: 'deepseek', modelIds: ['deepseek-chat'] },
        { providerId: 'anthropic', modelIds: ['claude-3-sonnet'] },
      ]);

      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Active models only' }] });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      const events = parseSSE(res.text);
      const startEvent = events.find((e) => e.type === 'council.start');
      expect(startEvent).toBeDefined();
      const modelIds = startEvent?.members.map((m: { modelId: string }) => m.modelId);
      expect(modelIds).toContain('deepseek-chat');
      expect(modelIds).toContain('claude-3-sonnet');
      expect(modelIds).not.toContain('gpt-4o');
    });

    it('seats only enabled providers: an «Inactivo» provider never deliberates', async () => {
      // The DB filter does the work; with one active provider left the
      // Council refuses clearly instead of seating the inactive one.
      mockPrisma.providerConfig.findMany.mockResolvedValue([
        {
          id: 'config-1',
          providerId: 'openai',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key',
          isActive: true,
          enabled: true,
        },
      ]);
      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Hola' }] });
      expect(mockPrisma.providerConfig.findMany).toHaveBeenCalledWith({
        where: { userId: 'test-user', isActive: true, enabled: true },
      });
      const events = parseSSE(res.text);
      // The automatic Council seats one model per provider: one provider
      // cannot hold it (a hand-picked Council may seat one model twice).
      expect(JSON.stringify(events)).toContain('al menos 2 modelos');
    });

    it("returns SSE error when user tries to council-chat to another user's conversation", async () => {
      // user-2 tries to write to a conversation owned by test-user
      mockPrisma.conversation.findFirst.mockResolvedValue(null);

      const otherAuthHeader = { Authorization: `Bearer ${TEST_TOKEN_2}` };
      const res = await request(app)
        .post('/chat/multi')
        .set({ ...otherAuthHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Test' }],
          conversationId: 'conv-owned-by-test-user',
        });

      // SSE contract: always 200, error carried inside the stream
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      const events = parseSSE(res.text);
      const errorEvent = events.find((e) => e.type === 'turn.error');
      expect(errorEvent).toBeDefined();
      expect(errorEvent?.message).toBe('Conversation not found');
    });

    it('persists aggregated input/output tokens on the council assistant message', async () => {
      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Question for the council' }] });

      expect(res.status).toBe(200);

      // The assistant message is the message.create call tagged providerId "council".
      const assistantCall = mockPrisma.message.create.mock.calls.find(
        (call) => call[0]?.data?.providerId === 'council'
      );
      expect(assistantCall).toBeDefined();
      const data = assistantCall![0].data;
      // Every member burns tokens across proposals/debate/vote/synthesis, so the
      // aggregate must be strictly positive — not the zero it used to persist.
      expect(data.inputTokens).toBeGreaterThan(0);
      expect(data.outputTokens).toBeGreaterThan(0);
      // The receipt: one row per real model (never «council»), the same totals.
      const receipt = data.receipt as {
        models: Array<{ provider: string }>;
        inputTokens: number;
        outputTokens: number;
      };
      expect(receipt.models.length).toBeGreaterThanOrEqual(1);
      expect(receipt.models.every((m) => m.provider !== 'council')).toBe(true);
      expect(receipt.inputTokens).toBe(data.inputTokens);
      expect(receipt.outputTokens).toBe(data.outputTokens);
      expect(parseSSE(res.text).some((e) => e.type === 'run.receipt')).toBe(true);
    });

    it('council tokensUsed equals the sum of aggregated input and output', async () => {
      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Another council question' }] });

      expect(res.status).toBe(200);

      const assistantCall = mockPrisma.message.create.mock.calls.find(
        (call) => call[0]?.data?.providerId === 'council'
      );
      expect(assistantCall).toBeDefined();
      const data = assistantCall![0].data;
      expect(data.tokensUsed).toBe((data.inputTokens ?? 0) + (data.outputTokens ?? 0));
    });

    it('records one council UsageEvent per real provider call without attributing usage to a fake council provider', async () => {
      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Measure council usage' }] });

      expect(res.status).toBe(200);
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(8);

      const usageRows = mockPrisma.usageEvent.create.mock.calls.map((call) => call[0].data);
      expect(usageRows.every((row) => row.mode === 'council')).toBe(true);
      expect(usageRows.every((row) => row.providerId === 'openai')).toBe(true);
      expect(usageRows.every((row) => row.providerId !== 'council')).toBe(true);
      expect(usageRows.every((row) => row.modelId === 'gpt-4o')).toBe(true);

      const assistantCall = mockPrisma.message.create.mock.calls.find(
        (call) => call[0]?.data?.providerId === 'council'
      );
      expect(assistantCall).toBeDefined();
      const assistantData = assistantCall![0].data;
      expect(usageRows.reduce((sum, row) => sum + row.inputTokens, 0)).toBe(
        assistantData.inputTokens
      );
      expect(usageRows.reduce((sum, row) => sum + row.outputTokens, 0)).toBe(
        assistantData.outputTokens
      );
    });
  });

  describe('POST /chat/multi — Council voice quota resilience (2026-06-20 defensive)', () => {
    // REQ-9: a Council voice that throws a quota / rate-limit error MUST
    // NOT abort the whole deliberation. The other voices proceed to
    // debate/vote, and the synthesis runs with the survivors. The user
    // sees a `voice.error` for the failed voice and a final answer that
    // uses the surviving proposals.
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    afterEach(() => {
      // The defensive test swaps `getProvider` to a per-id mock
      // implementation. `vi.clearAllMocks()` (in the parent beforeEach)
      // does NOT reset the implementation, so subsequent tests would
      // inherit it. Reset to the default single-provider behavior.
      mockDefaultGetProvider();
    });

    beforeEach(() => {
      mockPrisma.providerConfig.findMany.mockResolvedValue([
        {
          id: 'c1',
          providerId: 'openai',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key-1',
          isActive: true,
        },
        {
          id: 'c2',
          providerId: 'anthropic',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key-2',
          isActive: true,
        },
        {
          id: 'c3',
          providerId: 'google',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key-3',
          isActive: true,
        },
      ]);
      mockPrisma.conversation.create.mockResolvedValue({
        id: 'council-conv',
        userId: 'test-user',
        title: 'Council test',
        modelUsed: 'council',
      });
      mockPrisma.message.create.mockResolvedValue({ id: 'council-msg' });
      mockPrisma.councilTurn.create.mockResolvedValue({ id: 'council-turn' });
      mockPrisma.councilConfig.findUnique.mockResolvedValue(null);
      mockPrisma.activeModelsConfig.findMany.mockResolvedValue([]);
    });

    it('emits voice.error for the quota-failed voice and proceeds with the survivors', async () => {
      const { findCapableModels } = await import('@chat/router');
      vi.mocked(findCapableModels).mockReturnValueOnce([
        {
          provider: 'openai',
          modelId: 'gpt-4o',
          modalities: ['text'],
          features: ['tool-use', 'reasoning'],
          contextWindow: 128000,
        },
        {
          provider: 'anthropic',
          modelId: 'claude-3-5-sonnet-20241022',
          modalities: ['text'],
          features: ['reasoning'],
          contextWindow: 200000,
        },
        {
          provider: 'google',
          modelId: 'gemini-2.5-flash',
          modalities: ['text'],
          features: [],
          contextWindow: 1000000,
        },
      ] as never);

      // Voice 1: openai throws quota; voice 2 + 3 succeed.
      // The Council calls `provider.chat()` for the proposal (not
      // `streamChat`), so the mock must throw from `chat` to surface as
      // `voice.error` with code `PROPOSAL_FAILED`. The Council calls
      // `getProvider` many times per voice (filter, proposal, debate,
      // vote, synthesis, title), so we key the mock on the provider id
      // instead of consuming a queue.
      vi.mocked(getProvider).mockImplementation((providerId: string) => {
        if (providerId === 'openai') {
          return {
            id: 'openai',
            name: 'OpenAI',
            chat: vi.fn(() =>
              Promise.reject(new Error('You exceeded your current quota, please check your plan.'))
            ),
            streamChat: vi.fn(),
          } as never;
        }
        if (providerId === 'anthropic') {
          return {
            id: 'anthropic',
            name: 'Anthropic',
            chat: vi.fn(() =>
              Promise.resolve({
                content: 'Anthropic proposal body.',
                model: 'claude-3-5-sonnet-20241022',
                provider: 'anthropic',
                tokensUsed: 10,
                inputTokens: 4,
                outputTokens: 6,
                latencyMs: 100,
              })
            ),
            streamChat: vi.fn(),
          } as never;
        }
        // google + any other provider (synthesis winner may vary)
        return {
          id: 'google',
          name: 'Google',
          chat: vi.fn(() =>
            Promise.resolve({
              content: 'Google proposal body.',
              model: 'gemini-2.5-flash',
              provider: 'google',
              tokensUsed: 10,
              inputTokens: 4,
              outputTokens: 6,
              latencyMs: 100,
            })
          ),
          streamChat: vi.fn(),
        } as never;
      });

      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Council test' }] });

      expect(res.status).toBe(200);
      const events = parseSSE(res.text);

      // The Council started with the 3 voices we configured.
      const start = events.find((e) => e.type === 'council.start');
      expect(start).toBeDefined();
      expect((start?.members as Array<unknown>)?.length).toBe(3);

      // voice.error emitted exactly once — for the quota voice.
      const voiceErrors = events.filter((e) => e.type === 'voice.error');
      expect(voiceErrors).toHaveLength(1);
      expect(String(voiceErrors[0]?.modelId)).toBe('gpt-4o');

      // The 2 surviving voices produced proposals.
      const proposals = events.filter((e) => e.type === 'voice.proposal');
      expect(proposals.length).toBeGreaterThanOrEqual(2);
      const proposalModelIds = proposals.map((e) => String(e.modelId));
      expect(proposalModelIds).toContain('claude-3-5-sonnet-20241022');
      expect(proposalModelIds).toContain('gemini-2.5-flash');

      // Final synthesis ran (the user got an answer, not a turn.error).
      expect(events.some((e) => e.type === 'turn.error')).toBe(false);
      expect(events.some((e) => e.type === 'council.answer.delta')).toBe(true);

      // Each saved voice carries whose proposal it voted for (La Ronda's
      // arcs after a reload); null when its vote did not parse.
      const turn = mockPrisma.councilTurn.create.mock.calls.at(-1)?.[0] as {
        data: { voices: { create: Array<Record<string, unknown>> } };
      };
      expect(turn.data.voices.create.length).toBeGreaterThanOrEqual(2);
      for (const v of turn.data.voices.create) expect(v).toHaveProperty('targetModelId');
    });
  });

  describe('POST /chat/multi + /chat/mixin — repeated seats', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.providerConfig.findMany.mockResolvedValue([
        {
          id: 'c1',
          providerId: 'openai',
          userId: 'test-user',
          encryptedApiKey: 'enc:k',
          isActive: true,
          enabled: true,
        },
      ]);
      mockPrisma.activeModelsConfig.findMany.mockResolvedValue([]);
      mockPrisma.conversation.create.mockResolvedValue({ id: 'seat-conv', userId: 'test-user' });
      mockPrisma.message.create.mockResolvedValue({ id: 'seat-msg' });
      mockPrisma.councilTurn.create.mockResolvedValue({ id: 'seat-turn' });
      // Own key: gpt-4o, whose seats always vote for «gpt-4o#2» (itself, for that seat).
      vi.mocked(getProvider).mockImplementation(
        () =>
          ({
            id: 'openai',
            name: 'OpenAI',
            chat: vi.fn(async () => ({
              content: 'Propuesta con clave propia.',
              model: 'gpt-4o',
              provider: 'openai',
              inputTokens: 4,
              outputTokens: 6,
              latencyMs: 10,
            })),
            chatStructured: vi.fn(async () => ({
              object: { vote: 'gpt-4o#2', reason: 'mejor', improvement: 'ejemplos' },
              model: 'gpt-4o',
              provider: 'openai',
              inputTokens: 3,
              outputTokens: 3,
            })),
            streamChat: vi.fn(),
          }) as never
      );
    });

    afterEach(() => {
      mockDefaultGetProvider();
    });

    it('Council: one model seated three times deliberates as three seats', async () => {
      mockPrisma.councilConfig.findUnique.mockResolvedValue({
        userId: 'test-user',
        mode: 'manual',
        modelIds: ['openai:gpt-4o', 'openai:gpt-4o', 'openai:gpt-4o'],
      });
      const res = await request(app)
        .post('/chat/multi')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: '¿Qué conviene?' }] });
      const events = parseSSE(res.text);

      // Three seats, identified by seat id; each its own angle.
      const start = events.find((e) => e.type === 'council.start') as {
        members: Array<{ modelId: string; model?: string; angle?: string }>;
      };
      expect(start.members.map((m) => m.modelId)).toEqual(['gpt-4o', 'gpt-4o#2', 'gpt-4o#3']);
      expect(start.members[1]).toMatchObject({ model: 'gpt-4o' });
      expect(new Set(start.members.map((m) => m.angle)).size).toBe(3);

      const proposals = events.filter((e) => e.type === 'voice.proposal').map((e) => e.modelId);
      expect(proposals.sort()).toEqual(['gpt-4o', 'gpt-4o#2', 'gpt-4o#3']);
      expect(events.some((e) => e.type === 'voice.error')).toBe(false);
      expect(events.some((e) => e.type === 'turn.error')).toBe(false);

      // Votes reference seats; a seat never votes for itself («gpt-4o#2» voting
      // «gpt-4o#2» is dropped, never redirected to its sibling «gpt-4o»).
      const votes = events.filter((e) => e.type === 'vote.cast');
      expect(votes.every((v) => v.modelId !== v.targetModelId)).toBe(true);
      expect(votes.find((v) => v.modelId === 'gpt-4o#2')).toBeUndefined();
      expect(votes.filter((v) => v.targetModelId === 'gpt-4o#2')).toHaveLength(2);
      expect(events.find((e) => e.type === 'council.decision')).toMatchObject({
        winnerModelId: 'gpt-4o#2',
      });

      // Persisted by seat: three voices of gpt-4o, the winner seat on the turn,
      // the real model on the message.
      const turn = mockPrisma.councilTurn.create.mock.calls.at(-1)?.[0] as {
        data: { winnerModelId: string; voices: { create: Array<Record<string, unknown>> } };
      };
      expect(turn.data.winnerModelId).toBe('gpt-4o#2');
      expect(turn.data.voices.create.map((v) => v.modelId).sort()).toEqual([
        'gpt-4o',
        'gpt-4o#2',
        'gpt-4o#3',
      ]);
      const assistant = mockPrisma.message.create.mock.calls
        .map((c) => (c[0] as { data: Record<string, unknown> }).data)
        .find((d) => d.providerId === 'council');
      expect(assistant?.modelId).toBe('gpt-4o');

      // Receipt: one row per seat, with no billing field.
      const receipt = (
        events.find((e) => e.type === 'run.receipt') as {
          receipt: {
            models: Array<{ provider: string; modelId: string; seatId?: string }>;
          };
        }
      ).receipt;
      const rows = receipt.models.map((m) => `${m.provider}:${m.seatId ?? m.modelId}`);
      expect(rows).toEqual(
        expect.arrayContaining(['openai:gpt-4o', 'openai:gpt-4o#2', 'openai:gpt-4o#3'])
      );
      expect(new Set(rows).size).toBe(rows.length);
      for (const m of receipt.models) expect(m).not.toHaveProperty('billing');
    });

    it('Mezcla: the same model twice answers as two instances', async () => {
      const res = await request(app)
        .post('/chat/mixin')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          messages: [{ role: 'user', content: 'Mezcla' }],
          preferences: {
            mixinModelIds: ['openai:gpt-4o', 'openai:gpt-4o', 'openai:gpt-4o'],
          },
        });
      const events = parseSSE(res.text);
      expect(events.find((e) => e.type === 'mixin.start')).toMatchObject({ modelCount: 3 });
      const members = events.filter((e) => e.type === 'mixin.member');
      expect(members.map((m) => m.modelId)).toEqual(
        expect.arrayContaining(['gpt-4o', 'gpt-4o#2', 'gpt-4o#3'])
      );
      expect(members.find((m) => m.modelId === 'gpt-4o#2')).toMatchObject({ model: 'gpt-4o' });
      expect(events.filter((e) => e.type === 'mixin.member.error')).toEqual([]);
      expect(events.find((e) => e.type === 'mixin.done')).toMatchObject({ modelCount: 3 });
      const saved = mockPrisma.message.create.mock.calls
        .map((c) => (c[0] as { data: Record<string, unknown> }).data)
        .find((d) => d.providerId === 'mixin') as { mixinMembers: Array<{ modelId: string }> };
      expect(saved.mixinMembers.map((m) => m.modelId)).toEqual(['gpt-4o', 'gpt-4o#2', 'gpt-4o#3']);
      const receipt = (
        events.find((e) => e.type === 'run.receipt') as {
          receipt: { models: Array<{ provider: string; modelId: string; seatId?: string }> };
        }
      ).receipt;
      const rows = receipt.models.map((m) => `${m.provider}:${m.seatId ?? m.modelId}`);
      expect(rows).toEqual(
        expect.arrayContaining(['openai:gpt-4o', 'openai:gpt-4o#2', 'openai:gpt-4o#3'])
      );
    });
  });

  describe('POST /chat/mixin', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.providerConfig.findMany.mockResolvedValue([
        {
          id: 'config-1',
          providerId: 'openai',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key',
          isActive: true,
        },
        {
          id: 'config-2',
          providerId: 'deepseek',
          userId: 'test-user',
          encryptedApiKey: 'enc:test-api-key-2',
          isActive: true,
        },
      ]);
      mockPrisma.activeModelsConfig.findMany.mockResolvedValue([]);
      mockPrisma.conversation.create.mockResolvedValue({ id: 'mixin-conv', userId: 'test-user' });
      mockPrisma.message.create.mockResolvedValue({ id: 'mixin-msg' });
    });

    it('runs independent model calls plus one synthesis, and streams the final Mixin answer', async () => {
      const res = await request(app)
        .post('/chat/mixin')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Combine perspectives' }] });

      expect(res.status).toBe(200);
      const events = parseSSE(res.text);
      expect(events.find((event) => event.type === 'mixin.start')).toMatchObject({
        modelCount: 2,
        totalEligibleCount: 2,
        capped: false,
      });
      expect(
        events.some((event) => typeof event.token === 'string' && event.token.length > 0)
      ).toBe(true);
      expect(events.find((event) => event.type === 'mixin.done')).toMatchObject({ modelCount: 2 });
      expect(events.at(-1)).toMatchObject({ conversationId: 'mixin-conv', isFinished: true });
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(3);
      expect(mockPrisma.message.create).toHaveBeenCalledTimes(2);
      // The receipt counts the two voices and the synthesis.
      const receipt = events.find((event) => event.type === 'run.receipt')?.receipt as {
        models: unknown[];
      };
      expect(receipt.models.length).toBeGreaterThanOrEqual(1);
      const saved = mockPrisma.message.create.mock.calls.at(-1)?.[0] as {
        data: { receipt?: unknown };
      };
      expect(saved.data.receipt).toEqual(receipt);
    });

    it('honors an active-model allow-list before starting Mixin', async () => {
      mockPrisma.activeModelsConfig.findMany.mockResolvedValue([
        { providerId: 'openai', modelIds: ['gpt-4o'] },
        { providerId: 'deepseek', modelIds: ['not-available'] },
      ]);

      const res = await request(app)
        .post('/chat/mixin')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'Only active models' }], preferences: {} });

      const events = parseSSE(res.text);
      expect(events.find((event) => event.type === 'mixin.start')).toMatchObject({ modelCount: 1 });
      expect(mockPrisma.usageEvent.create).toHaveBeenCalledTimes(2);
    });

    // REQ-10: defensive — see design.md decision 6. Reset the
    // per-provider mock after the test so it doesn't leak into the
    // other Mixin tests in this describe.
    it('keeps Mixin synthesis alive when one voice hits a quota error (2026-06-20 defensive)', async () => {
      vi.mocked(getProvider).mockImplementation((providerId: string) => {
        if (providerId === 'openai') {
          return {
            id: 'openai',
            name: 'OpenAI',
            chat: vi.fn(() =>
              Promise.reject(new Error('You exceeded your current quota, please check your plan.'))
            ),
            streamChat: vi.fn(),
          } as never;
        }
        // deepseek succeeds — drives both the parallel contribution and
        // the synthesis.
        return {
          id: 'deepseek',
          name: 'DeepSeek',
          chat: vi.fn(() =>
            Promise.resolve({
              content: 'DeepSeek surviving response.',
              model: 'deepseek-chat',
              provider: 'deepseek',
              tokensUsed: 10,
              inputTokens: 4,
              outputTokens: 6,
              latencyMs: 100,
            })
          ),
          streamChat: vi.fn(),
        } as never;
      });

      try {
        const res = await request(app)
          .post('/chat/mixin')
          .set({ ...authHeader, 'Content-Type': 'application/json' })
          .send({ messages: [{ role: 'user', content: 'Mix with quota voice' }] });

        expect(res.status).toBe(200);
        const events = parseSSE(res.text);

        // mixin.member.error emitted exactly once — for the openai voice.
        const memberErrors = events.filter((e) => e.type === 'mixin.member.error');
        expect(memberErrors.length).toBe(1);
        expect(String(memberErrors[0]?.modelId)).toBe('gpt-4o');

        // mixin.done carries the surviving count (1) — not the original 2.
        const mixinDone = events.find((e) => e.type === 'mixin.done');
        expect(mixinDone).toMatchObject({ modelCount: 1 });

        // The user gets a final answer (no turn.error).
        expect(events.some((e) => e.type === 'turn.error')).toBe(false);
        expect(events.some((e) => typeof e.token === 'string' && e.token.length > 0)).toBe(true);
      } finally {
        mockDefaultGetProvider();
      }
    });
  });

  // ─── Provider fallback selection ────────────────────────────────────────
  describe('POST /chat — fallback selection', () => {
    const authHeader = {
      Authorization: `Bearer ${TEST_TOKEN}`,
      'Content-Type': 'application/json',
    };

    it('falls back to a configured provider when the primary is not configured', async () => {
      // Primary (openai) has no key; fallback (anthropic) does.
      vi.mocked(route).mockReturnValueOnce({
        primary: { provider: 'openai', modelId: 'gpt-4o' } as never,
        fallbacks: [{ provider: 'anthropic', modelId: 'claude-3-5-sonnet-20241022' } as never],
      });
      mockPrisma.providerConfig.findUnique.mockImplementation(
        (args: { where: { userId_providerId: { providerId: string } } }) =>
          Promise.resolve(
            args.where.userId_providerId.providerId === 'anthropic'
              ? {
                  id: 'c2',
                  providerId: 'anthropic',
                  userId: 'test-user',
                  encryptedApiKey: 'enc:test-api-key',
                }
              : null
          )
      );
      mockPrisma.conversation.create.mockResolvedValue({ id: 'conv-1' });
      mockPrisma.message.create.mockResolvedValue({ id: 'msg-1' });

      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .send({ messages: [{ role: 'user', content: 'Hi' }] });

      expect(res.status).toBe(200);
    });

    it('returns 400 when neither primary nor fallbacks are configured', async () => {
      vi.mocked(route).mockReturnValueOnce({
        primary: { provider: 'openai', modelId: 'gpt-4o' } as never,
        fallbacks: [{ provider: 'anthropic', modelId: 'claude-3-5-sonnet-20241022' } as never],
      });
      mockPrisma.providerConfig.findUnique.mockResolvedValue(null);

      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .send({ messages: [{ role: 'user', content: 'Hi' }] });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('openai, anthropic');
    });

    it('returns 422 with a clear error when Auto can only pick completion-only models (Post-deploy #1)', async () => {
      // The router's defense-in-depth message — the API endpoint must map it
      // to a 422 with a user-facing explanation, not a 500 with the raw
      // string from the upstream provider.
      vi.mocked(route).mockImplementationOnce(() => {
        throw new Error('No capable chat models available for this request');
      });

      const res = await request(app)
        .post('/chat')
        .set(authHeader)
        .send({ messages: [{ role: 'user', content: 'hola' }] });

      expect(res.status).toBe(422);
      expect(res.body.error).toMatch(/chat/i);
      expect(res.body.error).not.toContain('v1/completions');
    });

    it('returns 422 in the same way on POST /chat/stream (Post-deploy #1)', async () => {
      // The router rejects Auto before SSE headers are even set on the
      // stream endpoint (the throw happens in the route setup, before
      // res.setHeader). The client gets a 422 with the same friendly
      // message the non-stream endpoint returns — it can show it before
      // it tries to read an event stream.
      vi.mocked(route).mockImplementationOnce(() => {
        throw new Error('No capable chat models available for this request');
      });

      const res = await request(app)
        .post('/chat/stream')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ messages: [{ role: 'user', content: 'hola' }] });

      expect(res.status).toBe(422);
      expect(res.body.error).toMatch(/chat/i);
    });
  });

  // ─── Google sign-in ─────────────────────────────────────────────────────
  describe('POST /auth/google', () => {
    const payload = {
      sub: 'g-12345',
      email: 'google@test.local',
      email_verified: true,
      name: 'Google User',
    };

    beforeEach(() => {
      gm.verifyIdToken.mockReset();
      mockPrisma.user.findUnique.mockReset();
      mockPrisma.user.create.mockReset();
      mockPrisma.user.update.mockReset();
    });

    it('creates a new user from a valid Google credential', async () => {
      gm.verifyIdToken.mockResolvedValueOnce({ getPayload: () => payload });
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'g-user-1',
        email: payload.email,
        name: payload.name,
      });

      const res = await request(app).post('/auth/google').send({ credential: 'fake-google-token' });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();
      expect(res.body.user.email).toBe('google@test.local');
      expect(res.body.user.name).toBe('Google User');
    });

    it('links Google to an existing email-password account', async () => {
      gm.verifyIdToken.mockResolvedValueOnce({ getPayload: () => payload });
      mockPrisma.user.findUnique.mockResolvedValueOnce(null);
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'existing',
        email: payload.email,
        googleId: null,
        name: null,
      });
      mockPrisma.user.update.mockResolvedValue({
        id: 'existing',
        email: payload.email,
        name: payload.name,
      });

      const res = await request(app).post('/auth/google').send({ credential: 'fake-google-token' });

      expect(res.status).toBe(200);
      expect(res.body.user.id).toBe('existing');
    });

    it('refuses to link Google to a password account never proven by OAuth (pre-hijack)', async () => {
      gm.verifyIdToken.mockResolvedValueOnce({ getPayload: () => payload });
      mockPrisma.user.findUnique.mockResolvedValueOnce(null);
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'squatter',
        email: payload.email,
        passwordHash: 'x',
        googleId: null,
        githubId: null,
        name: null,
      });
      mockPrisma.user.update.mockClear();

      const res = await request(app).post('/auth/google').send({ credential: 'fake-google-token' });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('link_requires_password');
      expect(res.body.token).toBeUndefined();
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });

    it('links Google to a password account already proven by GitHub', async () => {
      gm.verifyIdToken.mockResolvedValueOnce({ getPayload: () => payload });
      mockPrisma.user.findUnique.mockResolvedValueOnce(null);
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'existing',
        email: payload.email,
        passwordHash: 'x',
        googleId: null,
        githubId: '42',
        name: null,
      });
      mockPrisma.user.update.mockResolvedValue({
        id: 'existing',
        email: payload.email,
        name: payload.name,
      });

      const res = await request(app).post('/auth/google').send({ credential: 'fake-google-token' });

      expect(res.status).toBe(200);
      expect(res.body.user.id).toBe('existing');
    });

    it('returns 401 for invalid token', async () => {
      gm.verifyIdToken.mockRejectedValueOnce(new Error('invalid token'));
      const res = await request(app).post('/auth/google').send({ credential: 'bad-token' });
      expect(res.status).toBe(401);
    });

    it('returns 401 when email is not verified', async () => {
      gm.verifyIdToken.mockResolvedValueOnce({
        getPayload: () => ({ ...payload, email_verified: false }),
      });
      const res = await request(app).post('/auth/google').send({ credential: 'fake-google-token' });
      expect(res.status).toBe(401);
    });

    it('returns 400 when credential field is missing', async () => {
      const res = await request(app).post('/auth/google').send({});
      expect(res.status).toBe(400);
    });
  });

  // ─── GitHub sign-in (Authorization Code flow) ───────────────────────────
  describe('GET /auth/github', () => {
    const ORIGINAL_GH_ID = process.env.GITHUB_CLIENT_ID;
    const ORIGINAL_GH_SECRET = process.env.GITHUB_CLIENT_SECRET;

    beforeEach(() => {
      process.env.GITHUB_CLIENT_ID = 'test-gh-client-id';
      process.env.GITHUB_CLIENT_SECRET = 'test-gh-client-secret';
    });

    afterEach(() => {
      if (ORIGINAL_GH_ID === undefined) delete process.env.GITHUB_CLIENT_ID;
      else process.env.GITHUB_CLIENT_ID = ORIGINAL_GH_ID;
      if (ORIGINAL_GH_SECRET === undefined) delete process.env.GITHUB_CLIENT_SECRET;
      else process.env.GITHUB_CLIENT_SECRET = ORIGINAL_GH_SECRET;
    });

    it('returns 503 when GITHUB_CLIENT_ID is unset', async () => {
      delete process.env.GITHUB_CLIENT_ID;
      const res = await request(app).get('/auth/github');
      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/not configured/);
    });

    it('302 redirects to github.com with state cookie set', async () => {
      const res = await request(app).get('/auth/github');

      expect(res.status).toBe(302);
      expect(res.headers.location).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?/);
      const setCookie = res.headers['set-cookie'];
      expect(setCookie).toBeDefined();
      const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
      const stateCookie = cookies.find((c: string) => c.startsWith('github_oauth_state='));
      expect(stateCookie).toBeDefined();
      expect(stateCookie).toMatch(/HttpOnly/);
      expect(stateCookie).toMatch(/Path=\/auth/);

      // When the API is served behind a /api proxy prefix, the state cookie must
      // follow REFRESH_COOKIE_PATH so the browser sends it on /api/auth/github/callback.
      const originalPath = process.env.REFRESH_COOKIE_PATH;
      process.env.REFRESH_COOKIE_PATH = '/api/auth';
      const proxiedRes = await request(app).get('/auth/github');
      const proxiedCookies = Array.isArray(proxiedRes.headers['set-cookie'])
        ? proxiedRes.headers['set-cookie']
        : [proxiedRes.headers['set-cookie']];
      const proxiedStateCookie = proxiedCookies.find((c: string) =>
        c.startsWith('github_oauth_state=')
      );
      expect(proxiedStateCookie).toMatch(/Path=\/api\/auth/);
      if (originalPath === undefined) delete process.env.REFRESH_COOKIE_PATH;
      else process.env.REFRESH_COOKIE_PATH = originalPath;
      // Pull the state value out and verify it matches the redirect URL.
      const stateValue = stateCookie!.split(';')[0].split('=')[1];
      expect(res.headers.location).toContain(`state=${stateValue}`);
      // The redirect URL must carry the configured client_id and the /user:email scope.
      expect(res.headers.location).toContain('client_id=test-gh-client-id');
      expect(res.headers.location).toContain('scope=user%3Aemail');
    });
  });

  describe('GET /auth/github/callback', () => {
    const ORIGINAL_GH_ID = process.env.GITHUB_CLIENT_ID;
    const ORIGINAL_GH_SECRET = process.env.GITHUB_CLIENT_SECRET;

    beforeEach(() => {
      process.env.GITHUB_CLIENT_ID = 'test-gh-client-id';
      process.env.GITHUB_CLIENT_SECRET = 'test-gh-client-secret';
      mockPrisma.user.findUnique.mockReset();
      mockPrisma.user.create.mockReset();
      mockPrisma.user.update.mockReset();
      vi.restoreAllMocks();
    });

    afterEach(() => {
      if (ORIGINAL_GH_ID === undefined) delete process.env.GITHUB_CLIENT_ID;
      else process.env.GITHUB_CLIENT_ID = ORIGINAL_GH_ID;
      if (ORIGINAL_GH_SECRET === undefined) delete process.env.GITHUB_CLIENT_SECRET;
      else process.env.GITHUB_CLIENT_SECRET = ORIGINAL_GH_SECRET;
    });

    function setupGitHubFetchMock(opts: {
      token?: { ok: boolean; access_token?: string; error?: string };
      user: { id: number; login: string; name: string | null; email: string | null };
    }): void {
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url === 'https://github.com/login/oauth/access_token') {
          return new Response(
            JSON.stringify(
              opts.token?.ok
                ? {
                    access_token: opts.token.access_token,
                    token_type: 'bearer',
                    scope: 'user:email',
                  }
                : { error: opts.token?.error ?? 'bad_code' }
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://github.com/user') {
          return new Response(JSON.stringify(opts.user), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);
    }

    it('returns 400 when code is missing', async () => {
      const res = await request(app).get('/auth/github/callback?state=abc');
      expect(res.status).toBe(400);
      expect(res.headers['content-type']).toMatch(/html/);
      expect(res.text).toContain('oauth-error');
    });

    it('returns 401 when state cookie is missing', async () => {
      const res = await request(app).get('/auth/github/callback?code=foo&state=abc');
      expect(res.status).toBe(401);
      expect(res.text).toContain('Invalid OAuth state');
    });

    it('returns 401 when state cookie does not match query state', async () => {
      const res = await request(app)
        .get('/auth/github/callback?code=foo&state=other')
        .set('Cookie', 'github_oauth_state=expected');
      expect(res.status).toBe(401);
      expect(res.text).toContain('Invalid OAuth state');
    });

    it('creates a new user via githubId and returns a JWT in the HTML', async () => {
      setupGitHubFetchMock({
        token: { ok: true, access_token: 'gho_test' },
        user: { id: 99999, login: 'octocat', name: 'Octo Cat', email: '[email protected]' },
      });
      mockPrisma.user.findUnique
        .mockResolvedValueOnce(null) // by githubId
        .mockResolvedValueOnce(null); // by email
      mockPrisma.user.create.mockResolvedValue({
        id: 'gh-user-1',
        email: '[email protected]',
        name: 'Octo Cat',
      });

      const res = await request(app)
        .get('/auth/github/callback?code=valid-code&state=mystate')
        .set('Cookie', 'github_oauth_state=mystate');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/html/);
      expect(res.text).toContain('oauth-success');
      // The postMessage payload must include the JWT (signToken returns
      // `xxx.yyy.zzz` with the JWT in the middle segment). The frontend
      // reads it via `event.data.token` and stores it.
      expect(res.text).toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
      // Refresh cookie issued.
      const cookies = res.headers['set-cookie'];
      const cookiesArr = Array.isArray(cookies) ? cookies : [cookies];
      expect(cookiesArr.find((c: string) => c.startsWith('refreshToken='))).toBeDefined();
      // State cookie cleared.
      expect(cookiesArr.find((c: string) => c.startsWith('github_oauth_state=;'))).toBeDefined();
    });

    it('refuses to link GitHub to a password account never proven by OAuth (pre-hijack)', async () => {
      setupGitHubFetchMock({
        token: { ok: true, access_token: 'gho_test' },
        user: { id: 99999, login: 'octocat', name: 'Octo Cat', email: '[email protected]' },
      });
      mockPrisma.user.findUnique
        .mockResolvedValueOnce(null) // by githubId
        .mockResolvedValueOnce({
          id: 'existing',
          email: '[email protected]',
          passwordHash: 'x',
          googleId: null,
          githubId: null,
          name: null,
        });
      mockPrisma.user.update.mockClear();
      mockPrisma.user.update.mockResolvedValue({
        id: 'existing',
        email: '[email protected]',
        name: 'Octo Cat',
      });

      const res = await request(app)
        .get('/auth/github/callback?code=valid-code&state=mystate')
        .set('Cookie', 'github_oauth_state=mystate');

      expect(res.status).toBe(409);
      expect(res.text).toContain('oauth-error');
      expect(res.text).not.toContain('oauth-success');
    });

    it('links GitHub to an existing account without a password (proven elsewhere)', async () => {
      setupGitHubFetchMock({
        token: { ok: true, access_token: 'gho_test' },
        user: { id: 99999, login: 'octocat', name: 'Octo Cat', email: '[email protected]' },
      });
      mockPrisma.user.findUnique
        .mockResolvedValueOnce(null) // by githubId
        .mockResolvedValueOnce({
          id: 'existing',
          email: '[email protected]',
          passwordHash: null,
          googleId: 'g-1',
          githubId: null,
          name: null,
        });
      mockPrisma.user.update.mockResolvedValue({
        id: 'existing',
        email: '[email protected]',
        name: 'Octo Cat',
      });

      const res = await request(app)
        .get('/auth/github/callback?code=valid-code&state=mystate')
        .set('Cookie', 'github_oauth_state=mystate');

      expect(res.status).toBe(200);
      expect(res.text).toContain('oauth-success');
    });

    it('returns 401 when GitHub user has no email and no verified primary in /emails', async () => {
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url === 'https://github.com/login/oauth/access_token') {
          return new Response(JSON.stringify({ access_token: 'gho_test', token_type: 'bearer' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === 'https://github.com/user') {
          return new Response(
            JSON.stringify({ id: 1, login: 'private', name: null, email: null }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }
          );
        }
        if (url === 'https://api.github.com/user/emails') {
          return new Response('[]', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);

      const res = await request(app)
        .get('/auth/github/callback?code=valid-code&state=mystate')
        .set('Cookie', 'github_oauth_state=mystate');

      expect(res.status).toBe(401);
      expect(res.text).toContain('email not verified');
    });
  });

  describe('POST /providers — options validation', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      // Provider ID validation passes when cache is null (no models.dev data loaded)
      mockPrisma.providerConfig.upsert.mockResolvedValue({
        id: 'config-1',
        providerId: 'openai',
        maskedKey: 'sk-a...bcde',
        isActive: true,
        options: null,
      });
    });

    it('accepts valid provider with no options', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({ providerId: 'openai', apiKey: 'sk-test123456789' });
      expect(res.status).toBe(201);
    });

    it('accepts valid public HTTPS baseURL', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({ baseURL: 'https://api.openai.com/v1' }),
        });
      expect(res.status).toBe(201);
    });

    it('accepts localhost for local LLMs', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({ baseURL: 'http://localhost:11434/v1' }),
        });
      expect(res.status).toBe(201);
    });

    it('accepts valid allowlisted headers', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({
            baseURL: 'https://api.openai.com/v1',
            headers: { 'HTTP-Referer': 'https://myapp.com', 'X-Title': 'MyApp' },
          }),
        });
      expect(res.status).toBe(201);
    });

    it('accepts valid apiEndpoint path', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({
            baseURL: 'https://api.openai.com/v1',
            apiEndpoint: '/v1/chat/completions',
          }),
        });
      expect(res.status).toBe(201);
    });

    it('rejects http:// non-localhost URL (SSRF protection)', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({ baseURL: 'http://evil.com' }),
        });
      expect(res.status).toBe(400);
    });

    it('rejects private IP baseURL (SSRF protection)', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({ baseURL: 'https://10.0.0.1/api' }),
        });
      expect(res.status).toBe(400);
    });

    it('rejects AWS metadata endpoint (SSRF protection)', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({ baseURL: 'http://169.254.169.254/latest/meta-data/' }),
        });
      expect(res.status).toBe(400);
    });

    it('rejects GCP metadata hostname', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({ baseURL: 'https://metadata.google.internal' }),
        });
      expect(res.status).toBe(400);
    });

    it('rejects 127.0.0.1 (non-localhost loopback SSRF)', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({ baseURL: 'https://127.0.0.1:8080' }),
        });
      expect(res.status).toBe(400);
    });

    it('rejects non-allowlisted custom header', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({
            baseURL: 'https://api.openai.com/v1',
            headers: { 'X-Evil-Header': 'injected' },
          }),
        });
      expect(res.status).toBe(400);
    });

    it('rejects Host header injection', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({
            baseURL: 'https://api.openai.com/v1',
            headers: { Host: 'evil.com' },
          }),
        });
      expect(res.status).toBe(400);
    });

    it('rejects apiEndpoint with path traversal', async () => {
      const res = await request(app)
        .post('/providers')
        .set(authHeader)
        .send({
          providerId: 'openai',
          apiKey: 'sk-test123456789',
          options: JSON.stringify({
            baseURL: 'https://api.openai.com/v1',
            apiEndpoint: '/../admin/secret',
          }),
        });
      expect(res.status).toBe(400);
    });

    it('rejects invalid options JSON', async () => {
      const res = await request(app).post('/providers').set(authHeader).send({
        providerId: 'openai',
        apiKey: 'sk-test123456789',
        options: 'not-json',
      });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /providers/test-connection', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.providerConfig.findUnique.mockResolvedValue({
        id: 'config-1',
        providerId: 'openai',
        userId: 'test-user',
        encryptedApiKey: 'enc:test-api-key',
        isActive: true,
        options: null,
      });
    });

    it('returns success when provider responds', async () => {
      const res = await request(app)
        .post('/providers/test-connection')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ providerId: 'openai' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('returns 400 when providerId is missing', async () => {
      const res = await request(app)
        .post('/providers/test-connection')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('providerId required');
    });

    it('returns 400 when provider is not configured and no apiKey given', async () => {
      mockPrisma.providerConfig.findUnique.mockResolvedValue(null);

      const res = await request(app)
        .post('/providers/test-connection')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ providerId: 'openai' });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('not configured');
    });

    it('returns 502 when provider call fails', async () => {
      vi.mocked(getProvider).mockReturnValueOnce({
        chat: vi.fn(() => Promise.reject(new Error('API key invalid'))),
        getCapabilities: vi.fn(() => [{ modelId: 'gpt-4o' }]),
      } as never);

      const res = await request(app)
        .post('/providers/test-connection')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ providerId: 'openai' });

      expect(res.status).toBe(502);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toBe('API key invalid');
    });
  });

  describe('GET /providers/health', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      // The cache is a process-wide singleton — clear it so each test probes fresh.
      providerHealthCache.clear();
      // Connected providers lookup for the route.
      mockPrisma.providerConfig.findMany.mockResolvedValue([{ providerId: 'openai' }]);
      // Config lookup performed by the health checker for each provider.
      mockPrisma.providerConfig.findUnique.mockResolvedValue({
        id: 'config-1',
        providerId: 'openai',
        userId: 'test-user',
        encryptedApiKey: 'enc:test-api-key',
        isActive: true,
        options: null,
      });
    });

    it('returns ok:true for a reachable connected provider', async () => {
      const res = await request(app).get('/providers/health').set(authHeader);

      expect(res.status).toBe(200);
      expect(res.body.health.openai.ok).toBe(true);
      expect(typeof res.body.health.openai.checkedAt).toBe('number');
    });

    it('returns ok:false with the error when a provider probe fails', async () => {
      vi.mocked(getProvider).mockReturnValueOnce({
        chat: vi.fn(() => Promise.reject(new Error('API key invalid'))),
        getCapabilities: vi.fn(() => [{ modelId: 'gpt-4o' }]),
      } as never);

      const res = await request(app).get('/providers/health').set(authHeader);

      expect(res.status).toBe(200);
      expect(res.body.health.openai.ok).toBe(false);
      expect(res.body.health.openai.error).toBe('API key invalid');
    });

    it('returns an empty map when the user has no connected providers', async () => {
      mockPrisma.providerConfig.findMany.mockResolvedValue([]);

      const res = await request(app).get('/providers/health').set(authHeader);

      expect(res.status).toBe(200);
      expect(res.body.health).toEqual({});
    });

    it('requires authentication', async () => {
      const res = await request(app).get('/providers/health');
      expect(res.status).toBe(401);
    });
  });

  // ─── Council config CRUD ────────────────────────────────────────────────
  describe('Council config endpoints', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    beforeEach(() => {
      mockPrisma.councilConfig.findUnique.mockReset();
      mockPrisma.councilConfig.upsert.mockReset();
      mockPrisma.councilConfig.deleteMany.mockReset();
    });

    it('GET /council/config returns 204 when no config exists', async () => {
      mockPrisma.councilConfig.findUnique.mockResolvedValue(null);

      const res = await request(app).get('/council/config').set(authHeader);

      expect(res.status).toBe(204);
    });

    it('GET /council/config returns config when it exists', async () => {
      mockPrisma.councilConfig.findUnique.mockResolvedValue({
        id: 'cc-1',
        userId: 'test-user',
        modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat'],
        mode: 'manual',
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-02'),
      });

      const res = await request(app).get('/council/config').set(authHeader);

      expect(res.status).toBe(200);
      expect(res.body.mode).toBe('manual');
      expect(res.body.modelIds).toEqual(['openai:gpt-4o', 'deepseek:deepseek-chat']);
    });

    it('PUT /council/config creates config when none exists', async () => {
      mockPrisma.councilConfig.upsert.mockResolvedValue({
        id: 'cc-1',
        userId: 'test-user',
        modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat'],
        mode: 'manual',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res = await request(app)
        .put('/council/config')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat'], mode: 'manual' });

      expect(res.status).toBe(200);
      expect(res.body.modelIds).toEqual(['openai:gpt-4o', 'deepseek:deepseek-chat']);
      expect(res.body.mode).toBe('manual');
    });

    it('PUT /council/config returns 400 for invalid body', async () => {
      const res = await request(app)
        .put('/council/config')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ modelIds: ['openai:gpt-4o'], mode: 'manual' });

      expect(res.status).toBe(400);
    });

    it('PUT /council/config returns 400 for malformed modelIds', async () => {
      const res = await request(app)
        .put('/council/config')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ modelIds: ['bad-format'], mode: 'manual' });

      expect(res.status).toBe(400);
    });

    it('PUT /council/config returns 400 when fewer than 2 modelIds', async () => {
      const res = await request(app)
        .put('/council/config')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({ modelIds: ['openai:gpt-4o'], mode: 'manual' });

      expect(res.status).toBe(400);
    });

    it('PUT /council/config returns 400 when more than 8 modelIds', async () => {
      const res = await request(app)
        .put('/council/config')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          modelIds: Array.from({ length: 9 }, (_, i) => `openai:model-${i}`),
          mode: 'manual',
        });

      expect(res.status).toBe(400);
    });

    it('PUT /council/config updates existing config', async () => {
      mockPrisma.councilConfig.upsert.mockResolvedValue({
        id: 'cc-1',
        userId: 'test-user',
        modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat', 'anthropic:claude-3-sonnet'],
        mode: 'manual',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res = await request(app)
        .put('/council/config')
        .set({ ...authHeader, 'Content-Type': 'application/json' })
        .send({
          modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat', 'anthropic:claude-3-sonnet'],
          mode: 'manual',
        });

      expect(res.status).toBe(200);
      expect(res.body.modelIds).toEqual([
        'openai:gpt-4o',
        'deepseek:deepseek-chat',
        'anthropic:claude-3-sonnet',
      ]);
      expect(res.body.mode).toBe('manual');
    });

    it('DELETE /council/config returns 204', async () => {
      mockPrisma.councilConfig.deleteMany.mockResolvedValue({ count: 1 });

      const res = await request(app).delete('/council/config').set(authHeader);

      expect(res.status).toBe(204);
    });

    it('council config endpoints require auth', async () => {
      const getRes = await request(app).get('/council/config');
      expect(getRes.status).toBe(401);

      const putRes = await request(app)
        .put('/council/config')
        .send({ modelIds: ['openai:gpt-4o', 'deepseek:deepseek-chat'], mode: 'manual' });
      expect(putRes.status).toBe(401);

      const delRes = await request(app).delete('/council/config');
      expect(delRes.status).toBe(401);
    });
  });

  describe('DELETE /conversations/:id (soft delete)', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    it('soft-deletes a conversation the user owns', async () => {
      mockPrisma.conversation.findFirst.mockResolvedValue({
        id: 'conv-1',
        userId: 'test-user',
        deletedAt: null,
      });
      mockPrisma.conversation.update.mockResolvedValue({ id: 'conv-1', deletedAt: new Date() });

      const res = await request(app).delete('/conversations/conv-1').set(authHeader);

      expect(res.status).toBe(204);
      // Ownership + not-already-deleted is enforced in the query.
      expect(mockPrisma.conversation.findFirst).toHaveBeenCalledWith({
        where: { id: 'conv-1', userId: 'test-user', deletedAt: null },
      });
      // Soft delete = stamp deletedAt, never a physical delete.
      expect(mockPrisma.conversation.update).toHaveBeenCalledWith({
        where: { id: 'conv-1' },
        data: { deletedAt: expect.any(Date) },
      });
    });

    it("returns 404 (not 403) when deleting another user's conversation", async () => {
      mockPrisma.conversation.findFirst.mockResolvedValue(null); // userId mismatch → not found

      const res = await request(app)
        .delete('/conversations/conv-1')
        .set({ Authorization: `Bearer ${TEST_TOKEN_2}` });

      expect(res.status).toBe(404);
      expect(mockPrisma.conversation.update).not.toHaveBeenCalled();
    });

    it('excludes soft-deleted conversations from the list', async () => {
      mockPrisma.conversation.findMany.mockResolvedValue([]);

      const res = await request(app).get('/conversations').set(authHeader);

      expect(res.status).toBe(200);
      expect(mockPrisma.conversation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'test-user', deletedAt: null } })
      );
    });
  });

  describe('PATCH /conversations/:id (rename)', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    it('renames a conversation the user owns', async () => {
      mockPrisma.conversation.findFirst.mockResolvedValue({
        id: 'conv-1',
        userId: 'test-user',
        title: 'Old title',
        deletedAt: null,
      });
      mockPrisma.conversation.update.mockResolvedValue({ id: 'conv-1', title: 'New title' });

      const res = await request(app)
        .patch('/conversations/conv-1')
        .set(authHeader)
        .send({ title: 'New title' });

      expect(res.status).toBe(200);
      expect(res.body.title).toBe('New title');
      expect(mockPrisma.conversation.findFirst).toHaveBeenCalledWith({
        where: { id: 'conv-1', userId: 'test-user', deletedAt: null },
      });
      expect(mockPrisma.conversation.update).toHaveBeenCalledWith({
        where: { id: 'conv-1' },
        data: { title: 'New title' },
      });
    });

    it("returns 404 when renaming another user's conversation", async () => {
      mockPrisma.conversation.findFirst.mockResolvedValue(null);

      const res = await request(app)
        .patch('/conversations/conv-1')
        .set({ Authorization: `Bearer ${TEST_TOKEN_2}` })
        .send({ title: 'Hijack' });

      expect(res.status).toBe(404);
      expect(mockPrisma.conversation.update).not.toHaveBeenCalled();
    });

    it('rejects an empty title with 400', async () => {
      const res = await request(app)
        .patch('/conversations/conv-1')
        .set(authHeader)
        .send({ title: '' });

      expect(res.status).toBe(400);
      expect(mockPrisma.conversation.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('PUT /conversations/messages/:messageId/feedback (router learning)', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    it('persists the thumbs on the message and moves the aggregate without user identity', async () => {
      mockPrisma.message.findFirst.mockResolvedValue({
        id: 'msg-1',
        feedback: null,
        providerId: 'anthropic',
        modelId: 'claude-haiku-5-5',
        routedTask: 'documents',
      });
      mockPrisma.message.update.mockResolvedValue({});
      mockPrisma.$executeRawUnsafe.mockResolvedValue(1);

      const res = await request(app)
        .put('/conversations/messages/msg-1/feedback')
        .set(authHeader)
        .send({ value: 'down' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: 'msg-1', feedback: 'down' });
      expect(mockPrisma.message.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'msg-1',
            conversation: { userId: 'test-user', deletedAt: null },
          }),
        })
      );
      expect(mockPrisma.message.update).toHaveBeenCalledWith({
        where: { id: 'msg-1' },
        data: { feedback: 'down' },
      });
      const args = mockPrisma.$executeRawUnsafe.mock.calls.at(-1) as unknown[];
      expect(args.slice(2, 5)).toEqual(['anthropic', 'claude-haiku-5-5', 'documents']);
      expect(args).not.toContain('test-user');
      // thumbsDown is the 6th counter.
      expect(args.slice(5)).toEqual([0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
    });

    it('does not touch the aggregate when the user picked the model (no routed task)', async () => {
      mockPrisma.message.findFirst.mockResolvedValue({
        id: 'msg-2',
        feedback: null,
        providerId: 'openai',
        modelId: 'gpt-6-luna',
        routedTask: null,
      });
      mockPrisma.message.update.mockResolvedValue({});
      mockPrisma.$executeRawUnsafe.mockClear();

      const res = await request(app)
        .put('/conversations/messages/msg-2/feedback')
        .set(authHeader)
        .send({ value: 'up' });

      expect(res.status).toBe(200);
      expect(mockPrisma.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it("returns 404 for another user's message and 400 for a bad value", async () => {
      mockPrisma.message.findFirst.mockResolvedValue(null);
      const missing = await request(app)
        .put('/conversations/messages/msg-x/feedback')
        .set(authHeader)
        .send({ value: 'up' });
      expect(missing.status).toBe(404);

      const bad = await request(app)
        .put('/conversations/messages/msg-x/feedback')
        .set(authHeader)
        .send({ value: 'meh' });
      expect(bad.status).toBe(400);
    });
  });

  describe('POST /conversations/:id/retitle (P.3)', () => {
    const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

    it('regenerates the title for a conversation the user owns', async () => {
      mockPrisma.conversation.findFirst.mockResolvedValue({
        id: 'conv-1',
        userId: 'test-user',
        title: 'Hola',
        deletedAt: null,
        messages: [
          { role: 'user', content: '¿Cuál es la capital de Francia?', createdAt: new Date() },
          { role: 'assistant', content: 'La capital de Francia es París.', createdAt: new Date() },
        ],
      });
      mockPrisma.providerConfig.findUnique.mockResolvedValue({
        id: 'config-1',
        providerId: 'openai',
        userId: 'test-user',
        encryptedApiKey: 'enc:test-api-key',
      });
      mockPrisma.conversation.update.mockResolvedValue({
        id: 'conv-1',
        title: 'Capital de Francia',
      });

      const res = await request(app).post('/conversations/conv-1/retitle').set(authHeader);

      expect(res.status).toBe(200);
      expect(res.body.title).toBe('Capital de Francia');
      // The generated (non-empty) title is what gets persisted.
      const updateCall = mockPrisma.conversation.update.mock.calls.at(-1);
      expect(updateCall?.[0].data.title).toBeTruthy();
    });

    it("returns 404 when retitling another user's conversation", async () => {
      mockPrisma.conversation.findFirst.mockResolvedValue(null);

      const res = await request(app)
        .post('/conversations/conv-1/retitle')
        .set({ Authorization: `Bearer ${TEST_TOKEN_2}` });

      expect(res.status).toBe(404);
      expect(mockPrisma.conversation.update).not.toHaveBeenCalled();
    });

    it('returns 400 when the conversation has no assistant exchange yet', async () => {
      mockPrisma.conversation.findFirst.mockResolvedValue({
        id: 'conv-1',
        userId: 'test-user',
        title: 'Hola',
        deletedAt: null,
        messages: [{ role: 'user', content: 'Solo un saludo', createdAt: new Date() }],
      });

      const res = await request(app).post('/conversations/conv-1/retitle').set(authHeader);

      expect(res.status).toBe(400);
      expect(mockPrisma.conversation.update).not.toHaveBeenCalled();
    });
  });

  describe('Refresh token flow (httpOnly cookie)', () => {
    it('login sets an httpOnly refresh cookie and persists its hash', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'login@example.com',
        passwordHash: 'hashed-password',
      });

      const res = await request(app).post('/auth/login').send({
        email: 'login@example.com',
        password: 'password123',
      });

      expect(res.status).toBe(200);
      const setCookie = res.headers['set-cookie']?.[0] ?? '';
      expect(setCookie).toContain('refreshToken=');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Path=/auth');
      // Hash persisted, raw never stored.
      expect(mockPrisma.refreshToken.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ userId: 'user-1', tokenHash: expect.any(String) }),
        })
      );
      expect(mockPrisma.refreshToken.create).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ tokenHash: 'refreshtoken-raw' }),
        })
      );
    });

    it('POST /auth/refresh with a valid cookie returns a new access token and rotates', async () => {
      mockPrisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-1',
        userId: 'user-1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'u@example.com',
        name: 'U',
      });

      const res = await request(app)
        .post('/auth/refresh')
        .set('Cookie', 'refreshToken=some-raw-token');

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();
      // Rotation: old token revoked + a brand-new one issued.
      expect(mockPrisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'rt-1' },
        data: { revokedAt: expect.any(Date), lastSeenAt: expect.any(Date) },
      });
      expect(mockPrisma.refreshToken.create).toHaveBeenCalled();
      const setCookie = res.headers['set-cookie']?.[0] ?? '';
      expect(setCookie).toContain('refreshToken=');
    });

    it('POST /auth/refresh without a cookie returns 401', async () => {
      const res = await request(app).post('/auth/refresh');
      expect(res.status).toBe(401);
      expect(mockPrisma.refreshToken.update).not.toHaveBeenCalled();
    });

    it('POST /auth/refresh with a revoked token returns 401 and does not rotate', async () => {
      mockPrisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-2',
        userId: 'user-1',
        revokedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      });

      const res = await request(app)
        .post('/auth/refresh')
        .set('Cookie', 'refreshToken=revoked-token');

      expect(res.status).toBe(401);
      expect(mockPrisma.refreshToken.update).not.toHaveBeenCalled();
    });

    it('POST /auth/logout revokes the token and clears the cookie', async () => {
      const res = await request(app)
        .post('/auth/logout')
        .set('Cookie', 'refreshToken=some-raw-token');

      expect(res.status).toBe(204);
      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ revokedAt: null }),
          data: { revokedAt: expect.any(Date) },
        })
      );
      const setCookie = res.headers['set-cookie']?.[0] ?? '';
      expect(setCookie).toContain('refreshToken=;');
    });
  });
});

describe('GET /usage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns aggregated usage data for authenticated user', async () => {
    mockPrisma.usageEvent.groupBy.mockResolvedValue([
      {
        providerId: 'openai',
        modelId: 'gpt-4o',
        _sum: { inputTokens: 1000, outputTokens: 2000 },
        _count: { id: 5 },
        _avg: { latencyMs: 250 },
      },
      {
        providerId: 'anthropic',
        modelId: 'claude-3-5-sonnet-20241022',
        _sum: { inputTokens: 500, outputTokens: 800 },
        _count: { id: 3 },
        _avg: { latencyMs: 300 },
      },
    ]);

    const res = await request(app).get('/usage').set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.period).toBe('all');
    expect(res.body.rows).toHaveLength(2);
    expect(res.body.rows[0]).toMatchObject({
      providerId: 'openai',
      modelId: 'gpt-4o',
      inputTokens: 1000,
      outputTokens: 2000,
      totalTokens: 3000,
      requestCount: 5,
      avgLatencyMs: 250,
    });
    expect(res.body.totals).toMatchObject({
      inputTokens: 1500,
      outputTokens: 2800,
      totalTokens: 4300,
      totalRequests: 8,
    });
    expect(res.body.insights).toBeInstanceOf(Array);
    expect(res.body.insights.length).toBeGreaterThanOrEqual(2);
    expect(res.body.insights[0]).toContain('是你最常使用的模型');
    expect(mockPrisma.usageEvent.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['providerId', 'modelId'],
        where: expect.objectContaining({
          userId: 'test-user',
        }),
      })
    );
    expect(mockPrisma.message.groupBy).not.toHaveBeenCalled();
  });

  it('returns Spanish usage insights only when requested', async () => {
    mockPrisma.usageEvent.groupBy.mockResolvedValue([
      {
        providerId: 'openai',
        modelId: 'gpt-4o',
        _sum: { inputTokens: 1000, outputTokens: 2000 },
        _count: { id: 5 },
        _avg: { latencyMs: 250 },
      },
    ]);

    const res = await request(app)
      .get('/usage?lang=es')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.insights[0]).toContain('es tu modelo más usado');
  });

  it('returns empty result when user has no usage events', async () => {
    mockPrisma.usageEvent.groupBy.mockResolvedValue([]);

    const res = await request(app).get('/usage').set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual([]);
    expect(res.body.totals).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      totalRequests: 0,
      totalCostUsd: 0,
      avgLatencyMs: 0,
    });
    expect(res.body.insights).toEqual([]);
  });

  it('filters by period=30d', async () => {
    mockPrisma.usageEvent.groupBy.mockResolvedValue([
      {
        providerId: 'openai',
        modelId: 'gpt-4o',
        _sum: { inputTokens: 100, outputTokens: 200 },
        _count: { id: 1 },
        _avg: { latencyMs: 200 },
      },
    ]);

    const res = await request(app)
      .get('/usage?period=30d')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.period).toBe('30d');
    expect(mockPrisma.usageEvent.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'test-user',
          createdAt: expect.any(Object),
        }),
      })
    );
  });

  it('returns 401 without auth token', async () => {
    const res = await request(app).get('/usage');
    expect(res.status).toBe(401);
  });

  it('GET /usage/heatmap returns daily token totals for the user (period=6m default)', async () => {
    const today = new Date();
    const todayStr = today.toISOString().slice(0, 10);
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().slice(0, 10);

    mockPrisma.$queryRawUnsafe.mockResolvedValueOnce([
      { day: new Date(`${todayStr}T00:00:00.000Z`), tokens: BigInt(1234) },
      { day: new Date(`${yesterdayStr}T00:00:00.000Z`), tokens: BigInt(0) },
    ]);

    const res = await request(app)
      .get('/usage/heatmap')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.period).toBe('6m');
    expect(Array.isArray(res.body.days)).toBe(true);
    expect(res.body.days).toHaveLength(180);
    expect(res.body.days[res.body.days.length - 1].date).toBe(todayStr);
    expect(res.body.days[res.body.days.length - 1].tokens).toBe(1234);
    expect(res.body.totalTokens).toBe(1234);
    expect(res.body.peakTokens).toBe(1234);
    expect(res.body.activeDays).toBe(1);
  });

  it('GET /usage/heatmap respects period=3m and period=12m', async () => {
    mockPrisma.$queryRawUnsafe.mockResolvedValueOnce([]);

    const res3 = await request(app)
      .get('/usage/heatmap?period=3m')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);
    expect(res3.body.days).toHaveLength(90);

    mockPrisma.$queryRawUnsafe.mockResolvedValueOnce([]);
    const res12 = await request(app)
      .get('/usage/heatmap?period=12m')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);
    expect(res12.body.days).toHaveLength(365);
  });

  it('calculates estimated cost using static pricing', async () => {
    mockPrisma.usageEvent.groupBy.mockResolvedValue([
      {
        providerId: 'openai',
        modelId: 'gpt-4o',
        _sum: { inputTokens: 100000, outputTokens: 200000 },
        _count: { id: 10 },
        _avg: { latencyMs: 300 },
      },
    ]);

    const res = await request(app).get('/usage').set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    const row = res.body.rows[0];
    // Cost = (100000 * 0.0000025) + (200000 * 0.00001) = 0.25 + 2.00 = 2.25
    expect(row.estimatedCostUsd).toBeCloseTo(2.25, 2);
    expect(res.body.totals.totalCostUsd).toBeCloseTo(2.25, 2);
  });

  it('scopes usage aggregation directly by userId', async () => {
    mockPrisma.usageEvent.groupBy.mockResolvedValue([
      {
        providerId: 'openai',
        modelId: 'gpt-4o',
        _sum: { inputTokens: 100, outputTokens: 200 },
        _count: { id: 1 },
        _avg: { latencyMs: 200 },
      },
    ]);

    const res = await request(app).get('/usage').set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(mockPrisma.usageEvent.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'test-user' },
      })
    );
  });
});

describe('Active models config (#1)', () => {
  const authHeader = { Authorization: `Bearer ${TEST_TOKEN}` };

  it('GET /providers/active-models returns the saved allow-lists as a map', async () => {
    mockPrisma.activeModelsConfig.findMany.mockResolvedValueOnce([
      { providerId: 'openai', modelIds: ['gpt-5.4', 'gpt-5.4-mini'] },
    ]);
    const res = await request(app).get('/providers/active-models').set(authHeader);
    expect(res.status).toBe(200);
    expect(res.body.active.openai).toEqual(['gpt-5.4', 'gpt-5.4-mini']);
  });

  it('GET /providers/active-models/:providerId is 404 when the provider is not connected', async () => {
    mockPrisma.providerConfig.findUnique.mockResolvedValueOnce(null);
    const res = await request(app).get('/providers/active-models/openai').set(authHeader);
    expect(res.status).toBe(404);
  });

  it('GET /providers/active-models/:providerId returns the active ids for a connected provider', async () => {
    mockPrisma.providerConfig.findUnique.mockResolvedValueOnce({ isActive: true });
    mockPrisma.activeModelsConfig.findUnique.mockResolvedValueOnce({ modelIds: ['gpt-5.4'] });
    const res = await request(app).get('/providers/active-models/openai').set(authHeader);
    expect(res.status).toBe(200);
    expect(res.body.activeIds).toEqual(['gpt-5.4']);
    expect(Array.isArray(res.body.models)).toBe(true);
  });

  it('PUT /providers/active-models/:providerId upserts a non-empty allow-list', async () => {
    mockPrisma.activeModelsConfig.upsert.mockResolvedValueOnce({});
    const res = await request(app)
      .put('/providers/active-models/openai')
      .set(authHeader)
      .send({ modelIds: ['gpt-5.4'] });
    expect(res.status).toBe(200);
    expect(res.body.activeIds).toEqual(['gpt-5.4']);
    expect(mockPrisma.activeModelsConfig.upsert).toHaveBeenCalled();
  });

  it("PUT /providers/active-models/:providerId with an empty list resets to 'show all' (deletes the row)", async () => {
    const res = await request(app)
      .put('/providers/active-models/openai')
      .set(authHeader)
      .send({ modelIds: [] });
    expect(res.status).toBe(200);
    expect(res.body.activeIds).toEqual([]);
    expect(mockPrisma.activeModelsConfig.deleteMany).toHaveBeenCalled();
  });

  it('PUT /providers/active-models/:providerId rejects a non-array body with 400', async () => {
    const res = await request(app)
      .put('/providers/active-models/openai')
      .set(authHeader)
      .send({ modelIds: 'gpt-5.4' });
    expect(res.status).toBe(400);
  });

  it('GET /providers/active-models/:providerId keeps a saved id the catalogue dropped (flagged missing)', async () => {
    mockPrisma.providerConfig.findUnique.mockResolvedValueOnce({ isActive: true, enabled: false });
    mockPrisma.activeModelsConfig.findUnique.mockResolvedValueOnce({ modelIds: ['gone-model'] });
    const res = await request(app).get('/providers/active-models/openai').set(authHeader);
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
    expect(res.body.models).toEqual([expect.objectContaining({ id: 'gone-model', missing: true })]);
  });

  it('GET /providers/connected reads the scope from connected rows with their switch', async () => {
    mockPrisma.providerConfig.findMany.mockResolvedValueOnce([
      { providerId: 'openai', enabled: true },
      { providerId: 'deepseek', enabled: false },
    ]);
    const res = await request(app).get('/providers/connected').set(authHeader);
    expect(res.status).toBe(200);
    expect(mockPrisma.providerConfig.findMany).toHaveBeenCalledWith({
      where: { userId: 'test-user', isActive: true },
      select: { providerId: true, enabled: true },
    });
    expect(res.body.providers).toEqual([
      expect.objectContaining({ id: 'openai', enabled: true }),
      expect.objectContaining({ id: 'deepseek', enabled: false }),
    ]);
    expect(res.body.auto).toEqual(
      expect.objectContaining({ council: expect.any(Array), mixin: expect.any(Array) })
    );
  });

  it('PATCH /providers/:providerId switches a provider off without deleting anything', async () => {
    mockPrisma.activeModelsConfig.deleteMany.mockClear();
    mockPrisma.councilConfig.deleteMany.mockClear();
    const res = await request(app)
      .patch('/providers/deepseek')
      .set(authHeader)
      .send({ enabled: false });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ providerId: 'deepseek', enabled: false });
    expect(mockPrisma.providerConfig.updateMany).toHaveBeenCalledWith({
      where: { userId: 'test-user', providerId: 'deepseek' },
      data: { enabled: false },
    });
    expect(mockPrisma.activeModelsConfig.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.councilConfig.deleteMany).not.toHaveBeenCalled();
  });

  it('PATCH /providers/:providerId rejects a non-boolean and 404s an unknown provider', async () => {
    const bad = await request(app)
      .patch('/providers/deepseek')
      .set(authHeader)
      .send({ enabled: 'no' });
    expect(bad.status).toBe(400);
    mockPrisma.providerConfig.updateMany.mockResolvedValueOnce({ count: 0 });
    const missing = await request(app)
      .patch('/providers/nope')
      .set(authHeader)
      .send({ enabled: true });
    expect(missing.status).toBe(404);
  });
});

// ─── Onboarding: auth endpoints return `created` ────────────────────────────
describe('Onboarding — auth endpoints report created', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.refreshToken.create.mockResolvedValue({ id: 'rt-1' });
  });

  it('POST /auth/register response includes created: true', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue({
      id: 'user-new',
      email: 'new@example.com',
    });

    const res = await request(app).post('/auth/register').send({
      email: 'new@example.com',
      password: 'password123',
    });

    expect(res.status).toBe(201);
    expect(res.body.created).toBe(true);
  });

  it('POST /auth/login response includes created: false', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'existing@example.com',
      passwordHash: 'hashed-password',
    });

    const res = await request(app).post('/auth/login').send({
      email: 'existing@example.com',
      password: 'password123',
    });

    expect(res.status).toBe(200);
    expect(res.body.created).toBe(false);
  });

  describe('POST /auth/google — created reflects whether the user row was newly inserted', () => {
    const payload = {
      sub: 'g-99999',
      email: 'google-onboarding@test.local',
      email_verified: true,
      name: 'Google User',
    };

    beforeEach(() => {
      gm.verifyIdToken.mockReset();
      mockPrisma.user.findUnique.mockReset();
      mockPrisma.user.create.mockReset();
      mockPrisma.user.update.mockReset();
    });

    it('returns created: true when a brand-new user is created via Google', async () => {
      gm.verifyIdToken.mockResolvedValueOnce({ getPayload: () => payload });
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockPrisma.user.create.mockResolvedValue({
        id: 'g-user-new',
        email: payload.email,
        name: payload.name,
      });

      const res = await request(app).post('/auth/google').send({ credential: 'fake-token' });

      expect(res.status).toBe(200);
      expect(res.body.created).toBe(true);
    });

    it('returns created: false when an existing Google user signs in', async () => {
      gm.verifyIdToken.mockResolvedValueOnce({ getPayload: () => payload });
      // findUnique by googleId returns existing user
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'g-user-existing',
        email: payload.email,
        name: payload.name,
      });

      const res = await request(app).post('/auth/google').send({ credential: 'fake-token' });

      expect(res.status).toBe(200);
      expect(res.body.created).toBe(false);
    });
  });

  describe('GET /auth/github/callback — created in postMessage payload', () => {
    const ORIGINAL_GH_ID = process.env.GITHUB_CLIENT_ID;
    const ORIGINAL_GH_SECRET = process.env.GITHUB_CLIENT_SECRET;

    beforeEach(() => {
      process.env.GITHUB_CLIENT_ID = 'test-gh-client-id';
      process.env.GITHUB_CLIENT_SECRET = 'test-gh-client-secret';
      mockPrisma.user.findUnique.mockReset();
      mockPrisma.user.create.mockReset();
      mockPrisma.user.update.mockReset();
    });

    afterEach(() => {
      if (ORIGINAL_GH_ID === undefined) delete process.env.GITHUB_CLIENT_ID;
      else process.env.GITHUB_CLIENT_ID = ORIGINAL_GH_ID;
      if (ORIGINAL_GH_SECRET === undefined) delete process.env.GITHUB_CLIENT_SECRET;
      else process.env.GITHUB_CLIENT_SECRET = ORIGINAL_GH_SECRET;
      vi.restoreAllMocks();
    });

    function setupGitHubMock(opts: {
      access_token: string;
      ghUser: { id: number; login: string; name: string | null; email: string | null };
    }): void {
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url === 'https://github.com/login/oauth/access_token') {
          return new Response(
            JSON.stringify({
              access_token: opts.access_token,
              token_type: 'bearer',
              scope: 'user:email',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://github.com/user') {
          return new Response(JSON.stringify(opts.ghUser), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      });
      vi.stubGlobal('fetch', fetchMock);
    }

    it('postMessage payload includes created: true for a new GitHub user', async () => {
      setupGitHubMock({
        access_token: 'gho_onboarding_test',
        ghUser: { id: 77777, login: 'newcat', name: 'New Cat', email: '[email protected]' },
      });
      mockPrisma.user.findUnique
        .mockResolvedValueOnce(null) // by githubId → not found
        .mockResolvedValueOnce(null); // by email → not found
      mockPrisma.user.create.mockResolvedValue({
        id: 'gh-user-new',
        email: '[email protected]',
        name: 'New Cat',
      });

      const res = await request(app)
        .get('/auth/github/callback?code=valid-code&state=mystate')
        .set('Cookie', 'github_oauth_state=mystate');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/html/);
      // The postMessage JSON is embedded in the HTML as `var msg = {...}`
      const match = res.text.match(/var msg = ({.*?});/s);
      expect(match).not.toBeNull();
      const msg = JSON.parse(match![1]);
      expect(msg.type).toBe('oauth-success');
      expect(msg.created).toBe(true);
    });

    it('postMessage payload includes created: false for an existing GitHub user', async () => {
      setupGitHubMock({
        access_token: 'gho_onboarding_test',
        ghUser: {
          id: 88888,
          login: 'existingcat',
          name: 'Existing Cat',
          email: '[email protected]',
        },
      });
      // findUnique by githubId returns existing user
      mockPrisma.user.findUnique.mockResolvedValueOnce({
        id: 'gh-user-existing',
        email: '[email protected]',
        name: 'Existing Cat',
      });

      const res = await request(app)
        .get('/auth/github/callback?code=valid-code&state=mystate')
        .set('Cookie', 'github_oauth_state=mystate');

      expect(res.status).toBe(200);
      const match = res.text.match(/var msg = ({.*?});/s);
      expect(match).not.toBeNull();
      const msg = JSON.parse(match![1]);
      expect(msg.type).toBe('oauth-success');
      expect(msg.created).toBe(false);
    });
  });
});

describe('DELETE /providers/:id — cleanup of dependent state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: provider config exists with the requested id and providerId='deepseek'.
    mockPrisma.providerConfig.findUnique.mockImplementation(({ where }) => {
      if (where.id === 'pc-deepseek') {
        return Promise.resolve({ id: 'pc-deepseek', providerId: 'deepseek', userId: 'test-user' });
      }
      return Promise.resolve(null);
    });
    mockPrisma.providerConfig.deleteMany.mockResolvedValue({ count: 1 });
    mockPrisma.activeModelsConfig.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.councilConfig.findUnique.mockResolvedValue(null);
    mockPrisma.councilConfig.upsert.mockResolvedValue({});
    mockPrisma.councilConfig.deleteMany.mockResolvedValue({ count: 0 });
  });

  it('removes the active models allow-list for the disconnected provider', async () => {
    const res = await request(app)
      .delete('/providers/pc-deepseek')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(204);
    expect(mockPrisma.activeModelsConfig.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'test-user', providerId: 'deepseek' },
    });
  });

  it('filters CouncilConfig.modelIds to drop the disconnected provider', async () => {
    mockPrisma.councilConfig.findUnique.mockResolvedValue({
      id: 'cc-1',
      userId: 'test-user',
      mode: 'manual',
      modelIds: ['deepseek:deepseek-v4-flash', 'openai:gpt-5.4', 'kimi-for-coding:k2p5'],
    });
    mockPrisma.councilConfig.upsert.mockResolvedValue({
      id: 'cc-1',
      userId: 'test-user',
      mode: 'manual',
      modelIds: ['openai:gpt-5.4', 'kimi-for-coding:k2p5'],
    });

    const res = await request(app)
      .delete('/providers/pc-deepseek')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(204);
    expect(mockPrisma.councilConfig.upsert).toHaveBeenCalledWith({
      where: { userId: 'test-user' },
      update: {
        modelIds: ['openai:gpt-5.4', 'kimi-for-coding:k2p5'],
        mode: 'manual',
      },
      create: expect.objectContaining({
        userId: 'test-user',
        modelIds: ['openai:gpt-5.4', 'kimi-for-coding:k2p5'],
        mode: 'manual',
      }),
    });
    expect(mockPrisma.councilConfig.deleteMany).not.toHaveBeenCalled();
  });

  it('resets CouncilConfig to auto when filtering leaves fewer than 2 members', async () => {
    mockPrisma.councilConfig.findUnique.mockResolvedValue({
      id: 'cc-1',
      userId: 'test-user',
      mode: 'manual',
      modelIds: ['deepseek:deepseek-v4-flash', 'openai:gpt-5.4'],
    });

    const res = await request(app)
      .delete('/providers/pc-deepseek')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(204);
    // Single surviving member is below the manual minimum of 2, so the row is
    // removed and the Council falls back to its auto default.
    expect(mockPrisma.councilConfig.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'test-user' },
    });
    expect(mockPrisma.councilConfig.upsert).not.toHaveBeenCalled();
  });

  it('does not touch CouncilConfig.modelIds when mode is auto', async () => {
    mockPrisma.councilConfig.findUnique.mockResolvedValue({
      id: 'cc-1',
      userId: 'test-user',
      mode: 'auto',
      modelIds: [],
    });

    const res = await request(app)
      .delete('/providers/pc-deepseek')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(204);
    expect(mockPrisma.councilConfig.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.councilConfig.deleteMany).not.toHaveBeenCalled();
  });

  it('returns 204 even when the provider does not belong to the user (idempotent)', async () => {
    mockPrisma.providerConfig.findUnique.mockResolvedValue(null);
    mockPrisma.providerConfig.deleteMany.mockResolvedValue({ count: 0 });

    const res = await request(app)
      .delete('/providers/pc-foreign')
      .set('Authorization', `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(204);
    expect(mockPrisma.activeModelsConfig.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.councilConfig.upsert).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Auth rate limiting — regression guard.
//
// The limiter is mounted with `app.use('/auth', authLimiter, authRoutes)`.
// Express strips the mount prefix, so INSIDE the limiter `req.path` is `/login`,
// NOT `/auth/login`. The original skip predicate compared `req.path` against the
// full `/auth/...` strings, so it never matched and the limiter skipped EVERY
// request — leaving login/register/google with zero brute-force protection.
//
// The limiter self-skips when NODE_ENV === 'test' (the reason the bug survived
// the suite), so these tests flip NODE_ENV to engage it exactly as in prod.
// ─────────────────────────────────────────────────────────────────────────────
describe('Auth rate limiting', () => {
  const realNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    // The skip predicate reads process.env.NODE_ENV per request; flip it so the
    // limiter behaves as it does in production. Restored in afterEach.
    process.env.NODE_ENV = 'development';
  });

  afterEach(() => {
    process.env.NODE_ENV = realNodeEnv;
  });

  it('blocks /auth/login past the limit (req.path is mount-relative "/login")', async () => {
    const statuses: number[] = [];
    // limit = 20 per window → the 21st request must be rejected with 429.
    for (let i = 0; i < 21; i++) {
      const res = await request(app)
        .post('/auth/login')
        .send({ email: 'bruteforce@example.com', password: 'x' });
      statuses.push(res.status);
    }

    // First 20 reach the handler (401 invalid creds) — none rate-limited.
    expect(statuses.slice(0, 20).some((s) => s === 429)).toBe(false);
    // The 21st is blocked by the limiter.
    expect(statuses[20]).toBe(429);
  });

  it('never blocks /auth/refresh (the frontend calls it automatically on 401)', async () => {
    // Even with the per-IP bucket already saturated by the login test, refresh
    // must stay exempt — it is not in the limited set, so the frontend's
    // automatic refresh-on-401 never exhausts the bucket.
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      const res = await request(app).post('/auth/refresh');
      statuses.push(res.status);
    }

    expect(statuses.every((s) => s !== 429)).toBe(true);
  });
});
