import { describe, expect, it } from 'vitest';
import {
  PlanError,
  PlanSchema,
  SPEC_EXAMPLES,
  normalizePlan,
  planProject,
  plannerMessages,
  topoOrder,
  validatePlan,
} from './planner';
import { ROLE_IDS, ROLE_REGISTRY } from './roles';
import { plannerCall, rawPlan, task } from './__fixtures__/fakes';
import { checkFromText } from '../runtime/checks';

const signal = new AbortController().signal;

const webPlan = () =>
  rawPlan([
    task('req', 'product'),
    task('arch', 'architect', ['req']),
    task('ui', 'uxui', ['req']),
    task('api', 'backend', ['arch']),
    task('web', 'frontend', ['arch', 'ui']),
    task('qa', 'qa', ['api', 'web'], ['command', 'screenshot']),
    task('rev', 'reviewer', ['api', 'web'], ['review']),
    task('audit', 'auditor', ['qa', 'rev'], ['review']),
  ]);

describe('role registry', () => {
  it('has the 18 roles of the design with phase, tools and tier', () => {
    expect(ROLE_IDS).toHaveLength(18);
    for (const id of ROLE_IDS) {
      const r = ROLE_REGISTRY[id];
      expect(r.id).toBe(id);
      expect(r.tools.length).toBeGreaterThan(0);
      expect(['light', 'advanced']).toContain(r.tier);
      expect(r.purpose.length).toBeGreaterThan(10);
    }
    const independent = ROLE_IDS.filter((id) => ROLE_REGISTRY[id].independent).sort();
    expect(independent).toEqual(['auditor', 'performance', 'qa', 'reviewer', 'security']);
    expect(ROLE_REGISTRY.reviewer.tools).toEqual(['fs_read', 'git_diff']);
    expect(ROLE_REGISTRY.release.tools).toContain('ask_human');
  });
});

describe('DAG validation', () => {
  it('accepts a well-formed plan and orders it', () => {
    const plan = normalizePlan(webPlan());
    expect(validatePlan(plan)).toEqual([]);
    const order = topoOrder(plan.tasks)!;
    expect(order.indexOf('req')).toBeLessThan(order.indexOf('arch'));
    expect(order.indexOf('web')).toBeLessThan(order.indexOf('qa'));
  });

  it('rejects cycles', () => {
    const plan = normalizePlan(
      rawPlan([task('a', 'backend', ['b']), task('b', 'frontend', ['a'])])
    );
    expect(validatePlan(plan)).toContain('Las dependencias forman un ciclo.');
    expect(topoOrder(plan.tasks)).toBeNull();
  });

  it('rejects unknown dependencies and self-dependencies', () => {
    const plan = normalizePlan(rawPlan([task('a', 'backend', ['ghost', 'a'])]));
    const problems = validatePlan(plan);
    expect(problems.some((p) => p.includes('«ghost», que no existe'))).toBe(true);
    expect(problems.some((p) => p.includes('depende de sí misma'))).toBe(true);
  });

  it('requires every task role on the team and every team role to work', () => {
    const raw = rawPlan([task('a', 'backend'), task('b', 'frontend')]);
    raw.team = [
      { role: 'backend', reason: 'api' },
      { role: 'data', reason: 'esquema' },
    ];
    const problems = validatePlan(normalizePlan(raw));
    expect(problems.some((p) => p.includes('«frontend», que no está en el equipo'))).toBe(true);
    expect(problems.some((p) => p.includes('«data» está en el equipo pero no tiene tareas'))).toBe(
      true
    );
  });

  it('never lets an independent role verify its own role', () => {
    const plan = normalizePlan(
      rawPlan([task('api', 'backend'), task('qa1', 'qa', ['api']), task('qa2', 'qa', ['qa1'])])
    );
    expect(validatePlan(plan).some((p) => p.includes('trabajo de su propio rol'))).toBe(true);
  });

  it('rejects a verifier with nothing to verify', () => {
    const plan = normalizePlan(rawPlan([task('rev', 'reviewer')]));
    expect(validatePlan(plan).some((p) => p.includes('no depende de nada que verificar'))).toBe(
      true
    );
  });

  it('keeps budgets within the per-task ceilings and the run budget', () => {
    const big = task('a', 'backend');
    big.budget = { maxSteps: 500, maxTokens: 10, maxMinutes: 0 };
    const problems = validatePlan(normalizePlan(rawPlan([big])));
    expect(problems.filter((p) => p.startsWith('La tarea «a»:'))).toHaveLength(3);

    const many = Array.from({ length: 3 }, (_, i) => {
      const t = task(`t${i}`, 'backend');
      t.budget.maxTokens = 300_000;
      return t;
    });
    // The project's budget is the hard stop at run time, not a planning error.
    expect(
      validatePlan(normalizePlan(rawPlan(many)), { maxTokens: 500_000 }).some((p) =>
        p.includes('suman')
      )
    ).toBe(false);
  });

  it('requires acceptance criteria with unique ids', () => {
    const t = task('a', 'backend');
    t.acceptance = [];
    const u = task('b', 'frontend');
    u.acceptance = [
      { id: 'x', text: 'uno', evidence: 'command' },
      { id: 'x', text: 'dos', evidence: 'file' },
    ];
    const problems = validatePlan(normalizePlan(rawPlan([t, u])));
    expect(problems.some((p) => p.includes('«a» no tiene criterios'))).toBe(true);
    expect(problems.some((p) => p.includes('repite el criterio «x»'))).toBe(true);
  });

  it('release tasks need a publish approval even when the model says null', () => {
    const plan = normalizePlan(rawPlan([task('api', 'backend'), task('ship', 'release', ['api'])]));
    expect(plan.approvals).toEqual({ ship: 'publish' });
  });
});

describe('planProject', () => {
  it('returns a valid plan from one structured call', async () => {
    const call = plannerCall(webPlan());
    const out = await planProject({ request: 'una tienda', kind: 'web-app', signal }, call);
    expect(call.calls).toBe(1);
    expect(out.repaired).toBe(false);
    expect(out.plan.team.map((m) => m.role)).toContain('auditor');
    expect(out.usage).toHaveLength(1);
  });

  it('repairs an invalid plan once', async () => {
    const bad = rawPlan([task('a', 'backend', ['b']), task('b', 'frontend', ['a'])]);
    const call = plannerCall(bad, webPlan());
    const out = await planProject({ request: 'x', kind: null, signal }, call);
    expect(call.calls).toBe(2);
    expect(out.repaired).toBe(true);
  });

  it('fails clearly when the repair is still invalid', async () => {
    const bad = rawPlan([task('a', 'backend', ['b']), task('b', 'frontend', ['a'])]);
    const call = plannerCall(bad, bad);
    const err = await planProject({ request: 'x', kind: null, signal }, call).catch((e) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect(err.message).toMatch(/No pude armar un plan válido/);
    expect(err.problems).toContain('Las dependencias forman un ciclo.');
    expect(call.calls).toBe(2);
  });

  it('the schema accepts what the fixtures produce and the prompt names every role', () => {
    expect(PlanSchema.safeParse(webPlan()).success).toBe(true);
    const [system] = plannerMessages({ request: 'x', kind: 'landing', signal });
    for (const id of ROLE_IDS) expect(system!.content).toContain(`- ${id} (`);
  });
});

describe('planner prompt and check specs', () => {
  const sys = (kind: string | null = null) =>
    plannerMessages({ request: 'Una app de reservas', kind, signal })[0]!.content as string;

  it('asks for the runtime’s backtick specs, one parseable example per runnable evidence kind', () => {
    const s = sys();
    for (const [kind, ex] of Object.entries(SPEC_EXAMPLES) as Array<
      [keyof typeof SPEC_EXAMPLES, string]
    >) {
      expect(s).toContain(ex);
      const spec = /«(.+)»/.exec(ex)![1]!;
      expect(checkFromText({ id: 'x', text: spec, evidence: kind }), ex).not.toBeNull();
    }
    expect(s).toMatch(/review criteria only on tasks of independent verifiers/);
  });

  it('plans a minimal team, the contract first and frontend and backend in parallel', () => {
    const s = sys();
    expect(s).toMatch(/minimal team/);
    expect(s).toContain('contracts/openapi.yaml FIRST');
    expect(s).toMatch(/frontend depends on the architect and uxui, NOT on backend/);
    expect(s).toMatch(/design system comes before any UI code/);
  });

  it('keeps the app viewable in the live preview', () => {
    const s = sys();
    expect(s).toContain("base: './'");
    expect(s).toContain("fetch('api/items')");
    expect(s).toContain('web 5173, API 3000');
    expect(s).toContain('vite preview');
  });

  it('adds the kind’s team, stack and criteria templates when the kind is known', () => {
    const [, user] = plannerMessages({ request: 'Un panel', kind: 'dashboard', signal });
    expect(user!.content).toContain('Equipo por defecto: product, architect, uxui, data');
    expect(user!.content).toContain('captura de `:5173/` en móvil');
    const [, none] = plannerMessages({ request: 'x', kind: 'tool', signal });
    expect(none!.content).not.toContain('Equipo por defecto');
  });

  it('rejects runnable criteria without a spec and review criteria on builders', () => {
    const noSpec = webPlan();
    noSpec.tasks[3]!.acceptance = [{ id: 'x', text: 'Los tests pasan', evidence: 'command' }];
    expect(validatePlan(normalizePlan(noSpec))).toContainEqual(
      expect.stringContaining('no tiene una especificación ejecutable entre backticks')
    );
    const review = webPlan();
    review.tasks[4]!.acceptance = [{ id: 'x', text: 'Se ve bien', evidence: 'review' }];
    expect(validatePlan(normalizePlan(review))).toContainEqual(
      expect.stringContaining('frontend no es un verificador independiente')
    );
  });

  it('a plan without specs goes back for one repair', async () => {
    const bad = webPlan();
    bad.tasks[4]!.acceptance = [{ id: 'x', text: 'Se ve en móvil', evidence: 'screenshot' }];
    const call = plannerCall(bad, webPlan());
    const out = await planProject({ request: 'x', kind: 'webapp', signal }, call);
    expect(out.repaired).toBe(true);
    for (const t of out.plan.tasks)
      for (const c of t.acceptance)
        if (c.evidence !== 'review') expect(checkFromText(c)).not.toBeNull();
  });
});

describe('task budgets for agent loops', () => {
  it('raises a planner budget to its phase floor, never above the task limit', async () => {
    const { taskBudget, TASK_FLOORS } = await import('./planner');
    const small = task('arch', 'architect');
    small.budget = { maxSteps: 4, maxTokens: 20_000, maxMinutes: 5 };
    expect(taskBudget(small)).toEqual(TASK_FLOORS.design);
    const big = task('api', 'backend');
    big.budget = { maxSteps: 80, maxTokens: 400_000, maxMinutes: 30 };
    expect(taskBudget(big).maxTokens).toBe(400_000);
  });
});

describe('factory prices', () => {
  it('prices a model as its own provider and model (no upstream mapping)', async () => {
    const providers = await import('@chat/providers');
    const spy = vi
      .spyOn(providers, 'estimateCostUsd')
      .mockImplementation((p, m) => (p === 'openai' && m === 'gpt-6.1-sol' ? 0.02 : undefined));
    const { factoryPrice } = await import('./budget');
    expect(factoryPrice('openai', 'gpt-6.1-sol', 1000, 1000)).toBe(0.02);
    expect(factoryPrice('roundtable', 'openai/gpt-6.1-sol', 1000, 1000)).toBeUndefined();
    spy.mockRestore();
  });
});
