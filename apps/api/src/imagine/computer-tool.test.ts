import { describe, expect, it, vi } from 'vitest';
import { createImagineComputerTool, IMAGINE_COMPUTER_TOOL } from './computer-tool';

const PLAN = { id: 'free', vcpu: 0.5, ramGb: 1, diskGb: 5, alwaysOn: false };
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function fakeClient(state: 'running' | 'stopped') {
  return {
    state: vi.fn(async (userId: string) => ({ userId, state, plan: PLAN })),
    exec: vi.fn(async () => ({
      exitCode: 0,
      timedOut: false,
      truncated: false,
      durationMs: 5,
      stdout: 'v24.22.2\n',
      stderr: '',
    })),
  };
}

describe('Imagine v2 tool (off by default)', () => {
  it('is not offered unless IMAGINE_COMPUTER_TOOL=true and a service exists', () => {
    const client = fakeClient('running');
    expect(
      createImagineComputerTool({ userId: 'u1', logger, client: client as never, env: {} })
    ).toEqual({});
    expect(
      createImagineComputerTool({
        userId: 'u1',
        logger,
        client: null,
        env: { IMAGINE_COMPUTER_TOOL: 'true' },
      })
    ).toEqual({});
  });

  it('when on, runs the command in the user computer (waking it first)', async () => {
    const client = fakeClient('stopped');
    const wake = vi.fn(async () => ({}));
    const tools = createImagineComputerTool({
      userId: 'u1',
      logger,
      client: client as never,
      wake,
      env: { IMAGINE_COMPUTER_TOOL: 'true' },
    });
    const run = tools[IMAGINE_COMPUTER_TOOL]!;
    const out = await run.execute!({ command: 'node -v' }, { toolCallId: 't', messages: [] });
    expect(wake).toHaveBeenCalledWith('u1');
    expect(client.exec).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ command: 'node -v', timeoutMs: 120_000, maxOutputBytes: 65_536 })
    );
    expect(out).toMatchObject({ exitCode: 0, stdout: 'v24.22.2\n' });
  });

  it('the Imagine engine does not use it (v1 unchanged)', async () => {
    const { readFile } = await import('node:fs/promises');
    const engine = await readFile(new URL('./engine.ts', import.meta.url), 'utf8');
    expect(engine).not.toMatch(/computer-tool|computer_run/);
  });
});
