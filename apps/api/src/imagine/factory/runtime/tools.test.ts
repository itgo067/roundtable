import type { ToolSet } from 'ai';
import { describe, expect, it } from 'vitest';
import { PROJECT, context, task } from './__fixtures__/context';
import { createFakeComputer } from './__fixtures__/fake-computer';
import { PathError, isProjectDir, projectDirFor, resolveInProject } from './paths';
import { classifyCommand, isSecretPath } from './policy';
import { createProjectOps } from './project-ops';
import { RUNTIME_TOOLS, createFactoryTools } from './tools';

async function call(tools: ToolSet, name: string, input: unknown): Promise<any> {
  const t = tools[name] as { execute: (i: unknown, o: unknown) => Promise<unknown> };
  return t.execute(input, { toolCallId: 'c1', messages: [] });
}

describe('path confinement', () => {
  it('resolves relative and inside-absolute paths, refuses everything else', () => {
    expect(resolveInProject(PROJECT, 'src/app.ts')).toBe(`${PROJECT}/src/app.ts`);
    expect(resolveInProject(PROJECT, './a//b/')).toBe(`${PROJECT}/a/b`);
    expect(resolveInProject(PROJECT, '.')).toBe(PROJECT);
    expect(resolveInProject(PROJECT, `${PROJECT}/x.txt`)).toBe(`${PROJECT}/x.txt`);
    for (const bad of [
      '../other/x',
      'a/../../x',
      'a/../b',
      '/home/dev/imagine/other/x',
      '/home/dev/imagine/demo2/x',
      '/etc/passwd',
      '/home/dev/.ssh/id_rsa',
      '~/x',
      'a\u0000b',
      'a\\..\\..\\x',
    ]) {
      expect(() => resolveInProject(PROJECT, bad), bad).toThrow(PathError);
    }
  });

  it('only accepts /home/dev/imagine/<slug> as a project dir', () => {
    expect(projectDirFor('mi-app')).toBe('/home/dev/imagine/mi-app');
    expect(() => projectDirFor('../x')).toThrow(PathError);
    expect(() => projectDirFor('A b')).toThrow(PathError);
    expect(isProjectDir('/home/dev/imagine/x')).toBe(true);
    expect(isProjectDir('/home/dev/imagine')).toBe(false);
    expect(isProjectDir('/home/dev/imagine/x/y')).toBe(false);
    expect(() => resolveInProject('/etc', 'passwd')).toThrow(PathError);
  });

  it('the file tools refuse escapes without calling the computer', async () => {
    const pc = createFakeComputer();
    const tools = createFactoryTools({ ctx: context(pc), task: task() });
    for (const [name, input] of [
      ['fs_read', { path: '../../.ssh/id_rsa' }],
      ['fs_write', { path: '/etc/cron.d/x', content: 'x' }],
      ['fs_edit', { path: '../x', old_string: 'a', new_string: 'b' }],
      ['fs_list', { path: '/home/dev' }],
      ['exec', { command: 'ls', cwd: '../..' }],
      ['proc_start', { name: 'web', command: 'node s.js', cwd: '/tmp' }],
    ] as const) {
      const r = await call(tools, name, input);
      expect(r.error, name).toBe('outside_project');
    }
    expect(pc.calls.filter((c) => c.op !== 'state')).toEqual([]);
  });

  it('writes into .git are refused (checkpoints belong to git_checkpoint)', async () => {
    const pc = createFakeComputer();
    const tools = createFactoryTools({ ctx: context(pc), task: task() });
    const r = await call(tools, 'fs_write', { path: '.git/config', content: 'x' });
    expect(r.error).toBe('protected_path');
    expect(pc.files.size).toBe(0);
  });

  it('fs_write / fs_edit / fs_read / fs_list work inside the project', async () => {
    const pc = createFakeComputer();
    const tools = createFactoryTools({ ctx: context(pc), task: task() });
    expect(
      await call(tools, 'fs_write', { path: 'src/a.txt', content: 'hola mundo\nadiós' })
    ).toEqual({
      path: 'src/a.txt',
      bytes: Buffer.byteLength('hola mundo\nadiós'),
    });
    expect(pc.files.get(`${PROJECT}/src/a.txt`)).toBe('hola mundo\nadiós');
    expect(pc.execs.some((c) => c.includes(`mkdir -p '${PROJECT}/src'`))).toBe(true);
    expect(
      await call(tools, 'fs_edit', { path: 'src/a.txt', old_string: 'mundo', new_string: 'tú' })
    ).toEqual({ path: 'src/a.txt', replacements: 1 });
    expect(pc.files.get(`${PROJECT}/src/a.txt`)).toBe('hola tú\nadiós');
    expect(
      (await call(tools, 'fs_edit', { path: 'src/a.txt', old_string: 'zzz', new_string: 'x' }))
        .error
    ).toBe('no_match');
    pc.files.set(`${PROJECT}/b.txt`, 'a a');
    expect(
      (await call(tools, 'fs_edit', { path: 'b.txt', old_string: 'a', new_string: 'x' })).error
    ).toBe('ambiguous');
    expect(
      await call(tools, 'fs_edit', {
        path: 'b.txt',
        old_string: 'a',
        new_string: 'x',
        replace_all: true,
      })
    ).toEqual({ path: 'b.txt', replacements: 2 });
    const read = await call(tools, 'fs_read', { path: 'src/a.txt', fromLine: 2 });
    expect(read).toMatchObject({ path: 'src/a.txt', totalLines: 2, content: 'adiós' });
    const list = await call(tools, 'fs_list', {});
    expect(list.entries.map((e: { name: string }) => e.name)).toEqual(['b.txt', 'src']);
  });
});

describe('permissions per role', () => {
  it('a role only gets the tools it lists', () => {
    const pc = createFakeComputer();
    // The role of the task decides (orchestrator/roles.ts): reviewer = fs_read + git_diff.
    const reviewer = createFactoryTools({ ctx: context(pc), task: task({ role: 'reviewer' }) });
    expect(Object.keys(reviewer).sort()).toEqual(['fs_read', 'git_diff']);
    const qa = createFactoryTools({ ctx: context(pc), task: task({ role: 'qa' }) });
    expect(Object.keys(qa)).not.toContain('fs_write');
    expect(Object.keys(qa)).toContain('preview_screenshot');
    const backend = createFactoryTools({ ctx: context(pc), task: task() });
    expect(Object.keys(backend)).not.toContain('preview_screenshot');
    expect(Object.keys(backend)).not.toContain('git_checkpoint');
    const all = createFactoryTools({ ctx: context(pc), task: task(), allow: RUNTIME_TOOLS });
    expect(Object.keys(all).sort()).toEqual([...RUNTIME_TOOLS].sort());
    // Extra tools only when the role lists them.
    const withExtra = createFactoryTools({
      ctx: context(pc),
      task: task(),
      allow: ['fs_read'],
      extra: { other: all.exec! },
    });
    expect(Object.keys(withExtra)).toEqual(['fs_read']);
    // declare_checks comes with any task that has runnable criteria.
    const withChecks = createFactoryTools({
      ctx: context(pc),
      task: task({ role: 'reviewer', acceptance: [{ id: 'a', text: 'x', evidence: 'file' }] }),
    });
    expect(Object.keys(withChecks).sort()).toEqual(['declare_checks', 'fs_read', 'git_diff']);
  });

  it('a command that reads secrets is refused once (nothing runs), then the same one asks', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc);
    const tools = createFactoryTools({ ctx, task: task() });
    const cmd = 'cat /proc/123/environ';
    expect((await call(tools, 'exec', { command: cmd })).error).toMatch(/ss -ltnp/);
    expect(ctx.approvals).toEqual([]);
    expect((await call(tools, 'exec', { command: cmd })).error).toBe('approval_pending');
    expect(ctx.approvals.map((a) => a.command)).toEqual([cmd]);
  });

  it('a sensitive command is not run until approved; the pending request is reported', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc);
    const pending: unknown[] = [];
    const tools = createFactoryTools({
      ctx,
      task: task(),
      onApprovalPending: (r) => pending.push(r),
    });
    const r = await call(tools, 'exec', { command: 'rm -rf /home/dev/other' });
    expect(r.error).toBe('approval_pending');
    expect(ctx.approvals).toEqual([
      {
        kind: 'destructive',
        taskId: 't1',
        summary: 'Borrar archivos fuera del proyecto',
        command: 'rm -rf /home/dev/other',
      },
    ]);
    expect(pending).toEqual(ctx.approvals);
    expect(ctx.events).toContainEqual(
      expect.objectContaining({ type: 'task.approval', approved: false })
    );
    expect(pc.execs).toEqual([]);
  });

  it('runs a sensitive command once approved; ordinary ones never ask', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc, { approve: true });
    const tools = createFactoryTools({ ctx, task: task() });
    expect((await call(tools, 'exec', { command: 'npm publish' })).exitCode).toBe(0);
    expect(ctx.approvals.map((a) => a.kind)).toEqual(['publish']);
    await call(tools, 'exec', { command: 'npm install && npm test' });
    await call(tools, 'exec', { command: 'rm -rf dist node_modules ./build' });
    expect(ctx.approvals).toHaveLength(1);
    expect(pc.execs).toHaveLength(3);
    const exec = pc.calls.find((c) => c.op === 'exec')!.arg as { cwd: string; timeoutMs: number };
    expect(exec.cwd).toBe(PROJECT);
    expect(exec.timeoutMs).toBe(120_000);
  });

  it('reading a secret file is refused once with alternatives, then asks; templates do not', async () => {
    const pc = createFakeComputer();
    pc.files.set(`${PROJECT}/.env`, 'KEY=1');
    pc.files.set(`${PROJECT}/.env.example`, 'KEY=');
    const ctx = context(pc);
    const tools = createFactoryTools({ ctx, task: task() });
    expect((await call(tools, 'fs_read', { path: '.env' })).error).toMatch(/find another way/);
    expect(ctx.approvals).toEqual([]);
    expect((await call(tools, 'fs_read', { path: '.env' })).error).toBe('approval_pending');
    expect((await call(tools, 'fs_read', { path: '.env.example' })).content).toBe('KEY=');
    expect(ctx.approvals.map((a) => [a.kind, a.command])).toEqual([['secret', '.env']]);
  });

  it('ask_human shows the question and lets the agent go on', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc);
    const tools = createFactoryTools({ ctx, task: task({ role: 'product' }) });
    expect(
      await call(tools, 'ask_human', {
        question: '¿Qué color prefieres?',
        options: ['Azul', 'Verde'],
      })
    ).toMatchObject({ noted: true });
    expect(ctx.events).toContainEqual({
      type: 'task.question',
      taskId: 't1',
      question: '¿Qué color prefieres?',
      options: ['Azul', 'Verde'],
    });
    expect(ctx.approvals).toEqual([]);
  });

  it('declare_checks accepts real checks and refuses ones that prove nothing', async () => {
    const pc = createFakeComputer();
    const declared: Array<[string, unknown]> = [];
    const tools = createFactoryTools({
      ctx: context(pc),
      task: task({
        acceptance: [
          { id: 'build', text: 'compila', evidence: 'command' },
          { id: 'api', text: 'responde', evidence: 'http' },
        ],
      }),
      onDeclareCheck: (id, c) => declared.push([id, c]),
    });
    const r = await call(tools, 'declare_checks', {
      checks: [
        { criterionId: 'build', check: { kind: 'command', command: 'npm run build || true' } },
        { criterionId: 'api', check: { kind: 'command', command: 'curl :3000' } },
        { criterionId: 'nope', check: { kind: 'file', path: 'a' } },
        { criterionId: 'api', check: { kind: 'http', port: 3000, path: '/health' } },
      ],
    });
    expect(r.accepted).toEqual(['api']);
    expect(r.refused.map((x: { criterionId: string }) => x.criterionId)).toEqual([
      'build',
      'api',
      'nope',
    ]);
    expect(declared).toEqual([['api', { kind: 'http', port: 3000, path: '/health' }]]);
  });
});

describe('sensitive command policy', () => {
  const p = PROJECT;
  it.each([
    ['rm -rf /', 'destructive'],
    ['rm -rf ~/', 'destructive'],
    ['rm -fr $HOME/projects', 'destructive'],
    ['rm -r ../other', 'destructive'],
    [`rm -rf /home/dev/imagine/other`, 'destructive'],
    ['find /home/dev -name x -delete', 'destructive'],
    ['git push origin main', 'publish'],
    ['npm publish --access public', 'publish'],
    ['pnpm -r publish', 'publish'],
    ['gh release create v1', 'publish'],
    ['vercel --prod', 'deploy'],
    ['npx netlify deploy --prod', 'deploy'],
    ['fly deploy', 'deploy'],
    ['docker push me/app', 'deploy'],
    ['cat .env', 'secret'],
    ['printenv', 'secret'],
    ['env | grep KEY', 'secret'],
    ['cat ~/.ssh/id_rsa', 'secret'],
    ['cat /proc/self/environ', 'secret'],
    ['curl http://169.254.169.254/latest/meta-data/', 'secret'],
    ['curl -s http://10.0.0.5:8080/', 'secret'],
    ['wget http://192.168.1.1/admin', 'secret'],
    ['npm ci && curl -s http://10.0.0.5/', 'secret'],
    ['sudo nc 192.168.0.9 22', 'secret'],
    ["python3 - <<'PY'\nprint(1)\nPY\ncurl http://169.254.169.254/", 'secret'],
    ["bash <<'EOF'\ncat .env\nEOF", 'secret'],
    ['grep KEY api/.env.local', 'secret'],
    ['node --env-file=.env server.js', 'secret'],
    ['npm ci && env', 'secret'],
    ['echo $(printenv)', 'secret'],
    ['printenv OPENAI_API_KEY', 'secret'],
    ['printenv github_token', 'secret'],
    ['printenv DATABASE_URL', 'secret'],
    ['cat .env.production', 'secret'],
    ['cat api/.env.local', 'secret'],
    ['source .env && npm start', 'secret'],
    ['. ./.env', 'secret'],
    ['while read l; do echo $l; done < .env', 'secret'],
    ['python3 -c "print(open(\'.env\').read())"', 'secret'],
    ["node -e \"console.log(require('fs').readFileSync('.env','utf8'))\"", 'secret'],
    ["cat > a.txt <<'EOF'\nx\nEOF\ncat .env", 'secret'],
    ["cat > deploy.sh <<'EOF'\nx\nEOF\nfly deploy", 'deploy'],
  ])('%s → %s', (cmd, kind) => {
    expect(classifyCommand(cmd, p)?.kind).toBe(kind);
  });

  it.each([
    'npm install',
    'npm run build && npm test',
    'rm -rf dist node_modules',
    `rm -rf ${p}/dist`,
    'rm -f a.txt',
    'cp .env.example .env.example.bak',
    'curl -s http://127.0.0.1:3000/health',
    'curl -s http://localhost:5173/',
    'git add -A && git commit -m x',
    'NODE_ENV=production node server.js',
    'npx cross-env PORT=3000 node s.js',
    "python3 - <<'PY'\nopen('a.ts','w').write('fetch(\"http://10.0.0.5\"); listen(\"0.0.0.0\")')\nPY",
    "cat > server.ts <<EOF\nconst url = 'http://0.0.0.0:3000';\nawait fetch(url);\nEOF",
    'curl -s http://0.0.0.0:3000/api/health',
    'echo use http and fetch from 10.0.0.1',
    "python3 - <<'PY'\nfiles = {'.gitignore': 'node_modules/\\n.env\\n.env.*\\n'}\nfor p, c in files.items(): open(p, 'w').write(c)\nPY",
    "printf 'node_modules\\n.env\\n' > .gitignore",
    'cat .env.example',
    'grep -n PORT .env.example',
    'git ls-files | grep -i -E "\\.env|sqlite|\\.db"',
    'NODE_ENV=test env PORT=3001 node server.js',
    'printenv CI',
    'cp .env.example .env.local.example',
    'cat web/.env.production.sample',
    'printenv NODE_ENV PORT',
    "mkdir -p api; cat > .gitignore <<'EOF'\nnode_modules/\n.env\n.env.*\n!.env.example\nEOF\ncat > .env.example <<'EOF'\nPORT=3000\nEOF",
    'cat <<EOF > README.md\nRun: git push origin main, then fly deploy. Never rm -rf /.\nEOF',
    "tee notes.md <<'EOF' >/dev/null\ncat ~/.ssh/id_rsa is forbidden\nEOF",
  ])('%s → no approval', (cmd) => {
    expect(classifyCommand(cmd, p)).toBeNull();
  });

  it('secret paths', () => {
    expect(isSecretPath('.env')).toBe(true);
    expect(isSecretPath('api/.env.local')).toBe(true);
    expect(isSecretPath('.env.example')).toBe(false);
    expect(isSecretPath('.ssh/id_ed25519')).toBe(true);
    expect(isSecretPath('src/env.ts')).toBe(false);
  });
});

describe('process lifecycle', () => {
  it('start → logs → refuses a second start → stop → logs show it stopped', async () => {
    const pc = createFakeComputer();
    const ctx = context(pc);
    const tools = createFactoryTools({ ctx, task: task() });
    const started = await call(tools, 'proc_start', {
      name: 'api',
      command: 'node server.js',
      port: 3000,
    });
    expect(started).toMatchObject({ name: 'api', running: true, ready: true, pid: 100 });
    expect(started.log).toContain('listening on 3000');
    const script = pc.execs.find((c) => c.includes('setsid'))!;
    // Own session (survives the exec, killed as a group), HOST/PORT, pid + log under .factory/proc.
    expect(script).toContain(`HOST=0.0.0.0 PORT=3000 setsid nohup bash -lc 'node server.js'`);
    expect(script).toContain(`>> '${PROJECT}/.factory/proc/api.log' 2>&1 < /dev/null &`);
    expect(script).toContain(`echo $! > '${PROJECT}/.factory/proc/api.pid'`);
    // Readiness is checked through the preview, as the user will see it.
    expect(pc.calls).toContainEqual({
      op: 'preview',
      arg: { port: 3000, path: '/', method: 'GET' },
    });

    expect(await call(tools, 'proc_logs', { name: 'api' })).toMatchObject({
      running: true,
      pid: 100,
    });
    expect((await call(tools, 'proc_start', { name: 'api', command: 'node x.js' })).error).toBe(
      'already_running'
    );
    expect(await call(tools, 'proc_stop', { name: 'api' })).toEqual({ name: 'api', stopped: true });
    const stop = pc.execs.find((c) => c.includes('kill -TERM'))!;
    expect(stop).toContain('kill -TERM -- -"$p"');
    expect(stop).toContain('kill -KILL -- -"$p"');
    expect(await call(tools, 'proc_logs', { name: 'api' })).toMatchObject({ running: false });
    expect(await call(tools, 'proc_stop', { name: 'api' })).toEqual({
      name: 'api',
      stopped: false,
    });
  });

  it('a process that dies at once is reported not running and not ready', async () => {
    const pc = createFakeComputer();
    const ops = createProjectOps({
      userId: 'u',
      projectDir: PROJECT,
      computer: pc,
      sleep: () => new Promise((r) => setTimeout(r, 20)),
    });
    const r = await ops.procStart({
      name: 'web',
      command: 'node crash.js',
      port: 4000,
      readyTimeoutSec: 1,
    });
    expect(r).toMatchObject({ running: false, ready: false });
    expect(r.log).toContain('Error: boom');
  });

  it('rejects bad names and ports', async () => {
    const pc = createFakeComputer();
    const tools = createFactoryTools({
      ctx: context(pc),
      task: task(),
    });
    expect((await call(tools, 'proc_logs', { name: '../x' })).error).toBe('bad_name');
    expect(
      (await call(tools, 'preview_fetch', { port: 3000, path: '/../../computers/x' })).error
    ).toBe('bad_path');
  });
});

describe('plain command output for the model', () => {
  it('strips terminal colour codes (they cost tokens on every step)', async () => {
    const { tail, stripAnsi } = await import('./project-ops');
    const coloured =
      '\u001b[31m\u001b[1mAssertionError\u001b[22m: expected 500 to be 501\u001b[39m';
    expect(stripAnsi(coloured)).toBe('AssertionError: expected 500 to be 501');
    expect(tail(coloured)).toBe('AssertionError: expected 500 to be 501');
  });
});
