import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/db', () => ({ prisma: {} }));
vi.mock('./orchestrator/pool', () => ({
  userModelPool: vi.fn(async () => ({
    candidates: async () => [],
    resolve: () => undefined,
    structured: vi.fn(),
  })),
}));

const {
  createFactoryDeps,
  factoryRunOf,
  factorySlugFor,
  FactoryUnavailableError,
  holdFactoryRun,
  releaseFactoryRun,
  stopOtherFactoryProjects,
  userHasActiveFactoryRun,
} = await import('./production');
const { isValidSlug } = await import('./runtime/paths');

describe('factory production wiring', () => {
  it('derives a valid, stable project folder from the project id', () => {
    const slug = factorySlugFor('cmh3XyZ_99abcDEF0123');
    expect(isValidSlug(slug)).toBe(true);
    expect(factorySlugFor('cmh3XyZ_99abcDEF0123')).toBe(slug);
    expect(factorySlugFor('anything', 'mi-app')).toBe('mi-app');
    expect(factorySlugFor('abc', '../evil')).toMatch(/^p-/);
  });

  it('refuses to start without a computer (never runs code on the API host)', async () => {
    await expect(
      createFactoryDeps({ userId: 'u1', request: 'x', emit: () => {}, computer: null })
    ).rejects.toBeInstanceOf(FactoryUnavailableError);
  });

  it('holds runs per mesa and per owner only', () => {
    const run = {
      userId: 'u1',
      runId: 'r1',
      conversationId: 'c1',
      orchestrator: {} as never,
      abort: new AbortController(),
      active: true,
    };
    holdFactoryRun(run);
    expect(factoryRunOf('c1', 'u1')).toBe(run);
    expect(factoryRunOf('c1', 'u2')).toBeNull();
    expect(userHasActiveFactoryRun('u1')).toBe(true);
    run.active = false;
    expect(userHasActiveFactoryRun('u1')).toBe(false);
    releaseFactoryRun('c1');
    expect(factoryRunOf('c1', 'u1')).toBeNull();
  });
});

describe('stopOtherFactoryProjects', () => {
  it("stops other projects' servers (whole group) and keeps the current one", async () => {
    const { execSync, spawn } = await import('node:child_process');
    const { mkdtempSync, mkdirSync, writeFileSync, existsSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const root = mkdtempSync(`${tmpdir()}/factory-`);
    const start = (slug: string) => {
      mkdirSync(`${root}/${slug}/.factory/proc`, { recursive: true });
      const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
      child.unref();
      writeFileSync(`${root}/${slug}/.factory/proc/web.pid`, String(child.pid));
      return child.pid!;
    };
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const old = start('p-old');
    const mine = start('p-mine');
    let command = '';
    const computer = {
      exec: async (_u: string, input: { command: string }) => {
        command = input.command;
        const out = execSync(command.replaceAll('/home/dev/imagine', root), { shell: '/bin/bash' });
        return { exitCode: 0, stdout: out.toString(), stderr: '' };
      },
    } as unknown as Parameters<typeof stopOtherFactoryProjects>[0];
    await stopOtherFactoryProjects(computer, 'u1', '/home/dev/imagine/p-mine');
    expect(command).toContain('/home/dev/imagine/*/.factory/proc/*.pid');
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(old)).toBe(false);
    expect(alive(mine)).toBe(true);
    expect(existsSync(`${root}/p-old/.factory/proc/web.pid`)).toBe(false);
    process.kill(-mine, 'SIGKILL');
  });
});
