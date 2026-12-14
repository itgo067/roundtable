import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import { buildChatTools, createToolContext, type ToolContext } from './index';
import { createFileModule, summarizeRender } from './create-file';
import { buildChatSystemMessages } from './prompt-contributors';

const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
type Executable = { execute: (args: unknown, opts: unknown) => Promise<unknown> };
const execOpts = { toolCallId: 't1', messages: [] };

function fakePrisma(usedBytes = 0) {
  return {
    deliverable: {
      aggregate: vi.fn().mockResolvedValue({ _sum: { size: usedBytes } }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'file-1',
        filename: data.filename,
        format: data.format,
        mimeType: data.mimeType,
        size: data.size,
        conversationId: data.conversationId,
        createdAt: new Date(),
      })),
    },
  };
}

function ctx(overrides: Partial<ToolContext> = {}, prisma: unknown = fakePrisma()): ToolContext {
  return {
    ...createToolContext({
      userId: 'user-a',
      mode: 'single',
      conversationId: 'conv-1',
      abortSignal: new AbortController().signal,
      prisma: prisma as PrismaClient,
      logger: silentLogger,
      services: { sandboxRunner: undefined },
    }),
    ...overrides,
  };
}

function run(c: ToolContext, args: Record<string, unknown>) {
  const tools = createFileModule.create(c);
  return (tools.create_file as unknown as Executable).execute(args, execOpts);
}

describe('create_file tool module', () => {
  afterEach(() => {
    delete process.env.DELIVERABLE_MAX_BYTES;
    delete process.env.DELIVERABLE_USER_QUOTA_BYTES;
  });

  it('is offered only in single mode with a persisted conversation', () => {
    expect(buildChatTools(ctx()).tools.create_file).toBeDefined();
    expect(buildChatTools(ctx({ conversationId: undefined })).tools.create_file).toBeUndefined();
    expect(buildChatTools(ctx({ mode: 'council' })).tools.create_file).toBeUndefined();
    expect(buildChatTools(ctx({ mode: 'mixin' })).tools.create_file).toBeUndefined();
    expect(
      buildChatTools(ctx({ flags: { create_file: false } })).tools.create_file
    ).toBeUndefined();
  });

  it('stores the rendered file for the user and conversation', async () => {
    const prisma = fakePrisma();
    const result = await run(ctx({}, prisma), {
      filename: 'datos',
      format: 'csv',
      content: 'a,b\n1,2',
    });
    expect(result).toEqual({
      id: 'file-1',
      filename: 'datos.csv',
      format: 'csv',
      mimeType: 'text/csv; charset=utf-8',
      size: 10,
      downloadPath: '/deliverables/file-1/download',
      produced: { warnings: [] },
      summary: 'CSV',
    });
    const data = prisma.deliverable.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({ userId: 'user-a', conversationId: 'conv-1', size: 10 });
    expect(Buffer.isBuffer(data.data)).toBe(true);
    expect(prisma.deliverable.aggregate).toHaveBeenCalledWith({
      where: { userId: 'user-a' },
      _sum: { size: true },
    });
  });

  it('tells the model to ask instead of using placeholders, not to repeat the title, and to report truthfully', () => {
    const tool = createFileModule.create(ctx()).create_file as unknown as { description: string };
    expect(tool.description).toMatch(/ask first/);
    expect(tool.description).toMatch(/Never write blank placeholders/);
    expect(tool.description).toMatch(/Do NOT start with the title as a heading/);
    expect(tool.description).toMatch(/describe the file only from it/);
    expect(tool.description).toMatch(/Not available on this server: .*doc/);
    const system = buildChatSystemMessages({
      mode: 'single',
      toolGuidance: [createFileModule.guidance!],
    })
      .map((m) => m.content)
      .join('\n');
    expect(system).toContain(
      'Nunca escribas espacios en blanco ni marcadores como "Autor: ______"'
    );
    expect(system).toContain('No repitas el título como primer encabezado');
    expect(system).toContain('nunca digas que el archivo tiene imágenes');
    expect(
      buildChatSystemMessages({ mode: 'single' })
        .map((m) => m.content)
        .join('')
    ).not.toContain('create_file');
  });

  it('summarizes exactly what was produced, including images that failed', () => {
    expect(
      summarizeRender('pdf', {
        pages: 5,
        theme: 'academico',
        title: 'Napoleón',
        images: {
          embedded: [{ figure: 1, kind: 'image', url: 'https://a' }],
          failed: [{ url: 'https://b', reason: 'http_404' }],
        },
        citations: { references: 3, unresolved: [] },
        warnings: [],
      })
    ).toBe(
      'PDF; 5 page(s); theme academico; cover title "Napoleón"; 1 image(s) embedded, 1 image(s) NOT embedded; 3 reference(s)'
    );
  });

  it('returns a clear error when a format needs a service that is not configured', async () => {
    const result = await run(ctx(), { filename: 'x', format: 'doc', content: '## a' });
    expect(result).toMatchObject({
      error: expect.stringMatching(/conversion service.*Offer docx instead/),
    });
  });

  it('soft-fails on invalid JSON, oversize files and a full quota', async () => {
    const prisma = fakePrisma();
    expect(await run(ctx({}, prisma), { filename: 'x', format: 'json', content: '{' })).toEqual({
      error: expect.stringMatching(/not valid JSON/),
      attempt: 1,
    });

    process.env.DELIVERABLE_MAX_BYTES = '5';
    expect(await run(ctx({}, prisma), { filename: 'x', format: 'txt', content: '123456' })).toEqual(
      { error: expect.stringMatching(/limit is 5 bytes/), attempt: 1 }
    );
    delete process.env.DELIVERABLE_MAX_BYTES;

    process.env.DELIVERABLE_USER_QUOTA_BYTES = '100';
    const full = fakePrisma(99);
    expect(await run(ctx({}, full), { filename: 'x', format: 'txt', content: 'ab' })).toEqual({
      error: expect.stringMatching(/quota/),
      attempt: 1,
    });
    expect(prisma.deliverable.create).not.toHaveBeenCalled();
    expect(full.deliverable.create).not.toHaveBeenCalled();
  });

  it('returns a generic error when storage fails', async () => {
    const prisma = fakePrisma();
    prisma.deliverable.create.mockRejectedValueOnce(new Error('db down'));
    expect(await run(ctx({}, prisma), { filename: 'x', format: 'md', content: '# x' })).toEqual({
      error: 'The file could not be created.',
      attempt: 1,
    });
  });

  it('stops after 2 failed attempts in a turn and tells the model to explain why', async () => {
    const prisma = fakePrisma();
    prisma.deliverable.create.mockRejectedValue(new Error('renderer crashed'));
    const tools = createFileModule.create(ctx({}, prisma));
    const exec = (tools.create_file as unknown as Executable).execute;
    const args = { filename: 'r', format: 'pdf', content: '# r' };
    await exec(args, execOpts);
    await exec(args, execOpts);
    const third = (await exec(args, execOpts)) as { error: string; gaveUp?: boolean };
    expect(third.gaveUp).toBe(true);
    expect(third.error).toMatch(/Stopped after 2 failed attempts/);
    expect(third.error).toMatch(/Tell the user/);
    expect(prisma.deliverable.create).toHaveBeenCalledTimes(2);
  });
});
