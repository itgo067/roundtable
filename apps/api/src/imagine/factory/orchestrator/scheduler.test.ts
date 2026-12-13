import { describe, expect, it } from 'vitest';
import { FactoryOrchestrator, quotaLine } from './scheduler';
import { QUOTA_PREFIX } from '../runtime/runner';
import { MemoryStateStore, type FactoryState } from './state';
import type { Judge } from './evaluator';
import { FakeRunner, deferred, failed, ok, pool, rawPlan, setup, task } from './__fixtures__/fakes';

const run = (orch: FactoryOrchestrator, ctrl = new AbortController()) => orch.run(ctrl.signal);
const statuses = (s: FactoryState) =>
  Object.fromEntries(Object.values(s.tasks).map((t) => [t.contract.id, t.status]));

async function until(cond: () => boolean, ms = 2_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 2));
  }
}

describe('scheduler', () => {
  it('runs ready tasks in parallel up to the concurrency cap', async () => {
    const tasks = Array.from({ length: 6 }, (_, i) => task(`b${i}`, 'backend'));
    const runner = new FakeRunner({}, 15);
    const { orch } = setup(rawPlan(tasks), { runner });
    const s = await run(orch);
    expect(s.status).toBe('done');
    expect(runner.maxActive).toBe(3);
    expect(runner.calls).toHaveLength(6);

    const one = new FakeRunner({}, 5);
    const { orch: serial } = setup(rawPlan(tasks), { runner: one, concurrency: 1 });
    await run(serial);
    expect(one.maxActive).toBe(1);
  });

  it('respects dependencies', async () => {
    const runner = new FakeRunner();
    const { orch } = setup(
      rawPlan([
        task('a', 'architect'),
        task('b', 'backend', ['a']),
        task('c', 'frontend', ['a', 'b']),
      ]),
      { runner }
    );
    const s = await run(orch);
    expect(s.status).toBe('done');
    expect(runner.calls.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(s.tasks.b!.checkpoint).toBe('commit-b');
  });

  it('blocks the dependents of a task that failed for good', async () => {
    const runner = new FakeRunner({ a: (t) => failed(t) });
    const { orch } = setup(
      rawPlan([task('a', 'backend'), task('b', 'frontend', ['a']), task('x', 'docs')]),
      { runner, limits: { maxCorrectionRounds: 0 } }
    );
    const s = await run(orch);
    expect(statuses(s)).toEqual({ a: 'failed', b: 'blocked', x: 'done' });
    expect(s.status).toBe('failed');
    expect(s.message).toMatch(/No se pudo completar «Tarea a»/);
    expect(runner.ran('b')).toBe(0);
  });

  it('gives a failed task a correction for its owner and rewires dependents', async () => {
    const runner = new FakeRunner({ a: (t) => failed(t, 'build roto') });
    const { orch, events } = setup(rawPlan([task('a', 'backend'), task('b', 'frontend', ['a'])]), {
      runner,
    });
    const s = await run(orch);
    expect(s.status).toBe('done');
    const fix = s.tasks['a.fix1']!;
    expect(fix.contract.role).toBe('backend');
    expect(fix.correctionOf).toBe('a');
    expect(fix.round).toBe(1);
    expect(fix.contract.inputs.join('\n')).toMatch(/build roto/);
    expect(s.tasks.a!.supersededBy).toBe('a.fix1');
    expect(s.tasks.b!.contract.dependsOn).toEqual(['a.fix1']);
    expect(events.some((e) => e.type === 'imagine.factory.correction')).toBe(true);
  });

  it('stops correcting after N rounds', async () => {
    const always = (t: Parameters<typeof failed>[0]) => failed(t);
    const r = new FakeRunner(
      new Proxy({}, { get: (_o, id: string) => (id.startsWith('a') ? always : undefined) })
    );
    const { orch } = setup(rawPlan([task('a', 'backend')]), {
      runner: r,
      limits: { maxCorrectionRounds: 2 },
    });
    const s = await run(orch);
    expect(Object.keys(s.tasks)).toEqual(['a', 'a.fix1', 'a.fix2']);
    expect(s.tasks['a.fix2']!.status).toBe('failed');
    expect(s.tasks['a.fix2']!.supersededBy).toBeUndefined();
    expect(s.status).toBe('failed');
    expect(s.message).toMatch(/tras 2 correcciones/);
    expect(r.calls).toHaveLength(3);
  });

  it('a verifier failure goes to the builders, then the verification runs again', async () => {
    let reviews = 0;
    const judge: Judge = async (req, model) => {
      reviews += 1;
      return {
        verdicts: req.criteria.map((c) => ({
          criterionId: c.id,
          ok: reviews > 1,
          detail: reviews > 1 ? 'bien' : 'el botón no hace nada',
        })),
        usage: { ...model, inputTokens: 1, outputTokens: 1 },
      };
    };
    const runner = new FakeRunner();
    const { orch } = setup(
      rawPlan([
        task('web', 'frontend'),
        task('rev', 'reviewer', ['web'], ['review']),
        task('docs', 'docs', ['rev']),
      ]),
      { runner, judge }
    );
    const s = await run(orch);
    expect(s.status).toBe('done');
    expect(s.tasks['web.fix1']!.contract.role).toBe('frontend');
    expect(s.tasks['web.fix1']!.contract.dependsOn).toEqual(['web']);
    expect(s.tasks['rev.r1']!.contract.dependsOn).toEqual(['web.fix1']);
    expect(s.tasks.docs!.contract.dependsOn).toEqual(['rev.r1']);
    expect(runner.calls.map((c) => c.id)).toEqual(['web', 'rev', 'web.fix1', 'rev.r1', 'docs']);
    expect(s.gate).toEqual({ status: 'passed', rounds: 1 });
  });

  it('delivery waits for the quality gate', async () => {
    const runner = new FakeRunner();
    const { orch } = setup(
      rawPlan([task('api', 'backend'), task('qa', 'qa', ['api']), task('docs', 'docs', ['api'])]),
      { runner }
    );
    await run(orch);
    const order = runner.calls.map((c) => c.id);
    expect(order.indexOf('docs')).toBeGreaterThan(order.indexOf('qa'));
  });

  it('independent verifiers run on a different model than the builder', async () => {
    const runner = new FakeRunner();
    const judged: string[] = [];
    const judge: Judge = async (req, model) => {
      judged.push(`${model.provider}:${model.modelId}`);
      return {
        verdicts: req.criteria.map((c) => ({ criterionId: c.id, ok: true, detail: 'ok' })),
        usage: { ...model, inputTokens: 1, outputTokens: 1 },
      };
    };
    const { orch } = setup(
      rawPlan([task('web', 'frontend', [], ['screenshot']), task('qa', 'qa', ['web'])]),
      {
        runner,
        judge,
        pool: pool({}, [
          { provider: 'anthropic', modelId: 'claude' },
          { provider: 'openai', modelId: 'gpt' },
        ]),
      }
    );
    const s = await run(orch);
    const byTask = Object.fromEntries(runner.calls.map((c) => [c.id, c.model.provider]));
    expect(byTask).toEqual({ web: 'anthropic', qa: 'openai' });
    expect(s.tasks.qa!.model!.independence).toBe('provider');
    // The visual check of the builder's screenshot is judged off the builder's model.
    expect(judged).toEqual(['openai:gpt']);
    expect(s.tasks.web!.verifier!.model.provider).toBe('openai');
  });

  it('a task blocked before doing anything (no computer) stops the run, no corrections', async () => {
    const runner = new FakeRunner({
      a: (t) => ({
        taskId: t.id,
        status: 'blocked',
        evidence: [],
        summary: 'La computadora no está disponible: plan_exceeds_limits',
        usage: { steps: 0, inputTokens: 0, outputTokens: 0 },
      }),
    });
    const { orch } = setup(rawPlan([task('a', 'backend'), task('b', 'frontend', ['a'])]), {
      runner,
    });
    const s = await run(orch);
    expect(s.status).toBe('failed');
    expect(s.message).toMatch(/La computadora no está disponible/);
    expect(s.order.some((id) => id.includes('.fix'))).toBe(false);
    expect(runner.ran('a')).toBe(1);
    expect(runner.ran('b')).toBe(0);
  });

  it('stops hard when the budget runs out', async () => {
    const big = (t: Parameters<typeof ok>[0]) => ok(t, 40_000);
    const runner = new FakeRunner({ a: big, b: big });
    const { orch } = setup(
      rawPlan([task('a', 'backend'), task('b', 'frontend', ['a']), task('c', 'docs', ['b'])]),
      { runner, limits: { maxTokens: 50_000 } }
    );
    const s = await run(orch);
    expect(s.status).toBe('budget_exhausted');
    expect(s.message).toMatch(/^Presupuesto agotado: se usaron todos los tokens previstos/);
    expect(runner.ran('c')).toBe(0);
    expect(s.tasks.c!.status).toBe('pending');
    expect(s.budget.stop).toBe('tokens');

    // More budget: it continues where it stopped, without repeating work.
    orch.raiseLimits({ maxTokens: 1_000_000 });
    const s2 = await run(orch);
    expect(s2.status).toBe('done');
    expect(runner.ran('a')).toBe(1);
    expect(runner.ran('c')).toBe(1);
  });

  it('aborts running tasks when the budget stops mid-task', async () => {
    const gate = deferred();
    const runner = new FakeRunner({
      a: (t) => ok(t, 60_000),
      b: async (t) => {
        await gate.promise;
        return ok(t);
      },
    });
    const { orch } = setup(rawPlan([task('a', 'backend'), task('b', 'frontend')]), {
      runner,
      limits: { maxTokens: 50_000 },
    });
    const s = await run(orch);
    gate.resolve();
    expect(s.status).toBe('budget_exhausted');
    expect(s.tasks.b!.status).toBe('pending');
  });

  it('the time budget stops a slow task without waiting for it', async () => {
    const runner = new FakeRunner({}, 5_000);
    const { orch } = setup(rawPlan([task('a', 'backend')]), {
      runner,
      limits: { maxMinutes: 0.001 },
    });
    const t0 = Date.now();
    const s = await run(orch);
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(s.status).toBe('budget_exhausted');
    expect(s.message).toMatch(/se acabó el tiempo previsto/);
  });

  it('resumes after a restart without repeating finished work', async () => {
    const store = new MemoryStateStore();
    const hang = deferred();
    const first = new FakeRunner({
      b: async (t) => {
        await hang.promise;
        return ok(t);
      },
    });
    const plan = rawPlan([
      task('a', 'backend'),
      task('b', 'frontend', ['a']),
      task('c', 'docs', ['b']),
    ]);
    const { orch, deps, planner } = setup(plan, { runner: first, store });
    const dying = new AbortController();
    void run(orch, dying); // the API process dies while b runs
    await until(() => store.rows.get('run-1')?.tasks.b?.status === 'running');

    const second = new FakeRunner();
    const resumed = await FactoryOrchestrator.load('run-1', 'u1', { ...deps, runner: second });
    expect(resumed).not.toBeNull();
    expect(statuses(resumed!.state)).toEqual({ a: 'done', b: 'pending', c: 'pending' });
    const s = await run(resumed!);
    expect(s.status).toBe('done');
    expect(second.calls.map((c) => c.id)).toEqual(['b', 'c']);
    expect(planner.calls).toBe(1);
    expect(await FactoryOrchestrator.load('run-1', 'someone-else', deps)).toBeNull();
    dying.abort();
    hang.resolve();
  });

  it('ends waiting for approval before publishing, then publishes on yes', async () => {
    const runner = new FakeRunner();
    const { orch, store, events, deps } = setup(
      rawPlan([
        task('web', 'frontend'),
        task('ship', 'release', ['web']),
        task('audit', 'auditor', ['ship'], ['review']),
      ]),
      { runner }
    );
    const s = await run(orch);
    expect(s.status).toBe('awaiting_approval');
    expect(s.tasks.ship!.status).toBe('awaiting_approval');
    expect(runner.ran('ship')).toBe(0);
    expect(s.approvals).toHaveLength(1);
    expect(s.approvals[0]).toMatchObject({ kind: 'publish', taskId: 'ship', status: 'pending' });
    expect(s.message).toMatch(/Necesito tu aprobación/);
    expect(events.at(-1)!.type).toBe('imagine.factory.waiting');

    // Survives a restart while waiting.
    const later = (await FactoryOrchestrator.load('run-1', 'u1', deps))!;
    expect(later.state.status).toBe('awaiting_approval');
    expect(store.rows.get('run-1')!.approvals[0]!.status).toBe('pending');

    expect(await orch.decide(s.approvals[0]!.id, true)).toBe(true);
    const s2 = await run(orch);
    expect(s2.status).toBe('done');
    expect(runner.ran('ship')).toBe(1);
    expect(runner.ran('audit')).toBe(1);
  });

  it('a declined publish is skipped and nothing is published', async () => {
    const runner = new FakeRunner();
    const { orch } = setup(rawPlan([task('web', 'frontend'), task('ship', 'release', ['web'])]), {
      runner,
    });
    const s = await run(orch);
    await orch.decide(s.approvals[0]!.id, false);
    const s2 = await run(orch);
    expect(s2.status).toBe('done');
    expect(s2.tasks.ship!.status).toBe('skipped');
    expect(runner.ran('ship')).toBe(0);
  });

  it('a destructive step asked mid-task waits for approval and then runs', async () => {
    const runner = new FakeRunner({
      api: async (t, ctx) => {
        const yes = await ctx.approve({
          kind: 'destructive',
          taskId: t.id,
          summary: 'Borrar la base de datos de prueba',
          command: 'rm -rf data/',
        });
        return yes
          ? ok(t)
          : { ...ok(t), status: 'blocked' as const, evidence: [], summary: 'Espera aprobación' };
      },
    });
    const { orch } = setup(rawPlan([task('api', 'backend')]), { runner });
    const s = await run(orch);
    expect(s.status).toBe('awaiting_approval');
    expect(s.approvals[0]).toMatchObject({ kind: 'destructive', command: 'rm -rf data/' });
    await orch.decide(s.approvals[0]!.id, true);
    const s2 = await run(orch);
    expect(s2.status).toBe('done');
    expect(runner.ran('api')).toBe(2);
  });

  it('cancels with the AbortSignal', async () => {
    const runner = new FakeRunner({}, 50);
    const { orch } = setup(rawPlan([task('a', 'backend'), task('b', 'frontend', ['a'])]), {
      runner,
    });
    const ctrl = new AbortController();
    const p = run(orch, ctrl);
    await until(() => runner.active > 0);
    ctrl.abort();
    const s = await p;
    expect(s.status).toBe('cancelled');
    expect(s.tasks.a!.status).toBe('cancelled');
    expect(runner.ran('b')).toBe(0);
  });

  it('pause holds new starts and resume continues', async () => {
    const runner = new FakeRunner({}, 10);
    const { orch } = setup(rawPlan([task('a', 'backend'), task('b', 'frontend', ['a'])]), {
      runner,
    });
    const p = run(orch);
    await until(() => runner.active > 0);
    orch.pause();
    await new Promise((r) => setTimeout(r, 40));
    expect(runner.ran('b')).toBe(0);
    expect(orch.state.status).toBe('paused');
    orch.resume();
    const s = await p;
    expect(s.status).toBe('done');
    expect(runner.ran('b')).toBe(1);
  });

  it('every event carries the whole state snapshot', async () => {
    const { orch, events } = setup(rawPlan([task('a', 'backend'), task('qa', 'qa', ['a'])]));
    await run(orch);
    expect(events.length).toBeGreaterThan(5);
    for (const e of events) {
      expect(e.type.startsWith('imagine.factory.')).toBe(true);
      expect(e.state.runId).toBe('run-1');
    }
    expect(events.map((e) => e.type)).toContain('imagine.factory.plan');
    expect(events.at(-1)!.type).toBe('imagine.factory.done');
    expect(events.at(-1)!.state.status).toBe('done');
    // Revisions only grow, so a client keeps the newest snapshot.
    const revs = events.map((e) => e.state.revision);
    expect([...revs].sort((x, y) => x - y)).toEqual(revs);
  });

  it('a planning failure ends the run with a clear message', async () => {
    const bad = rawPlan([task('a', 'backend', ['b']), task('b', 'frontend', ['a'])]);
    const { orch } = setup([bad, bad]);
    const s = await run(orch);
    expect(s.status).toBe('failed');
    expect(s.message).toMatch(/No pude armar un plan válido/);
  });

  it('a failing save is not silenced', async () => {
    const store = new MemoryStateStore();
    store.save = async () => {
      throw new Error('db down');
    };
    const { orch } = setup(rawPlan([task('a', 'backend')]), { store });
    await expect(run(orch)).rejects.toThrow('db down');
  });
});

describe('model failures', () => {
  it('a model that fails before any step is swapped for another of the same tier, no correction', async () => {
    const runner = new FakeRunner({
      a: (t, ctx) =>
        ctx.model.modelId === 'broken'
          ? {
              taskId: t.id,
              status: 'failed',
              evidence: [],
              summary: 'El modelo falló: tools with reasoning are not supported',
              usage: { steps: 0, inputTokens: 0, outputTokens: 0 },
            }
          : ok(t),
    });
    const broken = { provider: 'p1', modelId: 'broken' };
    const good = { provider: 'p2', modelId: 'good' };
    const { orch } = setup(rawPlan([task('a', 'backend')]), {
      runner,
      pool: { candidates: async () => [broken, good] },
    });
    const s = await run(orch);
    expect(s.status).toBe('done');
    expect(s.tasks.a!.model!.model).toEqual(good);
    expect(s.order.some((id) => id.includes('.fix'))).toBe(false);
  });

  it('a model that fails mid-task (its provider account out of credit) is swapped too', async () => {
    const runner = new FakeRunner({
      a: (t, ctx) =>
        ctx.model.modelId === 'broke'
          ? {
              taskId: t.id,
              status: 'failed',
              evidence: [],
              summary:
                'Escribiendo el contrato.\n\nEl modelo falló: You have no credits remaining.',
              usage: { steps: 12, inputTokens: 30_000, outputTokens: 9_000 },
            }
          : ok(t),
    });
    const { orch } = setup(rawPlan([task('a', 'architect')]), {
      runner,
      pool: {
        candidates: async () => [
          { provider: 'p1', modelId: 'broke' },
          { provider: 'p2', modelId: 'good' },
        ],
      },
    });
    const s = await run(orch);
    expect(s.status).toBe('done');
    expect(s.tasks.a!.model!.model.modelId).toBe('good');
    expect(s.order.some((id) => id.includes('.fix'))).toBe(false);
  });
});

describe('a model that failed in this run', () => {
  it('later tasks do not start on it', async () => {
    const tried: string[] = [];
    const runner = new FakeRunner({
      a: (t, ctx) => {
        tried.push(`a:${ctx.model.modelId}`);
        return ctx.model.modelId === 'broke'
          ? {
              taskId: t.id,
              status: 'failed' as const,
              evidence: [],
              summary: 'El modelo falló: You have no credits remaining.',
              usage: { steps: 0, inputTokens: 0, outputTokens: 0 },
            }
          : ok(t);
      },
      b: (t, ctx) => {
        tried.push(`b:${ctx.model.modelId}`);
        return ok(t);
      },
    });
    const { orch } = setup(rawPlan([task('a', 'backend'), task('b', 'backend', ['a'])]), {
      runner,
      pool: {
        candidates: async () => [
          { provider: 'p1', modelId: 'broke' },
          { provider: 'p2', modelId: 'good' },
        ],
      },
    });
    const s = await run(orch);
    expect(s.status).toBe('done');
    expect(tried).toEqual(['a:broke', 'a:good', 'b:good']);
  });
});

describe('quota (messages or credits used up)', () => {
  const quota = (t: Parameters<typeof ok>[0]) => ({
    taskId: t.id,
    status: 'failed' as const,
    evidence: [],
    summary:
      'Sin cuota en el proveedor: Usaste tus mensajes avanzados de las últimas 5 horas (uso justo). Vuelven a las 06:42 (UTC).',
    usage: { steps: 5, inputTokens: 1000, outputTokens: 100 },
  });

  it('switches model even mid-task (the work stays in the computer), no correction', async () => {
    const runner = new FakeRunner({
      a: (t, ctx) => (ctx.model.modelId === 'advanced' ? quota(t) : ok(t)),
    });
    const { orch } = setup(rawPlan([task('a', 'backend')]), {
      runner,
      pool: {
        candidates: async () => [
          { provider: 'p', modelId: 'advanced' },
          { provider: 'p', modelId: 'light' },
        ],
      },
    });
    const s = await run(orch);
    expect(s.status).toBe('done');
    expect(s.order.some((id) => id.includes('.fix'))).toBe(false);
  });

  it('with no model left it stops and says what ran out and when it comes back', async () => {
    const runner = new FakeRunner({ a: (t) => quota(t) });
    const { orch } = setup(rawPlan([task('a', 'backend'), task('b', 'frontend', ['a'])]), {
      runner,
      pool: { candidates: async () => [{ provider: 'p', modelId: 'only' }] },
    });
    const s = await run(orch);
    expect(s.status).toBe('failed');
    expect(s.message).toMatch(
      /^Usaste tus mensajes avanzados.*Vuelven a las 06:42.*Lo avanzado queda guardado/
    );
    expect(s.order.some((id) => id.includes('.fix'))).toBe(false);
  });
});

describe('quotaLine', () => {
  it('finds the quota line after the agent text', () => {
    const summary = `Estoy revisando el contrato.\n\n${QUOTA_PREFIX}Usaste tus mensajes avanzados. Vuelven a las 06:42 (UTC). `;
    expect(quotaLine(summary)).toBe('Usaste tus mensajes avanzados. Vuelven a las 06:42 (UTC).');
    expect(quotaLine(`${QUOTA_PREFIX}Sin saldo.`)).toBe('Sin saldo.');
  });
});

describe('the model ladder', () => {
  const m = (n: number) => ({ provider: `p${n}`, modelId: `m${n}` });
  const ladderPool = (refs = [m(1), m(2), m(3)]) => ({
    candidates: async () => refs,
    ladder: async () => ({
      steps: refs.map((model, i) => ({ model, strength: i, price: i })),
      base: 0,
    }),
  });
  const recorder = (offsets: Record<string, number> = {}) => {
    const rows: Array<Record<string, unknown>> = [];
    return {
      rows,
      log: { offsets: async () => offsets, record: (a: Record<string, unknown>) => rows.push(a) },
    };
  };

  it('a correction climbs one step and says why; the attempt log keeps each try', async () => {
    const runner = new FakeRunner({ a: (t) => failed(t, 'build roto') });
    const { rows, log } = recorder();
    const { orch } = setup(rawPlan([task('a', 'backend')]), {
      runner,
      pool: ladderPool(),
      ladderLog: log as never,
    });
    const s = await run(orch);
    expect(s.status).toBe('done');
    expect(s.tasks.a!.model).toMatchObject({ model: m(1), step: 0, steps: 3 });
    expect(s.tasks['a.fix1']!.model).toEqual({ model: m(2), step: 1, steps: 3, climbed: 'checks' });
    expect(runner.calls.map((c) => c.model)).toEqual([m(1), m(2)]);
    expect(rows.map((r) => [r.taskId, r.rootTaskId, r.modelId, r.outcome, r.climbed])).toEqual([
      ['a', 'a', 'm1', 'failed', null],
      ['a.fix1', 'a', 'm2', 'accepted', 'checks'],
    ]);
  });

  it('never climbs past the top', async () => {
    const always = (t: Parameters<typeof failed>[0]) => failed(t);
    const runner = new FakeRunner(
      new Proxy({}, { get: (_o, id: string) => (id.startsWith('a') ? always : undefined) })
    );
    const { orch } = setup(rawPlan([task('a', 'backend')]), {
      runner,
      pool: ladderPool([m(1), m(2)]),
      limits: { maxCorrectionRounds: 2 },
    });
    await run(orch);
    expect(runner.calls.map((c) => c.model)).toEqual([m(1), m(2), m(2)]);
  });

  it('a rejected review climbs the builder; the re-review stays independent', async () => {
    let reviews = 0;
    const judge: Judge = async (req, model) => {
      reviews += 1;
      return {
        verdicts: req.criteria.map((c) => ({ criterionId: c.id, ok: reviews > 1, detail: 'x' })),
        usage: { ...model, inputTokens: 1, outputTokens: 1 },
      };
    };
    const runner = new FakeRunner();
    const { orch } = setup(
      rawPlan([task('web', 'frontend'), task('rev', 'reviewer', ['web'], ['review'])]),
      { runner, judge, pool: ladderPool() }
    );
    const s = await run(orch);
    expect(s.status).toBe('done');
    // frontend starts on m1, the reviewer on the first other model (m2).
    expect(s.tasks.rev!.model!.model).toEqual(m(2));
    expect(s.tasks['web.fix1']!.model).toMatchObject({ model: m(2), climbed: 'review' });
    expect(s.tasks['rev.r1']!.model!.model).not.toEqual(m(2));
  });

  it('a class starts where it learned to', async () => {
    const runner = new FakeRunner();
    const { log } = recorder({ backend: 1 });
    const { orch } = setup(rawPlan([task('a', 'backend')]), {
      runner,
      pool: ladderPool(),
      ladderLog: log as never,
    });
    await run(orch);
    expect(runner.calls[0]!.model).toEqual(m(2));
  });

  it('agent CLIs climb their own ladder (Claude Code: sonnet to opus)', async () => {
    const runner = new FakeRunner({ a: (t) => failed(t) });
    const { orch } = setup(rawPlan([task('a', 'backend')]), {
      runner,
      agentFor: () => ({ provider: 'agent', modelId: 'claude-code' }),
    });
    const s = await run(orch);
    expect(s.tasks.a!.model!.model).toMatchObject({ variant: 'sonnet', effort: 'medium' });
    expect(s.tasks['a.fix1']!.model!.model).toMatchObject({ variant: 'sonnet', effort: 'high' });
  });
});
