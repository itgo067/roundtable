import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/computer/provider', () => ({ computerClient: () => null }));
vi.mock('../lib/computer/service', async () => {
  class ComputerUnavailableError extends Error {
    constructor(readonly reason: string) {
      super(reason);
    }
  }
  class ComputerHoursExhaustedError extends Error {}
  return { ComputerUnavailableError, ComputerHoursExhaustedError, wakeComputer: vi.fn() };
});

const { saveToComputer, folderName } = await import('./save-to-computer');
const { ComputerUnavailableError } = await import('../lib/computer/service');
import type { ComputerClient } from '../lib/computer/client';

function fakeClient(state = 'running') {
  const writes: string[] = [];
  const commands: string[] = [];
  const client = {
    state: vi.fn(async () => ({ userId: 'u', state, plan: null })),
    exec: vi.fn(async (_u: string, { command }: { command: string }) => {
      commands.push(command);
      return {
        exitCode: 0,
        timedOut: false,
        truncated: false,
        durationMs: 1,
        stdout: '',
        stderr: '',
      };
    }),
    writeFile: vi.fn(async (_u: string, path: string, data: Buffer) => {
      writes.push(path);
      return { path, size: data.length };
    }),
  } as unknown as ComputerClient;
  return { client, writes, commands };
}

const FILES = [
  { path: 'index.html', content: '<h1>Hola</h1>' },
  { path: 'js/app.js', content: 'console.log(1)' },
  { path: '../escape.txt', content: 'no' },
];

describe('Imagine · save to the user directory', () => {
  it('folder names are plain ascii slugs', () => {
    expect(folderName('Turnos de Lola ñandú')).toBe('turnos-de-lola-nandu');
    expect(folderName('***')).toBe('app');
  });

  it('creates the folders and writes each file under /home/dev/imagine/<name>/', async () => {
    const { client, writes, commands } = fakeClient('stopped');
    const wake = vi.fn(async () => undefined);
    const r = await saveToComputer({
      userId: 'u',
      name: 'turnos-lola',
      files: FILES,
      client,
      wake,
    });
    expect(r).toEqual({ ok: true, path: '/home/dev/imagine/turnos-lola', files: 2 });
    expect(wake).toHaveBeenCalledWith('u');
    expect(commands[0]).toBe(
      "mkdir -p '/home/dev/imagine/turnos-lola' '/home/dev/imagine/turnos-lola/js'"
    );
    // Paths that would leave the folder are skipped.
    expect(writes).toEqual([
      '/home/dev/imagine/turnos-lola/index.html',
      '/home/dev/imagine/turnos-lola/js/app.js',
    ]);
  });

  it('reports why there is no computer', async () => {
    expect(await saveToComputer({ userId: 'u', name: 'x', files: FILES, client: null })).toEqual({
      ok: false,
      reason: 'not_configured',
    });
    const { client } = fakeClient('stopped');
    const wake = vi.fn(async () => {
      throw new ComputerUnavailableError('email_unverified');
    });
    expect(await saveToComputer({ userId: 'u', name: 'x', files: FILES, client, wake })).toEqual({
      ok: false,
      reason: 'email_unverified',
    });
  });
});
