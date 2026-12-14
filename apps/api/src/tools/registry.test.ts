import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { tool } from 'ai';
import { z } from 'zod';
import type { PrismaClient } from '@chat/db';
import { MockSandboxRunner } from '../lib/python-sandbox';
import { askUserModule } from './ask-user';
import {
  buildChatTools,
  createToolContext,
  parseToolFlags,
  TOOL_MODULES,
  modeSuggestionState,
  suggestableModes,
  type ToolContext,
  type ToolEvent,
  type ToolModule,
} from './index';

const ORIGINAL_FETCH = globalThis.fetch;

function mockFetchJson(status: number, body: unknown): void {
  globalThis.fetch = vi.fn().mockResolvedValueOnce(
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  ) as unknown as typeof fetch;
}

const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return createToolContext({
    userId: 'user-1',
    mode: 'single',
    abortSignal: new AbortController().signal,
    prisma: {} as PrismaClient,
    logger: silentLogger,
    services: { sandboxRunner: undefined },
    ...overrides,
  });
}

type Executable = { execute: (args: unknown, opts: unknown) => Promise<unknown> };
const execOpts = { toolCallId: 't1', messages: [] };

describe('tool registry', () => {
  beforeEach(() => {
    process.env.SEARXNG_URL = 'http://searxng:8080';
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it('registers the built-in tool modules', () => {
    expect(TOOL_MODULES.map((m) => m.id)).toEqual(
      expect.arrayContaining([
        'web_search',
        'run_python',
        'todo_write',
        'suggest_mode',
        'ask_user',
        'reminders',
        'notes',
        'mcp',
        'skills',
        'create_file',
        'google_calendar',
        'google_calendar_create',
        'gmail',
      ])
    );
  });

  it('offers web_search by default with its prompt guidance', () => {
    const kit = buildChatTools(ctx());
    expect(kit.tools.web_search).toBeDefined();
    expect(kit.activeModules).toContain('web_search');
    expect(kit.activeModules).toContain('todo_write');
    expect(kit.activeModules).not.toContain('run_python');
    expect(kit.guidance.some((g) => g.capability.includes('web_search'))).toBe(true);
    expect(kit.activeModules).toContain('skills');
  });

  it("describes web_search purely functionally — no 'use this whenever' directive", () => {
    const description = (buildChatTools(ctx()).tools.web_search as { description?: string })
      .description;
    expect(description).toMatch(/Search the public web/i);
    expect(description).not.toMatch(/use this whenever|use this when|use this for/i);
    expect(description).not.toMatch(/whenever the user/i);
  });

  it('web_search execute calls SearXNG and returns a normalized response', async () => {
    mockFetchJson(200, {
      results: [{ title: 'El Universo', url: 'https://eluniverso.com/x', content: 'Top story' }],
    });
    const onWebSearch = vi.fn();
    const kit = buildChatTools(ctx({ services: { onWebSearch } }));
    const result = (await (kit.tools.web_search as unknown as Executable).execute(
      { query: 'Ecuador news' },
      execOpts
    )) as { query: string; results: Array<{ title: string }>; error?: string };

    expect(result.query).toBe('Ecuador news');
    expect(result.results[0]?.title).toBe('El Universo');
    expect(result.error).toBeUndefined();
    expect(onWebSearch).toHaveBeenCalledWith('Ecuador news', result);
  });

  it('web_search soft-fails (no throw) when SearXNG is down', async () => {
    mockFetchJson(503, { error: 'down' });
    const kit = buildChatTools(ctx());
    const result = (await (kit.tools.web_search as unknown as Executable).execute(
      { query: 'anything' },
      execOpts
    )) as { error?: string; results: unknown[] };
    expect(result.error).toBeDefined();
    expect(Array.isArray(result.results)).toBe(true);
  });

  describe('run_python', () => {
    it('is NOT offered when no sandbox runner is configured', () => {
      const kit = buildChatTools(ctx());
      expect(kit.tools.run_python).toBeUndefined();
      expect(kit.activeModules).not.toContain('run_python');
    });

    it('is offered (with its guidance) when a sandbox runner is injected', () => {
      const kit = buildChatTools(
        ctx({ services: { sandboxRunner: new MockSandboxRunner({ stdout: '' }) } })
      );
      expect(kit.tools.run_python).toBeDefined();
      expect(kit.guidance.map((g) => g.capability).join('\n')).toContain('run_python');
    });

    it('execute runs the code through the sandbox', async () => {
      const runner = new MockSandboxRunner({ stdout: '4\n', result: '4' });
      const kit = buildChatTools(ctx({ services: { sandboxRunner: runner } }));
      const result = (await (kit.tools.run_python as unknown as Executable).execute(
        { code: 'print(2 + 2)' },
        execOpts
      )) as { stdout: string; result?: string; error?: string };
      expect(result.stdout).toBe('4\n');
      expect(result.result).toBe('4');
      expect(runner.lastCode).toBe('print(2 + 2)');
    });

    it('execute returns a soft error for blocked imports without running', async () => {
      const runner = new MockSandboxRunner({ stdout: 'should not run' });
      const kit = buildChatTools(ctx({ services: { sandboxRunner: runner } }));
      const result = (await (kit.tools.run_python as unknown as Executable).execute(
        { code: "import os\nos.listdir('/')" },
        execOpts
      )) as { error?: string };
      expect(result.error).toMatch(/import/i);
      expect(runner.lastCode).toBeNull();
    });
  });

  describe('composition rules', () => {
    const echoModule = (id: string, extra: Partial<ToolModule> = {}): ToolModule => ({
      id,
      toolNames: [id],
      create: (c) => ({
        [id]: tool({
          description: id,
          inputSchema: z.object({}),
          execute: async () => {
            c.emit({ name: 'progress', data: { step: 1 } });
            return { user: c.userId };
          },
        }),
      }),
      ...extra,
    });

    it('a module disabled by flags is skipped', () => {
      const kit = buildChatTools(
        createToolContext({
          userId: 'u',
          mode: 'single',
          abortSignal: new AbortController().signal,
          prisma: {} as PrismaClient,
          logger: silentLogger,
          preferences: { tools: { web_search: false } },
        })
      );
      expect(kit.tools.web_search).toBeUndefined();
    });

    it('honours per-module modes', () => {
      const mods = [echoModule('council_only', { modes: ['council'] })];
      expect(buildChatTools(ctx(), mods).tools.council_only).toBeUndefined();
      expect(buildChatTools(ctx({ mode: 'council' }), mods).tools.council_only).toBeDefined();
    });

    it('a throwing factory is skipped instead of failing the turn', () => {
      const broken: ToolModule = {
        id: 'broken',
        toolNames: ['broken'],
        create: () => {
          throw new Error('boom');
        },
      };
      const kit = buildChatTools(ctx(), [broken, echoModule('ok')]);
      expect(Object.keys(kit.tools)).toEqual(['ok']);
      expect(silentLogger.error).toHaveBeenCalled();
    });

    it('keeps the first tool on a name collision', () => {
      const first = echoModule('dup');
      const second: ToolModule = { ...echoModule('dup'), id: 'dup2' };
      const kit = buildChatTools(ctx(), [first, second]);
      expect(Object.keys(kit.tools)).toEqual(['dup']);
    });

    it('tags emitted events with the module id and passes the user scope', async () => {
      const events: ToolEvent[] = [];
      const c = createToolContext({
        userId: 'user-42',
        mode: 'single',
        abortSignal: new AbortController().signal,
        prisma: {} as PrismaClient,
        logger: silentLogger,
        emit: (e) => events.push(e),
      });
      const kit = buildChatTools(c, [echoModule('echo')]);
      const out = await (kit.tools.echo as unknown as Executable).execute({}, execOpts);
      expect(out).toEqual({ user: 'user-42' });
      expect(events).toEqual([{ name: 'progress', data: { step: 1 }, tool: 'echo' }]);
    });
  });
});

describe('suggest_mode', () => {
  const ORIGINAL_IMAGINE = process.env.IMAGINE_ENABLED;
  afterEach(() => {
    if (ORIGINAL_IMAGINE === undefined) delete process.env.IMAGINE_ENABLED;
    else process.env.IMAGINE_ENABLED = ORIGINAL_IMAGINE;
  });

  const live = (events: ToolEvent[] = [], mode: ToolContext['mode'] = 'single') =>
    createToolContext({
      userId: 'u',
      mode,
      abortSignal: new AbortController().signal,
      prisma: {} as PrismaClient,
      logger: silentLogger,
      services: { sandboxRunner: undefined },
      emit: (e) => events.push(e),
    });

  const modeEnum = (kit: ReturnType<typeof buildChatTools>) => {
    const schema = (kit.tools.suggest_mode as unknown as { inputSchema: z.ZodObject }).inputSchema;
    return (schema.shape.mode as z.ZodEnum).options;
  };

  it('is offered only in single mode with a live stream', () => {
    expect(buildChatTools(live()).activeModules).toContain('suggest_mode');
    expect(buildChatTools(ctx()).tools.suggest_mode).toBeUndefined();
    expect(buildChatTools(live([], 'council')).tools.suggest_mode).toBeUndefined();
    expect(buildChatTools(live([], 'mixin')).tools.suggest_mode).toBeUndefined();
  });

  it('only allows imagine when IMAGINE_ENABLED=true', () => {
    delete process.env.IMAGINE_ENABLED;
    expect(modeEnum(buildChatTools(live()))).toEqual(['council', 'mixin']);
    expect(suggestableModes()).toEqual(['council', 'mixin']);
    process.env.IMAGINE_ENABLED = 'true';
    expect(modeEnum(buildChatTools(live()))).toEqual(['council', 'mixin', 'imagine']);
    expect(modeSuggestionState(['suggest_mode'])).toEqual({
      modes: ['council', 'mixin', 'imagine'],
    });
    expect(modeSuggestionState(['todo_write'])).toBeUndefined();
  });

  it('emits mode.suggest and returns the suggestion', async () => {
    const events: ToolEvent[] = [];
    const kit = buildChatTools(live(events));
    const out = await (kit.tools.suggest_mode as unknown as Executable).execute(
      { mode: 'council', reason: 'Es una decisión con dinero en juego' },
      execOpts
    );
    expect(out).toEqual({ suggested: true, mode: 'council' });
    expect(events).toEqual([
      {
        name: 'mode.suggest',
        data: { mode: 'council', reason: 'Es una decisión con dinero en juego' },
        tool: 'suggest_mode',
      },
    ]);
  });

  it('soft-fails on a bad input without emitting', async () => {
    delete process.env.IMAGINE_ENABLED;
    const events: ToolEvent[] = [];
    const kit = buildChatTools(live(events));
    const exec = kit.tools.suggest_mode as unknown as Executable;
    const tooLong = (await exec.execute({ mode: 'mixin', reason: 'x'.repeat(200) }, execOpts)) as {
      error?: string;
    };
    expect(tooLong.error).toBeDefined();
    const imagine = (await exec.execute({ mode: 'imagine', reason: 'app' }, execOpts)) as {
      error?: string;
    };
    expect(imagine.error).toBeDefined();
    expect(events).toEqual([]);
  });
});

describe('createToolContext', () => {
  it('reads locale, timezone and tool flags from preferences', () => {
    const c = createToolContext({
      userId: 'u',
      mode: 'mixin',
      abortSignal: new AbortController().signal,
      prisma: {} as PrismaClient,
      preferences: { locale: 'en-US', timezone: 'America/Guayaquil', tools: { x: false } },
    });
    expect(c.locale).toBe('en-US');
    expect(c.timezone).toBe('America/Guayaquil');
    expect(c.flags).toEqual({ x: false });
    // No sink: emitting is a harmless no-op.
    expect(() => c.emit({ name: 'noop' })).not.toThrow();
  });

  it('parseToolFlags ignores non-boolean values and malformed input', () => {
    expect(parseToolFlags({ tools: { a: true, b: 'no', c: false } })).toEqual({
      a: true,
      c: false,
    });
    expect(parseToolFlags({ tools: ['a'] })).toEqual({});
    expect(parseToolFlags(undefined)).toEqual({});
  });
});

describe('ask_user', () => {
  const live = (events: ToolEvent[] = [], mode: ToolContext['mode'] = 'single') =>
    createToolContext({
      userId: 'u',
      mode,
      abortSignal: new AbortController().signal,
      prisma: {} as PrismaClient,
      logger: silentLogger,
      services: { sandboxRunner: undefined },
      emit: (e) => events.push(e),
    });

  it('is offered only in single mode with a live stream', () => {
    expect(buildChatTools(live()).activeModules).toContain('ask_user');
    expect(buildChatTools(ctx()).tools.ask_user).toBeUndefined();
    expect(buildChatTools(live([], 'council')).tools.ask_user).toBeUndefined();
  });

  it('asks one question with tappable options as a needs_clarification result', async () => {
    const events: ToolEvent[] = [];
    const kit = buildChatTools(live(events));
    const out = await (kit.tools.ask_user as unknown as Executable).execute(
      { question: '¿Cuándo y cuánto dura?', options: ['Mar 10:00', 'Jue 15:00', 'Mar 10:00'] },
      execOpts
    );
    expect(out).toEqual({
      status: 'needs_clarification',
      message: '¿Cuándo y cuánto dura?',
      options: ['Mar 10:00', 'Jue 15:00'],
      multi: false,
    });
    expect(events[0]).toEqual(
      expect.objectContaining({ name: 'question.asked', tool: 'ask_user' })
    );
  });

  it('tells the model to never ask in plain text and to ask several details in ONE form', () => {
    const kit = buildChatTools(live());
    const rules = (askUserModule.guidance as { rules: string[] }).rules.join('\n');
    expect(rules).toMatch(/NUNCA hagas preguntas en texto plano/);
    expect(rules).toMatch(/UNA sola llamada a `ask_user` con `questions`/);
    expect(rules).toMatch(/Sin preferencia/);
    expect(rules).toMatch(/No digas dónde aparecen las preguntas/);
    expect(rules).toMatch(/UNA frase breve/);
    expect(rules).not.toMatch(/pregunta abierta que los enumere/);
    const description = (kit.tools.ask_user as unknown as { description: string }).description;
    expect(description).toMatch(/never ask in plain text/);
    expect(description).toMatch(/call this ONCE with `questions`/);
    expect(description).toMatch(/Never say where the questions appear/);
  });

  it('still accepts a single question with no options (old contract)', async () => {
    const kit = buildChatTools(live());
    const out = await (kit.tools.ask_user as unknown as Executable).execute(
      { question: '¿Cómo se llama la conferencia?' },
      execOpts
    );
    expect(out).toEqual({
      status: 'needs_clarification',
      message: '¿Cómo se llama la conferencia?',
      options: [],
      multi: false,
    });
  });

  it('asks several short questions as one form (questions) and emits them', async () => {
    const events: ToolEvent[] = [];
    const kit = buildChatTools(live(events));
    const out = await (kit.tools.ask_user as unknown as Executable).execute(
      {
        questions: [
          {
            id: 'event',
            label: 'Conferencia',
            question: '¿Qué conferencia es y dónde es?',
            placeholder: 'Nombre y lugar',
          },
          {
            label: 'Regreso',
            question: '¿Cuándo regresas?',
            options: ['17 nov', '18 nov', '18 nov', 'Sin preferencia'],
          },
          { id: 'event', question: '¿Desde qué ciudad sales?', options: ['Quito', 'Guayaquil'] },
        ],
      },
      execOpts
    );
    const expected = {
      status: 'needs_clarification',
      message: '¿Qué conferencia es y dónde es? · ¿Cuándo regresas? · ¿Desde qué ciudad sales?',
      options: [],
      multi: false,
      questions: [
        {
          id: 'event',
          label: 'Conferencia',
          question: '¿Qué conferencia es y dónde es?',
          options: [],
          multi: false,
          placeholder: 'Nombre y lugar',
        },
        {
          id: 'q2',
          label: 'Regreso',
          question: '¿Cuándo regresas?',
          options: ['17 nov', '18 nov', 'Sin preferencia'],
          multi: false,
        },
        {
          id: 'event-3',
          question: '¿Desde qué ciudad sales?',
          options: ['Quito', 'Guayaquil'],
          multi: false,
        },
      ],
    };
    expect(out).toEqual(expected);
    expect(events[0]).toEqual(
      expect.objectContaining({
        name: 'question.asked',
        tool: 'ask_user',
        data: {
          question: expected.message,
          options: [],
          multi: false,
          questions: expected.questions,
        },
      })
    );
  });

  it('collapses a form of one question into the single-question shape', async () => {
    const kit = buildChatTools(live());
    const out = await (kit.tools.ask_user as unknown as Executable).execute(
      { questions: [{ question: '¿Formato?', options: ['PDF', 'Word'], multi: true }] },
      execOpts
    );
    expect(out).toEqual({
      status: 'needs_clarification',
      message: '¿Formato?',
      options: ['PDF', 'Word'],
      multi: true,
    });
  });

  it('soft-fails on more than four questions or a question with too many options', async () => {
    const kit = buildChatTools(live());
    const exec = (kit.tools.ask_user as unknown as Executable).execute;
    const five = (await exec(
      { questions: ['a', 'b', 'c', 'd', 'e'].map((q) => ({ question: q })) },
      execOpts
    )) as { error?: string };
    expect(five.error).toMatch(/1-4 questions/);
    const many = (await exec(
      {
        questions: [
          { question: 'a', options: ['1', '2', '3', '4', '5', '6', '7'] },
          { question: 'b' },
        ],
      },
      execOpts
    )) as { error?: string };
    expect(many.error).toMatch(/at most 6 options/);
  });

  it('soft-fails on too many options', async () => {
    const kit = buildChatTools(live());
    const out = (await (kit.tools.ask_user as unknown as Executable).execute(
      { question: 'q', options: ['1', '2', '3', '4', '5', '6', '7'] },
      execOpts
    )) as { error?: string };
    expect(out.error).toMatch(/at most 6 options/);
  });
});
