import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import { decideApproval } from '../lib/mcp/approvals';
import { resetBrowserRuns } from '../lib/browser/runs';
import type { BrowserAgentConfig } from '../lib/browser/config';
import {
  BrowserServiceError,
  type BrowserActionInput,
  type BrowserDriver,
  type BrowserElement,
  type BrowserPageState,
} from '../lib/browser/driver';
import { buildChatTools, createToolContext, TOOL_MODULES, type ToolEvent } from './index';
import { createBrowseModule, describeElement, type BrowseDeps } from './browse';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };
const execOpts = { toolCallId: 't1', messages: [] };
type Executable = { execute: (args: unknown, opts: unknown) => Promise<Record<string, unknown>> };

const CONFIG: BrowserAgentConfig = {
  provider: 'self',
  serviceUrls: ['http://browser:3000'],
  token: 'x'.repeat(32),
  concurrentPerUser: 1,
  runCeilingMs: 6 * 60 * 60_000,
  runsPerHour: 3,
  actionTimeoutMs: 5_000,
  idleMs: 60_000,
  frameIntervalMs: 1_000,
};

const SHOP: BrowserElement[] = [
  { ref: 'e1', role: 'link', name: 'Carrito', tag: 'a', href: 'https://tienda.example/carrito' },
  { ref: 'e2', role: 'button', name: 'Pagar 89,90 USD', tag: 'button', submit: true, inForm: true },
  { ref: 'e3', role: 'textbox', name: 'Contraseña', tag: 'input', type: 'password', inForm: true },
  { ref: 'e4', role: 'textbox', name: 'Buscar', tag: 'input', type: 'search' },
  {
    ref: 'e5',
    role: 'textbox',
    name: 'Correo electrónico',
    tag: 'input',
    type: 'email',
    inForm: true,
  },
  { ref: 'e6', role: 'button', name: 'Aceptar todo', tag: 'button' },
  { ref: 'e7', role: 'button', name: 'Rechazar todo', tag: 'button' },
];

function page(url: string, extra: Partial<BrowserPageState> = {}): BrowserPageState {
  return {
    url,
    title: 'Tienda',
    text: 'Zapatillas Trail 42 · 89,90 USD · Usamos cookies',
    elements: SHOP,
    captcha: false,
    screenshot: 'SHOT',
    ...extra,
  };
}

/** A browser that records what it was asked to do. */
function mockDriver(overrides: Partial<BrowserDriver> = {}) {
  const calls: Array<{ op: string; input?: BrowserActionInput }> = [];
  const driver: BrowserDriver = {
    open: vi.fn(async () => {
      calls.push({ op: 'open' });
      return 'session-1';
    }),
    act: vi.fn(async (_id: string, input: BrowserActionInput) => {
      calls.push({ op: 'act', input });
      if (input.action === 'extract')
        return page('https://tienda.example/p/42', {
          tables: [
            [
              ['Tienda', 'Precio'],
              ['tienda.example', '89,90'],
            ],
          ],
        });
      return page(input.url ?? 'https://tienda.example/p/42');
    }),
    close: vi.fn(async () => {
      calls.push({ op: 'close' });
    }),
    ...overrides,
  };
  return { driver, calls };
}

function setup(
  opts: {
    deps?: Partial<BrowseDeps>;
    driver?: BrowserDriver;
    conversationId?: string | null;
    interactive?: boolean;
    vision?: boolean;
    userId?: string;
  } = {}
) {
  const events: ToolEvent[] = [];
  let clock = 1_000_000;
  const prisma = {
    browserRun: {
      create: vi.fn(async () => ({ id: 'row-1' })),
      update: vi.fn(async () => ({})),
    },
  };
  const abort = new AbortController();
  const { driver, calls } = opts.driver ? { driver: opts.driver, calls: [] } : mockDriver();
  const mod = createBrowseModule({
    config: () => CONFIG,
    driver: () => driver,
    cloudTime: async () => ({ usedMs: 0, limitMs: null }),
    now: () => (clock += 400),
    ...opts.deps,
  });
  const ctx = createToolContext({
    userId: opts.userId ?? 'user-a',
    mode: 'single',
    conversationId: opts.conversationId === null ? undefined : (opts.conversationId ?? 'conv-1'),
    abortSignal: abort.signal,
    preferences: { locale: 'es', timezone: 'America/Guayaquil' },
    prisma: prisma as unknown as PrismaClient,
    logger: silentLogger,
    emit: opts.interactive === false ? undefined : (e) => events.push(e),
    vision: opts.vision,
  });
  const kit = buildChatTools(ctx, [mod]);
  const browse = (args: Record<string, unknown>) =>
    (kit.tools.browse as unknown as Executable).execute(args, execOpts);
  const named = (name: string) => events.filter((e) => e.name === name);
  return { kit, browse, events, named, driver, calls, prisma, abort, ctx, mod };
}

beforeEach(() => resetBrowserRuns());
afterEach(() => vi.useRealTimers());

describe('browse tool: availability', () => {
  it('is registered, single mode only, and off without config, live stream or a saved mesa', () => {
    expect(TOOL_MODULES.map((m) => m.id)).toContain('browse');
    expect(setup().kit.activeModules).toEqual(['browse']);
    // Incognito (no conversation): not offered.
    expect(setup({ conversationId: null }).kit.tools.browse).toBeUndefined();
    // No live stream: nobody could approve.
    expect(setup({ interactive: false }).kit.tools.browse).toBeUndefined();
    // Disabled / not configured.
    expect(setup({ deps: { config: () => null } }).kit.tools.browse).toBeUndefined();
  });

  it('the default module reads BROWSER_AGENT_ENABLED (off by default)', async () => {
    const { getBrowserAgentConfig } = await import('../lib/browser/config');
    expect(getBrowserAgentConfig({})).toBeNull();
    expect(getBrowserAgentConfig({ BROWSER_AGENT_ENABLED: 'true' })).toBeNull(); // no token
    expect(
      getBrowserAgentConfig({
        BROWSER_AGENT_ENABLED: 'true',
        BROWSER_SERVICE_URL: 'http://browser:3000/',
        BROWSER_SERVICE_TOKEN: 'k'.repeat(40),
        // No longer read: there is no step cap nor per-run minutes.
        BROWSER_MAX_STEPS: '12',
        BROWSER_MAX_RUN_MINUTES: '15',
      })
    ).toEqual(
      expect.objectContaining({
        provider: 'self',
        serviceUrls: ['http://browser:3000'],
        runsPerHour: 10,
        concurrentPerUser: 1,
        // The technical ceiling is hours, never minutes.
        runCeilingMs: 6 * 60 * 60_000,
      })
    );
    const configured = getBrowserAgentConfig({
      BROWSER_AGENT_ENABLED: 'true',
      BROWSER_SERVICE_URL: 'http://browser:3000',
      BROWSER_SERVICE_TOKEN: 'k'.repeat(40),
      BROWSER_RUN_CEILING_HOURS: '12',
    });
    expect(configured).not.toHaveProperty('maxSteps');
    expect(configured).not.toHaveProperty('maxRunMs');
    expect(configured?.runCeilingMs).toBe(12 * 60 * 60_000);
    // A managed provider is selectable but its adapter is not built: the tool stays off.
    const managed = setup({
      deps: { config: () => ({ ...CONFIG, provider: 'cloudflare' }), driver: () => null },
    });
    expect(managed.kit.tools.browse).toBeUndefined();
  });
});

describe('browse tool: orchestration with a mock browser', () => {
  it('runs a plan step by step, streams the live view and ends with a result card', async () => {
    const t = setup();
    const first = await t.browse({
      action: 'navigate',
      url: 'https://tienda.example/p/42',
      intent: 'Abriendo la tienda',
      plan: ['Abrir la tienda', 'Leer el precio', 'Comparar'],
      step: 1,
    });
    expect(first).toMatchObject({
      status: 'ok',
      step: 1,
      total: 3,
      url: 'https://tienda.example/p/42',
      title: 'Tienda',
    });
    // The model gets numbered elements, never the screenshot by default.
    expect(first.elements).toContain('e1 link «Carrito» → tienda.example');
    expect(first.screenshot).toBeUndefined();

    const extracted = await t.browse({ action: 'extract', intent: 'Leyendo el precio', step: 2 });
    expect(extracted.tables).toEqual([
      [
        ['Tienda', 'Precio'],
        ['tienda.example', '89,90'],
      ],
    ]);

    const done = await t.browse({
      action: 'finish',
      intent: 'Listo',
      result: {
        title: 'Precio de las zapatillas',
        summary: 'El mejor precio es 89,90 USD en tienda.example.',
        table: { columns: ['Tienda', 'Precio'], rows: [['tienda.example', '89,90 USD']] },
      },
    });
    expect(done).toMatchObject({
      status: 'done',
      title: 'Precio de las zapatillas',
      host: 'tienda.example',
      steps: 2,
      plan: ['Abrir la tienda', 'Leer el precio', 'Comparar'],
      screenshot: 'SHOT',
    });
    expect(t.calls.map((c) => c.op)).toEqual(['open', 'act', 'act', 'close']);

    // Live events: step before each action, frame after, opened / closed.
    expect(t.events.map((e) => e.name)).toEqual([
      'browser.opened',
      'browser.step',
      'browser.frame',
      'browser.step',
      'browser.frame',
      'browser.closed',
    ]);
    const [step1] = t.named('browser.step');
    expect(step1!.data).toMatchObject({
      toolName: 'browse',
      label: 'Abriendo la tienda',
      step: 1,
      total: 3,
      host: 'tienda.example',
    });
    expect(t.events.every((e) => e.tool === 'browse')).toBe(true);
    // Throttled: the second frame came 800 ms after the first (< 1 s), no image.
    const frames = t.named('browser.frame').map((e) => e.data as Record<string, unknown>);
    expect(frames[0]!.shot).toBe('SHOT');
    expect(frames[1]!.shot).toBeUndefined();

    // Cloud time recorded on the run row.
    expect(t.prisma.browserRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { userId: 'user-a', conversationId: 'conv-1', status: 'running' },
      })
    );
    // Metered in whole minutes: a two-second run counts one minute.
    expect(t.prisma.browserRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'row-1' },
        data: expect.objectContaining({ status: 'done', steps: 2, durationMs: 60_000 }),
      })
    );
  });

  it('keeps the screenshot out of the model unless it asked and can see images', async () => {
    const plain = setup();
    const toModel = (
      plain.kit.tools.browse as unknown as {
        toModelOutput: (o: { output: unknown }) => { type: string; value: unknown };
      }
    ).toModelOutput;
    const text = toModel({ output: { status: 'ok', url: 'u', screenshot: 'SHOT' } });
    expect(text.type).toBe('json');
    expect(JSON.stringify(text.value)).not.toContain('SHOT');

    const seeing = setup({ vision: true });
    const shot = await seeing.browse({
      action: 'navigate',
      url: 'https://a.example',
      intent: 'Abrir',
    });
    expect(shot.screenshot).toBeUndefined();
    const asked = await seeing.browse({ action: 'screenshot', intent: 'Mirando la página' });
    expect(asked.screenshot).toBe('SHOT');
    const out = (
      seeing.kit.tools.browse as unknown as {
        toModelOutput: (o: { output: unknown }) => { type: string; value: Array<{ type: string }> };
      }
    ).toModelOutput({ output: asked });
    expect(out.type).toBe('content');
    expect(out.value.map((p) => p.type)).toEqual(['text', 'file']);
    // The final screenshot of `finish` is for the card, never the model.
    const fin = toModel({ output: { status: 'done', screenshot: 'SHOT' } });
    expect(JSON.stringify(fin.value)).not.toContain('SHOT');
  });

  it('turns service refusals into plain answers (private network, timeouts, stale refs)', async () => {
    const { driver } = mockDriver({
      act: vi.fn(async (_id: string, input: BrowserActionInput) => {
        if (input.url?.includes('internal'))
          throw new BrowserServiceError('private_network', 'blocked', 403);
        if (input.action === 'scroll') throw new BrowserServiceError('timeout', 'slow');
        return page('https://a.example');
      }),
    });
    const t = setup({ driver });
    expect(
      await t.browse({ action: 'navigate', url: 'http://internal.example', intent: 'Abrir' })
    ).toMatchObject({ status: 'blocked' });
    expect(
      await t.browse({ action: 'navigate', url: 'file:///etc/passwd', intent: 'x' })
    ).toMatchObject({ status: 'error' });
    expect(
      await t.browse({ action: 'scroll', direction: 'down', intent: 'Bajando' })
    ).toMatchObject({
      status: 'error',
    });
    await t.browse({ action: 'navigate', url: 'https://a.example', intent: 'Abrir' });
    expect(await t.browse({ action: 'click', ref: 'e99', intent: 'x' })).toMatchObject({
      status: 'error',
    });
  });

  it('enforces the run limits: plan time, one run per user, runs per hour; no step cap', async () => {
    const limited = setup({
      deps: { cloudTime: async () => ({ usedMs: 60_000, limitMs: 60_000 }) },
    });
    expect(
      await limited.browse({ action: 'navigate', url: 'https://a.example', intent: 'Abrir' })
    ).toMatchObject({ status: 'limit' });
    expect(limited.calls).toEqual([]);

    const a = setup({ userId: 'user-b' });
    await a.browse({ action: 'navigate', url: 'https://a.example', intent: 'Abrir' });
    const b = setup({ userId: 'user-b', conversationId: 'conv-2' });
    expect(
      await b.browse({ action: 'navigate', url: 'https://b.example', intent: 'Abrir' })
    ).toMatchObject({ status: 'busy' });
    await a.browse({ action: 'finish', intent: 'Listo', result: { title: 't', summary: 's' } });

    // Concurrency per user is configurable (Pro could have 3).
    const two = { ...CONFIG, concurrentPerUser: 2 };
    const p1 = setup({ userId: 'user-p', deps: { config: () => two } });
    const p2 = setup({ userId: 'user-p', conversationId: 'conv-9', deps: { config: () => two } });
    await p1.browse({ action: 'read', intent: 'Uno' });
    expect(await p2.browse({ action: 'read', intent: 'Dos' })).toMatchObject({ status: 'ok' });

    // No step cap (owner decision 2026-11-11): far past the old 20 actions,
    // every action still runs.
    for (let i = 0; i < 40; i++)
      expect(await a.browse({ action: 'read', intent: `Leyendo ${i}` })).toMatchObject({
        status: 'ok',
      });
    await a.browse({ action: 'finish', intent: 'Listo', result: { title: 't', summary: 's' } });

    // Runs per hour (3): runs 1 and 2 above, a third is fine, a fourth is not.
    await a.browse({ action: 'read', intent: 'Run 3' });
    await a.browse({ action: 'finish', intent: 'Listo', result: { title: 't', summary: 's' } });
    expect(await a.browse({ action: 'read', intent: 'Run 4' })).toMatchObject({
      status: 'rate_limited',
    });
  });

  it('the plan’s cloud time running out mid-run ends the run (the only time limit)', async () => {
    // 1 minute left on the plan; the fake clock moves 400 ms per reading.
    const t = setup({
      deps: { cloudTime: async () => ({ usedMs: 59 * 60_000, limitMs: 60 * 60_000 }) },
    });
    let last: Record<string, unknown> = {};
    for (let i = 0; i < 200 && last.status !== 'limit'; i++)
      last = await t.browse({ action: 'read', intent: `Leyendo ${i}` });
    expect(last).toMatchObject({ status: 'limit' });
    expect(String(last.error)).toMatch(/plan ran out/);
    await vi.waitFor(() => expect(t.driver.close).toHaveBeenCalledWith('session-1'));
  });

  it('a runaway session stops at the technical ceiling (hours, configurable), not at a step count', async () => {
    const t = setup({ deps: { config: () => ({ ...CONFIG, runCeilingMs: 20_000 }) } });
    let last: Record<string, unknown> = {};
    let ran = 0;
    for (let i = 0; i < 200 && last.status !== 'ceiling'; i++) {
      last = await t.browse({ action: 'read', intent: `Leyendo ${i}` });
      if (last.status === 'ok') ran++;
    }
    expect(ran).toBeGreaterThan(20);
    expect(last).toMatchObject({ status: 'ceiling' });
    await vi.waitFor(() =>
      expect(t.prisma.browserRun.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'failed' }) })
      )
    );
  });

  it('Stop closes the browser session at once', async () => {
    const t = setup();
    await t.browse({ action: 'navigate', url: 'https://a.example', intent: 'Abrir' });
    t.abort.abort();
    await vi.waitFor(() => expect(t.driver.close).toHaveBeenCalledWith('session-1'));
    await vi.waitFor(() =>
      expect(t.prisma.browserRun.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'stopped' }) })
      )
    );
  });
});

describe('browse tool: approvals for sensitive actions', () => {
  async function onShop(t: ReturnType<typeof setup>) {
    await t.browse({
      action: 'navigate',
      url: 'https://tienda.example/carrito',
      intent: 'Abriendo el carrito',
    });
    t.events.length = 0;
  }
  const request = (t: ReturnType<typeof setup>) =>
    t.events.find((e) => e.name === 'approval.request')?.data as
      | {
          callId: string;
          browser: Record<string, unknown>;
          destructive: boolean;
          argsSummary: string;
        }
      | undefined;

  it('paying waits for Permitir, saying what and how much; denied means not done', async () => {
    const t = setup();
    await onShop(t);
    const pending = t.browse({
      action: 'click',
      ref: 'e2',
      intent: 'Pagando',
      sensitive: {
        kind: 'payment',
        what: 'Comprar «Zapatillas Trail 42» por 89,90 USD',
        cost: '89,90 USD',
      },
    });
    await vi.waitFor(() => expect(request(t)).toBeDefined());
    const req = request(t)!;
    expect(req.browser).toEqual({
      kind: 'payment',
      what: 'Comprar «Zapatillas Trail 42» por 89,90 USD',
      cost: '89,90 USD',
      host: 'tienda.example',
      url: 'https://tienda.example/carrito',
      element: 'Pagar 89,90 USD',
    });
    expect(req.destructive).toBe(true);
    expect(req.argsSummary).toContain('cost: "89,90 USD"');
    // Nothing happened on the page yet.
    expect(t.calls.filter((c) => c.op === 'act')).toHaveLength(1);
    decideApproval({
      userId: 'user-a',
      conversationId: 'conv-1',
      callId: req.callId,
      approved: false,
    });
    expect(await pending).toMatchObject({ status: 'denied', denied: true });
    expect(t.calls.filter((c) => c.op === 'act')).toHaveLength(1);
  });

  it('asks even when the model did not declare it (a submit / pay button), and acts once allowed', async () => {
    const t = setup();
    await onShop(t);
    const pending = t.browse({ action: 'click', ref: 'e2', intent: 'Siguiente' });
    await vi.waitFor(() => expect(request(t)).toBeDefined());
    expect(request(t)!.browser).toMatchObject({
      kind: 'payment',
      what: 'Pulsar «Pagar 89,90 USD»',
    });
    decideApproval({
      userId: 'user-a',
      conversationId: 'conv-1',
      callId: request(t)!.callId,
      approved: true,
    });
    expect(await pending).toMatchObject({ status: 'ok' });
    expect(t.calls.at(-1)).toMatchObject({ op: 'act', input: { action: 'click', ref: 'e2' } });
    expect(t.events.map((e) => e.name)).toEqual([
      'browser.step',
      'approval.request',
      'approval.resolved',
      'browser.frame',
    ]);
  });

  it('personal data asks; a search box does not', async () => {
    const t = setup();
    await onShop(t);
    expect(
      await t.browse({ action: 'type', ref: 'e4', text: 'zapatillas trail', intent: 'Buscando' })
    ).toMatchObject({ status: 'ok' });
    expect(request(t)).toBeUndefined();
    const pending = t.browse({
      action: 'type',
      ref: 'e5',
      text: 'ana@example.com',
      intent: 'Correo',
    });
    await vi.waitFor(() => expect(request(t)).toBeDefined());
    expect(request(t)!.browser).toMatchObject({ kind: 'personal_data' });
    decideApproval({
      userId: 'user-a',
      conversationId: 'conv-1',
      callId: request(t)!.callId,
      approved: true,
    });
    expect(await pending).toMatchObject({ status: 'ok' });
  });

  it('never types a password, never accepts every cookie, never touches a CAPTCHA', async () => {
    const t = setup();
    await onShop(t);
    expect(
      await t.browse({ action: 'type', ref: 'e3', text: 'hunter2', intent: 'Contraseña' })
    ).toMatchObject({ status: 'needs_user', reason: 'secret_field' });
    expect(await t.browse({ action: 'click', ref: 'e6', intent: 'Cookies' })).toMatchObject({
      status: 'refused',
      reason: 'accept_all_cookies',
    });
    expect(t.calls.filter((c) => c.op === 'act')).toHaveLength(1);

    const { driver } = mockDriver({
      act: vi.fn(async () => page('https://x.example', { captcha: true })),
    });
    const c = setup({ driver, userId: 'user-c' });
    expect(
      await c.browse({ action: 'navigate', url: 'https://x.example', intent: 'Abrir' })
    ).toMatchObject({ status: 'blocked' });
  });
});

describe('describeElement', () => {
  it('is one compact line with what the model needs', () => {
    expect(
      describeElement({
        ref: 'e9',
        role: 'combobox',
        name: 'Talla',
        tag: 'select',
        options: ['40', '41', '42'],
      })
    ).toBe('e9 combobox «Talla» options=40|41|42');
    expect(describeElement(SHOP[1]!)).toBe('e2 button «Pagar 89,90 USD» [submit]');
  });
});
