import { describe, expect, it } from 'vitest';
import type { Message } from '@chat/sdk';
import { ImagineEngine, questionFrom, type ImagineState, type Role } from './engine';

const PLAN = {
  title: 'Turnos',
  slug: 'turnos',
  kind: null,
  summary: 'Voy con un equipo.',
  steps: ['Calendario', 'Reserva'],
};
const PAGE =
  '<html lang="es"><meta name="viewport" content="width=device-width, initial-scale=1"><h1>Turnos</h1></html>';
const QUESTION = {
  text: '¿Cómo se llama la peluquería?',
  options: ['Peluquería Lola', 'Estudio Lola'],
  multi: false,
};

function harness(
  opts: { plan?: Array<Record<string, unknown>>; answerWaitMs?: number; build?: string[] } = {}
) {
  const calls: Array<{ role: Role; messages: Message[] }> = [];
  const events: Array<Record<string, unknown>> = [];
  const ctrl = new AbortController();
  let clock = 1_000;
  const script: Record<Role, string[]> = {
    plan: (opts.plan ?? [{ ...PLAN, question: QUESTION }, PLAN]).map((p) => JSON.stringify(p)),
    design: [JSON.stringify({ line: 'Paleta', brief: 'Sobria' })],
    build: opts.build ?? [
      `<file path="index.html">\n${PAGE}\n</file>\n<change>Creó la página</change>`,
    ],
    review: [
      JSON.stringify({ claims: [{ id: 'ok', title: 'Hace lo pedido', passed: true, detail: '' }] }),
    ],
    publish: [JSON.stringify({ summary: 'Lista.' })],
  };
  const engine = new ImagineEngine(
    { projectId: 'p1', request: 'Hazme una página de turnos', files: [] },
    {
      locale: 'es',
      signal: ctrl.signal,
      now: () => clock,
      answerWaitMs: opts.answerWaitMs ?? 60_000,
      probeWaitMs: 0,
      emit: (e) => events.push(e),
      saveVersion: async () => 1,
      call: async (role, messages) => {
        calls.push({ role, messages });
        clock += 1_000; // each model call takes 1 s of working time
        const next = script[role].shift();
        if (next === undefined) throw new Error(`no answer for ${role}`);
        return { content: next, provider: 'anthropic', model: 'm' };
      },
    }
  );
  /** Resolves once the run is waiting on its question. */
  const asked = () =>
    new Promise<void>((resolve) => {
      const tick = () => (engine.asking ? resolve() : setTimeout(tick, 1));
      tick();
    });
  return {
    engine,
    calls,
    events,
    ctrl,
    asked,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('Imagine asks only what changes the result', () => {
  it('pauses on Planifica’s question, resumes with the answer in the same run, re-plans with it', async () => {
    const h = harness();
    const running = h.engine.run();
    await h.asked();
    const ask = h.events.find((e) => e.type === 'imagine.ask')!;
    expect(ask).toMatchObject({ role: 'plan', question: QUESTION.text, options: QUESTION.options });
    const waiting = ask.state as ImagineState;
    expect(waiting.question).toMatchObject({ role: 'plan', text: QUESTION.text, multi: false });
    expect(waiting.team[0]!.line).toBe('Te hace una pregunta');
    // The user takes 10 minutes to answer: no cloud time counts meanwhile.
    h.advance(10 * 60_000);
    expect(h.engine.answer('Peluquería Lola')).toBe(true);
    const result = await running;
    expect(result.state.phase).toBe('done');
    expect(result.state.question).toBeNull();
    expect(result.state.answers).toEqual([
      { role: 'plan', question: QUESTION.text, answer: 'Peluquería Lola' },
    ]);
    // Planifica runs again with the answer and is told not to ask again.
    const plans = h.calls.filter((c) => c.role === 'plan');
    expect(plans).toHaveLength(2);
    expect(plans[1]!.messages[1]!.content).toContain('→ Peluquería Lola');
    expect(plans[1]!.messages[0]!.content).toContain('Do NOT ask');
    // Every later role knows the answer too.
    expect(h.calls.find((c) => c.role === 'build')!.messages[1]!.content).toContain(
      'Peluquería Lola'
    );
    // 6 model calls of 1 s: the 10 min waiting are not working time.
    expect(result.state.durationMs).toBe(6_000);
    expect(
      h.events.some((e) => e.type === 'imagine.answer' && e.answer === 'Peluquería Lola')
    ).toBe(true);
    // The opening prose comes from the plan made WITH the answer, once.
    expect(h.events.filter((e) => e.type === 'imagine.prose')).toHaveLength(1);
  });

  it('no question when the plan needs none (defaults, as before)', async () => {
    const h = harness({ plan: [PLAN] });
    const result = await h.engine.run();
    expect(h.events.some((e) => e.type === 'imagine.ask')).toBe(false);
    expect(result.state.answers).toEqual([]);
    expect(h.calls.filter((c) => c.role === 'plan')).toHaveLength(1);
  });

  it('no answer in time: the team goes on with sensible defaults and says so', async () => {
    const h = harness({ answerWaitMs: 5 });
    const result = await h.engine.run();
    expect(result.state.phase).toBe('done');
    expect(result.state.answers[0]).toMatchObject({ defaulted: true, role: 'plan' });
    const replan = h.calls.filter((c) => c.role === 'plan')[1]!;
    expect(replan.messages[1]!.content).toContain('no answer: choose the most sensible option');
    expect(h.events.find((e) => e.type === 'imagine.answer')).toMatchObject({
      answer: null,
      defaulted: true,
    });
  });

  it('«Detener» while it waits stops the run (never a failure)', async () => {
    const h = harness();
    const running = h.engine.run();
    await h.asked();
    h.ctrl.abort();
    const result = await running;
    expect(result.state.phase).toBe('stopped');
    expect(result.state.question).toBeNull();
    expect(result.state.error).toBeUndefined();
    expect(h.calls.filter((c) => c.role === 'design')).toHaveLength(0);
  });

  it('Construye may ask too; the run never asks more than twice', async () => {
    const q = JSON.stringify({ text: '¿En qué idioma?', options: ['Español', 'Inglés'] });
    const h = harness({
      plan: [
        { ...PLAN, question: QUESTION },
        { ...PLAN, question: QUESTION },
      ],
      build: [`<question>${q}</question>`, `<file path="index.html">\n${PAGE}\n</file>`],
    });
    const running = h.engine.run();
    await h.asked();
    h.engine.answer('Peluquería Lola');
    // The re-plan's own question is not asked (Planifica already asked);
    // Construye raises the run's second and last question.
    await new Promise((r) => setTimeout(r, 5));
    await h.asked();
    expect(h.engine.state.question).toMatchObject({ role: 'build', text: '¿En qué idioma?' });
    h.engine.answer('Español');
    const result = await running;
    expect(result.state.answers.map((a) => a.role)).toEqual(['plan', 'build']);
    expect(result.state.phase).toBe('done');
  });

  it('answer() without a pending question, or empty, is refused', () => {
    const h = harness();
    expect(h.engine.answer('hola')).toBe(false);
    expect(h.engine.asking).toBe(false);
  });

  it('reads a question safely from a role’s JSON', () => {
    expect(
      questionFrom({ question: { text: ' ¿Idioma? ', options: ['es', 'es', 'en', ''] } })
    ).toEqual({ text: '¿Idioma?', options: ['es', 'en'], multi: false });
    expect(questionFrom({ question: { text: 'x', options: ['a', 'b'], multi: true } })!.multi).toBe(
      true
    );
    expect(questionFrom({ question: { text: '' } })).toBeNull();
    expect(questionFrom({ question: 'texto' })).toBeNull();
    expect(questionFrom(null)).toBeNull();
  });
});
