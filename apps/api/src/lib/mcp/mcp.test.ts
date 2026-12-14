import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LookupAddress } from 'node:dns';
import http from 'node:http';
import { getMcpConfig, type McpConfig } from './config';
import { slugifyServerName, uniqueSlug, namespacedToolName, MAX_TOOL_NAME_LENGTH } from './names';
import { normalizeTool, toolStates } from './catalog';
import { formatMcpToolResult } from './result';
import { createGuardedFetch, createGuardedLookup, McpNetworkError } from './guarded-fetch';
import { buildAuthHeaders, callMcpTool, isValidAuthHeaderName, probeMcpServer } from './service';
import { startFixtureServer, type FixtureServer } from './__fixtures__/mcp-server';

const openConfig: McpConfig = {
  ...getMcpConfig({}),
  allowPrivateNetworks: true,
  connectTimeoutMs: 5_000,
  toolTimeoutMs: 500,
  maxOutputChars: 1_000,
};

describe('config', () => {
  it('defaults to the safe policy and clamps numbers', () => {
    const c = getMcpConfig({});
    expect(c.allowPrivateNetworks).toBe(false);
    expect(c.toolTimeoutMs).toBe(30_000);
    expect(getMcpConfig({ MCP_TOOL_TIMEOUT_MS: '5' }).toolTimeoutMs).toBe(1_000);
    expect(getMcpConfig({ MCP_ALLOW_PRIVATE_NETWORKS: 'TRUE' }).allowPrivateNetworks).toBe(true);
  });
});

describe('names', () => {
  it('slugifies server names without the __ separator', () => {
    expect(slugifyServerName('Mi Servidor — Notión!')).toBe('mi_servidor_notion');
    expect(slugifyServerName('a__b')).toBe('a_b');
    expect(slugifyServerName('!!!')).toBe('server');
    expect(uniqueSlug('github', new Set(['github', 'github_2']))).toBe('github_3');
  });

  it('namespaces tools within the 64-char provider limit', () => {
    expect(namespacedToolName('gh', 'search_issues')).toBe('mcp__gh__search_issues');
    const sanitized = namespacedToolName('gh', 'search.issues');
    expect(sanitized).toMatch(/^mcp__gh__search_issues_[0-9a-f]{6}$/);
    const long = namespacedToolName('server_with_long_name', 'x'.repeat(80));
    expect(long.length).toBeLessThanOrEqual(MAX_TOOL_NAME_LENGTH);
    expect(long).not.toBe(namespacedToolName('server_with_long_name', 'x'.repeat(81)));
  });
});

describe('catalog policy', () => {
  const cache = [
    { name: 'read', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'write', inputSchema: { type: 'object' } },
    { name: 'delete', inputSchema: {}, annotations: { destructiveHint: true } },
    { bogus: true },
  ];

  it('offers every enabled tool and flags write tools that still need per-call approval', () => {
    const states = toolStates({
      slug: 's',
      toolsCache: cache,
      disabledTools: [],
      autoApprovedTools: ['write'],
    });
    expect(states.map((s) => [s.name, s.offered])).toEqual([
      ['read', true],
      ['write', true],
      ['delete', true],
    ]);
    expect(states.map((s) => [s.name, s.needsApproval])).toEqual([
      ['read', false],
      ['write', false],
      ['delete', true],
    ]);
    expect(states[2]!.destructive).toBe(true);
  });

  it('never offers disabled tools', () => {
    const states = toolStates({
      slug: 's',
      toolsCache: cache,
      disabledTools: ['read', 'write', 'delete'],
      autoApprovedTools: ['write'],
    });
    expect(states.filter((s) => s.offered)).toEqual([]);
  });

  it('normalizes untrusted tool entries', () => {
    expect(normalizeTool({ name: '' })).toBeNull();
    expect(normalizeTool({ name: 'x', inputSchema: 'nope' })?.inputSchema).toEqual({
      type: 'object',
    });
    expect(
      normalizeTool({
        name: 'x',
        inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', properties: {} },
      })?.inputSchema
    ).toEqual({ type: 'object', properties: {} });
    expect(normalizeTool({ name: 'x', description: 'd'.repeat(5000) })?.description).toHaveLength(
      2000
    );
  });
});

describe('result formatting', () => {
  it('flattens content blocks and marks output untrusted', () => {
    const out = formatMcpToolResult(
      {
        content: [
          { type: 'text', text: 'hello' },
          { type: 'image', data: 'AAAA', mimeType: 'image/png' },
          { type: 'resource', resource: { uri: 'file://a', text: 'res text' } },
        ],
      },
      { server: 'S', tool: 't', maxChars: 1000 }
    );
    expect(out).toEqual({
      server: 'S',
      tool: 't',
      untrusted: true,
      content: 'hello\n\n[image omitted: image/png]\n\nres text',
    });
  });

  it('caps the output size and falls back to structuredContent', () => {
    const big = formatMcpToolResult(
      { content: [{ type: 'text', text: 'y'.repeat(50) }], isError: true },
      { server: 'S', tool: 't', maxChars: 10 }
    );
    expect(big.truncated).toBe(true);
    expect(big.isError).toBe(true);
    expect(big.content.startsWith('y'.repeat(10))).toBe(true);
    const structured = formatMcpToolResult(
      { content: [], structuredContent: { a: 1 } },
      { server: 'S', tool: 't', maxChars: 100 }
    );
    expect(structured.content).toBe('{"a":1}');
  });
});

describe('auth headers', () => {
  it('builds bearer and custom headers and rejects reserved names', () => {
    expect(buildAuthHeaders('bearer', null, 'tok')).toEqual({ Authorization: 'Bearer tok' });
    expect(buildAuthHeaders('header', 'X-Api-Key', 'k')).toEqual({ 'X-Api-Key': 'k' });
    expect(buildAuthHeaders('header', 'Host', 'k')).toEqual({});
    expect(buildAuthHeaders('none', null, 'k')).toEqual({});
    expect(isValidAuthHeaderName('Mcp-Session-Id')).toBe(false);
    expect(isValidAuthHeaderName('bad header')).toBe(false);
  });
});

describe('response size cap', () => {
  let srv: http.Server;
  let base = '';
  beforeAll(async () => {
    srv = http.createServer((req, res) => {
      if (req.url === '/declared') {
        res.writeHead(200, { 'content-length': '10000000' });
        res.end('x');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = Buffer.alloc(8192, 97);
      const timer = setInterval(() => res.write(chunk), 1);
      res.on('close', () => clearInterval(timer));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  });

  it('errors an unbounded streamed body once it passes the byte cap', async () => {
    const guarded = createGuardedFetch({ allowPrivate: true, maxResponseBytes: 50_000 });
    const res = await guarded(`${base}/stream`);
    let total = 0;
    const err = await (async () => {
      try {
        for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) total += c.length;
      } catch (e) {
        return e;
      }
    })();
    expect(err).toMatchObject({ code: 'response_too_large' });
    expect(total).toBeLessThanOrEqual(50_000);
  });

  it('refuses a declared Content-Length over the cap before reading', async () => {
    const guarded = createGuardedFetch({ allowPrivate: true, maxResponseBytes: 50_000 });
    await expect(guarded(`${base}/declared`)).rejects.toMatchObject({
      code: 'response_too_large',
    });
  });

  it('skips tools with an oversized inputSchema and caps the per-server cache', async () => {
    const huge = { type: 'object', properties: { a: { description: 'x'.repeat(40_000) } } };
    expect(normalizeTool({ name: 'big', inputSchema: huge })).toBeNull();
    expect(normalizeTool({ name: 'ok', inputSchema: { type: 'object' } })).not.toBeNull();
    expect(getMcpConfig({}).maxResponseBytes).toBe(5 * 1024 * 1024);
    expect(getMcpConfig({ MCP_MAX_RESPONSE_BYTES: '9999999999' }).maxResponseBytes).toBe(
      100 * 1024 * 1024
    );
  });
});

describe('SSRF guard', () => {
  const fakeResolver =
    (addresses: LookupAddress[]) =>
    (
      _h: string,
      _o: unknown,
      cb: (err: NodeJS.ErrnoException | null, a: LookupAddress[]) => void
    ) =>
      cb(null, addresses);

  function runLookup(addresses: LookupAddress[], all: boolean) {
    return new Promise<{ err: Error | null; address: unknown }>((resolve) => {
      createGuardedLookup(fakeResolver(addresses))('rebind.example.com', { all }, (err, address) =>
        resolve({ err, address })
      );
    });
  }

  it('refuses a hostname that resolves to a private address (DNS rebinding)', async () => {
    const { err } = await runLookup(
      [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
      true
    );
    expect(err).toBeInstanceOf(McpNetworkError);
    expect((err as McpNetworkError).code).toBe('private_network');
  });

  it('refuses IPv4-mapped IPv6 metadata answers', async () => {
    const { err } = await runLookup([{ address: '::ffff:169.254.169.254', family: 6 }], false);
    expect(err).toBeInstanceOf(McpNetworkError);
  });

  it('passes public answers through in both callback shapes', async () => {
    const pub = [{ address: '93.184.216.34', family: 4 }];
    expect(await runLookup(pub, false)).toEqual({ err: null, address: '93.184.216.34' });
    expect(await runLookup(pub, true)).toEqual({ err: null, address: pub });
  });

  it('re-checks the resolved address at connect time', async () => {
    const guarded = createGuardedFetch({
      allowPrivate: false,
      resolver: fakeResolver([{ address: '127.0.0.1', family: 4 }]),
    });
    const err = await guarded('https://rebind.example.com/mcp').catch((e: unknown) => e);
    const chain: unknown[] = [];
    for (let e = err; e; e = (e as { cause?: unknown }).cause) chain.push(e);
    expect(chain.some((e) => e instanceof McpNetworkError)).toBe(true);
  });

  it('rejects private URLs before any request', async () => {
    const guarded = createGuardedFetch({ allowPrivate: false });
    await expect(guarded('http://127.0.0.1:1/mcp')).rejects.toBeInstanceOf(McpNetworkError);
    await expect(guarded('https://169.254.169.254/')).rejects.toThrow(/private_network/);
    await expect(guarded('https://localhost/')).rejects.toThrow(/private_network/);
  });

  it('reports a blocked server through probe without throwing', async () => {
    const result = await probeMcpServer(
      { url: 'https://10.0.0.1/mcp', transport: 'auto', headers: {} },
      { ...openConfig, allowPrivateNetworks: false }
    );
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/private_network/) });
  });
});

describe('against a real MCP server', () => {
  let streamable: FixtureServer;
  let sseOnly: FixtureServer;
  let redirect: FixtureServer;

  beforeAll(async () => {
    [streamable, sseOnly, redirect] = await Promise.all([
      startFixtureServer('streamable'),
      startFixtureServer('sse-only'),
      startFixtureServer('redirect'),
    ]);
  });
  afterAll(async () => {
    await Promise.all([streamable.close(), sseOnly.close(), redirect.close()]);
  });

  it('lists tools with annotations over Streamable HTTP and sends auth headers', async () => {
    const result = await probeMcpServer(
      { url: streamable.url, transport: 'auto', headers: { Authorization: 'Bearer s3cret' } },
      openConfig
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.transport).toBe('streamable-http');
    const names = result.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['echo', 'write_note', 'big', 'fail', 'slow']));
    expect(result.tools.find((t) => t.name === 'echo')?.annotations?.readOnlyHint).toBe(true);
    expect(result.tools.find((t) => t.name === 'echo')?.inputSchema).toMatchObject({
      type: 'object',
      properties: { text: { type: 'string' } },
    });
    expect(streamable.lastHeaders().authorization).toBe('Bearer s3cret');
  });

  it('falls back to the legacy SSE transport', async () => {
    const result = await probeMcpServer(
      { url: sseOnly.url, transport: 'auto', headers: {} },
      openConfig
    );
    expect(result).toMatchObject({ ok: true, transport: 'sse' });
  });

  it('calls a tool and returns capped, untrusted output', async () => {
    const endpoint = { url: streamable.url, transport: 'streamable-http' as const, headers: {} };
    const echo = await callMcpTool(
      endpoint,
      { serverName: 'Fixture', toolName: 'echo', args: { text: 'hi' } },
      openConfig
    );
    expect(echo).toEqual({ server: 'Fixture', tool: 'echo', untrusted: true, content: 'echo: hi' });

    const big = await callMcpTool(
      endpoint,
      { serverName: 'Fixture', toolName: 'big', args: {} },
      openConfig
    );
    expect(big).toMatchObject({ truncated: true });

    const failed = await callMcpTool(
      endpoint,
      { serverName: 'Fixture', toolName: 'fail', args: {} },
      openConfig
    );
    expect(failed).toMatchObject({ isError: true, content: 'boom' });
  });

  it('turns timeouts and unknown tools into error results', async () => {
    const endpoint = { url: streamable.url, transport: 'streamable-http' as const, headers: {} };
    const slow = await callMcpTool(
      endpoint,
      { serverName: 'Fixture', toolName: 'slow', args: {} },
      openConfig
    );
    expect(slow).toMatchObject({ error: expect.any(String) });

    const missing = await callMcpTool(
      endpoint,
      { serverName: 'Fixture', toolName: 'nope', args: {} },
      openConfig
    );
    expect('error' in missing || ('isError' in missing && missing.isError)).toBe(true);
  });

  it('does not follow redirects', async () => {
    const result = await probeMcpServer(
      { url: redirect.url, transport: 'streamable-http', headers: {} },
      openConfig
    );
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/redirect/i) });
  });
});
