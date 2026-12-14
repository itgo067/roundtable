import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@chat/sdk';
import { ImagineEngine, type ImagineState, type Role } from './engine';
import type { ProjectFile } from './workspace';

const INDEX =
  '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="styles.css"></head><body><h1>Turnos</h1><script type="module" src="app.js"></script></body></html>';
const PASS = JSON.stringify({
  claims: [{ id: 'does-what-asked', title: 'Hace lo pedido', passed: true, detail: '' }],
});
const FAIL = (...details: string[]) =>
  JSON.stringify({
    claims: details.map((detail, i) => ({
      id: `c${i}`,
      title: 'Hace lo pedido',
      passed: false,
      detail,
    })),
  });

function answers(over: Partial<Record<Role, string[]>> = {}) {
  const base: Record<Role, string[]> = {
    plan: [
      JSON.stringify({
        title: 'Turnos Lola',
        slug: 'turnos-lola',
        kind: null,
        summary: 'Voy con un equipo: una página de reservas.',
        steps: ['Calendario', 'Formulario', 'Confirmación'],
      }),
    ],
    design: [JSON.stringify({ line: 'Paleta, tipografía y 3 pantallas', brief: 'Tinta y papel.' })],
    build: [
      `<file path="index.html">\n${INDEX}\n</file>\n<file path="styles.css">\nbody{margin:0}\n</file>\n<file path="app.js">\nconsole.log(1)\n</file>\n<change>Creó el calendario</change>\n<done>1,2</done>`,
    ],
    review: [PASS],
    publish: [
      JSON.stringify({
        summary: 'Lista: tu página de reservas. Para publicarla necesito tu permiso.',
      }),
    ],
  };
  return { ...base, ...over };
}

function harness(
  script = answers(),
  opts: { files?: ProjectFile[]; abortAt?: Role; publishing?: boolean } = {}
) {
  const calls: Array<{ role: Role; messages: Message[] }> = [];
  const events: Array<Record<string, unknown>> = [];
  const versions: ProjectFile[][] = [];
  const ctrl = new AbortController();
  const queue: Partial<Record<Role, string[]>> = structuredClone(script);
  let t = 1_000;
  let engineRef: ImagineEngine | null = null;
  const engine = new ImagineEngine(
    { projectId: 'p1', request: 'Hazme una página para reservar turnos', files: opts.files ?? [] },
    {
      locale: 'es',
      signal: ctrl.signal,
      now: () => (t += 500),
      probeWaitMs: 0,
      emit: (e) => events.push(e),
      addressOf: (slug) => `${slug}.r8e.org`,
      ...(opts.publishing === undefined ? {} : { publishing: opts.publishing }),
      saveVersion: async (files) => {
        versions.push(files);
        return versions.length;
      },
      call: async (role, messages) => {
        calls.push({ role, messages });
        if (opts.abortAt === role) {
          ctrl.abort();
          throw new DOMException('aborted', 'AbortError');
        }
        if (role === 'design') engineRef?.queue('Que sea en azul');
        const next = queue[role]?.shift();
        if (next === undefined) throw new Error(`upstream 500 for ${role}`);
        return {
          content: next,
          provider: 'anthropic',
          model: `m-${role}`,
          inputTokens: 10,
          outputTokens: 5,
        };
      },
    }
  );
  engineRef = engine;
  return { engine, calls, events, versions };
}

describe('Imagine engine', () => {
  it('with publishing off it ends ready to save, without asking to publish', async () => {
    const { engine, calls } = harness(answers(), { publishing: false });
    const result = await engine.run();
    expect(result.state.phase).toBe('done');
    expect(result.state.publish).toBeNull();
    expect(result.state.team.find((x) => x.role === 'publish')!.line).toBe(
      'Lista con 1 cosa sin verificar · guárdala en tu directorio o expórtala'
    );
    const publica = calls.find((c) => c.role === 'publish')!;
    expect(JSON.stringify(publica.messages)).toContain('never offer or mention publishing');
  });

  it('runs the five roles in order, builds a version and ends asking to publish', async () => {
    const { engine, calls, events, versions } = harness();
    const result = await engine.run();
    expect(calls.map((c) => c.role)).toEqual(['plan', 'design', 'build', 'review', 'publish']);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.map((f) => f.path)).toEqual(['index.html', 'styles.css', 'app.js']);
    const s = result.state;
    expect(s.phase).toBe('done');
    expect(s.title).toBe('Turnos Lola');
    expect(s.slug).toBe('turnos-lola');
    expect(s.version).toBe(1);
    expect(s.team.every((seat) => seat.status === 'done')).toBe(true);
    expect(s.team.find((x) => x.role === 'plan')!.line).toBe('Plan de 3 pasos');
    expect(s.team.find((x) => x.role === 'design')!.line).toBe('Paleta, tipografía y 3 pantallas');
    // No preview reported in this harness: never a plain «Listo».
    expect(s.team.find((x) => x.role === 'publish')!.line).toBe(
      'Listo con 1 cosa sin verificar · se puede publicar en turnos-lola.r8e.org'
    );
    expect(s.plan.every((p) => p.status === 'done')).toBe(true);
    expect(s.publish).toEqual({ status: 'pending', version: 1 });
    expect(s.change).toMatchObject({ role: 'build', text: 'Creó el calendario' });
    expect(result.summary).toMatch(/necesito tu permiso/);
    expect(result.usages).toHaveLength(5);
    // The seat keeps the model that sat in it (shown by name, never raw).
    expect(s.team.find((x) => x.role === 'build')!.model).toEqual({
      provider: 'anthropic',
      modelId: 'm-build',
    });

    const types = events.map((e) => e.type);
    expect(types[0]).toBe('imagine.member');
    expect(types).toContain('imagine.plan');
    expect(types).toContain('imagine.files');
    expect(types).toContain('imagine.preview');
    expect(types).toContain('imagine.review');
    expect(types[types.length - 1]).toBe('imagine.done');
    // The opening prose comes from Planifica.
    expect(events.find((e) => e.type === 'imagine.prose')!.content).toMatch(/Voy con un equipo/);
    // Every event carries the whole snapshot (re-attach draws the same).
    const preview = events.find((e) => e.type === 'imagine.preview')!;
    expect((preview.state as ImagineState).version).toBe(1);
    expect(preview.version).toBe(1);
    const files = events.find((e) => e.type === 'imagine.files')!;
    expect(files.change).toBe('Creó el calendario');
    // Exactly one seat runs at a time.
    for (const e of events.filter((x) => x.state)) {
      const running = (e.state as ImagineState).team.filter((x) => x.status === 'run');
      expect(running.length).toBeLessThanOrEqual(1);
    }
  });

  it('a follow-up written while it works is taken by the next step and reaches the builder', async () => {
    const { engine, calls, events } = harness();
    const result = await engine.run();
    expect(result.state.followUps).toEqual([
      expect.objectContaining({ text: 'Que sea en azul', takenBy: 'build' }),
    ]);
    const builder = calls.find((c) => c.role === 'build')!;
    expect(builder.messages[1]!.content).toContain('Que sea en azul');
    expect(events.some((e) => e.type === 'imagine.followup' && e.takenBy === 'build')).toBe(true);
  });

  it('Revisa sends changes back to Construye (a new version each pass), at most twice', async () => {
    const fix = (n: number) =>
      `<file path="app.js">\nconsole.log(${n})\n</file>\n<change>Cambió el calendario</change>`;
    const script = answers({
      build: [answers().build[0]!, fix(2), fix(3)],
      review: [
        FAIL('El botón no reserva', 'Falta foco visible'),
        FAIL('Sigue sin reservar'),
        FAIL('Aún falla'),
      ],
    });
    const { engine, calls, versions, events } = harness(script);
    const result = await engine.run();
    expect(calls.map((c) => c.role)).toEqual([
      'plan',
      'design',
      'build',
      'review',
      'build',
      'review',
      'build',
      'review',
      'publish',
    ]);
    expect(versions).toHaveLength(3);
    expect(result.state.version).toBe(3);
    expect(result.state.reviewRounds).toBe(2);
    expect(result.state.change?.text).toBe('Cambió el calendario');
    // The builder sees the findings it must fix.
    expect(calls[4]!.messages[1]!.content).toContain('El botón no reserva');
    const reviews = events.filter((e) => e.type === 'imagine.review');
    expect(reviews.map((r) => r.returned)).toEqual([true, true, false]);
    expect(result.state.phase).toBe('done');
  });

  it('Ronda 0: a must-hold defect goes back to Construye once, before Revisa, without a review round', async () => {
    const broken = `<file path="index.html">\n<html lang="es"><meta name="viewport" content="width=device-width"><script src="missing.js"></script><script src="https://evil.example/x.js"></script></html>\n</file>\n<change>Creó la página</change>`;
    const fixed = `<file path="missing.js">\n1\n</file>\n<file path="index.html">\n<html lang="es"><meta name="viewport" content="width=device-width"><script src="missing.js"></script></html>\n</file>`;
    const { engine, calls, events } = harness(answers({ build: [broken, fixed], review: [PASS] }));
    const result = await engine.run();
    expect(calls.map((c) => c.role)).toEqual([
      'plan',
      'design',
      'build',
      'build',
      'review',
      'publish',
    ]);
    const fixPass = calls.filter((c) => c.role === 'build')[1]!;
    expect(fixPass.messages[1]!.content).toContain('missing.js, que no existe');
    expect(fixPass.messages[1]!.content).toContain('evil.example');
    const round0 = events.find((e) => e.type === 'imagine.review')!;
    expect(round0).toMatchObject({ round: 0, selfRepair: true, returned: true });
    expect(result.state.selfRepaired).toBe(true);
    expect(result.state.reviewRounds).toBe(0);
    expect(result.state.phase).toBe('done');
  });

  it('a failing role marks its seat in danger; the last good version stays', async () => {
    const { engine } = harness(answers({ review: [] }));
    const result = await engine.run();
    expect(result.state.phase).toBe('failed');
    const review = result.state.team.find((x) => x.role === 'review')!;
    expect(review.status).toBe('fail');
    expect(result.state.version).toBe(1);
    // The raw upstream error is never the user's message.
    expect(result.state.error).toBe('No pudo completar su paso');
    expect(engine.cause).toBeInstanceOf(Error);
    expect(result.state.publish).toBeNull();
  });

  it('a builder pass that writes nothing stops the run with a plain message', async () => {
    const { engine, calls } = harness(answers({ build: ['no files here'] }));
    const result = await engine.run();
    expect(result.state.phase).toBe('stopped');
    expect(result.state.halt).toBe('empty');
    expect(result.state.error).toMatch(/no escribió ningún archivo/);
    expect(result.state.notWorkingStreak).toBe(1);
    expect(result.summary).toBe(result.state.error);
    expect(calls.map((c) => c.role)).toEqual(['plan', 'design', 'build']);
    // Open plan steps read «detenido».
    expect(result.state.plan.every((p) => p.status === 'stopped')).toBe(true);
  });

  it('stopping ends the run as stopped, never as a failure', async () => {
    const { engine, events } = harness(answers(), { abortAt: 'build' });
    const result = await engine.run();
    expect(result.state.phase).toBe('stopped');
    expect(result.state.error).toBeUndefined();
    expect(events[events.length - 1]!.type).toBe('imagine.stopped');
  });

  it('changing an existing project keeps its files and title', async () => {
    const files = [
      { path: 'index.html', content: INDEX },
      { path: 'styles.css', content: 'a{}' },
      { path: 'app.js', content: '1' },
    ];
    const run = harness(
      answers({ build: ['<file path="app.js">\n2\n</file>\n<change>Cambió el script</change>'] }),
      { files }
    );
    const result = await run.engine.run();
    expect(run.versions[0]!.map((f) => f.path).sort()).toEqual([
      'app.js',
      'index.html',
      'styles.css',
    ]);
    expect(run.versions[0]!.find((f) => f.path === 'app.js')!.content).toBe('2');
    expect(result.state.files).toHaveLength(3);
  });

  it('refuses follow-ups beyond the queue limit and after the run', async () => {
    const { engine } = harness();
    for (let i = 0; i < 5; i++) expect(engine.queue(`pedido ${i}`)).toBe(true);
    expect(engine.queue('uno más')).toBe(false);
    expect(engine.queue('   ')).toBe(false);
  });

  vi.restoreAllMocks();
});
