/* eslint-disable no-console -- a CLI smoke script prints its findings */
/**
 * Live smoke of the `browse` tool against a running browser service
 * (docs/browser-agent.md, «Verify»). No database, no model: it drives the tool
 * the way a model would and prints what the tool returns and emits.
 *
 *   docker compose --profile browser up -d browser     (or the worker box)
 *   BROWSER_SERVICE_URL=http://127.0.0.1:3999 BROWSER_SERVICE_TOKEN=… \
 *     pnpm --filter @chat/api exec tsx scripts/browser-agent-smoke.ts
 */
import type { PrismaClient } from '@chat/db';
import { createBrowseModule } from '../src/tools/browse';
import { buildChatTools, createToolContext, type ToolEvent } from '../src/tools/index';
import { getBrowserAgentConfig } from '../src/lib/browser/config';

async function main() {
  const env = {
    ...process.env,
    BROWSER_AGENT_ENABLED: 'true',
    BROWSER_SERVICE_URL: process.env.BROWSER_SERVICE_URL ?? 'http://127.0.0.1:3999',
  };
  const config = getBrowserAgentConfig(env);
  if (!config) throw new Error('Set BROWSER_SERVICE_TOKEN (32+ chars) and BROWSER_SERVICE_URL');

  const events: ToolEvent[] = [];
  const prisma = {
    browserRun: { create: async () => ({ id: 'smoke' }), update: async () => ({}) },
  } as unknown as PrismaClient;
  const ctx = createToolContext({
    userId: 'smoke',
    mode: 'single',
    conversationId: 'smoke',
    abortSignal: new AbortController().signal,
    preferences: { locale: 'es' },
    prisma,
    emit: (e) => events.push(e),
    logger: { info: () => {}, warn: console.warn, error: console.error },
  });
  const kit = buildChatTools(ctx, [
    createBrowseModule({
      config: () => config,
      cloudTime: async () => ({ usedMs: 0, limitMs: null }),
    }),
  ]);
  const browse = (args: Record<string, unknown>) =>
    (
      kit.tools.browse as unknown as {
        execute: (a: unknown, o: unknown) => Promise<Record<string, unknown>>;
      }
    ).execute(args, { toolCallId: 'smoke', messages: [] });
  const show = (label: string, r: Record<string, unknown>) =>
    console.log(
      label,
      JSON.stringify({
        ...r,
        text: String(r.text ?? '').slice(0, 80),
        screenshot: r.screenshot ? '…' : undefined,
      })
    );

  show(
    'navigate',
    await browse({
      action: 'navigate',
      url: 'https://example.com/',
      intent: 'Abriendo',
      plan: ['Abrir', 'Seguir el enlace', 'Leer'],
      step: 1,
    })
  );
  show(
    'internal',
    await browse({ action: 'navigate', url: 'http://169.254.169.254/', intent: 'x' })
  );
  show(
    'click',
    await browse({ action: 'click', ref: 'e1', intent: 'Siguiendo el enlace', step: 2 })
  );
  show('extract', await browse({ action: 'extract', intent: 'Leyendo', step: 3 }));
  show(
    'finish',
    await browse({
      action: 'finish',
      intent: 'Listo',
      result: { title: 'Ejemplo', summary: 'Funciona.' },
    })
  );
  console.log(
    'events',
    events.map((e) => `${e.name}${(e.data as { shot?: string }).shot ? '+shot' : ''}`).join(' ')
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
