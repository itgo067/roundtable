// node --test docker/browser  (no dependencies; runs in CI with plain Node)
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { test } from 'node:test';
import { resolveTarget, startEgressProxy } from './egress-proxy.mjs';
import { checkBrowserUrl, isBlockedIp } from './net-guard.mjs';

const fakeDns = (table) => async (name) => {
  if (!(name in table)) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
  return table[name].map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
};

test('private, loopback, link-local and compose addresses are blocked', () => {
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '172.18.0.5', // a compose bridge network
    '192.168.1.1',
    '169.254.169.254', // cloud metadata
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::ffff:127.0.0.1',
    'fd00::1',
    'fe80::1',
    '64:ff9b::a00:1',
  ])
    assert.equal(isBlockedIp(ip), true, ip);
  for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111'])
    assert.equal(isBlockedIp(ip), false, ip);
});

test('URL check: http(s) on 80/443 only, no internal names, no credentials', () => {
  assert.equal(checkBrowserUrl('https://example.com/a').ok, true);
  assert.equal(checkBrowserUrl('http://example.com').ok, true);
  for (const [url, reason] of [
    ['file:///etc/passwd', 'unsupported_protocol'],
    ['chrome://settings', 'unsupported_protocol'],
    ['javascript:alert(1)', 'unsupported_protocol'],
    ['http://localhost:4000/health', 'port_not_allowed'],
    ['http://localhost/', 'private_network'],
    ['http://postgres/', 'private_network'],
    ['http://api.internal/', 'private_network'],
    ['http://169.254.169.254/latest/meta-data/', 'private_network'],
    ['http://[::1]/', 'private_network'],
    ['https://user:pw@example.com/', 'credentials_in_url'],
    ['https://example.com:8443/', 'port_not_allowed'],
  ]) {
    const v = checkBrowserUrl(url);
    assert.equal(v.ok, false, url);
    assert.equal(v.reason, reason, url);
  }
});

test('DNS answers are judged: any private answer refuses the name (rebinding)', async () => {
  const lookup = fakeDns({
    'public.example': ['93.184.216.34'],
    'rebind.example': ['93.184.216.34', '127.0.0.1'],
    'meta.example': ['169.254.169.254'],
    'v6.example': ['::ffff:10.0.0.1'],
  });
  assert.deepEqual(await resolveTarget('public.example', 443, lookup), {
    ok: true,
    address: '93.184.216.34',
    family: 4,
  });
  for (const name of ['rebind.example', 'meta.example', 'v6.example'])
    assert.equal((await resolveTarget(name, 443, lookup)).reason, 'private_network', name);
  assert.equal((await resolveTarget('nope.example', 443, lookup)).reason, 'dns_failed');
  assert.equal((await resolveTarget('public.example', 22, lookup)).reason, 'port_not_allowed');
});

test('the proxy refuses CONNECT and plain HTTP to internal targets', async () => {
  const blocked = [];
  const proxy = await startEgressProxy({
    lookup: fakeDns({ 'internal.example': ['172.18.0.3'] }),
    onBlocked: (host, reason) => blocked.push([host, reason]),
  });
  try {
    const connect = (authority) =>
      new Promise((resolve) => {
        const sock = net.connect(proxy.port, '127.0.0.1', () =>
          sock.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
        );
        sock.once('data', (d) => {
          resolve(String(d).split('\r\n')[0]);
          sock.destroy();
        });
      });
    assert.match(await connect('internal.example:443'), /403/);
    assert.match(await connect('127.0.0.1:443'), /403/);
    assert.match(await connect('postgres:5432'), /403/);

    const status = await new Promise((resolve) => {
      http
        .get(
          { host: '127.0.0.1', port: proxy.port, path: 'http://169.254.169.254/latest/meta-data/' },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          }
        )
        .on('error', () => resolve(0));
    });
    assert.equal(status, 403);
    assert.equal(proxy.stats.blocked, 4);
    assert.ok(blocked.some(([h]) => h === 'internal.example'));
  } finally {
    await proxy.close();
  }
});

test('a session past its bandwidth cap is cut and refused', async () => {
  // A local upstream that streams 64 KB, reached through a test resolver
  // (the real one would refuse 127.0.0.1).
  const upstream = http.createServer((_req, res) => res.end(Buffer.alloc(64 * 1024, 1)));
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  let capped = 0;
  const proxy = await startEgressProxy({
    maxBytes: 16 * 1024,
    onCapExceeded: () => capped++,
    resolve: async () => ({ ok: true, address: '127.0.0.1', family: 4 }),
  });
  const get = () =>
    new Promise((resolve) => {
      http
        .get(
          {
            host: '127.0.0.1',
            port: proxy.port,
            path: `http://big.example:${upstream.address().port}/`,
          },
          (res) => {
            res.on('data', () => {});
            res.on('end', () => resolve(res.statusCode));
            res.on('error', () => resolve('cut'));
            res.on('aborted', () => resolve('cut'));
          }
        )
        .on('error', () => resolve('cut'));
    });
  try {
    await get();
    assert.equal(capped, 1);
    assert.ok(proxy.stats.bytes > 16 * 1024);
    assert.equal(await get(), 403);
  } finally {
    await proxy.close();
    upstream.close();
  }
});
