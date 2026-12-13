import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHostManager } from './host.mjs';

const make = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-host-'));
  const config = {
    port: 3999,
    hostRoot: root,
    hostUsers: ['owner'],
    execDefaultMs: 10_000,
    execMaxMs: 20_000,
    execMaxOutputBytes: 64 * 1024,
    fileMaxBytes: 1024 * 1024,
  };
  return { root, m: createHostManager({ config }) };
};

test('serves only the owner accounts; this machine is always on and never wiped', async () => {
  const { m } = make();
  assert.deepEqual(await m.state('owner'), { userId: 'owner', state: 'running', plan: null });
  await assert.rejects(m.state('someone-else'), /not_this_machine/);
  await assert.rejects(m.exec('someone-else', { command: 'echo hi' }), /not_this_machine/);
  await assert.rejects(m.remove('owner'), /host_computer/);
});

test('the computer home (/home/dev) is the root, in paths and in commands', async () => {
  const { root, m } = make();
  fs.mkdirSync(path.join(root, 'imagine', 'p1'), { recursive: true });
  await m.writeFile('owner', '/home/dev/imagine/p1/a.txt', Buffer.from('hola'));
  assert.equal(fs.readFileSync(path.join(root, 'imagine', 'p1', 'a.txt'), 'utf8'), 'hola');
  const r = await m.exec('owner', { command: 'cat /home/dev/imagine/p1/a.txt; echo; pwd', cwd: '/home/dev/imagine/p1' });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout.split('\n')[0], 'hola');
  assert.equal(fs.realpathSync(r.stdout.split('\n')[1]), fs.realpathSync(path.join(root, 'imagine', 'p1')));
  const file = await m.readFile('owner', '/home/dev/imagine/p1/a.txt');
  assert.equal(file.path, '/home/dev/imagine/p1/a.txt');
  assert.equal(file.data.toString(), 'hola');
  const list = await m.listDir('owner', '/home/dev/imagine/p1');
  assert.deepEqual(list.entries.map((e) => [e.name, e.type]), [['a.txt', 'file']]);
});

test('paths outside the root are refused', async () => {
  const { m } = make();
  await assert.rejects(m.readFile('owner', '/home/dev/../../etc/passwd'), /outside_home/);
  await assert.rejects(m.readFile('owner', '/home/other/x'), /outside_home/);
  await assert.rejects(m.readFile('owner', '/etc/passwd'), /outside_home/);
});

test('a command past its time is killed with everything it started', async () => {
  const { m } = make();
  const r = await m.exec('owner', { command: 'sleep 5 & sleep 5; echo never', timeoutMs: 300 });
  assert.equal(r.timedOut, true);
  assert.ok(!r.stdout.includes('never'));
});

test('setsid works (native or the shim), so servers get their own process group', async () => {
  const { m } = make();
  const r = await m.exec('owner', { command: 'setsid sh -c "echo grouped"' });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout.trim(), 'grouped');
});

test('preview goes to this machine', async () => {
  const { m } = make();
  assert.deepEqual(await m.previewTarget('owner', 5173), { host: '127.0.0.1', port: 5173 });
  await assert.rejects(m.previewTarget('owner', 22), /bad_port/);
});
