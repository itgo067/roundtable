import { describe, expect, it, vi } from 'vitest';
import { checkOutboundUrl, isBlockedHostname, isBlockedIp } from '@chat/sdk';
// The browser service's own copy of the rules (plain JS, no monorepo deps).
// @ts-expect-error -- plain .mjs without types, loaded by vitest
import * as serviceGuard from '../../../../../docker/browser/net-guard.mjs';
// @ts-expect-error -- plain .mjs without types, loaded by vitest
import * as serviceProxy from '../../../../../docker/browser/egress-proxy.mjs';
import { classifyAction, isSecretField, stricter } from './sensitive';
import { BrowserServiceError, createHttpBrowserDriver, type BrowserElement } from './driver';
import { cloudTimeUsedMs } from '../cloud-time';
import { meteredMs, reapOrphanBrowserRuns } from './runs';
import { createBrowserProvider } from './provider';
import type { PrismaClient } from '@chat/db';

const ADDRESSES = [
  '127.0.0.1',
  '127.8.8.8',
  '10.0.0.1',
  '172.16.0.1',
  '172.18.0.3',
  '172.31.255.255',
  '172.32.0.1',
  '192.168.0.10',
  '169.254.169.254',
  '100.64.1.1',
  '0.0.0.0',
  '224.0.0.1',
  '255.255.255.255',
  '8.8.8.8',
  '93.184.216.34',
  '::',
  '::1',
  '::ffff:127.0.0.1',
  '::ffff:8.8.8.8',
  '64:ff9b::7f00:1',
  '2002:7f00:1::',
  'fc00::1',
  'fe80::1',
  'ff02::1',
  '2001:db8::1',
  '2606:4700:4700::1111',
  'not-an-ip',
];

describe('SSRF rules of the browser service', () => {
  it('match the API guard address by address (the two copies cannot drift)', () => {
    for (const ip of ADDRESSES) expect(serviceGuard.isBlockedIp(ip), ip).toBe(isBlockedIp(ip));
    for (const host of [
      'localhost',
      'postgres',
      'api',
      'redis',
      'a.internal',
      'x.local',
      'example.com',
    ])
      expect(serviceGuard.isBlockedHostname(host), host).toBe(isBlockedHostname(host));
  });

  it('only lets public http(s) on 80 / 443 through, never internal services', () => {
    const ok = (u: string) => serviceGuard.checkBrowserUrl(u).ok as boolean;
    expect(ok('https://tienda.example/carrito')).toBe(true);
    expect(ok('http://example.com/')).toBe(true);
    for (const url of [
      'http://api:4000/health',
      'http://postgres:5432/',
      'http://redis/',
      'http://localhost/',
      'http://127.0.0.1/',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/',
      'file:///etc/passwd',
      'chrome://version',
      'ftp://example.com/',
      'https://a:b@example.com/',
      'https://example.com:8443/',
    ])
      expect(ok(url), url).toBe(false);
    // The API's own outbound check agrees on the internal ones.
    expect(checkOutboundUrl('https://169.254.169.254/').ok).toBe(false);
  });

  it('judges DNS answers after resolution (rebinding to a private address is refused)', async () => {
    const lookup = async (name: string) =>
      ({
        'shop.example': [{ address: '93.184.216.34', family: 4 }],
        'evil.example': [
          { address: '93.184.216.34', family: 4 },
          { address: '172.18.0.2', family: 4 },
        ],
        'meta.example': [{ address: '169.254.169.254', family: 4 }],
      })[name] ?? [];
    expect(await serviceProxy.resolveTarget('shop.example', 443, lookup)).toMatchObject({
      ok: true,
      address: '93.184.216.34',
    });
    expect(await serviceProxy.resolveTarget('evil.example', 443, lookup)).toEqual({
      ok: false,
      reason: 'private_network',
    });
    expect(await serviceProxy.resolveTarget('meta.example', 80, lookup)).toEqual({
      ok: false,
      reason: 'private_network',
    });
    expect(await serviceProxy.resolveTarget('nothing.example', 443, lookup)).toEqual({
      ok: false,
      reason: 'dns_empty',
    });
    expect(await serviceProxy.resolveTarget('shop.example', 5432, lookup)).toEqual({
      ok: false,
      reason: 'port_not_allowed',
    });
  });
});

const el = (e: Partial<BrowserElement>): BrowserElement => ({
  ref: 'e1',
  role: 'button',
  name: '',
  tag: 'button',
  ...e,
});

describe('sensitive actions', () => {
  it('payments, logins and form submits ask', () => {
    expect(classifyAction({ action: 'click', ref: 'e1' }, el({ name: 'Pagar ahora' })).kind).toBe(
      'payment'
    );
    expect(classifyAction({ action: 'click', ref: 'e1' }, el({ name: 'Place order' })).kind).toBe(
      'payment'
    );
    expect(
      classifyAction({ action: 'click', ref: 'e1' }, el({ name: 'Iniciar sesión' })).kind
    ).toBe('login');
    expect(
      classifyAction(
        { action: 'click', ref: 'e1' },
        el({ name: 'Continuar', submit: true, inForm: true, formHasPassword: true })
      ).kind
    ).toBe('login');
    expect(
      classifyAction(
        { action: 'click', ref: 'e1' },
        el({ name: 'Enviar', submit: true, inForm: true })
      ).kind
    ).toBe('submit');
    // A search form is not something to approve.
    expect(
      classifyAction(
        { action: 'click', ref: 'e1' },
        el({ name: 'Buscar', submit: true, inForm: true })
      ).kind
    ).toBeNull();
    expect(
      classifyAction({ action: 'click', ref: 'e1' }, el({ name: 'Ver detalles' })).kind
    ).toBeNull();
    expect(classifyAction({ action: 'scroll' }, undefined).kind).toBeNull();
  });

  it('personal data asks; typing in a search box or pressing Enter there does not', () => {
    const field = (e: Partial<BrowserElement>) => el({ role: 'textbox', tag: 'input', ...e });
    expect(
      classifyAction({ action: 'type', ref: 'e1', text: 'Ana' }, field({ name: 'Nombre' })).kind
    ).toBe('personal_data');
    expect(
      classifyAction({ action: 'type', ref: 'e1', text: 'x' }, field({ autocomplete: 'tel' })).kind
    ).toBe('personal_data');
    expect(
      classifyAction(
        { action: 'type', ref: 'e1', text: 'ana@example.com' },
        field({ name: 'Comentario' })
      ).kind
    ).toBe('personal_data');
    expect(
      classifyAction(
        { action: 'type', ref: 'e1', text: 'trail 42', submit: true },
        field({ type: 'search', name: 'Buscar', inForm: true })
      ).kind
    ).toBeNull();
    expect(
      classifyAction(
        { action: 'type', ref: 'e1', text: 'hola', submit: true },
        field({ name: 'Mensaje', inForm: true })
      ).kind
    ).toBe('submit');
  });

  it('refuses passwords, card data, accept-all cookies (when rejecting is possible) and CAPTCHAs', () => {
    expect(isSecretField(el({ type: 'password' }))).toBe(true);
    expect(isSecretField(el({ autocomplete: 'cc-number' }))).toBe(true);
    expect(isSecretField(el({ name: 'Número de tarjeta' }))).toBe(true);
    expect(isSecretField(el({ name: 'CVV' }))).toBe(true);
    expect(isSecretField(el({ name: 'Nombre' }))).toBe(false);
    expect(
      classifyAction({ action: 'type', ref: 'e1', text: 'x' }, el({ type: 'password' })).refuse
    ).toBe('secret_field');
    const banner = {
      text: 'Usamos cookies para…',
      elements: [el({ name: 'Aceptar todo' }), el({ ref: 'e2', name: 'Rechazar todo' })],
    };
    expect(
      classifyAction({ action: 'click', ref: 'e1' }, el({ name: 'Aceptar todo' }), banner).refuse
    ).toBe('accept_all_cookies');
    // Only «Aceptar» on the banner: the agent may continue.
    expect(
      classifyAction({ action: 'click', ref: 'e1' }, el({ name: 'Aceptar' }), {
        text: 'Usamos cookies',
        elements: [el({ name: 'Aceptar' })],
      })
    ).toEqual({ kind: null });
    expect(
      classifyAction({ action: 'click', ref: 'e1' }, el({ name: 'No soy un robot' })).refuse
    ).toBe('captcha');
    // «Pay or OK» walls: the only way out of accepting is a subscription, which
    // is a payment (asks); accepting is then allowed.
    const wall = {
      text: 'Navegación gratuita mediante la aceptación de cookies',
      elements: [
        el({ name: 'Aceptar y continuar' }),
        el({ ref: 'e2', name: 'Suscribirme y rechazar' }),
      ],
    };
    expect(
      classifyAction({ action: 'click', ref: 'e1' }, el({ name: 'Aceptar y continuar' }), wall)
    ).toEqual({ kind: null });
    expect(
      classifyAction(
        { action: 'click', ref: 'e2' },
        el({ ref: 'e2', name: 'Suscribirme y rechazar' }),
        wall
      ).kind
    ).toBe('payment');
  });

  it('the stricter kind wins', () => {
    expect(stricter('submit', 'payment')).toBe('payment');
    expect(stricter(null, 'login')).toBe('login');
    expect(stricter('personal_data', null)).toBe('personal_data');
    expect(stricter('login', 'submit')).toBe('login');
  });
});

describe('HTTP driver', () => {
  const config = {
    serviceUrls: ['http://browser:3000'],
    token: 't'.repeat(32),
    actionTimeoutMs: 1000,
  };

  it('authenticates every call and maps errors', async () => {
    const seen: Array<{ url: string; auth: string | null; body?: string }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({
        url: String(url),
        auth: headers.get('authorization'),
        body: init?.body as string,
      });
      if (String(url).endsWith('/sessions'))
        return new Response(JSON.stringify({ id: 's1' }), { status: 201 });
      if (String(url).endsWith('/actions'))
        return new Response(JSON.stringify({ error: 'blocked', code: 'private_network' }), {
          status: 403,
        });
      return new Response(null, { status: 204 });
    });
    const driver = createHttpBrowserDriver(config, fetchImpl as unknown as typeof fetch);
    expect(await driver.open({ locale: 'es-ES' })).toBe('0~s1');
    await expect(
      driver.act('0~s1', { action: 'navigate', url: 'http://10.0.0.1/' })
    ).rejects.toMatchObject({
      code: 'private_network',
      status: 403,
    });
    await driver.close('0~s1');
    expect(seen.map((s) => s.auth)).toEqual(Array(3).fill(`Bearer ${'t'.repeat(32)}`));
    expect(seen[1]!.url).toBe('http://browser:3000/sessions/s1/actions');
  });

  it('spreads sessions over replicas and skips a busy one (one session per container)', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u === 'http://w1:3101/sessions')
        return new Response(JSON.stringify({ error: 'busy', code: 'busy' }), { status: 503 });
      if (u === 'http://w1:3102/sessions')
        return new Response(JSON.stringify({ id: 'abc' }), { status: 201 });
      if (u.endsWith('/actions') && init?.method === 'POST')
        return new Response(JSON.stringify({ url: 'https://a.example' }), { status: 200 });
      return new Response(null, { status: 204 });
    });
    const driver = createHttpBrowserDriver(
      { ...config, serviceUrls: ['http://w1:3101', 'http://w1:3102'] },
      fetchImpl as unknown as typeof fetch
    );
    const handle = await driver.open({});
    expect(handle).toBe('1~abc');
    await driver.act(handle, { action: 'read' });
    expect(fetchImpl).toHaveBeenLastCalledWith(
      'http://w1:3102/sessions/abc/actions',
      expect.anything()
    );
    await expect(driver.act('7~abc', { action: 'read' })).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('reports an unreachable service as unavailable', async () => {
    const driver = createHttpBrowserDriver(config, (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch);
    await expect(driver.open({})).rejects.toBeInstanceOf(BrowserServiceError);
    await expect(driver.open({})).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('metering and the orphan sweep', () => {
  it('meters whole minutes: every started minute counts', () => {
    expect(meteredMs(0)).toBe(0);
    expect(meteredMs(1)).toBe(60_000);
    expect(meteredMs(60_000)).toBe(60_000);
    expect(meteredMs(61_000)).toBe(120_000);
  });

  it('closes runs a crash left running an hour past the session ceiling, billing nothing', async () => {
    const prisma = { browserRun: { updateMany: vi.fn(async () => ({ count: 2 })) } };
    const now = new Date('2026-11-10T12:00:00Z');
    // Default ceiling 6 h + 1 h of slack.
    expect(await reapOrphanBrowserRuns(prisma as unknown as PrismaClient, now)).toBe(2);
    expect(prisma.browserRun.updateMany).toHaveBeenCalledWith({
      where: { status: 'running', createdAt: { lt: new Date('2026-11-10T05:00:00Z') } },
      data: { status: 'failed', endedAt: now },
    });
    await reapOrphanBrowserRuns(prisma as unknown as PrismaClient, now, 2 * 60 * 60_000);
    expect(prisma.browserRun.updateMany).toHaveBeenLastCalledWith({
      where: { status: 'running', createdAt: { lt: new Date('2026-11-10T09:00:00Z') } },
      data: { status: 'failed', endedAt: now },
    });
  });

  it('only the self provider is built; the managed ones are a seam', () => {
    const base = {
      serviceUrls: ['http://b:3000'],
      token: 't'.repeat(32),
      runCeilingMs: 1,
      runsPerHour: 1,
      concurrentPerUser: 1,
      actionTimeoutMs: 1,
      idleMs: 1,
      frameIntervalMs: 1,
    };
    expect(createBrowserProvider({ ...base, provider: 'self' })).toMatchObject({ ready: true });
    for (const provider of ['cloudflare', 'steel', 'browserbase'] as const)
      expect(createBrowserProvider({ ...base, provider })).toEqual({
        id: provider,
        ready: false,
        driver: null,
      });
  });
});

describe('cloud-time meter', () => {
  it('counts browser runs of this month only (static Imagine uses no compute)', async () => {
    const prisma = {
      imagineRun: { aggregate: vi.fn(async () => ({ _sum: { durationMs: 120_000 } })) },
      browserRun: { aggregate: vi.fn(async () => ({ _sum: { durationMs: 30_000 } })) },
    };
    expect(await cloudTimeUsedMs('u1', prisma as unknown as PrismaClient)).toBe(30_000);
    expect(prisma.imagineRun.aggregate).not.toHaveBeenCalled();
    expect(prisma.browserRun.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: 'u1' }) })
    );
  });
});
