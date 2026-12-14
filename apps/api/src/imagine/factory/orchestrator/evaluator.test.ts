import { describe, expect, it, vi } from 'vitest';
import { SCREENSHOT_RUBRIC, evaluateTask, judgeMessages, type Judge } from './evaluator';
import { Budget, budgetMessage } from './budget';
import { extractJson } from './calls';
import { ok, passJudge, task } from './__fixtures__/fakes';

const signal = new AbortController().signal;
const V = { provider: 'openai', modelId: 'gpt' };
const deps = (judge: Judge | null = passJudge) => ({
  judge,
  verifierFor: async () => V,
  now: () => 5,
  signal,
});

describe('evaluator', () => {
  it('passes only when every criterion has ok evidence of its kind', async () => {
    const t = task('api', 'backend', [], ['command', 'http', 'file']);
    const res = ok(t);
    expect((await evaluateTask(t, res, deps())).ok).toBe(true);

    const missing = { ...res, evidence: res.evidence.slice(0, 2) };
    const e1 = await evaluateTask(t, missing, deps());
    expect(e1.ok).toBe(false);
    expect(e1.failing[0]).toMatchObject({ criterionId: 'api-c3', detail: 'Sin evidencia.' });

    const wrongKind = {
      ...res,
      evidence: res.evidence.map((e) =>
        e.criterionId === 'api-c2' ? { ...e, kind: 'file' as const } : e
      ),
    };
    expect((await evaluateTask(t, wrongKind, deps())).failing[0]!.detail).toMatch(/otro tipo/);

    const notOk = { ...res, evidence: res.evidence.map((e) => ({ ...e, ok: false })) };
    expect((await evaluateTask(t, notOk, deps())).failing).toHaveLength(3);
  });

  it('never trusts the runner on review criteria: the verifier decides', async () => {
    const t = task('rev', 'reviewer', ['api'], ['review']);
    const reject: Judge = async (req, model) => ({
      verdicts: req.criteria.map((c) => ({
        criterionId: c.id,
        ok: false,
        detail: 'falta validar entradas',
      })),
      usage: { ...model, inputTokens: 1, outputTokens: 1 },
    });
    const e = await evaluateTask(t, ok(t), deps(reject));
    expect(e.ok).toBe(false);
    expect(e.failing[0]!.detail).toBe('falta validar entradas');
    expect(e.verifiers.review).toEqual(V);
  });

  it('the verifier gets the contract and evidence, never the summary', async () => {
    const t = task('rev', 'reviewer', ['api'], ['review']);
    const judge = vi.fn(passJudge);
    const res = { ...ok(t), summary: 'CONVERSACION-SECRETA del constructor' };
    await evaluateTask(t, res, deps(judge));
    const req = judge.mock.calls[0]![0];
    const text = judgeMessages(req)
      .map((m) => m.content)
      .join('\n');
    expect(text).not.toContain('CONVERSACION-SECRETA');
    expect(text).toContain(t.acceptance[0]!.text);
  });

  it('screenshots need a capture and are judged with the rubric', async () => {
    const t = task('web', 'frontend', [], ['screenshot']);
    const noShot = { ...ok(t), evidence: [] };
    const e = await evaluateTask(t, noShot, deps());
    expect(e.failing[0]!.detail).toBe('Sin captura que revisar.');

    const judge = vi.fn(passJudge);
    const loadImage = vi.fn(async () => ({ mimeType: 'image/png', base64: 'AAAA' }));
    const e2 = await evaluateTask(t, ok(t), { ...deps(judge), loadImage });
    expect(e2.ok).toBe(true);
    const req = judge.mock.calls[0]![0];
    expect(req.images).toHaveLength(1);
    const msgs = judgeMessages(req);
    for (const r of SCREENSHOT_RUBRIC) expect(msgs[0]!.content).toContain(r);
    expect(msgs[1]!.attachments?.[0]).toMatchObject({ type: 'image', base64: 'AAAA' });
  });

  it('the last correction round fails only blockers; pixel estimates are notes', async () => {
    const t = task('web', 'frontend', [], ['screenshot']);
    const judge = vi.fn(passJudge);
    const loadImage = vi.fn(async () => ({ mimeType: 'image/png', base64: 'AAAA' }));
    await evaluateTask(t, ok(t), { ...deps(judge), loadImage });
    await evaluateTask(t, ok(t), { ...deps(judge), loadImage, finalRound: true });
    const first = judgeMessages(judge.mock.calls[0]![0])[0]!.content as string;
    const last = judgeMessages(judge.mock.calls[1]![0])[0]!.content as string;
    expect(first).toMatch(/ESTIMATE from pixels/);
    expect(first).not.toMatch(/LAST correction round/);
    expect(last).toMatch(/LAST correction round/);
  });

  it('without an independent verifier, judged criteria fail', async () => {
    const t = task('rev', 'reviewer', ['api'], ['review']);
    const e = await evaluateTask(t, ok(t), { ...deps(), verifierFor: async () => null });
    expect(e.failing[0]!.detail).toMatch(/verificador independiente/);
  });

  it('a verifier error fails the criteria instead of passing them', async () => {
    const t = task('rev', 'reviewer', ['api'], ['review']);
    const boom: Judge = async () => {
      throw new Error('503');
    };
    const e = await evaluateTask(t, ok(t), deps(boom));
    expect(e.ok).toBe(false);
    expect(e.failing[0]!.detail).toMatch(/no respondió: 503/);
  });
});

describe('budget', () => {
  it('stops at the first limit reached and says so', () => {
    let now = 0;
    const b = new Budget(
      { maxTokens: 1_000, maxCostUsd: 1, maxMinutes: 1, maxIterations: 3 },
      {},
      { now: () => now, price: (_p, m) => (m === 'free' ? undefined : 0.6) }
    );
    b.startClock();
    b.charge({ provider: 'x', modelId: 'y' }, { inputTokens: 100, outputTokens: 100 });
    expect(b.exhausted()).toBeNull();
    b.charge({ provider: 'x', modelId: 'y' }, { inputTokens: 1, outputTokens: 1 });
    expect(b.exhausted()).toBe('cost');
    b.setLimits({ maxCostUsd: null });
    expect(b.exhausted()).toBeNull();
    b.charge({ provider: 'x', modelId: 'free' }, { inputTokens: 900, outputTokens: 0 });
    expect(b.snapshot().usage.unpricedCalls).toBe(1);
    expect(b.exhausted()).toBe('tokens');
    b.setLimits({ maxTokens: 1e9 });
    now = 61_000;
    expect(b.exhausted()).toBe('time');
    b.stopClock();
    now = 999_000;
    expect(b.snapshot().usage.elapsedMs).toBe(61_000);
    expect(budgetMessage('time')).toMatch(/^Presupuesto agotado: /);
  });
});

describe('structured fallback', () => {
  it('extracts JSON from fenced or bare text', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Aquí va: {"b":[2]} listo')).toEqual({ b: [2] });
    expect(extractJson('nada')).toBeNull();
  });
});
