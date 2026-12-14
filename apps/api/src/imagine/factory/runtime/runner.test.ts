import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { PROJECT, context, runnerWith, task } from './__fixtures__/context';
import type { TaskContract } from '../types';
import { checkFromText, resolveChecks } from './checks';
import type { AcceptanceCheck } from './contracts';
import { loadScreenshot, screenshotLoader } from './screenshots';
import { createFakeComputer } from './__fixtures__/fake-computer';
import { checkCriterion } from './evidence';
import { createProjectOps } from './project-ops';

const usage = (input: number, output: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: output, text: output, reasoning: undefined },
});

type Step = { tool?: { name: string; input: unknown }; text?: string; tokens?: [number, number] };

/** One mocked model stream per step: a tool call, or the final text. */
function stepStream({ tool, text, tokens = [10, 5] }: Step) {
  return {
    stream: convertArrayToReadableStream([
      { type: 'stream-start' as const, warnings: [] },
      ...(text
        ? [
            { type: 'text-start' as const, id: 't' },
            { type: 'text-delta' as const, id: 't', delta: text },
            { type: 'text-end' as const, id: 't' },
          ]
        : []),
      ...(tool
        ? [
            {
              type: 'tool-call' as const,
              toolCallId: `call-${tool.name}-${Math.random().toString(36).slice(2, 8)}`,
              toolName: tool.name,
              input: JSON.stringify(tool.input),
            },
          ]
        : []),
      {
        type: 'finish' as const,
        finishReason: { unified: tool ? ('tool-calls' as const) : ('stop' as const), raw: 'x' },
        usage: usage(tokens[0], tokens[1]),
      },
    ]),
  };
}

function model(steps: Step[]) {
  return new MockLanguageModelV4({ doStream: steps.map(stepStream) });
}

/** A model that never stops calling tools. */
function endlessModel() {
  let i = 0;
  return new MockLanguageModelV4({
    doStream: async () =>
      stepStream({ tool: { name: 'fs_list', input: { path: `dir${i++}` } }, tokens: [100, 50] }),
  });
}

const HTTP_TASK = task({
  acceptance: [
    { id: 'a1', text: '`GET :3000/health` responde 200 con `ok`', evidence: 'http' },
    { id: 'a2', text: '`server.js` escucha en `process.env.PORT`', evidence: 'file' },
    { id: 'a3', text: 'Revisado por el reviewer', evidence: 'review' },
  ],
});

describe('AgentRunner', () => {
  it('writes a file, starts a server and passes http evidence it checked itself', async () => {
    const pc = createFakeComputer();
    const m = model([
      {
        tool: {
          name: 'fs_write',
          input: {
            path: 'server.js',
            content: "require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT)",
          },
        },
      },
      {
        tool: { name: 'proc_start', input: { name: 'api', command: 'node server.js', port: 3000 } },
      },
      { tool: { name: 'preview_fetch', input: { port: 3000, path: '/health' } } },
      { text: 'Listo: servidor en 3000 con /health.' },
    ]);
    const ctx = context(pc);
    const result = await runnerWith(m).run(HTTP_TASK, ctx);

    expect(result.status).toBe('done');
    expect(result.usage).toEqual({ steps: 4, inputTokens: 40, outputTokens: 20 });
    expect(pc.files.get(`${PROJECT}/server.js`)).toContain('process.env.PORT');
    // Evidence: run by the runtime (a review criterion is left to the orchestrator).
    expect(result.evidence.map((e) => [e.criterionId, e.kind, e.ok])).toEqual([
      ['a1', 'http', true],
      ['a2', 'file', true],
    ]);
    expect(result.evidence[0]!.detail).toContain('→ 200');
    // The check really hit the server, after the model was done.
    const previews = pc.calls.filter((c) => c.op === 'preview').map((c) => c.arg);
    expect(previews.at(-1)).toEqual({ port: 3000, path: '/health', method: 'GET' });
    // Checkpoint.
    expect(result.checkpoint).toBe(pc.commits[0]);
    expect(
      pc.execs.some((c) => c.includes("git commit -q -m 'factory(backend): API de salud [t1]'"))
    ).toBe(true);
    expect(result.summary).toContain('Listo: servidor en 3000');
    expect(result.summary).toContain('Criterios verificados: 2 de 2.');
    // Events.
    const types = ctx.events.map((e) => e.type);
    expect(types[0]).toBe('task.started');
    expect(types.filter((t) => t === 'task.step')).toHaveLength(4);
    expect(types).toContain('task.tool.call');
    expect(types).toContain('task.evidence');
    expect(types).toContain('task.checkpoint');
    expect(types.at(-1)).toBe('task.finished');
    // The model got the brief with the project dir and the checks.
    const prompt = JSON.stringify(m.doStreamCalls[0]!.prompt);
    expect(prompt).toContain(PROJECT);
    expect(prompt).toContain('`GET :3000/health` responde 200');
  });

  it('never takes the model’s word: a failing check fails the task', async () => {
    const pc = createFakeComputer();
    // The model claims success without starting anything.
    const ctx = context(pc);
    const result = await runnerWith(model([{ text: 'Todo listo y probado.' }])).run(HTTP_TASK, ctx);
    expect(result.status).toBe('failed');
    expect(result.evidence.map((e) => [e.criterionId, e.ok])).toEqual([
      ['a1', false],
      ['a2', false],
    ]);
    expect(result.summary).toContain('Criterios sin cumplir: a1, a2');
  });

  it('stops at the step budget and reports it', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc);
    const result = await runnerWith(endlessModel()).run(
      task({ budget: { maxSteps: 3, maxTokens: 1e6, maxMinutes: 5 } }),
      ctx
    );
    expect(result.usage.steps).toBe(3);
    expect(result.status).toBe('failed');
    expect(ctx.events).toContainEqual({ type: 'task.budget', taskId: 't1', reason: 'steps' });
    expect(result.summary).toContain('Se agotaron los pasos');
  });

  it('stops at the token budget', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc);
    const result = await runnerWith(endlessModel()).run(
      task({ budget: { maxSteps: 50, maxTokens: 400, maxMinutes: 5 } }),
      ctx
    );
    // 150 tokens per step: stops after the step that crosses 400.
    expect(result.usage.steps).toBe(3);
    expect(ctx.events).toContainEqual({ type: 'task.budget', taskId: 't1', reason: 'tokens' });
  });

  it('respects the run’s global budget', async () => {
    const pc = createFakeComputer();
    let left = 2;
    const ctx = context(pc, { budgetLeft: () => ({ steps: left--, tokens: 1e9, minutes: 100 }) });
    const result = await runnerWith(endlessModel()).run(task(), ctx);
    expect(result.status).toBe('failed');
    expect(ctx.events).toContainEqual({ type: 'task.budget', taskId: 't1', reason: 'global' });

    const none = context(createFakeComputer(), {
      budgetLeft: () => ({ steps: 0, tokens: 1e9, minutes: 100 }),
    });
    expect((await runnerWith(endlessModel()).run(task(), none)).status).toBe('blocked');
  });

  it('aborts promptly: blocked, no evidence, no checkpoint', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc);
    // The user presses «Detener» while `npm install` runs.
    pc.onExec = (i) => {
      if (i.command === 'npm install') ctx.controller.abort();
      return undefined;
    };
    const m = model([
      { tool: { name: 'exec', input: { command: 'npm install' } } },
      { text: 'never reached' },
    ]);
    const result = await runnerWith(m).run(HTTP_TASK, ctx);
    expect(result.status).toBe('blocked');
    expect(result.evidence).toEqual([]);
    expect(result.checkpoint).toBeUndefined();
    expect(m.doStreamCalls).toHaveLength(1);
    expect(pc.execs.some((c) => c.includes('git init'))).toBe(false);
    expect(ctx.events.at(-1)).toMatchObject({ type: 'task.finished', status: 'blocked' });
  });

  it('a pending approval stops the loop: blocked, nothing sensitive ran, work checkpointed', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc);
    const m = model([
      { tool: { name: 'fs_write', input: { path: 'index.html', content: '<h1>Hola</h1>' } } },
      { tool: { name: 'exec', input: { command: 'npx vercel --prod' } } },
      { text: 'never reached' },
    ]);
    const result = await runnerWith(m).run(HTTP_TASK, ctx);
    expect(result.status).toBe('blocked');
    expect(ctx.approvals).toEqual([
      {
        kind: 'deploy',
        taskId: 't1',
        summary: 'Desplegar la app fuera de tu computadora',
        command: 'npx vercel --prod',
      },
    ]);
    expect(pc.execs.some((c) => c.includes('vercel'))).toBe(false);
    expect(m.doStreamCalls).toHaveLength(2);
    expect(result.evidence).toEqual([]);
    expect(result.checkpoint).toBe(pc.commits[0]);
    expect(result.summary).toContain('Esperando tu aprobación');

    // Once approved, the re-run does it.
    const again = createFakeComputer();
    const yes = context(again, { approve: true });
    const r2 = await runnerWith(
      model([
        { tool: { name: 'exec', input: { command: 'npx vercel --prod' } } },
        { text: 'Desplegado.' },
      ])
    ).run(task(), yes);
    expect(r2.status).toBe('done');
    expect(again.execs).toContain('npx vercel --prod');
  });

  it('an aborted signal before start does nothing', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc);
    ctx.controller.abort();
    const result = await runnerWith(model([{ text: 'x' }])).run(task(), ctx);
    expect(result.status).toBe('blocked');
    expect(pc.calls).toEqual([]);
  });

  it('wakes a sleeping computer, or reports it blocked without a waker', async () => {
    const asleep = createFakeComputer({ awake: false });
    const blocked = await runnerWith(model([{ text: 'x' }])).run(task(), context(asleep));
    expect(blocked.status).toBe('blocked');
    expect(blocked.summary).toContain('dormida');

    const pc = createFakeComputer({ awake: false });
    const woke: string[] = [];
    const result = await runnerWith(model([{ text: 'Sin cambios.' }]), {
      wake: async (u) => {
        woke.push(u);
        return pc.wake(u, null as never);
      },
    }).run(task(), context(pc));
    expect(woke).toEqual(['user-1']);
    expect(result.status).toBe('done');
  });

  it('an unavailable model blocks the task', async () => {
    const pc = createFakeComputer();
    const r = await runnerWith(null, { resolveModel: async () => null }).run(task(), context(pc));
    expect(r.status).toBe('blocked');
    expect(r.summary).toContain('mock:model');
  });

  it('a model failure is reported, the evidence still decides', async () => {
    const pc = createFakeComputer();
    const broken = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('quota exceeded');
      },
    });
    const result = await runnerWith(broken).run(task(), context(pc));
    expect(result.status).toBe('failed');
    expect(result.summary).toContain('quota exceeded');
  });

  it('a model that stops answering is cut off and reported as a model failure', async () => {
    const pc = createFakeComputer();
    const silent = new MockLanguageModelV4({
      doStream: async () => ({ stream: new ReadableStream({ start() {} }) }),
    });
    const t0 = Date.now();
    const result = await runnerWith(silent, { stallMs: 60 }).run(task(), context(pc));
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(result.status).toBe('failed');
    expect(result.summary).toContain('El modelo falló: no respondió');
  });

  it('uses the agent’s declared check when the contract has no spec', async () => {
    const pc = createFakeComputer();
    pc.onExec = (i) =>
      i.command === 'npm test' ? { exitCode: 0, stdout: '3 passing' } : undefined;
    const result = await runnerWith(
      model([
        {
          tool: {
            name: 'declare_checks',
            input: {
              checks: [{ criterionId: 'tests', check: { kind: 'command', command: 'npm test' } }],
            },
          },
        },
        { text: 'Pruebas listas.' },
      ])
    ).run(
      task({ acceptance: [{ id: 'tests', text: 'Las pruebas pasan', evidence: 'command' }] }),
      context(pc)
    );
    expect(result.status).toBe('done');
    expect(result.evidence[0]).toMatchObject({ ok: true, kind: 'command' });
    expect(result.evidence[0]!.detail).toMatch(/^\[declarada por el agente\] \$ npm test/);
  });
});

describe('evidence checks', () => {
  const pc = createFakeComputer();
  const ops = createProjectOps({ userId: 'u', projectDir: PROJECT, computer: pc });
  type C = TaskContract['acceptance'][number] & { check?: AcceptanceCheck };
  const check = ({ check: c, ...criterion }: C) =>
    checkCriterion(ops, criterion, c ? { check: c, source: 'contract' } : undefined);

  it('command: exit 0 passes, non-zero fails, sensitive is refused unrun', async () => {
    pc.onExec = (i) =>
      i.command === 'npm test'
        ? { exitCode: 1, stdout: '1 failing' }
        : i.command === 'npm run build'
          ? { exitCode: 0, stdout: 'built' }
          : undefined;
    const pass = await check({
      id: 'b',
      text: 'build',
      evidence: 'command',
      check: { kind: 'command', command: 'npm run build' },
    });
    expect(pass).toMatchObject({ ok: true, kind: 'command' });
    const fail = await check({
      id: 't',
      text: 'tests',
      evidence: 'command',
      check: { kind: 'command', command: 'npm test' },
    });
    expect(fail).toMatchObject({ ok: false });
    expect(fail!.detail).toContain('1 failing');
    const before = pc.execs.length;
    const push = await check({
      id: 'p',
      text: 'push',
      evidence: 'command',
      check: { kind: 'command', command: 'git push' },
    });
    expect(push).toMatchObject({ ok: false });
    expect(pc.execs.length).toBe(before);
    pc.onExec = undefined;
  });

  it('missing or mismatched check fails; review is not run here', async () => {
    expect(await check({ id: 'x', text: 'algo', evidence: 'command' })).toMatchObject({
      ok: false,
      detail: expect.stringContaining('Sin verificación ejecutable'),
    });
    expect(
      await check({
        id: 'y',
        text: 'algo',
        evidence: 'http',
        check: { kind: 'file', path: 'a' },
      })
    ).toMatchObject({ ok: false });
    expect(await check({ id: 'r', text: 'ok', evidence: 'review' })).toBeNull();
  });

  it('screenshot: captured in the computer, artifact path returned for the reviewer', async () => {
    pc.onExec = (i) => (i.command.includes('--screenshot=') ? { stdout: 'OK 20480\n' } : undefined);
    const e = await check({
      id: 's1',
      text: 'Se ve bien en móvil',
      evidence: 'screenshot',
      check: { kind: 'screenshot', port: 5173, viewport: 'mobile' },
    });
    expect(e).toMatchObject({
      ok: true,
      kind: 'screenshot',
      artifact: `${PROJECT}/.factory/shots/accept-s1-mobile.png`,
    });
    const cmd = pc.execs.at(-1)!;
    expect(cmd).toContain('--window-size=390,844');
    expect(cmd).toContain("'http://127.0.0.1:5173/'");
    pc.onExec = (i) =>
      i.command.includes('--screenshot=') ? { stdout: 'NO_BROWSER\n', exitCode: 3 } : undefined;
    const none = await check({
      id: 's2',
      text: 'x',
      evidence: 'screenshot',
      check: { kind: 'screenshot', port: 5173 },
    });
    expect(none).toMatchObject({ ok: false, detail: expect.stringContaining('headless browser') });
    pc.onExec = undefined;
  });

  it('http: status and body expectations', async () => {
    pc.onPreview = (port) =>
      port === 8000 ? new Response('{"items":[]}', { status: 201 }) : undefined;
    expect(
      await check({
        id: 'h',
        text: 'crea',
        evidence: 'http',
        check: {
          kind: 'http',
          port: 8000,
          method: 'POST',
          body: '{}',
          expectStatus: 201,
          expectBodyIncludes: 'items',
        },
      })
    ).toMatchObject({ ok: true });
    expect(
      await check({
        id: 'h2',
        text: 'crea',
        evidence: 'http',
        check: { kind: 'http', port: 8000, expectStatus: 200 },
      })
    ).toMatchObject({ ok: false });
    pc.onPreview = undefined;
  });
});

describe('checks from the contract text', () => {
  it('reads the planner’s specs in backticks', () => {
    expect(checkFromText({ id: 'a', text: '`npm test` sale con 0', evidence: 'command' })).toEqual({
      kind: 'command',
      command: 'npm test',
    });
    expect(
      checkFromText({
        id: 'b',
        text: '`POST :8000/api/items` responde 201 con `"id"`',
        evidence: 'http',
      })
    ).toEqual({
      kind: 'http',
      port: 8000,
      path: '/api/items',
      method: 'POST',
      expectStatus: 201,
      expectBodyIncludes: 'id',
    });
    expect(
      checkFromText({
        id: 'c',
        text: '`src/tokens.css` define `--color-primary`',
        evidence: 'file',
      })
    ).toEqual({ kind: 'file', path: 'src/tokens.css', pattern: '--color-primary' });
    expect(
      checkFromText({ id: 'd', text: 'Captura de `:5173/` en móvil', evidence: 'screenshot' })
    ).toEqual({ kind: 'screenshot', port: 5173, path: '/', viewport: 'mobile' });
    expect(checkFromText({ id: 'e', text: 'La API funciona', evidence: 'http' })).toBeNull();
    expect(checkFromText({ id: 'f', text: '`../x` existe', evidence: 'file' })).toBeNull();
  });

  it('the contract wins over the agent; review is never resolved here', () => {
    const t = task({
      acceptance: [
        { id: 'a', text: '`npm test` pasa', evidence: 'command' },
        { id: 'b', text: 'compila', evidence: 'command' },
        { id: 'c', text: 'ok', evidence: 'review' },
      ],
    });
    const declared = new Map<string, AcceptanceCheck>([
      ['a', { kind: 'command', command: 'echo hi' }],
      ['b', { kind: 'command', command: 'npm run build' }],
      ['c', { kind: 'command', command: 'true' }],
    ]);
    const r = resolveChecks(t, declared);
    expect(r.get('a')).toEqual({
      check: { kind: 'command', command: 'npm test' },
      source: 'contract',
    });
    expect(r.get('b')).toEqual({
      check: { kind: 'command', command: 'npm run build' },
      source: 'agent',
    });
    expect(r.has('c')).toBe(false);
  });
});

describe('screenshots read back', () => {
  it('only the runtime’s own PNG captures', async () => {
    const pc = createFakeComputer();
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('x'),
    ]);
    const shot = `${PROJECT}/.factory/shots/accept-s1-mobile.png`;
    pc.readFile = async (_u, p) => (p === shot ? png : Buffer.from('nope'));
    expect(await loadScreenshot(pc, 'u', shot)).toEqual(png);
    await expect(loadScreenshot(pc, 'u', '/home/dev/.ssh/id_rsa')).rejects.toThrow();
    await expect(
      loadScreenshot(pc, 'u', `${PROJECT}/.factory/shots/../../x.png`)
    ).rejects.toThrow();
    await expect(loadScreenshot(pc, 'u', `${PROJECT}/.factory/shots/other.png`)).rejects.toThrow(
      'PNG'
    );
    const load = screenshotLoader(pc, 'u');
    expect(await load(shot)).toEqual({ mimeType: 'image/png', base64: png.toString('base64') });
    expect(await load('/etc/passwd')).toBeNull();
  });
});
