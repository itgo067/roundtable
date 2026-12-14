import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { HttpError } from './computers.mjs';
import { loadConfig } from './config.mjs';
import { signGrant, verifyGrant } from './grant.mjs';
import { createHandler } from './server.mjs';

const TOKEN = 't'.repeat(48);
const PLAN = { id: 'free', vcpu: 0.5, ramGb: 1, diskGb: 5, persistent: true, idleMinutes: null };

function grant(sub, plan, { ttl = 60, token = TOKEN, iat } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signGrant({ sub, plan, iat: iat ?? now, exp: (iat ?? now) + ttl }, token);
}

async function withServer(fn, { pool = '10.213.0.0/16' } = {}) {
  const seen = [];
  const manager = {
    state: async (u) => ({ userId: u, state: 'absent' }),
    wake: async (u, plan) => {
      seen.push(['wake', u, plan]);
      if (!plan) throw new HttpError(400, 'plan_required');
      return { userId: u, state: 'running', plan };
    },
    sleep: async (u) => ({ userId: u, state: 'stopped' }),
    remove: async (u) => ({ userId: u, state: 'absent' }),
    list: async () => [{ userId: 'u1', state: 'running', planId: 'free' }],
    stats: async (u) => ({ userId: u }),
    exec: async (u, opts, onEvent) => {
      seen.push(['exec', u, opts.command]);
      if (onEvent) {
        onEvent({ type: 'stdout', data: 'v24\n' });
        return { exitCode: 0, timedOut: false, truncated: false, durationMs: 3 };
      }
      return { exitCode: 0, stdout: 'v24\n', stderr: '' };
    },
  };
  const config = { ...loadConfig({ COMPUTER_SERVICE_TOKEN: TOKEN }), subnetPool: pool };
  const server = http.createServer(createHandler({ config, manager }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, seen);
  } finally {
    server.close();
  }
}

const call = (base, path, { method = 'GET', headers = {}, body } = {}) =>
  fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });

const authed = (sub, plan) => ({
  authorization: `Bearer ${TOKEN}`,
  'x-computer-grant': grant(sub, plan),
});

test('health needs no auth; everything else needs the token AND a valid grant', async () => {
  await withServer(async (base) => {
    assert.equal((await call(base, '/health')).status, 200);
    assert.equal((await call(base, '/computers/u1')).status, 401);
    const wrong = await call(base, '/computers/u1', {
      headers: { authorization: 'Bearer nope', 'x-computer-grant': grant('u1') },
    });
    assert.equal(wrong.status, 401);
    const noGrant = await call(base, '/computers/u1', {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(noGrant.status, 403);
    const forged = await call(base, '/computers/u1', {
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'x-computer-grant': grant('u1', null, { token: 'k'.repeat(48) }),
      },
    });
    assert.deepEqual(await forged.json(), { error: 'grant_bad_signature' });
    const expired = await call(base, '/computers/u1', {
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'x-computer-grant': grant('u1', null, { iat: Math.floor(Date.now() / 1000) - 600 }),
      },
    });
    assert.deepEqual(await expired.json(), { error: 'grant_expired' });
    assert.equal((await call(base, '/computers/u1', { headers: authed('u1') })).status, 200);
  });
});

test('the grant subject must be the user in the path', async () => {
  await withServer(async (base) => {
    const r = await call(base, '/computers/u2/sleep', { method: 'POST', headers: authed('u1') });
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { error: 'grant_subject_mismatch' });
  });
});

test('wake takes the resources from the grant, never from the body', async () => {
  await withServer(async (base, seen) => {
    const r = await call(base, '/computers/u1/wake', {
      method: 'POST',
      headers: authed('u1', PLAN),
      body: { plan: { id: 'free', vcpu: 64, ramGb: 512, diskGb: 9999 } },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(seen[0], ['wake', 'u1', PLAN]);
    const none = await call(base, '/computers/u1/wake', { method: 'POST', headers: authed('u1') });
    assert.equal(none.status, 400);
  });
});

test('listing every computer needs a grant for the whole service', async () => {
  await withServer(async (base) => {
    assert.equal((await call(base, '/computers', { headers: authed('u1') })).status, 403);
    const r = await call(base, '/computers', { headers: authed('*') });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).computers.length, 1);
  });
});

test('exec streams NDJSON when asked', async () => {
  await withServer(async (base) => {
    const r = await call(base, '/computers/u1/exec', {
      method: 'POST',
      headers: authed('u1'),
      body: { command: 'node -v', stream: true },
    });
    assert.equal(r.headers.get('content-type'), 'application/x-ndjson');
    const lines = (await r.text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.deepEqual(lines[0], { type: 'stdout', data: 'v24\n' });
    assert.equal(lines.at(-1).type, 'exit');
    assert.equal(lines.at(-1).exitCode, 0);
  });
});

test('requests from a computer network are refused before auth', async () => {
  await withServer(
    async (base) => {
      const r = await call(base, '/computers/u1', { headers: authed('u1') });
      assert.equal(r.status, 403);
      assert.deepEqual(await r.json(), { error: 'forbidden' });
    },
    { pool: '127.0.0.0/8' }
  );
});

test('grants: bad subjects, long lifetimes and invalid plans are refused', () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal(
    verifyGrant(signGrant({ sub: '../x', iat: now, exp: now + 60 }, TOKEN), TOKEN).ok,
    false
  );
  assert.equal(
    verifyGrant(signGrant({ sub: 'u1', iat: now, exp: now + 3600 }, TOKEN), TOKEN).reason,
    'ttl_too_long'
  );
  assert.equal(
    verifyGrant(
      signGrant({ sub: 'u1', plan: { id: 'x', vcpu: -1 }, iat: now, exp: now + 60 }, TOKEN),
      TOKEN
    ).reason,
    'bad_plan'
  );
  const ok = verifyGrant(
    signGrant({ sub: 'u1', plan: PLAN, iat: now, exp: now + 60 }, TOKEN),
    TOKEN
  );
  assert.deepEqual(ok, { ok: true, sub: 'u1', plan: PLAN });
});
