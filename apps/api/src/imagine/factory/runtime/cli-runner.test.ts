import { describe, expect, it } from 'vitest';
import { createCliRunner, dispatchRunner } from './cli-runner';
import { PROJECT, context, task } from './__fixtures__/context';
import { createFakeComputer, type FakeComputer } from './__fixtures__/fake-computer';
import type { AgentRunner } from '../types';

/**
 * A fake CLI in the fake computer: answers the sign-in status, «launches»
 * (pid 4242), and serves its JSONL output in chunks to the runner's tail.
 */
function fakeCli(
  pc: FakeComputer,
  opts: {
    signedIn?: boolean;
    missing?: boolean;
    chunks?: string[];
    /** Output of each launch in turn (overrides `chunks`): a retry gets the next one. */
    runs?: string[][];
    /** The CLI never exits nor writes (a hang). */
    hang?: boolean;
    onLaunch?: () => void;
  }
) {
  const runs = opts.runs ? opts.runs.map((r) => [...r]) : null;
  let chunks = [...(opts.chunks ?? [])];
  let out: string[] = [];
  let killed = false;
  const launches: string[] = [];
  pc.onExec = (input) => {
    const cmd = input.command;
    if (cmd.includes('auth status') || cmd.includes('login status')) {
      if (opts.missing) return { stdout: '__RT_MISSING__\n' };
      if (cmd.includes('login status'))
        return { stdout: opts.signedIn === false ? 'Not logged in' : 'Logged in using ChatGPT' };
      return { stdout: opts.signedIn === false ? '{"loggedIn":false}' : '{"loggedIn":true}' };
    }
    if (cmd.includes('setsid nohup bash -lc') && cmd.includes('.factory/agent/')) {
      launches.push(cmd);
      // Each launch starts a fresh output file (the runner removes it first).
      out = [];
      if (runs) chunks = runs.shift() ?? [];
      opts.onLaunch?.();
      return { stdout: '4242\n' };
    }
    if (cmd.startsWith('tail -c +')) {
      const offset = Number(/tail -c \+(\d+)/.exec(cmd)![1]) - 1;
      if (!opts.hang && chunks.length) out.push(chunks.shift()!);
      const all = out.join('');
      const alive = opts.hang ? !killed : chunks.length > 0;
      return { stdout: `${all.slice(offset)}\n__RT_ALIVE__${alive ? 1 : 0}` };
    }
    if (cmd.includes('kill -TERM -- -4242')) {
      killed = true;
      return { stdout: '' };
    }
    return undefined;
  };
  return { killed: () => killed, launches };
}

const line = (v: unknown) => `${JSON.stringify(v)}\n`;
const agentCtx = (pc: FakeComputer, modelId = 'claude-code') => {
  const ctx = context(pc);
  return { ...ctx, model: { provider: 'agent', modelId } };
};
const fast = { pollMs: 1, sleep: async () => {} };

describe('CLI agent runner («Usa tu agente»)', () => {
  it('runs the CLI, relays its steps and text, and the runtime decides with evidence', async () => {
    const pc = createFakeComputer();
    fakeCli(pc, {
      chunks: [
        line({ type: 'system', subtype: 'init' }) +
          line({
            type: 'assistant',
            message: {
              content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'server.js' } }],
            },
          }),
        line({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Servidor listo.' }] },
        }),
        line({ type: 'result', subtype: 'success', is_error: false, result: 'Servidor listo.' }),
      ],
      onLaunch: () => pc.files.set(`${PROJECT}/server.js`, 'listen(process.env.PORT)'),
    });
    const ctx = agentCtx(pc);
    const t = task({
      acceptance: [
        { id: 'a1', text: '`server.js` escucha en `process.env.PORT`', evidence: 'file' },
      ],
    });
    const result = await createCliRunner(fast).run(t, ctx);

    expect(result.status).toBe('done');
    expect(result.summary).toContain('Servidor listo.');
    expect(result.usage.steps).toBe(2);
    expect(ctx.events).toContainEqual({
      type: 'task.tool.call',
      taskId: t.id,
      tool: 'Write',
      input: { file_path: 'server.js' },
    });
    // The prompt went in a file, never on the command line.
    const prompt = [...pc.files].find(([k]) => k.endsWith('.prompt'));
    expect(prompt?.[1]).toContain('Task contract');
    expect(pc.execs.some((c) => c.includes('claude -p --output-format stream-json'))).toBe(true);
  });

  it('not signed in: fails as a model failure (the orchestrator moves to Roundtable models), nothing launched', async () => {
    const pc = createFakeComputer();
    let launched = false;
    fakeCli(pc, { signedIn: false, onLaunch: () => (launched = true) });
    const result = await createCliRunner(fast).run(task(), agentCtx(pc));
    expect(result.status).toBe('failed');
    expect(result.summary).toContain('El modelo falló: Claude Code no tiene la sesión iniciada');
    expect(launched).toBe(false);
  });

  it('not installed: a model failure that says so', async () => {
    const pc = createFakeComputer();
    fakeCli(pc, { missing: true });
    const result = await createCliRunner(fast).run(task(), agentCtx(pc, 'codex'));
    expect(result.summary).toContain('El modelo falló: Codex no está instalado');
  });

  it('a CLI that goes silent is cut off (process group killed) and reported', async () => {
    const pc = createFakeComputer();
    const cli = fakeCli(pc, { hang: true });
    let t = 0;
    const result = await createCliRunner({ ...fast, stallMs: 50, now: () => (t += 20) }).run(
      task(),
      agentCtx(pc)
    );
    expect(cli.killed()).toBe(true);
    expect(result.summary).toContain('El modelo falló: Claude Code no respondió');
  });

  it("the CLI's error result (limit reached) is a model failure", async () => {
    const pc = createFakeComputer();
    fakeCli(pc, {
      chunks: [
        line({
          type: 'result',
          subtype: 'success',
          is_error: true,
          result: 'Claude usage limit reached',
        }),
      ],
    });
    const result = await createCliRunner(fast).run(task(), agentCtx(pc));
    expect(result.status).toBe('failed');
    expect(result.summary).toContain('El modelo falló: Claude Code: Claude usage limit reached');
  });

  it('an independent verifier writes its verdict to a file; it becomes review evidence', async () => {
    const pc = createFakeComputer();
    fakeCli(pc, {
      chunks: [line({ type: 'turn.started' }), line({ type: 'turn.completed', usage: {} })],
      onLaunch: () =>
        pc.files.set(
          `${PROJECT}/.factory/agent/rev.verdict.json`,
          JSON.stringify({
            ok: false,
            summary: 'Falta validar',
            findings: [
              { severity: 'major', where: 'api.ts', problem: 'sin validación', fix: 'usar zod' },
            ],
          })
        ),
    });
    const t = task({
      id: 'rev',
      role: 'reviewer',
      acceptance: [{ id: 'r1', text: 'Revisión del código', evidence: 'review' }],
    });
    const result = await createCliRunner(fast).run(t, agentCtx(pc, 'codex'));
    expect(result.status).toBe('failed');
    expect(result.evidence[0]).toMatchObject({ criterionId: 'r1', ok: false, kind: 'review' });
    expect(result.evidence[0]!.detail).toContain('sin validación');
  });

  describe('sessions, model per role and real usage', () => {
    const SID = '8f3ac490-0d62-4a22-8e8a-28bbc23a0b9c';
    const SESSION = `${PROJECT}/.factory/agent/t1.claude-code.session.json`;
    const ok = (over: Record<string, unknown> = {}) => [
      line({ type: 'system', subtype: 'init', session_id: SID }) +
        line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hecho.' }] } }),
      line({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Hecho.',
        session_id: SID,
        usage: { input_tokens: 1000, cache_read_input_tokens: 10_000, output_tokens: 300 },
        ...over,
      }),
    ];

    it('a builder runs on the balanced model; its tokens and session are kept', async () => {
      const pc = createFakeComputer();
      const cli = fakeCli(pc, { chunks: ok({ total_cost_usd: 0.25 }) });
      const ctx = agentCtx(pc);
      const result = await createCliRunner(fast).run(task(), ctx);

      expect(result.status).toBe('done');
      expect(cli.launches[0]).toContain('--model sonnet --effort medium');
      expect(cli.launches[0]).not.toContain('--resume');
      // 1000 + 10 000 × 0.1
      expect(result.usage).toMatchObject({ inputTokens: 2000, outputTokens: 300 });
      expect(JSON.parse(pc.files.get(SESSION)!)).toEqual({ sessionId: SID, costUsd: 0.25 });
      expect(ctx.events).toContainEqual({
        type: 'task.agent',
        taskId: 't1',
        agent: 'claude-code',
        resumed: false,
        costUsd: 0.25,
      });
    });

    it("a correction resumes the agent's session; its cost is this run's share", async () => {
      const pc = createFakeComputer();
      pc.files.set(SESSION, JSON.stringify({ sessionId: SID, costUsd: 0.25 }));
      const cli = fakeCli(pc, { chunks: ok({ total_cost_usd: 0.4 }) });
      const ctx = agentCtx(pc);
      const result = await createCliRunner(fast).run(task({ id: 't1.fix1' }), ctx);

      expect(result.status).toBe('done');
      expect(cli.launches).toHaveLength(1);
      expect(cli.launches[0]).toContain(`--resume ${SID}`);
      const cost = ctx.events.find(
        (e) => e.type === 'task.agent' && typeof e.costUsd === 'number'
      ) as { costUsd: number; resumed: boolean };
      expect(cost.resumed).toBe(true);
      expect(cost.costUsd).toBeCloseTo(0.15);
      expect(JSON.parse(pc.files.get(SESSION)!)).toEqual({ sessionId: SID, costUsd: 0.4 });
    });

    it('the architect and the reviewer run on the strongest model at high effort', async () => {
      const pc = createFakeComputer();
      const cli = fakeCli(pc, { chunks: ok() });
      await createCliRunner(fast).run(task({ role: 'architect' }), agentCtx(pc));
      expect(cli.launches[0]).toContain('--model opus --effort high');
    });

    it('a session that is gone (or a model the plan lacks) fails before any step: once more, fresh and on defaults', async () => {
      const pc = createFakeComputer();
      pc.files.set(SESSION, JSON.stringify({ sessionId: SID }));
      const cli = fakeCli(pc, {
        runs: [
          [
            line({
              type: 'result',
              subtype: 'error_during_execution',
              is_error: true,
              result: `No conversation found with session ID: ${SID}`,
            }),
          ],
          ok({ session_id: 'aaaaaaaa-0000-4000-8000-000000000001' }),
        ],
      });
      const result = await createCliRunner(fast).run(task({ id: 't1.fix2' }), agentCtx(pc));

      expect(result.status).toBe('done');
      expect(cli.launches).toHaveLength(2);
      expect(cli.launches[1]).not.toContain('--resume');
      expect(cli.launches[1]).not.toContain('--model');
      expect(JSON.parse(pc.files.get(SESSION)!).sessionId).toBe(
        'aaaaaaaa-0000-4000-8000-000000000001'
      );
    });
  });

  it('dispatch: agent models go to the CLI runner, the rest to the tool loop', async () => {
    const seen: string[] = [];
    const mk = (name: string): AgentRunner => ({
      run: async (t) => {
        seen.push(name);
        return {
          taskId: t.id,
          status: 'done',
          evidence: [],
          summary: '',
          usage: { steps: 0, inputTokens: 0, outputTokens: 0 },
        };
      },
    });
    const r = dispatchRunner(mk('loop'), mk('cli'));
    const pc = createFakeComputer();
    await r.run(task(), agentCtx(pc));
    await r.run(task(), context(pc));
    expect(seen).toEqual(['cli', 'loop']);
  });
});
