/**
 * DEV-ONLY fixtures for the auth screens, the first-run onboarding wizard and
 * the first-run / failure states of the home and the bell (see fixtures.ts).
 * Return undefined to let the next responder answer.
 *
 * Login / register: /preview.html?auth=0&route=/login (or /register).
 * Onboarding: /preview.html?scenario=empty, then «Conectar ahora».
 *
 * Failure scenarios (`respondAuthStatus`, answered before every other area):
 *   scenario=auth-denied   sign in → 401, sign up → 409, Google → 409 (link refused)
 *   scenario=offline       every POST under /auth fails to reach the server
 *   scenario=api-down      every POST under /auth answers 502 (proxy page, not JSON)
 *   scenario=throttled     sign in → 429 (rate limit)
 *   scenario=verify-expired / verify-used / verify-error   the verification link
 *     (route=/verify-email and `#token=x` at the end of the preview URL)
 *   scenario=reset-expired the reset link (route=/reset-password, `#token=x`)
 *   scenario=empty-badkey  first run whose key the provider refuses
 *   scenario=empty-down    first run whose connected-provider list fails to load
 *   scenario=bell-error    the bell's agenda and notices fail to load
 */
const provider = (id: string, name: string, modelCount: number, popular = true) => ({
  id,
  name,
  npm: '',
  doc: `https://docs.example.com/${id}`,
  env: [],
  modelCount,
  popular,
  models: [],
});

const AVAILABLE = [
  provider('google', 'Google', 12),
  provider('openrouter', 'OpenRouter', 300),
  provider('anthropic', 'Anthropic', 8),
  provider('openai', 'OpenAI', 24),
  provider('deepseek', 'DeepSeek', 3),
  provider('amazon-bedrock', 'Amazon Bedrock', 40),
];

const FAKE_TOKEN = 'header.eyJlbWFpbCI6ImFuYUBleGFtcGxlLmNvbSJ9.sig';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Non-2xx answers and network failures for the failure scenarios. Runs before
 * every other responder; undefined lets the request through.
 */
export function respondAuthStatus(
  path: string,
  scenario: string,
  method: string
): Response | undefined {
  const post = method === 'POST';
  if (post && path.startsWith('/auth/')) {
    if (scenario === 'offline') throw new TypeError('Failed to fetch');
    if (scenario === 'api-down')
      return new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      });
  }
  if (scenario === 'auth-denied' && post) {
    if (path === '/auth/login') return json(401, { error: 'Invalid credentials' });
    if (path === '/auth/register') return json(409, { error: 'User already exists' });
    if (path === '/auth/google')
      return json(409, {
        error: 'Ya existe una cuenta con este correo. Inicia sesión con tu correo y contraseña.',
        code: 'link_requires_password',
      });
  }
  if (scenario === 'throttled' && post && path === '/auth/login')
    return json(429, { error: 'Too many authentication attempts, try again later' });
  if (path === '/auth/verify-email' && post) {
    if (scenario === 'verify-expired')
      return json(400, { error: 'Invalid or expired link', code: 'expired' });
    if (scenario === 'verify-used') return json(400, { error: 'Invalid or expired link', code: 'used' });
    if (scenario === 'verify-error') return json(500, { error: 'Verification failed' });
  }
  if (path === '/auth/password/reset' && post && scenario === 'reset-expired')
    return json(400, { error: 'Invalid or expired link', code: 'expired' });
  if (scenario === 'empty-badkey' && post && path.startsWith('/providers/test-connection'))
    return json(502, {
      success: false,
      error:
        '401 Incorrect API key provided: sk-abc12***********wxyz. You can find your API key at https://platform.openai.com/account/api-keys.',
    });
  if (scenario === 'empty-down' && (path === '/providers' || path.startsWith('/providers/connected')))
    return json(503, { error: 'Service unavailable' });
  if (
    scenario === 'bell-error' &&
    (path.startsWith('/assistant/agenda') ||
      (path.startsWith('/assistant/notifications') && !path.includes('unread-count')))
  )
    return json(500, { error: 'Internal error' });
  return undefined;
}

export function respondAuth(path: string, scenario: string): unknown {
  void scenario;
  if (path.startsWith('/providers/available')) return { providers: AVAILABLE };
  if (path.startsWith('/providers/test-connection')) return { success: true };
  if (path.startsWith('/auth/features')) return { email: true };
  if (path === '/auth/login' || path === '/auth/register' || path === '/auth/google')
    return { token: FAKE_TOKEN, created: path === '/auth/register' };
  if (path === '/auth/password/forgot' || path === '/auth/password/reset') return { ok: true };
  if (path === '/auth/verify-email') return { ok: true };
  return undefined;
}
