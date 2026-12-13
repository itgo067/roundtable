import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import {
  activityMode,
  activitySeats,
  buildActivityItem,
  buildActivityResponse,
  compactValue,
  extractSuggestion,
  listConversationActivity,
  parseActivityQuery,
  trailingQuestion,
  truncate,
  type ActivityRow,
  type ActivityState,
} from './conversation-activity';

const NOW = new Date('2026-11-08T12:00:00.000Z');

type Msg = ActivityRow['messages'][number];

function msg(over: Partial<Msg> & Pick<Msg, 'role'>): Msg {
  return {
    id: `m-${Math.random().toString(36).slice(2)}`,
    content: '',
    providerId: over.role === 'user' ? 'user' : 'openai',
    modelId: over.role === 'user' ? null : 'gpt-4o',
    toolCalls: null,
    createdAt: NOW,
    councilTurn: null,
    ...over,
  };
}

/** Messages are passed oldest first for readability and stored newest first. */
function row(messages: Msg[], over: Partial<ActivityRow> = {}): ActivityRow {
  return {
    id: 'conv-1',
    title: 'Plan de viaje',
    createdAt: new Date('2026-11-01T10:00:00.000Z'),
    updatedAt: new Date('2026-11-08T11:00:00.000Z'),
    messages: [...messages].reverse(),
    plan: null,
    ...over,
  };
}

function state(over: Partial<ActivityState> = {}): ActivityState {
  return { isRunning: () => false, pendingApprovals: new Set(), now: NOW, ...over };
}

const exchange = (answer: string, extra: Partial<Msg> = {}) => [
  msg({ role: 'user', content: 'Hola, ¿qué tal?' }),
  msg({ role: 'assistant', content: answer, ...extra }),
];

describe('activityMode', () => {
  it('maps the assistant providerId to a mode', () => {
    expect(activityMode('council')).toBe('council');
    expect(activityMode('consensus')).toBe('council');
    expect(activityMode('mixin')).toBe('mixin');
    expect(activityMode('anthropic')).toBe('single');
    expect(activityMode(null)).toBe('single');
  });

  it('takes the mode from the latest assistant message', () => {
    const item = buildActivityItem(
      row([
        msg({ role: 'user', content: 'a' }),
        msg({ role: 'assistant', content: 'b', providerId: 'openai' }),
        msg({ role: 'user', content: 'c' }),
        msg({ role: 'assistant', content: 'd', providerId: 'mixin', modelId: 'mixin' }),
      ]),
      state()
    );
    expect(item.mode).toBe('mixin');
    expect(item.model).toEqual({ provider: 'mixin', id: 'mixin' });
    expect(item.answer).toBe('d');
    expect(item.request).toBe('c');
  });
});

describe('status rules', () => {
  it('a pending approval wins over everything (even running)', () => {
    const item = buildActivityItem(
      row(exchange('Listo.')),
      state({ pendingApprovals: new Set(['conv-1']), isRunning: () => true })
    );
    expect(item.status).toBe('needs_you');
    expect(item.needs).toEqual({ kind: 'approval', text: null });
    expect(item.running).toBe(true);
  });

  it('a live run paused on a question needs the user (the bell), even though it runs', () => {
    const item = buildActivityItem(
      row([msg({ role: 'user', content: 'Hazme una página de turnos' })]),
      state({
        isRunning: () => true,
        pendingQuestions: new Map([['conv-1', '¿Cómo se llama la peluquería?']]),
      })
    );
    expect(item.status).toBe('needs_you');
    expect(item.needs).toEqual({ kind: 'question', text: '¿Cómo se llama la peluquería?' });
    // Another conversation's question never leaks into this one.
    const other = buildActivityItem(
      row([msg({ role: 'user', content: 'x' })]),
      state({ isRunning: () => true, pendingQuestions: new Map([['conv-9', '¿Otra?']]) })
    );
    expect(other.status).toBe('running');
    expect(other.needs).toBeNull();
  });

  it('running when a generation is active', () => {
    const item = buildActivityItem(
      row([msg({ role: 'user', content: 'x' })]),
      state({ isRunning: (id) => id === 'conv-1' })
    );
    expect(item.status).toBe('running');
    expect(item.needs).toBeNull();
  });

  it('failed when the last message is the user one', () => {
    const item = buildActivityItem(row([msg({ role: 'user', content: 'x' })]), state());
    expect(item.status).toBe('failed');
    expect(item.needs).toEqual({ kind: 'failed', text: null });
    expect(item.answer).toBeNull();
  });

  it('failed when the assistant left an empty answer with no tools or council', () => {
    expect(buildActivityItem(row(exchange('   ')), state()).status).toBe('failed');
  });

  it('an empty answer with tool calls is not a failure', () => {
    const item = buildActivityItem(
      row(exchange('', { toolCalls: [{ name: 'create_file', args: {}, result: { ok: true } }] })),
      state()
    );
    expect(item.status).toBe('done');
  });

  it('a conversational question is NOT pending ("Hola, ¿qué necesitas?")', () => {
    const item = buildActivityItem(row(exchange('Hola, ¿qué necesitas?')), state());
    expect(item.status).toBe('done');
    expect(item.needs).toBeNull();
    const longer = buildActivityItem(
      row(exchange('Te preparé tres opciones.\n\nPrefiero la segunda. ¿Quieres que la detalle?')),
      state()
    );
    expect(longer.status).toBe('done');
  });

  const clarify = (message: string) => ({
    toolCalls: [
      {
        name: 'create_reminder',
        args: { text: 'Llamar a Ana' },
        result: { status: 'needs_clarification', message },
      },
    ],
  });

  it('needs_you when a tool asked for missing details (needs_clarification)', () => {
    const item = buildActivityItem(
      row(
        exchange(
          'Para crear el recordatorio necesito la hora. ¿A qué hora te aviso?',
          clarify('When?')
        )
      ),
      state()
    );
    expect(item.status).toBe('needs_you');
    expect(item.needs).toEqual({ kind: 'question', text: '¿A qué hora te aviso?' });
  });

  it('falls back to the tool message when the answer has no question', () => {
    const item = buildActivityItem(
      row(exchange('', clarify('What should the reminder say?'))),
      state()
    );
    expect(item.needs).toEqual({ kind: 'question', text: 'What should the reminder say?' });
  });

  it('a successful tool call with a trailing question is done', () => {
    const item = buildActivityItem(
      row(
        exchange('Listo, recordatorio creado. ¿Algo más?', {
          toolCalls: [{ name: 'create_reminder', args: {}, result: { status: 'created' } }],
        })
      ),
      state()
    );
    expect(item.status).toBe('done');
  });

  it('a clarification older than 7 days is done', () => {
    const item = buildActivityItem(
      row(exchange('¿A qué hora?', clarify('When?')), {
        updatedAt: new Date('2026-10-30T12:00:00.000Z'),
      }),
      state()
    );
    expect(item.status).toBe('done');
    expect(item.needs).toBeNull();
  });

  it('a clarification answered by the user is no longer pending', () => {
    const item = buildActivityItem(
      row([
        ...exchange('¿A qué hora?', clarify('When?')),
        msg({ role: 'user', content: 'A las 9' }),
        msg({ role: 'assistant', content: 'Hecho, te aviso a las 9.' }),
      ]),
      state()
    );
    expect(item.status).toBe('done');
  });
});

describe('trailingQuestion', () => {
  it('returns the last sentence of the last paragraph', () => {
    expect(trailingQuestion('Uno.\n\nCuesta 2.5 kg. ¿Te sirve 2.5 kg?')).toBe('¿Te sirve 2.5 kg?');
    expect(trailingQuestion('- **¿Lo agendo?**')).toBe('¿Lo agendo?');
    expect(trailingQuestion('Hecho.')).toBeNull();
    expect(trailingQuestion('')).toBeNull();
  });

  it('caps the text at 200 characters', () => {
    const q = trailingQuestion(`¿${'a'.repeat(400)}?`)!;
    expect(q.length).toBe(200);
    expect(q.endsWith('…')).toBe(true);
  });
});

describe('truncation and compaction', () => {
  it('truncate keeps short text and cuts long text with an ellipsis', () => {
    expect(truncate('hola', 10)).toBe('hola');
    const cut = truncate('x'.repeat(20), 10);
    expect(cut).toHaveLength(10);
    expect(cut.endsWith('…')).toBe(true);
  });

  it('request is whitespace-collapsed and capped at 280; answer capped at 480', () => {
    const item = buildActivityItem(
      row([
        msg({ role: 'user', content: `  hola\n\n  mundo ${'r'.repeat(400)}` }),
        msg({ role: 'assistant', content: 'a'.repeat(1000) }),
      ]),
      state()
    );
    expect(item.request!.startsWith('hola mundo r')).toBe(true);
    expect(item.request!.length).toBe(280);
    expect(item.answer!.length).toBe(480);
  });

  it('answer drops leaked tool payloads', () => {
    const item = buildActivityItem(
      row(exchange('Voy a buscar.\n```json\n{"query":"clima quito"}\n```')),
      state()
    );
    expect(item.answer).toBe('Voy a buscar.');
  });

  it('compactValue trims strings, arrays, depth and big payloads', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } };
    const out = compactValue({
      long: 's'.repeat(700),
      list: Array.from({ length: 12 }, (_, i) => i),
      deep,
      data: 'd'.repeat(2500),
      base64: 'b'.repeat(2500),
      content: 'small',
    }) as Record<string, unknown>;
    expect((out.long as string).length).toBe(601);
    expect((out.long as string).endsWith('…')).toBe(true);
    expect(out.list).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(out).not.toHaveProperty('data');
    expect(out).not.toHaveProperty('base64');
    expect(out.content).toBe('small');
    // root(0) → deep(1) → a(2) → b(3) → c(4) → d(5) → e(6) → f(7) is cut.
    expect(JSON.stringify(out.deep)).toBe('{"a":{"b":{"c":{"d":{"e":{"f":null}}}}}}');
  });

  it('results keep every tool call of the latest assistant message, compacted', () => {
    const item = buildActivityItem(
      row(
        exchange('Listo.', {
          toolCalls: [
            { name: 'web_search', args: { query: 'q' }, result: { results: [] } },
            { name: 'create_file', args: { content: 'x'.repeat(3000) }, result: { id: 'd1' } },
            { bogus: true },
          ],
        })
      ),
      state()
    );
    expect(item.results).toEqual([
      { name: 'web_search', args: { query: 'q' }, result: { results: [] } },
      { name: 'create_file', args: {}, result: { id: 'd1' } },
    ]);
  });
});

describe('plan and council', () => {
  it('returns the stored plan items, or null when empty', () => {
    const items = [
      { id: '1', content: 'Buscar vuelos', status: 'done' },
      { id: '2', content: 'Comparar hoteles', status: 'in_progress' },
    ];
    expect(buildActivityItem(row(exchange('ok'), { plan: { items } }), state()).plan).toEqual({
      items,
    });
    expect(buildActivityItem(row(exchange('ok'), { plan: { items: [] } }), state()).plan).toBe(
      null
    );
  });

  it('maps the council turn with winner flags', () => {
    const item = buildActivityItem(
      row(
        exchange('Ganó B.', {
          providerId: 'council',
          modelId: 'model-b',
          councilTurn: {
            winnerModelId: 'model-b',
            tallyFor: 2,
            tallyTotal: 3,
            consensus: false,
            confidence: 'high',
            answer: 'z'.repeat(900),
            voices: [
              { modelId: 'model-a', provider: 'openai', vote: 'against' },
              { modelId: 'model-b', provider: 'anthropic', vote: 'for' },
            ],
          },
        })
      ),
      state()
    );
    expect(item.mode).toBe('council');
    expect(item.council).toMatchObject({
      winnerModelId: 'model-b',
      tallyFor: 2,
      tallyTotal: 3,
      consensus: false,
      confidence: 'high',
      voices: [
        { modelId: 'model-a', provider: 'openai', vote: 'against', isWinner: false },
        { modelId: 'model-b', provider: 'anthropic', vote: 'for', isWinner: true },
      ],
    });
    expect(item.council!.answer.length).toBe(480);
  });
});

describe('seats (the mesa signature)', () => {
  it('counts single answers, Council voices and Mixing members, never the pseudo-providers', () => {
    const council = {
      winnerModelId: 'gpt-4o',
      tallyFor: 2,
      tallyTotal: 2,
      consensus: true,
      confidence: null,
      answer: 'ok',
      voices: [
        { modelId: 'gpt-4o', provider: 'openai', vote: 'for' },
        { modelId: 'claude-sonnet-4-5', provider: 'anthropic', vote: 'for' },
      ],
    };
    const seats = activitySeats(
      row([
        msg({ role: 'user', content: 'a' }),
        msg({ role: 'assistant', content: 'b', providerId: 'openai', modelId: 'gpt-4o' }),
        msg({ role: 'assistant', content: 'c', providerId: 'council', councilTurn: council }),
        msg({
          role: 'assistant',
          content: 'd',
          providerId: 'mixin',
          modelId: 'gemini-2.5-pro',
          mixinMembers: [
            { modelId: 'gemini-2.5-pro', provider: 'google', answer: 'x' },
            { modelId: 'deepseek-chat', provider: 'deepseek', failed: true },
          ],
        }),
      ]).messages
    );
    expect(seats).toEqual([
      { modelId: 'gpt-4o', provider: 'openai', weight: 2 },
      { modelId: 'gemini-2.5-pro', provider: 'google', weight: 1 },
      { modelId: 'claude-sonnet-4-5', provider: 'anthropic', weight: 1 },
    ]);
  });

  it('is empty before any answer and ships on every item', () => {
    const item = buildActivityItem(row([msg({ role: 'user', content: 'Hola' })]), state());
    expect(item.seats).toEqual([]);
    expect(
      buildActivityItem(row(exchange('ok', { providerId: 'auto', modelId: 'auto' })), state()).seats
    ).toEqual([]);
  });
});

describe('suggestion', () => {
  const call = (args: unknown, result: unknown = { suggested: true }) => ({
    name: 'suggest_mode',
    args,
    result,
  });

  it('reads the suggest_mode call of the latest assistant message', () => {
    const item = buildActivityItem(
      row(
        exchange('Depende de tu presupuesto.', {
          toolCalls: [call({ mode: 'council', reason: 'Es una decisión con dinero en juego' })],
        })
      ),
      state()
    );
    expect(item.suggestion).toEqual({
      mode: 'council',
      reason: 'Es una decisión con dinero en juego',
    });
  });

  it('ignores invalid, failed or disallowed suggestions', () => {
    expect(extractSuggestion([call({ mode: 'nope', reason: 'x' })])).toBeNull();
    expect(extractSuggestion([call({ mode: 'mixin', reason: '' })])).toBeNull();
    expect(extractSuggestion([call({ mode: 'mixin', reason: 'x' }, { error: 'bad' })])).toBeNull();
    expect(extractSuggestion([call({ mode: 'imagine', reason: 'x' })], ['council', 'mixin'])).toBe(
      null
    );
    expect(
      extractSuggestion([call({ mode: 'imagine', reason: 'Construir' })], ['imagine'])
    ).toEqual({ mode: 'imagine', reason: 'Construir' });
    expect(extractSuggestion([])).toBeNull();
  });
});

describe('cursor and query', () => {
  it('nextCursor is the last updatedAt only when the page is full', () => {
    const rows = [
      row(exchange('a'), { id: 'c1', updatedAt: new Date('2026-11-08T10:00:00.000Z') }),
      row(exchange('b'), { id: 'c2', updatedAt: new Date('2026-11-07T10:00:00.000Z') }),
    ];
    expect(buildActivityResponse(rows, 2, state()).nextCursor).toBe('2026-11-07T10:00:00.000Z');
    expect(buildActivityResponse(rows, 3, state()).nextCursor).toBeNull();
    expect(buildActivityResponse([], 20, state())).toEqual({ items: [], nextCursor: null });
  });

  it('parseActivityQuery applies defaults, the max and validates the cursor', () => {
    expect(parseActivityQuery({})).toEqual({ limit: 20 });
    expect(parseActivityQuery({ limit: '5' })).toEqual({ limit: 5 });
    expect(parseActivityQuery({ limit: '500' })).toEqual({ limit: 50 });
    expect(parseActivityQuery({ limit: 'abc' })).toEqual({ limit: 20 });
    expect(parseActivityQuery({ before: '2026-11-01T00:00:00.000Z' })).toEqual({
      limit: 20,
      before: new Date('2026-11-01T00:00:00.000Z'),
    });
    expect(parseActivityQuery({ before: 'not-a-date' })).toBeNull();
  });

  it('listConversationActivity runs one scoped query with the cursor', async () => {
    const findMany = vi.fn().mockResolvedValue([row(exchange('hola'))]);
    const prisma = { conversation: { findMany } } as unknown as PrismaClient;
    const before = new Date('2026-11-05T00:00:00.000Z');
    const res = await listConversationActivity(prisma, 'user-a', { limit: 10, before }, state());
    expect(findMany).toHaveBeenCalledTimes(1);
    const args = findMany.mock.calls[0]![0];
    expect(args.where).toEqual({ userId: 'user-a', deletedAt: null, updatedAt: { lt: before } });
    expect(args.orderBy).toEqual({ updatedAt: 'desc' });
    expect(args.take).toBe(10);
    expect(args.select.messages.take).toBe(4);
    expect(args.select.messages.orderBy).toEqual({ createdAt: 'desc' });
    expect(res.items).toHaveLength(1);
    expect(res.nextCursor).toBeNull();
  });
});
