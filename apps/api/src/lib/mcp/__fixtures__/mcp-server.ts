/**
 * Test fixture (imported only by *.test.ts): a real MCP server built with the
 * official SDK, served on 127.0.0.1 over Streamable HTTP and/or legacy SSE.
 */
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { z } from 'zod';

export interface FixtureServer {
  url: string;
  /** Authorization / custom headers seen on the last request. */
  lastHeaders: () => http.IncomingHttpHeaders;
  close: () => Promise<void>;
}

export function buildMcp(): McpServer {
  const server = new McpServer({ name: 'fixture', version: '1.0.0' });
  server.registerTool(
    'echo',
    {
      description: 'Echo the text back',
      inputSchema: { text: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ text }) => ({ content: [{ type: 'text', text: `echo: ${text}` }] })
  );
  server.registerTool(
    'write_note',
    { description: 'Writes a note', inputSchema: { note: z.string() } },
    async ({ note }) => ({ content: [{ type: 'text', text: `saved ${note}` }] })
  );
  server.registerTool(
    'big',
    { description: 'Huge output', annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: 'text', text: 'x'.repeat(50_000) }] })
  );
  server.registerTool(
    'fail',
    { description: 'Always fails', annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: 'text', text: 'boom' }], isError: true })
  );
  server.registerTool(
    'slow',
    { description: 'Never answers in time', annotations: { readOnlyHint: true } },
    async () => {
      await new Promise((r) => setTimeout(r, 5_000));
      return { content: [{ type: 'text', text: 'late' }] };
    }
  );
  return server;
}

export async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : undefined;
}

export async function startFixtureServer(
  mode: 'streamable' | 'sse-only' | 'redirect' = 'streamable'
): Promise<FixtureServer> {
  let lastHeaders: http.IncomingHttpHeaders = {};
  const sseTransports = new Map<string, SSEServerTransport>();

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    lastHeaders = req.headers;
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (mode === 'redirect') {
      res.writeHead(307, { Location: 'http://169.254.169.254/latest/meta-data/' }).end();
      return;
    }
    if (mode === 'streamable' && path === '/mcp') {
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      const body = await readBody(req);
      const server = buildMcp();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }
    if (mode === 'sse-only' && path === '/sse' && req.method === 'GET') {
      const transport = new SSEServerTransport('/messages', res);
      sseTransports.set(transport.sessionId, transport);
      res.on('close', () => sseTransports.delete(transport.sessionId));
      await buildMcp().connect(transport);
      return;
    }
    if (mode === 'sse-only' && path === '/messages' && req.method === 'POST') {
      const id = new URL(req.url ?? '/', 'http://x').searchParams.get('sessionId') ?? '';
      const transport = sseTransports.get(id);
      if (!transport) {
        res.writeHead(404).end();
        return;
      }
      await transport.handlePostMessage(req, res, await readBody(req));
      return;
    }
    res.writeHead(mode === 'sse-only' ? 405 : 404).end();
  };

  const httpServer = http.createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address() as AddressInfo;
  const path = mode === 'sse-only' ? '/sse' : '/mcp';
  return {
    url: `http://127.0.0.1:${port}${path}`,
    lastHeaders: () => lastHeaders,
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.closeAllConnections();
        httpServer.close(() => resolve());
      }),
  };
}
