import { describe, expect, it } from 'vitest';
import { assignModels, buildersOf, chooseIndependent, routeTaskFor, verifierModel } from './models';
import { pool, task } from './__fixtures__/fakes';

const A = { provider: 'anthropic', modelId: 'claude' };
const A2 = { provider: 'anthropic', modelId: 'claude-mini' };
const O = { provider: 'openai', modelId: 'gpt' };

describe('model router', () => {
  it('routes light roles as assistant work and advanced roles by their task', () => {
    expect(routeTaskFor('docs')).toBe('assistant');
    expect(routeTaskFor('backend')).toBe('coding');
    expect(routeTaskFor('architect')).toBe('reasoning');
  });

  it('an independent verifier prefers another provider, then another model', () => {
    expect(chooseIndependent([A, A2, O], [A])).toEqual({ model: O, independence: 'provider' });
    expect(chooseIndependent([A, A2], [A])).toEqual({ model: A2, independence: 'model' });
    expect(chooseIndependent([A], [A])).toEqual({ model: A, independence: 'none' });
    expect(chooseIndependent([], [A])).toBeNull();
  });

  it('assigns verifiers a model different from the builders of what they verify', async () => {
    const tasks = [
      task('api', 'backend'),
      task('web', 'frontend'),
      task('qa', 'qa', ['api', 'web']),
      task('audit', 'auditor', ['qa']),
    ];
    const models = await assignModels(tasks, pool({}, [A, A2, O]));
    expect(models.api!.model).toEqual(A);
    expect(models.web!.model).toEqual(A);
    expect(models.qa).toMatchObject({ model: O, independence: 'provider' });
    // The auditor looks through qa to the builders.
    expect(models.audit).toMatchObject({ model: O, independence: 'provider' });
  });

  it('keeps choices already made (resume)', async () => {
    const tasks = [task('api', 'backend'), task('qa', 'qa', ['api'])];
    const models = await assignModels(tasks, pool({}, [A, O]), { api: { model: O } });
    expect(models.api!.model).toEqual(O);
    expect(models.qa!.model).toEqual(A);
  });

  it('fails clearly when the person has no model', async () => {
    await expect(assignModels([task('api', 'backend')], pool({}, []))).rejects.toThrow(
      /No tienes un modelo disponible/
    );
  });

  it('builders of a verifier walk through other verifiers', () => {
    const tasks = [
      task('api', 'backend'),
      task('qa', 'qa', ['api']),
      task('rev', 'reviewer', ['qa']),
    ];
    const byId = new Map(tasks.map((t) => [t.id, t]));
    expect(buildersOf(tasks[2]!, byId)).toEqual(['api']);
  });

  it('the visual verifier is routed as vision work, away from the builder', async () => {
    const p = pool({ vision: [A, O], reasoning: [O, A] });
    expect((await verifierModel(p, 'screenshot', [A]))!.model).toEqual(O);
    expect((await verifierModel(p, 'review', [O]))!.model).toEqual(A);
  });
});

describe('models by tier (heavy roles and the planner get capable models)', () => {
  const haiku = { provider: 'openrouter', modelId: 'anthropic/claude-haiku-5-5' };
  const sonnet = { provider: 'openrouter', modelId: 'anthropic/claude-sonnet-5-5' };
  const luna = { provider: 'openrouter', modelId: 'openai/gpt-6-luna' };
  const price = (r: { modelId: string }) => (r.modelId.includes('sonnet') ? 10 : 0.5);

  it('puts the asked tier first and keeps the rest as fallbacks', async () => {
    const { orderByTier } = await import('./models');
    expect(orderByTier([haiku, sonnet, luna], 'advanced', price)).toEqual([sonnet, haiku, luna]);
    expect(orderByTier([sonnet, haiku, luna], 'light', price)).toEqual([haiku, luna, sonnet]);
    expect(orderByTier([haiku, sonnet], undefined, price)).toEqual([haiku, sonnet]);
  });

  it('light work goes to the cheapest light model first', async () => {
    const { orderByTier } = await import('./models');
    const cost = (r: { modelId: string }) =>
      r.modelId.includes('sonnet') ? 10 : r.modelId.includes('luna') ? 1.6 : 0.5;
    expect(orderByTier([luna, sonnet, haiku], 'light', cost)).toEqual([haiku, luna, sonnet]);
  });

  it('assignModels asks each role for its own tier', async () => {
    const { assignModels } = await import('./models');
    const asked: string[] = [];
    const tiered = {
      async candidates(t: string, tier?: string) {
        asked.push(`${t}:${tier}`);
        return tier === 'advanced' ? [sonnet, haiku] : [haiku, sonnet];
      },
    };
    const out = await assignModels(
      [task('fe', 'frontend'), task('pm', 'product')],
      tiered as never
    );
    expect(asked.some((a) => a.endsWith(':advanced'))).toBe(true);
    expect(out.fe!.model).toEqual(sonnet);
  });
});

describe('light-only factory (IMAGINE_FACTORY_MODELS=light)', () => {
  it('drops heavy models and orders light ones cheapest first, for every tier', async () => {
    const { poolOrder, lightOnly } = await import('./pool');
    const haiku = { provider: 'r', modelId: 'haiku' };
    const luna = { provider: 'r', modelId: 'luna' };
    const sonnet = { provider: 'r', modelId: 'sonnet' };
    const cost = (r: { modelId: string }) =>
      ({ haiku: 0.5, luna: 1.6, sonnet: 10 })[r.modelId] ?? null;
    expect(poolOrder([sonnet, luna, haiku], 'advanced', cost, true)).toEqual([haiku, luna]);
    expect(poolOrder([sonnet, luna, haiku], undefined, cost, true)).toEqual([haiku, luna]);
    expect(poolOrder([luna, sonnet], 'advanced', cost, false)).toEqual([sonnet, luna]);
    const prev = process.env.IMAGINE_FACTORY_MODELS;
    process.env.IMAGINE_FACTORY_MODELS = 'light';
    expect(lightOnly()).toBe(true);
    process.env.IMAGINE_FACTORY_MODELS = 'balanced';
    expect(lightOnly()).toBe(false);
    if (prev === undefined) delete process.env.IMAGINE_FACTORY_MODELS;
    else process.env.IMAGINE_FACTORY_MODELS = prev;
  });
});

describe('«Usa tu agente»: agent CLIs per role', () => {
  const haiku = { provider: 'openrouter', modelId: 'anthropic/claude-haiku-5-5' };
  const sonnet = { provider: 'openrouter', modelId: 'anthropic/claude-sonnet-5-5' };
  const pool = {
    async candidates() {
      return [sonnet, haiku];
    },
  };

  it('two agents on: the first builds, the other reviews, the rest our models', async () => {
    const { assignModels } = await import('./models');
    const { agentForRole } = await import('../runtime/cli-agents');
    const tasks = [
      task('api', 'backend'),
      task('ui', 'frontend', ['api']),
      task('pm', 'product'),
      {
        ...task('rev', 'reviewer', ['ui']),
        acceptance: [{ id: 'r', text: 'r', evidence: 'review' as const }],
      },
    ];
    const out = await assignModels(
      tasks,
      pool as never,
      {},
      agentForRole(['codex', 'claude-code'])
    );
    // Builders start on the bottom of Claude Code's ladder (sonnet, medium).
    expect(out.api!.model).toEqual({
      provider: 'agent',
      modelId: 'claude-code',
      variant: 'sonnet',
      effort: 'medium',
    });
    expect(out.ui!.model).toMatchObject({ provider: 'agent', modelId: 'claude-code' });
    expect(out.pm!.model).toEqual(sonnet);
    // The reviewer is a deep role: the top of Codex's ladder.
    expect(out.rev!.model).toEqual({ provider: 'agent', modelId: 'codex', effort: 'high' });
  });

  it('one agent on: it builds, the review stays with our independent models', async () => {
    const { assignModels } = await import('./models');
    const { agentForRole } = await import('../runtime/cli-agents');
    const tasks = [
      task('ui', 'frontend'),
      {
        ...task('rev', 'reviewer', ['ui']),
        acceptance: [{ id: 'r', text: 'r', evidence: 'review' as const }],
      },
    ];
    const out = await assignModels(tasks, pool as never, {}, agentForRole(['codex']));
    expect(out.rev!.model.provider).not.toBe('agent');
  });

  it('none on, or unknown ids: our models; light roles never go to an agent', async () => {
    const { agentForRole } = await import('../runtime/cli-agents');
    expect(agentForRole(['cursor'])('backend')).toBeNull();
    expect(agentForRole([])('backend')).toBeNull();
    expect(agentForRole(['codex'])('product')).toBeNull();
    expect(agentForRole(['codex'])('backend')).toEqual({ provider: 'agent', modelId: 'codex' });
  });
});
