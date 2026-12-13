import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startOAuthFixture, type OAuthFixture } from './__fixtures__/oauth-server';
import { startFixtureServer, type FixtureServer } from './__fixtures__/mcp-server';
import { createGuardedFetch, type FetchLike } from './guarded-fetch';
import {
  findWebsiteIcon,
  httpsUrl,
  listRegistryServers,
  mapCategory,
  markFor,
  parseRegistryServer,
  pickIcon,
  politeFetch,
  probeRemote,
  registryId,
  sanitizeText,
  selectCandidates,
  syncRegistry,
  SYNC_USER_AGENT,
  type RegistryCandidate,
  type RegistryRow,
  type RegistryStore,
} from './registry-sync';

/** A registry `ServerResponse` (schema 2025-12-11) with sane defaults. */
function item(
  name: string,
  server: Record<string, unknown> = {},
  official: Record<string, unknown> = {}
) {
  const domain = name.split('/')[0]!.split('.').reverse().join('.');
  return {
    server: {
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
      name,
      description: `${name} does things.`,
      version: '1.0.0',
      websiteUrl: `https://${domain}/`,
      remotes: [{ type: 'streamable-http', url: `https://mcp.${domain}/mcp` }],
      ...server,
    },
    _meta: {
      'io.modelcontextprotocol.registry/official': {
        status: 'active',
        isLatest: true,
        publishedAt: '2026-10-01T00:00:00Z',
        statusChangedAt: '2026-10-01T00:00:00Z',
        ...official,
      },
    },
  };
}

function candidate(name: string, url: string, extra: Partial<RegistryCandidate> = {}) {
  return {
    id: registryId(name),
    registryName: name,
    name,
    description: '',
    category: 'other' as const,
    remotes: [{ url, transport: 'streamable-http' as const }],
    websiteUrl: 'https://example.org/',
    iconUrl: null,
    version: '1',
    ...extra,
  };
}

describe('registry: sanitising untrusted text and URLs', () => {
  it('strips control/bidi characters and markup, collapses spaces and caps length', () => {
    expect(sanitizeText('  Hi‮<script>alert(1)</script>\n\tthere\u0000 ', 100)).toBe(
      'Hi scriptalert(1)/script there'
    );
    const long = sanitizeText('word '.repeat(100), 30);
    expect(long.length).toBeLessThanOrEqual(30);
    expect(long.endsWith('…')).toBe(true);
    expect(sanitizeText(42, 10)).toBe('');
  });

  it('keeps only https URLs without credentials or templates', () => {
    expect(httpsUrl('https://mcp.example.com/mcp#x')).toBe('https://mcp.example.com/mcp');
    expect(httpsUrl('http://mcp.example.com/mcp')).toBeNull();
    expect(httpsUrl('https://user:pw@mcp.example.com/')).toBeNull();
    expect(httpsUrl('https://{tenant}.example.com/mcp')).toBeNull();
    expect(httpsUrl('https://localhost/mcp')).toBeNull();
    expect(httpsUrl('javascript:alert(1)')).toBeNull();
    expect(httpsUrl(`https://a.com/${'x'.repeat(3000)}`)).toBeNull();
  });

  it('derives stable ids the icon route accepts', () => {
    expect(registryId('io.example/mcp')).toBe('reg:io.example-mcp');
    const long = registryId(`io.github.someone/${'very-long-name-'.repeat(8)}`);
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toBe(registryId(`io.github.someone/${'very-long-name-'.repeat(8)}`));
    for (const id of [registryId('io.example/mcp'), long, registryId('A_B/Ç!')]) {
      expect(id).toMatch(/^[a-z0-9][a-z0-9._:-]{0,127}$/i);
    }
    expect(markFor('Example Notes')).toBe('EN');
    expect(markFor('inference.sh')).toBe('IS');
    expect(markFor('Zed')).toBe('Ze');
  });

  it('maps registry text to a category, else other', () => {
    expect(mapCategory('Acme Pay', 'Accept payments and send invoices')).toBe('payments');
    expect(mapCategory('Tracker', 'Manage issues and sprints')).toBe('projects');
    expect(mapCategory('PG', 'Query your Postgres database')).toBe('data');
    expect(mapCategory('Disc golf', 'Players and courses')).toBe('other');
  });

  it('picks an https raster icon, light theme first, never SVG', () => {
    expect(
      pickIcon([
        { src: 'https://x.com/i.svg', mimeType: 'image/svg+xml' },
        { src: 'https://x.com/dark.png', theme: 'dark' },
        { src: 'https://x.com/light.png', theme: 'light' },
        { src: 'http://x.com/insecure.png' },
      ])
    ).toBe('https://x.com/light.png');
    expect(pickIcon([{ src: 'https://x.com/logo.svg' }])).toBeNull();
    expect(pickIcon('nope')).toBeNull();
  });
});

describe('registry: parse and select', () => {
  it('keeps the latest active server with an https remote', () => {
    const c = parseRegistryServer(
      item('com.acme/mcp', {
        title: 'Acme <b>Tasks</b>',
        description: 'Manage tasks​ and projects.',
        icons: [{ src: 'https://acme.com/icon.png' }],
        remotes: [
          { type: 'sse', url: 'https://mcp.acme.com/sse' },
          { type: 'streamable-http', url: 'https://mcp.acme.com/mcp' },
        ],
      })
    );
    expect(c).toMatchObject({
      id: 'reg:com.acme-mcp',
      name: 'Acme bTasks/b',
      description: 'Manage tasks and projects.',
      category: 'projects',
      iconUrl: 'https://acme.com/icon.png',
      websiteUrl: 'https://acme.com/',
      remotes: [
        { url: 'https://mcp.acme.com/mcp', transport: 'streamable-http' },
        { url: 'https://mcp.acme.com/sse', transport: 'sse' },
      ],
    });
  });

  it('drops stdio-only, http, templated, keyed, deprecated, old and nameless servers', () => {
    const drop = [
      item('io.a/x', { remotes: undefined, packages: [{ registryType: 'npm' }] }),
      item('io.b/x', { remotes: [{ type: 'stdio' }] }),
      item('io.c/x', { remotes: [{ type: 'streamable-http', url: 'http://mcp.c.io/mcp' }] }),
      item('io.d/x', {
        remotes: [{ type: 'streamable-http', url: 'https://{tenant}.d.io/mcp' }],
      }),
      item('io.e/x', {
        remotes: [
          {
            type: 'streamable-http',
            url: 'https://mcp.e.io/mcp',
            headers: [{ name: 'X-Api-Key', isRequired: true, isSecret: true }],
          },
        ],
      }),
      item('io.f/x', {}, { status: 'deprecated' }),
      item('io.g/x', {}, { isLatest: false }),
      item('<script>/x'),
      item('io.h/x', { title: '<<>>', name: 'io.h/---' }),
      { nope: true },
    ];
    for (const raw of drop) expect(parseRegistryServer(raw)).toBeNull();
    // An optional header (e.g. a key for higher limits) is fine.
    expect(
      parseRegistryServer(
        item('io.i/x', {
          remotes: [
            {
              type: 'streamable-http',
              url: 'https://mcp.i.io/mcp',
              headers: [{ name: 'Authorization', isSecret: true }],
            },
          ],
        })
      )
    ).not.toBeNull();
  });

  it('dedupes by URL, needs a website, drops gateways and lets the curated list win', () => {
    const list = [
      candidate('io.z/one', 'https://mcp.z.io/mcp'),
      candidate('io.a/dupe', 'https://MCP.z.io/mcp/'),
      candidate('io.nosite/x', 'https://mcp.nosite.io/mcp', { websiteUrl: null }),
      candidate('com.notion/other', 'https://api.notion.com/mcp'),
      candidate('app.linear/mcp', 'https://mcp.linear.app/mcp'),
      ...[1, 2, 3, 4].map((n) => candidate(`io.gw/s${n}`, `https://gw.io/s${n}`)),
      ...[1, 2].map((n) => candidate(`io.two/s${n}`, `https://two.io/s${n}`)),
    ];
    const kept = selectCandidates(list, {
      curatedUrls: ['https://mcp.notion.com/mcp', 'https://mcp.linear.app/mcp'],
    }).map((c) => c.registryName);
    expect(kept).toEqual(['io.a/dupe', 'io.two/s1', 'io.two/s2']);
  });
});

describe('registry: network', () => {
  let fx: OAuthFixture;
  let fxNoDcr: OAuthFixture;
  let open: FixtureServer;
  const local = createGuardedFetch({ allowPrivate: true });

  beforeAll(async () => {
    fx = await startOAuthFixture();
    fxNoDcr = await startOAuthFixture({ dcr: false });
    open = await startFixtureServer('streamable');
  });
  afterAll(async () => {
    await Promise.all([fx.close(), fxNoDcr.close(), open.close()]);
  });

  it('probes like the curated list: 401 → resource metadata → registration_endpoint', async () => {
    const seam = { requireHttps: false };
    expect(
      await probeRemote({ url: fx.mcpUrl, transport: 'streamable-http' }, local, seam)
    ).toEqual({ ok: true, auth: 'oauth' });
    expect(
      await probeRemote({ url: fxNoDcr.mcpUrl, transport: 'streamable-http' }, local, seam)
    ).toEqual({ ok: false, error: 'no_registration' });
    // Plain http endpoints of the authorization server do not pass for real.
    expect(await probeRemote({ url: fx.mcpUrl, transport: 'streamable-http' }, local)).toEqual({
      ok: false,
      error: 'endpoints_not_https',
    });
    expect(await probeRemote({ url: open.url, transport: 'streamable-http' }, local)).toEqual({
      ok: true,
      auth: 'none',
    });
    const missing = await probeRemote(
      { url: `${fx.base}/nothing-here`, transport: 'streamable-http' },
      local
    );
    expect(missing.ok).toBe(false);
  });

  it('refuses private addresses with the default guard', async () => {
    const guarded = createGuardedFetch({ allowPrivate: false });
    const res = await probeRemote({ url: fx.mcpUrl, transport: 'streamable-http' }, guarded);
    expect(res).toMatchObject({ ok: false });
    expect((res as { error: string }).error).toMatch(/^unreachable/);
  });

  it('sends a generic User-Agent and aborts slow requests', async () => {
    let seen = '';
    const slow: FetchLike = (_url, init) => {
      seen = new Headers(init?.headers).get('user-agent') ?? '';
      return new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      );
    };
    const res = await probeRemote(
      { url: 'https://slow.example/mcp', transport: 'streamable-http' },
      politeFetch(slow, 50)
    );
    expect(seen).toBe(SYNC_USER_AGENT);
    expect(res).toEqual({ ok: false, error: 'unreachable: aborted' });
  });

  it('reads an icon link from the website head', async () => {
    const html = `<html><head><link rel="stylesheet" href="/a.css">
      <link rel="icon" href="/favicon.svg" type="image/svg+xml">
      <link rel="icon" href="/favicon-32.png">
      <link rel="apple-touch-icon" href="https://cdn.example.com/touch.png">
      </head><body><link rel="icon" href="/late.png"></body></html>`;
    const f: FetchLike = async () =>
      new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    expect(await findWebsiteIcon('https://example.com/', f)).toBe(
      'https://cdn.example.com/touch.png'
    );
    const none: FetchLike = async () => new Response('{}', { headers: { 'content-type': 'x' } });
    expect(await findWebsiteIcon('https://example.com/', none)).toBeNull();
  });
});

/** A fake internet: the registry pages plus a few MCP servers, no sockets. */
function fakeWeb(pages: unknown[][]) {
  const calls: string[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const oauthHost = (host: string, dcr: boolean) => ({
    prm: {
      resource: `https://${host}/mcp`,
      authorization_servers: [`https://auth.${host}`],
    },
    as: {
      issuer: `https://auth.${host}`,
      authorization_endpoint: `https://auth.${host}/authorize`,
      token_endpoint: `https://auth.${host}/token`,
      ...(dcr ? { registration_endpoint: `https://auth.${host}/register` } : {}),
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
    },
  });
  const hosts: Record<string, ReturnType<typeof oauthHost>> = {
    'mcp.good.io': oauthHost('mcp.good.io', true),
    'mcp.nodcr.io': oauthHost('mcp.nodcr.io', false),
  };
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    calls.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`);
    if (url.host === 'registry.test') {
      const cursor = Number(url.searchParams.get('cursor') ?? '0');
      expect(url.searchParams.get('version')).toBe('latest');
      const servers = pages[cursor] ?? [];
      return json({
        servers,
        metadata: {
          count: servers.length,
          ...(cursor + 1 < pages.length ? { nextCursor: String(cursor + 1) } : {}),
        },
      });
    }
    if (url.host === 'mcp.open.io' && url.pathname === '/mcp') {
      return new Response('event: message\ndata: {}\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    if (url.host === 'mcp.down.io') throw new Error('connect ECONNREFUSED');
    if (url.host === 'open.io' && url.pathname === '/') {
      return new Response('<head><link rel="icon" href="/icon.png"></head>', {
        headers: { 'content-type': 'text/html' },
      });
    }
    const authHost = url.host.replace(/^auth\./, '');
    const h = hosts[url.host] ?? hosts[authHost];
    if (h) {
      if (url.pathname === '/mcp') return new Response(null, { status: 401 });
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(h.prm);
      if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) return json(h.as);
    }
    return new Response('not found', { status: 404 });
  };
  return { fetch, calls };
}

function memoryStore(initial: RegistryRow[] = []): RegistryStore & { rows: RegistryRow[] } {
  const store = {
    rows: initial,
    list: async () => store.rows,
    replaceAll: async (rows: RegistryRow[]) => {
      store.rows = rows;
    },
  };
  return store;
}

describe('registry: sync', () => {
  const pages = [
    [
      item('io.good/mcp', { icons: [{ src: 'https://good.io/icon.png' }] }),
      item('io.nodcr/mcp'),
      item('io.open/mcp'),
    ],
    [item('io.down/mcp'), item('io.stdio/mcp', { remotes: [{ type: 'stdio' }] })],
  ];

  it('pages through the registry, probes each candidate and stores the result', async () => {
    const web = fakeWeb(pages);
    const store = memoryStore();
    const now = new Date('2026-11-12T10:00:00Z');
    const s = await syncRegistry({
      store,
      fetch: web.fetch,
      baseUrl: 'https://registry.test',
      now: () => now,
      curatedUrls: [],
    });
    expect(s).toMatchObject({
      seen: 5,
      remote: 4,
      candidates: 4,
      probed: 4,
      passed: 2,
      oauth: 1,
      none: 1,
      failed: 2,
      listedOauth: 1,
      listedNone: 1,
    });
    expect(s.failures).toEqual({ no_registration: 1, unreachable: 1 });
    const byName = new Map(store.rows.map((r) => [r.registryName, r]));
    expect(byName.get('io.good/mcp')).toMatchObject({
      id: 'reg:io.good-mcp',
      ok: true,
      auth: 'oauth',
      iconUrl: 'https://good.io/icon.png',
      lastOkAt: now,
    });
    // No registry icon: the website's <link rel="icon"> is used.
    expect(byName.get('io.open/mcp')).toMatchObject({
      auth: 'none',
      iconUrl: 'https://open.io/icon.png',
    });
    expect(byName.get('io.nodcr/mcp')).toMatchObject({ ok: false, lastError: 'no_registration' });
  });

  it('a failed page keeps the stored snapshot', async () => {
    const store = memoryStore([{ registryName: 'keep' } as RegistryRow]);
    const failing: FetchLike = async () => new Response('busy', { status: 503 });
    await expect(
      syncRegistry({ store, fetch: failing, baseUrl: 'https://registry.test' })
    ).rejects.toThrow(/503/);
    expect(store.rows).toEqual([{ registryName: 'keep' }]);
  });

  it('probes within a budget (never checked first) and keeps the last good probe', async () => {
    const web = fakeWeb(pages);
    const earlier = new Date('2026-11-01T00:00:00Z');
    const store = memoryStore([
      {
        id: 'reg:io.down-mcp',
        registryName: 'io.down/mcp',
        name: 'down',
        description: '',
        category: 'other',
        url: 'https://mcp.down.io/mcp',
        transport: 'streamable-http',
        auth: 'oauth',
        websiteUrl: 'https://down.io/',
        iconUrl: null,
        version: '1',
        ok: true,
        lastError: null,
        checkedAt: earlier,
        lastOkAt: earlier,
      },
    ]);
    const s = await syncRegistry({
      store,
      fetch: web.fetch,
      baseUrl: 'https://registry.test',
      maxProbes: 3,
      curatedUrls: [],
    });
    expect(s.probed).toBe(3);
    const down = store.rows.find((r) => r.registryName === 'io.down/mcp')!;
    // Not probed this run (it was checked before): its last good state stays.
    expect(down).toMatchObject({ ok: true, lastOkAt: earlier, checkedAt: earlier });

    // Next run: now it is the stalest; it fails but keeps lastOkAt.
    const again = await syncRegistry({
      store,
      fetch: web.fetch,
      baseUrl: 'https://registry.test',
      maxProbes: 1,
      curatedUrls: [],
    });
    expect(again.probed).toBe(1);
    const after = store.rows.find((r) => r.registryName === 'io.down/mcp')!;
    expect(after).toMatchObject({ ok: false, lastOkAt: earlier });
    expect(after.lastError).toMatch(/^unreachable/);
  });

  it('dry run leaves the store alone', async () => {
    const web = fakeWeb(pages);
    const store = memoryStore();
    const s = await syncRegistry({
      store,
      fetch: web.fetch,
      baseUrl: 'https://registry.test',
      dryRun: true,
      curatedUrls: [],
    });
    expect(s.rows).toHaveLength(4);
    expect(store.rows).toEqual([]);
  });

  it('stops at the page limit instead of looping forever', async () => {
    const loop: FetchLike = async () =>
      new Response(JSON.stringify({ servers: [item('io.x/y')], metadata: { nextCursor: 'n' } }), {
        headers: { 'content-type': 'application/json' },
      });
    let n = 0;
    const counting: FetchLike = async (u, i) => {
      n++;
      const res = await loop(u, i);
      return n > 1
        ? new Response(
            JSON.stringify({ servers: [item('io.x/y')], metadata: { nextCursor: `n${n}` } }),
            { headers: { 'content-type': 'application/json' } }
          )
        : res;
    };
    await expect(
      listRegistryServers({ fetch: counting, baseUrl: 'https://registry.test', maxPages: 3 })
    ).rejects.toThrow(/page limit/);
    // A repeated cursor ends the listing.
    const same = await listRegistryServers({ fetch: loop, baseUrl: 'https://registry.test' });
    expect(same.seen).toBe(2);
  });
});

describe('brand impersonation and publisher domains', () => {
  it('drops a name that leads with a brand it does not own', async () => {
    const { impersonatesBrand } = await import('./registry-sync');
    expect(impersonatesBrand('Google Ads', 'https://google-ads.b77.ai/mcp')).toBe(true);
    expect(impersonatesBrand('Slack', 'https://slack.example.ai/mcp')).toBe(true);
    expect(impersonatesBrand('GitHub', 'https://api.githubcopilot.com/mcp/')).toBe(false);
    expect(impersonatesBrand('Revenue Analyst for HubSpot', 'https://x.example.ai/mcp')).toBe(
      false
    );
    expect(impersonatesBrand('box by Simular', 'https://mcp.box.simular.ai/mcp')).toBe(false);
    expect(impersonatesBrand('Slackline', 'https://slackline.wakeshift.ai/mcp')).toBe(false);
  });
});
