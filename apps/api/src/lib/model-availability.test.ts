import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ModelsDevModel, ModelsDevProvider } from '@chat/providers';
import { clearRegistry, registerModel } from '@chat/router';

const cache = new Map<string, ModelsDevProvider>();

vi.mock('@chat/providers', async (importOriginal) => {
  const real = await importOriginal<typeof import('@chat/providers')>();
  return { ...real, getModelsDevCache: () => cache };
});
vi.mock('./db', () => ({ prisma: {} }));

const {
  autoSeats,
  availableCapabilities,
  availableModels,
  buildModelScope,
  isInUserScope,
  loadUserModelScope,
  providerChatModels,
  providerSummaries,
} = await import('./model-availability');

function model(id: string, overrides: Partial<ModelsDevModel> = {}): ModelsDevModel {
  return {
    id,
    name: id,
    family: id.split('-')[0] ?? id,
    modalities: { input: ['text'], output: ['text'] },
    limit: { context: 128_000 },
    reasoning: false,
    tool_call: false,
    structured_output: false,
    attachment: false,
    ...overrides,
  };
}

function addProvider(id: string, models: ModelsDevModel[]): void {
  cache.set(id, {
    id,
    name: id,
    env: [],
    npm: '',
    doc: '',
    models: Object.fromEntries(models.map((m) => [m.id, m])),
  });
  for (const m of models) {
    registerModel({
      provider: id,
      modelId: m.id,
      modalities: m.modalities.input as never,
      features: [
        ...(m.reasoning ? ['reasoning' as const] : []),
        ...(m.tool_call ? ['tool-use' as const] : []),
      ],
      contextWindow: m.limit.context,
    });
  }
}

beforeEach(() => {
  cache.clear();
  clearRegistry();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // 30 OpenRouter chat models (the user has 376: no top-N cap may apply).
  addProvider(
    'openrouter',
    Array.from({ length: 30 }, (_, i) => model(`vendor/model-${i}`, { reasoning: i % 2 === 0 }))
  );
  // Anthropic: strong models rank first; the one the user keeps active
  // (a light, small-context model) ranks LAST — the original «1 de 10
  // visibles» bug hid it.
  addProvider('anthropic', [
    ...Array.from({ length: 17 }, (_, i) =>
      model(`claude-opus-${i}`, { reasoning: true, tool_call: true, attachment: true })
    ),
    model('claude-haiku-5-5', { limit: { context: 8_000 } }),
  ]);
  addProvider('deepseek', [
    model('deepseek-chat', { tool_call: true }),
    model('deepseek-reasoner', { reasoning: true }),
  ]);
  // Non-chat records the pickers must never list.
  addProvider('openai', [
    model('gpt-6', { reasoning: true, tool_call: true }),
    model('gpt-image-2', { modalities: { input: ['text'], output: ['image'] } }),
    model('text-embedding-3-small'),
  ]);
});

describe('providerChatModels', () => {
  it('lists EVERY chat model of a provider (no top-10 cap)', () => {
    expect(providerChatModels('openrouter')).toHaveLength(30);
    expect(providerChatModels('anthropic')).toHaveLength(18);
  });

  it('drops models that do not answer in text and matrix exclusions', () => {
    const ids = providerChatModels('openai').map((m) => m.id);
    expect(ids).toEqual(['gpt-6']);
  });
});

describe('the user scope (connected x enabled x active x chat)', () => {
  const scope = () =>
    buildModelScope(
      [
        { providerId: 'openrouter', enabled: true },
        { providerId: 'anthropic', enabled: true },
        { providerId: 'deepseek', enabled: false },
        { providerId: 'openai' }, // a row from before the column: enabled
      ],
      [{ providerId: 'anthropic', modelIds: ['claude-haiku-5-5'] }]
    );

  it('keeps an active model even when it ranks last', () => {
    const models = availableModels(scope());
    const anthropic = models.filter((m) => m.provider === 'anthropic').map((m) => m.id);
    expect(anthropic).toEqual(['claude-haiku-5-5']);
  });

  it('an inactive provider contributes nothing, without losing its selection', () => {
    const s = scope();
    expect(availableModels(s).some((m) => m.provider === 'deepseek')).toBe(false);
    expect(isInUserScope(s, 'deepseek', 'deepseek-chat')).toBe(false);
    expect(availableCapabilities(s).some((m) => m.provider === 'deepseek')).toBe(false);
    // Switching it back on restores everything (nothing was deleted).
    const back = buildModelScope(
      s.providers.map((p) => ({ ...p, enabled: true })),
      [...s.activeByProvider].map(([providerId, modelIds]) => ({ providerId, modelIds }))
    );
    expect(isInUserScope(back, 'deepseek', 'deepseek-chat')).toBe(true);
    expect(isInUserScope(back, 'anthropic', 'claude-opus-0')).toBe(false);
  });

  it('a provider without saved selection shows all its chat models', () => {
    const openrouter = availableModels(scope()).filter((m) => m.provider === 'openrouter');
    expect(openrouter).toHaveLength(30);
  });

  it('summaries: «N de M activos» are the lengths of the lists', () => {
    const s = scope();
    const byId = Object.fromEntries(providerSummaries(s).map((p) => [p.id, p]));
    expect(byId.anthropic).toMatchObject({ total: 18, active: 1, enabled: true, allActive: false });
    expect(byId.openrouter).toMatchObject({ total: 30, active: 30, allActive: true });
    expect(byId.deepseek).toMatchObject({ total: 2, active: 2, enabled: false });
    expect(byId.openai).toMatchObject({ total: 1, enabled: true });
    const listed = availableModels(s);
    for (const p of providerSummaries(s).filter((x) => x.enabled)) {
      expect(listed.filter((m) => m.provider === p.id)).toHaveLength(p.active);
    }
  });

  it('a saved id the catalogue dropped is not counted as active', () => {
    const s = buildModelScope(
      [{ providerId: 'anthropic', enabled: true }],
      [{ providerId: 'anthropic', modelIds: ['claude-haiku-5-5', 'claude-gone'] }]
    );
    expect(providerSummaries(s)[0]).toMatchObject({ active: 1 });
  });

  it('auto seats only use enabled providers and active models', () => {
    const { council, mixin, mixinEligible } = autoSeats(scope());
    expect(council.every((k) => !k.startsWith('deepseek:'))).toBe(true);
    expect(council).toContain('anthropic:claude-haiku-5-5');
    expect(new Set(council.map((k) => k.split(':')[0])).size).toBe(council.length);
    expect(mixin.length).toBeLessThanOrEqual(8);
    expect(mixin.every((k) => !k.startsWith('deepseek:'))).toBe(true);
    // 30 OpenRouter + 1 Anthropic + 1 OpenAI usable models.
    expect(mixinEligible).toBe(32);
  });
});

describe('loadUserModelScope', () => {
  it('reads connected rows (with their switch) and the saved selections', async () => {
    const db = {
      providerConfig: {
        findMany: vi.fn(async () => [
          { providerId: 'anthropic', enabled: true },
          { providerId: 'deepseek', enabled: false },
        ]),
      },
      activeModelsConfig: {
        findMany: vi.fn(async () => [{ providerId: 'anthropic', modelIds: ['claude-haiku-5-5'] }]),
      },
    };
    const scope = await loadUserModelScope('u1', db);
    expect(db.providerConfig.findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', isActive: true },
      select: { providerId: true, enabled: true },
    });
    expect([...scope.enabledProviders]).toEqual(['anthropic']);
    expect(scope.activeByProvider.get('anthropic')).toEqual(['claude-haiku-5-5']);
  });
});
