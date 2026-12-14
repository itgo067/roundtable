import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { oneE2eAtATime } from './paths';

const run = promisify(execFile);
const sh = (cmd: string) =>
  run('bash', ['-c', cmd]).then(
    (r) => ({ code: 0, out: r.stdout }),
    (e: { code: number; stdout: string }) => ({ code: e.code, out: e.stdout })
  );

describe('oneE2eAtATime', () => {
  it('leaves ordinary commands alone', () => {
    expect(oneE2eAtATime('pnpm build', '/p')).toBe('pnpm build');
    expect(oneE2eAtATime('npx vitest run', '/p')).toBe('npx vitest run');
  });

  it('wraps Playwright, Cypress and e2e scripts in the project lock', () => {
    for (const c of ['npx playwright test', 'pnpm cypress run', 'npm run test:e2e']) {
      const w = oneE2eAtATime(c, '/home/dev/imagine/p-1');
      expect(w).toContain("'/home/dev/imagine/p-1/.factory/e2e.lock'");
      expect(w).toContain(c);
    }
  });

  it('keeps the exit code, runs one at a time and frees the lock', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'e2e-lock-'));
    const log = path.join(dir, 'log');
    // The comment «e2e» makes each one count as an end-to-end run.
    const step = (n: number) =>
      oneE2eAtATime(
        `echo start${n} >> ${log}; sleep 0.3; echo end${n} >> ${log}; exit ${n} # e2e`,
        dir
      );
    const [a, b] = await Promise.all([sh(step(3)), sh(step(4))]);
    expect([a.code, b.code].sort()).toEqual([3, 4]);
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    // Never interleaved: each start is followed by its own end.
    expect(lines[0]!.replace('start', '')).toBe(lines[1]!.replace('end', ''));
    expect(lines[2]!.replace('start', '')).toBe(lines[3]!.replace('end', ''));
    expect(existsSync(path.join(dir, '.factory', 'e2e.lock'))).toBe(false);
  });
});
