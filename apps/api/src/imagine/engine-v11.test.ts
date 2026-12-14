import { describe, expect, it } from 'vitest';
import type { Message } from '@chat/sdk';
import {
  ImagineEngine,
  type EngineDeps,
  type EngineInput,
  type ImagineState,
  type Role,
} from './engine';
import { filesDigest, makeCheck, type ImagineCheck } from './checks';
import type { ProjectFile } from './workspace';

const PAGE = (body = '<h1>Hola</h1>') =>
  `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>${body}</body></html>`;
const PASS = JSON.stringify({
  claims: [{ id: 'ok', title: 'Hace lo pedido', passed: true, detail: '' }],
});
const PLAN = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    title: 'App',
    slug: 'app',
    kind: null,
    summary: 'Voy.',
    steps: ['Uno', 'Dos'],
    ...extra,
  });
const FILE = (content = PAGE(), path = 'index.html') =>
  `<file path="${path}">\n${content}\n</file>`;

function harness(
  script: Partial<Record<Role, string[]>>,
  opts: {
    input?: Partial<EngineInput>;
    deps?: Partial<EngineDeps>;
    onCall?: (role: Role) => void;
  } = {}
) {
  const queue: Partial<Record<Role, string[]>> = {
    plan: [PLAN()],
    design: [JSON.stringify({ line: 'Paleta', brief: 'Sobria' })],
    build: [FILE()],
    review: [PASS],
    publish: [JSON.stringify({ summary: 'Lista.' })],
    ...structuredClone(script),
  };
  const calls: Array<{ role: Role; messages: Message[] }> = [];
  const events: Array<Record<string, unknown>> = [];
  const versions: Array<{ files: ProjectFile[]; digest: string }> = [];
  let clock = 10_000;
  const engine = new ImagineEngine(
    { projectId: 'p1', request: 'Hazme algo', files: [], ...opts.input },
    {
      locale: 'es',
      signal: new AbortController().signal,
      now: () => clock,
      probeWaitMs: 0,
      emit: (e) => events.push(e),
      saveVersion: async (files, _change, digest) => {
        versions.push({ files, digest });
        return versions.length;
      },
      call: async (role, messages, _signal, hooks) => {
        calls.push({ role, messages });
        clock += 1_000;
        opts.onCall?.(role);
        const next = queue[role]?.shift();
        if (next === undefined) throw new Error(`no answer for ${role}`);
        if (next.startsWith('__SLOW__')) {
          // A slow model call (real time, so timers set meanwhile can fire).
          await new Promise((r) => setTimeout(r, 40));
          return { content: next.slice('__SLOW__'.length), provider: 'p', model: `m-${role}` };
        }
        if (next === '__RETRY__') {
          // A provider asked to wait 30 s before retrying: not working time.
          const waiting = hooks.wait(1);
          clock += 30_000;
          await waiting;
          return { content: queue[role]!.shift()!, provider: 'p', model: 'm' };
        }
        return {
          content: next,
          provider: 'p',
          model: `m-${role}`,
          inputTokens: 10,
          outputTokens: 2,
        };
      },
      ...opts.deps,
    }
  );
  return { engine, calls, events, versions, advance: (ms: number) => (clock += ms) };
}

const roles = (calls: Array<{ role: Role }>) => calls.map((c) => c.role);

describe('stall and empty-output guard', () => {
  it('two passes in a row that change nothing stop the run with a plain message', async () => {
    const same = FILE(PAGE('<h1>Hola</h1>'));
    const failing = JSON.stringify({
      claims: [{ id: 'x', title: 'Falta el botón', passed: false, detail: 'Agrega un botón' }],
    });
    const h = harness({ build: [same, same, same], review: [failing, failing, failing] });
    const r = await h.engine.run();
    expect(roles(h.calls)).toEqual([
      'plan',
      'design',
      'build',
      'review',
      'build',
      'review',
      'build',
    ]);
    expect(r.state).toMatchObject({ phase: 'stopped', halt: 'stalled', notWorkingStreak: 1 });
    expect(r.state.error).toMatch(/Dos pasadas seguidas sin cambios/);
    // An unchanged pass saves no new version.
    expect(h.versions).toHaveLength(1);
    expect(h.events.at(-1)).toMatchObject({ type: 'imagine.stopped', halt: 'stalled' });
  });

  it('the not-working streak grows with each halted run and is passed to the builder on a retry', async () => {
    const h = harness({}, { input: { notWorkingStreak: 2, retry: true } });
    await h.engine.run();
    const builder = h.calls.find((c) => c.role === 'build')!;
    expect(builder.messages[1]!.content).toContain(
      'The last 2 attempt(s) at this request did not work'
    );
    // A new request (not a retry) carries no such line.
    const fresh = harness({}, { input: { notWorkingStreak: 0 } });
    await fresh.engine.run();
    expect(fresh.calls.find((c) => c.role === 'build')!.messages[1]!.content).not.toContain(
      'did not work'
    );
  });
});

describe('kept check', () => {
  it('the same files as a version whose checks were all good reuse them and skip Revisa', async () => {
    const files = [{ path: 'index.html', content: PAGE() }];
    const good: ImagineCheck[] = [
      makeCheck('static', [{ id: 'a', title: 'A', passed: true, detail: '' }]),
    ];
    let asked = '';
    const h = harness(
      {},
      {
        deps: {
          keptChecks: async (digest) => {
            asked = digest;
            return { version: 3, checks: good };
          },
        },
      }
    );
    const r = await h.engine.run();
    expect(asked).toBe(filesDigest(files));
    expect(roles(h.calls)).toEqual(['plan', 'design', 'build', 'publish']);
    expect(r.state.good).toBe(true);
    expect(r.state.checks[0]!.note).toBe('Reutilizado de la versión 3 (mismos archivos)');
    expect(h.events.find((e) => e.type === 'imagine.review')).toMatchObject({
      kept: 3,
      good: true,
    });
    expect(r.state.team.find((s) => s.role === 'review')!.line).toBe(
      'Sin cambios desde v3: reutiliza su revisión'
    );
  });

  it('checks that were not all good are never reused', async () => {
    const bad = [makeCheck('static', [{ id: 'a', title: 'A', passed: false, detail: '' }])];
    const h = harness({}, { deps: { keptChecks: async () => ({ version: 2, checks: bad }) } });
    await h.engine.run();
    expect(roles(h.calls)).toContain('review');
  });
});

describe('runtime reports and the self-test', () => {
  it('waits for the probe and the self-test of an interactive kind; steps become claims', async () => {
    const ref: { engine?: ImagineEngine } = {};
    const form = PAGE(
      '<form><label for="n">Nombre</label><input id="n"></form><script>addEventListener("submit", (e) => e.preventDefault())</script><script type="module" src="selftest.js"></script>'
    );
    const h = harness(
      {
        plan: [PLAN({ kind: 'form' })],
        build: [`${FILE(form)}\n${FILE("if (location.hash === '#selftest') {}", 'selftest.js')}`],
      },
      {
        deps: { probeWaitMs: 1_000 },
        onCall: (role) => {
          if (role !== 'review') return;
          expect(ref.engine!.state.awaiting).toEqual({ version: 1, selftest: true });
          // Reports for another version are refused.
          expect(
            ref.engine!.report(9, 'probe', {
              type: 'r8e-probe',
              errors: [],
              failed: [],
              overflow: false,
              width: 390,
              unnamed: [],
            })
          ).toBe(false);
          expect(
            ref.engine!.report(1, 'probe', {
              type: 'r8e-probe',
              errors: [],
              failed: [],
              overflow: false,
              width: 390,
              unnamed: [],
            })
          ).toBe(true);
          expect(
            ref.engine!.report(1, 'selftest', {
              type: 'r8e-selftest',
              steps: [
                { name: 'Completar el formulario', passed: true, detail: '' },
                { name: 'Enviar y ver la confirmación', passed: true, detail: '' },
              ],
            })
          ).toBe(true);
        },
      }
    );
    ref.engine = h.engine;
    const r = await h.engine.run();
    expect(r.state.kind).toBe('form');
    expect(r.state.checks.map((c) => c.id)).toEqual([
      'static',
      'tokens',
      'runtime',
      'selftest',
      'review',
    ]);
    expect(r.state.good).toBe(true);
    expect(r.state.unverified).toEqual([]);
    expect(r.state.awaiting).toBeNull();
    // The builder was told to write the self-test with the kind's steps.
    expect(h.calls.find((c) => c.role === 'build')!.messages[0]!.content).toContain(
      'SELF-TEST (required)'
    );
    // Nothing assumed, nothing unverified: the close adds nothing.
    expect(r.summary).toBe('Lista.');
  });

  it('missing reports are unknowns, never a pass, and the close says so', async () => {
    const h = harness({});
    const r = await h.engine.run();
    const runtime = r.state.checks.find((c) => c.id === 'runtime')!;
    expect(runtime.unknowns).toEqual(['No se pudo observar en ejecución']);
    expect(r.state.good).toBe(false);
    expect(r.state.phase).toBe('done');
    expect(r.summary).toBe('Lista. No se pudo observar en ejecución.');
    expect(
      h.engine.report(1, 'probe', {
        type: 'r8e-probe',
        errors: [],
        failed: [],
        overflow: false,
        width: 1,
        unnamed: [],
      })
    ).toBe(false);
  });
});

describe('reports that arrive while Revisa is still reading', () => {
  it('count even when they come after the wait window would have closed', async () => {
    const ref: { engine?: ImagineEngine } = {};
    const form = PAGE(
      '<form><label for="n">Nombre</label><input id="n"></form><script>addEventListener("submit", (e) => e.preventDefault())</script><script type="module" src="selftest.js"></script>'
    );
    const h = harness(
      {
        plan: [PLAN({ kind: 'form' })],
        build: [`${FILE(form)}\n${FILE("if (location.hash === '#selftest') {}", 'selftest.js')}`],
        review: [`__SLOW__${PASS}`],
      },
      {
        deps: { probeWaitMs: 5, selftestWaitMs: 5 },
        onCall: (role) => {
          if (role !== 'review') return;
          // Both reports land 20 ms into a 40 ms Revisa call: past the old
          // 5 ms window that started with the call.
          setTimeout(() => {
            ref.engine!.report(1, 'probe', {
              type: 'r8e-probe',
              errors: [],
              failed: [],
              overflow: false,
              width: 390,
              unnamed: [],
            });
            ref.engine!.report(1, 'selftest', {
              type: 'r8e-selftest',
              steps: [{ name: 'Enviar', passed: true, detail: '' }],
            });
          }, 20);
        },
      }
    );
    ref.engine = h.engine;
    const r = await h.engine.run();
    expect(r.state.unverified).toEqual([]);
    expect(r.state.good).toBe(true);
    expect(r.state.team.find((s) => s.role === 'publish')!.line).toBe(
      'Listo para publicar en app.r8e.org'
    );
  });
});

describe('assumptions ledger and honest close', () => {
  it('never closes as a plain «Listo» with failing claims: the seat and the close name them', async () => {
    const failing = JSON.stringify({
      claims: [
        { id: 'x', title: 'Tiene campos numéricos', passed: false, detail: 'No hay inputs' },
      ],
    });
    const h = harness({
      build: [FILE(), FILE(PAGE('<h1>Hola 2</h1>')), FILE(PAGE('<h1>Hola 3</h1>'))],
      review: [failing, failing, failing],
    });
    const r = await h.engine.run();
    expect(r.state.phase).toBe('done');
    expect(r.state.good).toBe(false);
    expect(r.state.team.find((s) => s.role === 'publish')!.line).toBe(
      'Listo con 1 pendiente · se puede publicar en app.r8e.org'
    );
    expect(r.summary).toBe(
      'Lista. Queda 1 cosa por corregir: «Tiene campos numéricos». No se pudo observar en ejecución.'
    );
  });

  it('records what each role assumed; Publica’s close counts them; open steps become «detenido» on a stop', async () => {
    const h = harness({
      plan: [PLAN({ assumptions: [{ text: 'Moneda: USD', severity: 'high' }, 'Horario 9 a 18'] })],
      build: [
        `${FILE()}\n<assumptions>[{"text":"Datos de ejemplo","severity":"low"}]</assumptions>`,
      ],
    });
    const r = await h.engine.run();
    expect(r.state.assumptions).toEqual([
      { role: 'plan', text: 'Moneda: USD', severity: 'high' },
      { role: 'plan', text: 'Horario 9 a 18', severity: 'low' },
      { role: 'build', text: 'Datos de ejemplo', severity: 'low' },
    ]);
    expect(r.summary).toContain('Supuse 3 cosas sin preguntarte (están en el Plan).');
    // Publica is told not to repeat it.
    expect(h.calls.find((c) => c.role === 'publish')!.messages[0]!.content).toContain(
      'Do NOT mention assumptions'
    );
  });
});

describe('«Decídelo tú»', () => {
  it('the asking role decides, says so with imagine.decided, and later roles keep the choice', async () => {
    const h = harness(
      {
        plan: [
          PLAN({
            decided: {
              question: '¿Cómo se llama?',
              choice: 'Peluquería Lola',
              why: 'Es el nombre del pedido',
              options: ['Estudio Lola'],
            },
          }),
        ],
      },
      { input: { decideForMe: true } }
    );
    const r = await h.engine.run();
    expect(h.events.some((e) => e.type === 'imagine.ask')).toBe(false);
    expect(h.events.find((e) => e.type === 'imagine.decided')).toMatchObject({
      role: 'plan',
      question: '¿Cómo se llama?',
      choice: 'Peluquería Lola',
      options: ['Peluquería Lola', 'Estudio Lola'],
    });
    expect(r.state.decisions).toHaveLength(1);
    expect(h.calls[0]!.messages[0]!.content).toContain('NEVER ask');
    expect(h.calls.find((c) => c.role === 'build')!.messages[1]!.content).toContain(
      '¿Cómo se llama? → Peluquería Lola'
    );
  });

  it('a question that slips through in decide mode never pauses: the first option is taken and said', async () => {
    const h = harness(
      {
        plan: [PLAN({ question: { text: '¿Idioma?', options: ['Español', 'Inglés'] } }), PLAN()],
      },
      { input: { decideForMe: true } }
    );
    const r = await h.engine.run();
    expect(r.state.answers).toEqual([]);
    expect(r.state.decisions[0]).toMatchObject({ question: '¿Idioma?', choice: 'Español' });
    expect(r.state.phase).toBe('done');
  });
});

describe('per-role activity and working time', () => {
  it('a running seat carries `since` (working time) and calls are tagged by role', async () => {
    const h = harness({});
    const r = await h.engine.run();
    const running = h.events.find(
      (e) => e.type === 'imagine.member' && e.role === 'build' && e.status === 'run'
    )!;
    expect(typeof running.since).toBe('number');
    expect((running.state as ImagineState).team.find((s) => s.role === 'build')!.since).toBe(
      running.since
    );
    // Finished seats drop it.
    expect(r.state.team.every((s) => s.since === undefined)).toBe(true);
    expect(r.usages.map((u) => u.role)).toEqual(['plan', 'design', 'build', 'review', 'publish']);
  });

  it('waiting before a retry is not working time', async () => {
    const h = harness({ design: ['__RETRY__', JSON.stringify({ line: 'Paleta', brief: 'x' })] });
    const r = await h.engine.run();
    // 5 calls of 1 s; the 30 s the provider asked to wait are excluded.
    expect(r.state.durationMs).toBe(5_000);
  });
});
