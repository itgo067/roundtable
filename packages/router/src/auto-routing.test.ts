import { describe, it, expect, beforeEach } from 'vitest';
import type { ChatRequest, ModelCapability, TaskType } from '@chat/sdk';
import {
  clearRegistry,
  registerModel,
  route,
  classifyTask,
  clearRouterStats,
  setRouterStats,
  profileFor,
  explainAutoChoice,
  EXPLORATION_RATE,
  type RouterStat,
} from './index';

// The user's real active set (models.dev payload of 2026-11).
const HAIKU: ModelCapability = {
  provider: 'anthropic',
  modelId: 'claude-haiku-5-5',
  name: 'Claude Haiku 5.5',
  family: 'claude-haiku',
  releaseDate: '2026-10-07',
  cost: { input: 0.1, output: 0.5 },
  modalities: ['text', 'image', 'pdf'],
  features: ['reasoning', 'tool-use', 'structured-output', 'vision', 'pdf-input'],
  contextWindow: 1_000_000,
};
const FLASH: ModelCapability = {
  provider: 'deepseek',
  modelId: 'deepseek-flash',
  name: 'DeepSeek V4.1 Flash 1017',
  family: 'deepseek-flash',
  releaseDate: '2026-10-17',
  cost: { input: 0.15, output: 0.6 },
  modalities: ['text', 'image'],
  features: ['reasoning', 'tool-use', 'structured-output', 'vision'],
  contextWindow: 1_048_576,
};
const LUNA6: ModelCapability = {
  provider: 'openai',
  modelId: 'gpt-6-luna',
  name: 'GPT-6 Luna',
  family: 'gpt-luna',
  releaseDate: '2026-09-22',
  cost: { input: 0.1, output: 0.5 },
  modalities: ['text', 'image', 'pdf'],
  features: ['reasoning', 'tool-use', 'structured-output', 'vision', 'pdf-input'],
  contextWindow: 1_050_000,
};
const LUNA56: ModelCapability = {
  provider: 'openai',
  modelId: 'gpt-5.6-luna',
  name: 'GPT-5.6 Luna',
  family: 'gpt-luna',
  releaseDate: '2026-07-09',
  cost: { input: 0.2, output: 1.2 },
  modalities: ['text', 'image', 'pdf'],
  features: ['reasoning', 'tool-use', 'structured-output', 'vision', 'pdf-input'],
  contextWindow: 1_050_000,
};
const USER_SET = [HAIKU, FLASH, LUNA6, LUNA56];

// Two stronger models a user could also have, for the optimisation tests.
const SONNET: ModelCapability = {
  provider: 'anthropic',
  modelId: 'claude-sonnet-5-5',
  name: 'Claude Sonnet 5.5',
  family: 'claude-sonnet',
  releaseDate: '2026-09-28',
  cost: { input: 2, output: 10 },
  modalities: ['text', 'image', 'pdf'],
  features: ['reasoning', 'tool-use', 'structured-output', 'vision', 'pdf-input'],
  contextWindow: 1_000_000,
};
const OPUS: ModelCapability = {
  ...SONNET,
  modelId: 'claude-opus-5-5',
  name: 'Claude Opus 5.5',
  family: 'claude-opus',
  releaseDate: '2026-09-22',
  cost: { input: 4, output: 20 },
};

function ask(content: string, attachments?: ChatRequest['messages'][number]['attachments']) {
  return { messages: [{ role: 'user' as const, content, attachments }], model: 'auto' };
}

const key = (m: ModelCapability) => `${m.provider}:${m.modelId}`;
/** Deterministic tests: a draw of 1 never explores. */
const NO_EXPLORE = { random: () => 1 };
const pick = (content: string, attachments?: ChatRequest['messages'][number]['attachments']) =>
  key(route(ask(content, attachments), undefined, NO_EXPLORE).primary);

function stat(
  m: ModelCapability,
  taskType: TaskType,
  counters: Partial<Omit<RouterStat, 'provider' | 'modelId' | 'taskType'>>
): RouterStat {
  return {
    provider: m.provider,
    modelId: m.modelId,
    taskType,
    n: 0,
    successes: 0,
    failures: 0,
    stopped: 0,
    thumbsUp: 0,
    thumbsDown: 0,
    regenerations: 0,
    toolErrors: 0,
    sumLatencyMs: 0,
    sumCost: 0,
    updatedAt: new Date(),
    ...counters,
  };
}

describe('task classifier', () => {
  it.each<[string, TaskType, TaskType[]?]>([
    ['hola', 'chat'],
    ['¿Cuál es la capital de Francia?', 'chat'],
    ['hazme un ensayo con normas APA y con imágenes en PDF', 'documents', ['writing']],
    ['¿Cómo invierto una lista enlazada en Python?', 'coding'],
    ['Demuestra que la raíz cuadrada de 2 es irracional', 'reasoning'],
    ['agenda reunión el lunes a las 9', 'assistant'],
    // Native assistant phase 2: contacts, birthdays and notes are assistant chores.
    ['llama a Marta', 'assistant'],
    ['guarda el teléfono de Luis en mis contactos', 'assistant'],
    ['¿cuándo es el cumpleaños de Ana?', 'assistant'],
    ['¿qué anoté del wifi?', 'assistant'],
    ['busca en mis notas la clave de la oficina', 'assistant'],
    ['edita la nota de la reunión', 'assistant'],
    ["what's Marta's phone number?", 'assistant'],
    ['Traduce este párrafo al inglés: buenos días a todos', 'translation'],
    ['Resume este artículo en 5 puntos clave', 'summarization'],
    ['Investiga las últimas noticias sobre energía solar y cita fuentes', 'research'],
    ['Analiza los datos de ventas de este trimestre', 'data'],
    ['Write a cover letter for a data engineer role', 'writing'],
    ['/xlsx presupuesto mensual', 'documents'],
  ])('%s → %s', (content, primary, secondary) => {
    const task = classifyTask(ask(content));
    expect(task.primary).toBe(primary);
    if (secondary) expect(task.secondary).toEqual(secondary);
  });

  it('an image attachment with no text cue is a vision task', () => {
    expect(classifyTask(ask('¿Qué ves aquí?', [{ type: 'image', url: 'x' }])).primary).toBe(
      'vision'
    );
  });

  it('only reads the last user message', () => {
    const task = classifyTask({
      model: 'auto',
      messages: [
        { role: 'user', content: 'hazme un informe en PDF' },
        { role: 'assistant', content: 'Listo.' },
        { role: 'user', content: 'gracias' },
      ],
    });
    expect(task.primary).toBe('chat');
  });
});

describe('Auto with the user active set (haiku-5-5, deepseek-flash, gpt-6-luna, gpt-5.6-luna)', () => {
  beforeEach(() => {
    clearRegistry();
    clearRouterStats();
    for (const m of USER_SET) registerModel(m);
  });

  it.each<[string, string]>([
    // Trivial chat: speed/cost wins (Haiku and Luna cost the same; Haiku is stronger at chat).
    ['hola', key(HAIKU)],
    // Essay to PDF: needs documents >= 7; only Haiku clears it. Never Flash.
    ['hazme un ensayo con normas APA y con imágenes en PDF', key(HAIKU)],
    // Coding: DeepSeek is the only one clearing the coding bar.
    ['¿Cómo invierto una lista enlazada en Python?', key(FLASH)],
    // Math proof: the strongest reasoner (GPT Luna, newest generation).
    ['Demuestra que la raíz cuadrada de 2 es irracional', key(LUNA6)],
    // Agenda: fast, reliable tool user.
    ['agenda reunión el lunes a las 9', key(HAIKU)],
    // Translation: GPT Luna is the multilingual pick of the set.
    ['Traduce este párrafo al inglés: buenos días a todos', key(LUNA6)],
    // Data analysis: GPT Luna (Python/tables).
    ['Analiza los datos de ventas de este trimestre', key(LUNA6)],
  ])('%s → %s', (content, expected) => {
    expect(pick(content)).toBe(expected);
  });

  it('the essay never lands on Flash, and the reason explains the pick', () => {
    const decision = route(ask('hazme un ensayo con normas APA y con imágenes en PDF'));
    expect(decision.primary.modelId).not.toBe('deepseek-flash');
    expect(decision.reason).toMatchObject({
      code: 'auto',
      key: 'auto.documents.best-value',
      task: 'documents',
      basis: 'best-value',
      bar: 7,
      profile: 'Claude Haiku',
    });
    expect(decision.reason?.summary?.es).toMatch(/^Documentos y archivos → Claude Haiku 5.5: /);
    expect(decision.reason?.summary?.en).toMatch(/^Documents and files → Claude Haiku 5.5: /);
  });

  it('an image attachment routes to a vision-capable model', () => {
    const decision = route(ask('¿Qué ves en esta foto?', [{ type: 'image', url: 'x' }]));
    expect(decision.primary.modalities).toContain('image');
    expect(decision.primary.modelId).toBe('claude-haiku-5-5');
    expect(decision.task?.primary).toBe('vision');
  });

  it('a PDF attachment excludes Flash (no PDF input)', () => {
    const decision = route(ask('Resume este documento', [{ type: 'pdf', url: 'x' }]));
    const all = [decision.primary, ...decision.fallbacks].map((m) => m.modelId);
    expect(all).not.toContain('deepseek-flash');
  });

  it('research with no model clearing the bar takes the strongest and says so', () => {
    const decision = route(ask('Investiga el estado del arte en baterías de estado sólido'));
    expect(decision.reason?.basis).toBe('strongest');
    expect(decision.reason?.summary?.es).toContain('ninguno llega al nivel 7');
  });

  it('context window is only a hard filter, never the driver', () => {
    // Flash has the biggest window, yet a short chat goes elsewhere.
    expect(pick('hola')).not.toBe(key(FLASH));
  });

  it('fallbacks keep the optimised order (bar-clearers first) and are stable', () => {
    const a = route(ask('hazme un ensayo con normas APA y con imágenes en PDF'));
    const b = route(ask('hazme un ensayo con normas APA y con imágenes en PDF'));
    expect([a.primary, ...a.fallbacks].map(key)).toEqual([b.primary, ...b.fallbacks].map(key));
    expect(a.fallbacks.map(key)).toEqual([key(LUNA6), key(LUNA56), key(FLASH)]);
  });

  it('isAvailable scopes Auto to the runnable models', () => {
    const decision = route(ask('hazme un ensayo en PDF'), undefined, {
      isAvailable: (m) => m.provider !== 'anthropic',
    });
    expect(decision.primary.provider).not.toBe('anthropic');
    expect(decision.reason?.summary?.es).toContain(decision.primary.name!);
  });

  it('explainAutoChoice explains a fallback the API ended up on', () => {
    const decision = route(ask('agenda reunión el lunes a las 9'));
    const reason = explainAutoChoice(decision.task!, FLASH);
    expect(reason.task).toBe('assistant');
    expect(reason.summary?.es).toMatch(/^Asistente personal → DeepSeek V4.1 Flash 1017/);
  });
});

describe('Auto optimisation: quality bar + value', () => {
  beforeEach(() => {
    clearRegistry();
    clearRouterStats();
    for (const m of [...USER_SET, SONNET, OPUS]) registerModel(m);
  });

  it('simple chat does not burn the strongest model', () => {
    expect(pick('hola')).toBe(key(HAIKU));
  });

  it('hard work never drops below the bar and goes quality-first', () => {
    expect(pick('hazme un ensayo con normas APA y con imágenes en PDF')).toBe(key(OPUS));
    expect(pick('Refactoriza esta función de TypeScript para que sea más legible')).toBe(key(OPUS));
  });

  it('agenda stays on the fast tool user even with Opus around', () => {
    expect(pick('agenda reunión el lunes a las 9')).toBe(key(HAIKU));
  });
});

describe('Auto with unknown metadata', () => {
  beforeEach(() => {
    clearRegistry();
    clearRouterStats();
  });

  it('unknown models get a neutral metadata profile', () => {
    const m: ModelCapability = {
      provider: 'acme',
      modelId: 'acme-chat',
      modalities: ['text'],
      features: ['tool-use'],
    };
    const p = profileFor(m);
    expect(p.source).toBe('metadata');
    expect(p.scores.chat).toBe(5);
    expect(p.costKnown).toBe(false);
  });

  it('name heuristics separate light from flagship models', () => {
    registerModel({
      provider: 'acme',
      modelId: 'acme-mini',
      modalities: ['text'],
      features: ['tool-use'],
    });
    registerModel({
      provider: 'acme',
      modelId: 'acme-pro',
      modalities: ['text'],
      features: ['tool-use'],
    });
    expect(pick('Demuestra que hay infinitos números primos')).toBe('acme:acme-pro');
    expect(pick('hola')).toBe('acme:acme-mini');
  });

  it('price is a quality proxy when the name says nothing', () => {
    const base = {
      provider: 'acme',
      modalities: ['text' as const],
      features: ['tool-use' as const],
    };
    registerModel({ ...base, modelId: 'acme-a', cost: { input: 0.1, output: 0.4 } });
    registerModel({ ...base, modelId: 'acme-b', cost: { input: 3, output: 15 } });
    expect(pick('Escribe un ensayo sobre la revolución industrial')).toBe('acme:acme-b');
  });

  it('tool support is a hard filter in single mode', () => {
    registerModel({ provider: 'acme', modelId: 'acme-pro', modalities: ['text'], features: [] });
    registerModel({
      provider: 'acme',
      modelId: 'acme-mini',
      modalities: ['text'],
      features: ['tool-use'],
    });
    expect(pick('Demuestra que hay infinitos números primos')).toBe('acme:acme-mini');
  });

  it('a prompt that does not fit a window excludes that model', () => {
    registerModel({
      provider: 'acme',
      modelId: 'acme-pro',
      modalities: ['text'],
      features: ['tool-use'],
      contextWindow: 8_000,
    });
    registerModel({
      provider: 'acme',
      modelId: 'acme-mini',
      modalities: ['text'],
      features: ['tool-use'],
      contextWindow: 200_000,
    });
    expect(pick('Demuestra esto: ' + 'x'.repeat(40_000))).toBe('acme:acme-mini');
  });
});

describe('Auto learning layer', () => {
  beforeEach(() => {
    clearRegistry();
    clearRouterStats();
    for (const m of USER_SET) registerModel(m);
  });

  it('data overrides the prior only after enough samples', () => {
    // Coding prior: Flash. Few bad samples for Flash and great ones for Luna change nothing.
    setRouterStats([
      stat(FLASH, 'coding', { n: 5, successes: 1, failures: 4 }),
      stat(LUNA6, 'coding', { n: 5, successes: 5 }),
    ]);
    const q = '¿Cómo invierto una lista enlazada en Python?';
    expect(pick(q)).toBe(key(FLASH));

    // With 40 uses each, Flash failing half the time and Luna succeeding, Luna wins.
    setRouterStats([
      stat(FLASH, 'coding', { n: 40, successes: 20, failures: 20 }),
      stat(LUNA6, 'coding', { n: 40, successes: 39, thumbsUp: 5 }),
    ]);
    const decision = route(ask(q));
    expect(key(decision.primary)).toBe(key(LUNA6));
    expect(decision.reason?.learnedFrom).toBe(40);
    expect(decision.reason?.summary?.es).toContain('aprendido de 40 usos');
  });

  it('thumbs-down and regenerations push a model down', () => {
    setRouterStats([
      stat(HAIKU, 'assistant', { n: 40, successes: 40, thumbsDown: 12, regenerations: 10 }),
      stat(LUNA6, 'assistant', { n: 40, successes: 40 }),
    ]);
    expect(pick('agenda reunión el lunes a las 9')).toBe(key(LUNA6));
  });

  it('old data decays: stats from months ago no longer move the prior', () => {
    const old = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
    setRouterStats([
      stat(FLASH, 'coding', { n: 40, successes: 20, failures: 20, updatedAt: old }),
      stat(LUNA6, 'coding', { n: 40, successes: 39, thumbsUp: 5, updatedAt: old }),
    ]);
    expect(pick('¿Cómo invierto una lista enlazada en Python?')).toBe(key(FLASH));
  });

  it('exploration is bounded by EXPLORATION_RATE and only on non-critical tasks', () => {
    expect(EXPLORATION_RATE).toBeLessThanOrEqual(0.05);
    // Above the rate: no exploration.
    const calm = route(ask('hola'), undefined, { random: () => EXPLORATION_RATE + 0.01 });
    expect(calm.reason?.basis).toBe('best-value');
    // Below the rate on chat: an under-used bar-clearer other than the best may be tried.
    const draws = [0, 0.99];
    const explored = route(ask('hola'), undefined, { random: () => draws.shift() ?? 0 });
    expect(explored.reason?.basis).toBe('explore');
    expect(explored.primary.modelId).not.toBe('claude-haiku-5-5');
    expect(explored.reason?.summary?.es).toContain('exploración');
    // Never on complex work, even with a draw of 0.
    for (const q of [
      'hazme un ensayo con normas APA y con imágenes en PDF',
      '¿Cómo invierto una lista enlazada en Python?',
      'Demuestra que la raíz cuadrada de 2 es irracional',
      'agenda reunión el lunes a las 9',
    ]) {
      expect(route(ask(q), undefined, { random: () => 0 }).reason?.basis).not.toBe('explore');
    }
  });

  it('a model with enough data is not explored', () => {
    setRouterStats(USER_SET.map((m) => stat(m, 'chat', { n: 30, successes: 30 })));
    const decision = route(ask('hola'), undefined, { random: () => 0 });
    expect(decision.reason?.basis).toBe('best-value');
  });
});
