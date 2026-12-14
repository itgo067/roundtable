import type { LanguageModel } from 'ai';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { PROJECT, context, runnerWith, task } from './__fixtures__/context';
import { createFakeComputer } from './__fixtures__/fake-computer';
import { createAgentRunner } from './runner';
import { createRoleInstructions } from '../roles/instructions';

/**
 * Phase 2 additions to the runtime: the role instructions reach the model,
 * independent verifiers record verdicts as their review evidence, and a
 * vision model sees its own captures.
 */

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

function stepStream(step: { tool?: { name: string; input: unknown }; text?: string }) {
  return {
    stream: convertArrayToReadableStream([
      { type: 'stream-start' as const, warnings: [] },
      ...(step.text
        ? [
            { type: 'text-start' as const, id: 't' },
            { type: 'text-delta' as const, id: 't', delta: step.text },
            { type: 'text-end' as const, id: 't' },
          ]
        : []),
      ...(step.tool
        ? [
            {
              type: 'tool-call' as const,
              toolCallId: `call-${Math.random().toString(36).slice(2, 8)}`,
              toolName: step.tool.name,
              input: JSON.stringify(step.tool.input),
            },
          ]
        : []),
      {
        type: 'finish' as const,
        finishReason: {
          unified: step.tool ? ('tool-calls' as const) : ('stop' as const),
          raw: 'x',
        },
        usage,
      },
    ]),
  };
}

const model = (steps: Array<{ tool?: { name: string; input: unknown }; text?: string }>) =>
  new MockLanguageModelV4({ doStream: steps.map(stepStream) });

const REVIEW = task({
  id: 'rev',
  role: 'reviewer',
  title: 'Revisar la API',
  acceptance: [{ id: 'r1', text: 'El código cumple el contrato', evidence: 'review' }],
});

describe('role instructions in the runner', () => {
  it('the model receives the runtime rules plus the role instructions', async () => {
    const m = model([{ text: 'Hecho.' }]);
    const runner = runnerWith(m, { instructions: createRoleInstructions({ kind: 'webapp' }) });
    await runner.run(task({ role: 'frontend' }), context(createFakeComputer()));
    const prompt = JSON.stringify(m.doStreamCalls[0]!.prompt);
    expect(prompt).toContain('# Your role: frontend');
    expect(prompt).toContain('Craft floor');
    expect(prompt).toContain('Web app with backend');
  });
});

describe('independent verdicts', () => {
  it('a verifier records its verdict; a failing one fails the task with its findings', async () => {
    const m = model([
      {
        tool: {
          name: 'record_verdict',
          input: {
            criterionId: 'r1',
            ok: false,
            summary: 'POST /api/items acepta cuerpos vacíos.',
            findings: [
              {
                severity: 'major',
                where: 'api/src/routes/items.ts:14',
                problem: 'Sin validación del cuerpo',
                fix: 'Validar con zod y responder 400',
              },
            ],
          },
        },
      },
      { text: 'Revisión terminada.' },
    ]);
    const result = await runnerWith(m).run(REVIEW, context(createFakeComputer()));
    expect(result.status).toBe('failed');
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0]).toMatchObject({ criterionId: 'r1', kind: 'review', ok: false });
    expect(result.evidence[0]!.detail).toContain('api/src/routes/items.ts:14');
    expect(result.evidence[0]!.detail).toContain('[veredicto de reviewer]');
  });

  it('ok with a major finding is refused; no verdict at all fails the criterion', async () => {
    const m = model([
      {
        tool: {
          name: 'record_verdict',
          input: {
            criterionId: 'r1',
            ok: true,
            summary: 'Bien',
            findings: [{ severity: 'blocker', where: 'x', problem: 'y', fix: 'z' }],
          },
        },
      },
      { text: 'Listo.' },
    ]);
    const result = await runnerWith(m).run(REVIEW, context(createFakeComputer()));
    expect(result.status).toBe('failed');
    expect(result.evidence[0]!.detail).toContain('no registró un veredicto');
    const second = JSON.stringify(m.doStreamCalls[1]!.prompt);
    expect(second).toContain('a verdict with those is a failure');
  });

  it('a passing verdict leaves the task done for the orchestrator to judge', async () => {
    const m = model([
      {
        tool: {
          name: 'record_verdict',
          input: { criterionId: 'r1', ok: true, summary: 'Contrato cumplido', findings: [] },
        },
      },
      { text: 'Listo.' },
    ]);
    const result = await runnerWith(m).run(REVIEW, context(createFakeComputer()));
    expect(result.status).toBe('done');
    expect(result.evidence[0]).toMatchObject({ ok: true, kind: 'review' });
  });

  it('builders never get record_verdict', async () => {
    const m = model([{ text: 'Hecho.' }]);
    await runnerWith(m).run(
      task({
        role: 'backend',
        acceptance: [{ id: 'c', text: '`npm test` sale con 0', evidence: 'command' }],
      }),
      context(createFakeComputer())
    );
    const tools = (m.doStreamCalls[0]!.tools ?? []).map((t) => t.name);
    expect(tools).toContain('declare_checks');
    expect(tools).not.toContain('record_verdict');
  });
});

describe('captures for vision models', () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('pixels'),
  ]);

  function setup() {
    const pc = createFakeComputer();
    pc.onExec = (i) => (i.command.includes('--screenshot=') ? { stdout: 'OK 2048\n' } : undefined);
    pc.readFile = async (_u, p) =>
      p.startsWith(`${PROJECT}/.factory/shots/`) ? png : Buffer.from('');
    return pc;
  }
  const shotSteps = () =>
    model([
      { tool: { name: 'preview_screenshot', input: { port: 5173, viewport: 'mobile' } } },
      { text: 'Revisé la captura.' },
    ]);

  it('a vision model sees its own capture as an image', async () => {
    const m = shotSteps();
    const runner = createAgentRunner({
      resolveModel: async () => ({
        id: 'mock:vision',
        languageModel: m as unknown as LanguageModel,
        vision: true,
      }),
    });
    await runner.run(task({ role: 'frontend' }), context(setup()));
    const second = JSON.stringify(m.doStreamCalls[1]!.prompt);
    expect(second).toContain('image/png');
    expect(second).toContain(png.toString('base64'));
  });

  it('a model without vision gets only the path', async () => {
    const m = shotSteps();
    await runnerWith(m).run(task({ role: 'frontend' }), context(setup()));
    const second = JSON.stringify(m.doStreamCalls[1]!.prompt);
    expect(second).toContain('.factory/shots/');
    expect(second).not.toContain(png.toString('base64'));
  });
});
