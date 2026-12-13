import { describe, expect, it } from 'vitest';
import { CLI_AGENTS, type ParseState } from './cli-agents';

const run = (id: 'claude-code' | 'codex', lines: unknown[]) => {
  const state: ParseState = { lastText: '' };
  return lines.flatMap((l) => CLI_AGENTS[id].parse(JSON.stringify(l), state));
};

describe('Claude Code adapter (stream-json)', () => {
  it('maps steps, tools, text and the final result', () => {
    const events = run('claude-code', [
      { type: 'system', subtype: 'init' },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'a.ts' } }] },
      },
      { type: 'user', message: { content: [{ type: 'tool_result' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Listo.' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: 'Listo.' },
    ]);
    expect(events).toEqual([
      { kind: 'step' },
      { kind: 'tool', tool: 'Write', input: { file_path: 'a.ts' } },
      { kind: 'step' },
      { kind: 'text', text: 'Listo.' },
      { kind: 'result', ok: true, text: 'Listo.' },
    ]);
  });

  it('an error result (no session, limit reached) is a failure with its message', () => {
    const [r] = run('claude-code', [
      {
        type: 'result',
        subtype: 'success',
        is_error: true,
        result: 'Invalid API key · Please run /login',
      },
    ]);
    expect(r).toEqual({
      kind: 'result',
      ok: false,
      text: 'Invalid API key · Please run /login',
      error: 'Invalid API key · Please run /login',
    });
  });

  it('ignores lines that are not JSON', () => {
    expect(CLI_AGENTS['claude-code'].parse('warning: something', { lastText: '' })).toEqual([]);
  });

  it('signed in only when its status says loggedIn', () => {
    expect(CLI_AGENTS['claude-code'].signedIn('{"loggedIn":true,"authMethod":"claude.ai"}')).toBe(
      true
    );
    expect(CLI_AGENTS['claude-code'].signedIn('{"loggedIn":false}')).toBe(false);
    expect(CLI_AGENTS['claude-code'].signedIn('command not found')).toBe(false);
  });

  it('runs headless with edits allowed and publishing/secrets denied', () => {
    const cmd = CLI_AGENTS['claude-code'].command('/p/.factory/agent/t1.prompt', '/p');
    expect(cmd).toContain('claude -p --output-format stream-json --verbose');
    expect(cmd).toContain('--permission-mode acceptEdits');
    expect(cmd).toContain("'Bash(git push:*)'");
    expect(cmd).toContain("'Read(./.env)'");
    expect(cmd).toMatch(/< '\/p\/\.factory\/agent\/t1\.prompt'$/);
    expect(cmd).not.toContain('--resume');
    expect(cmd).not.toContain('--model');
  });

  it('resumes a session with the model and effort it is given', () => {
    const cmd = CLI_AGENTS['claude-code'].command('/p/t.prompt', '/p', {
      resume: '8f3ac490-0d62-4a22-8e8a-28bbc23a0b9c',
      model: 'opus',
      effort: 'high',
    });
    expect(cmd).toContain(
      '--resume 8f3ac490-0d62-4a22-8e8a-28bbc23a0b9c --model opus --effort high'
    );
  });

  it('reads the session id and the run usage (cache weighted), with the session cost', () => {
    const sid = '8f3ac490-0d62-4a22-8e8a-28bbc23a0b9c';
    const events = run('claude-code', [
      { type: 'system', subtype: 'init', session_id: sid },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
        session_id: sid,
        total_cost_usd: 0.0061,
        usage: {
          input_tokens: 2,
          cache_creation_input_tokens: 29642,
          cache_read_input_tokens: 12539,
          output_tokens: 251,
        },
      },
    ]);
    expect(events).toEqual([
      { kind: 'session', id: sid },
      { kind: 'session', id: sid },
      // 2 + 1253.9 + 37052.5
      { kind: 'usage', inputTokens: 38309, outputTokens: 251, sessionCostUsd: 0.0061 },
      { kind: 'result', ok: true, text: 'ok' },
    ]);
  });
});

describe('agentTuning (model and effort per role)', () => {
  it('deep roles get the strongest model at high effort; builders a balanced one', async () => {
    const { agentTuning } = await import('./cli-agents');
    expect(agentTuning('claude-code', 'architect')).toEqual({ model: 'opus', effort: 'high' });
    expect(agentTuning('claude-code', 'reviewer')).toEqual({ model: 'opus', effort: 'high' });
    expect(agentTuning('claude-code', 'frontend')).toEqual({ model: 'sonnet', effort: 'medium' });
    // Codex keeps its own configured model.
    expect(agentTuning('codex', 'reviewer')).toEqual({ effort: 'high' });
    expect(agentTuning('codex', 'backend')).toEqual({ effort: 'medium' });
  });
});

describe('Codex adapter (exec --json)', () => {
  it('maps turns, commands, file changes, messages and completion', () => {
    const events = run('codex', [
      { type: 'thread.started' },
      { type: 'turn.started' },
      { type: 'item.completed', item: { type: 'agent_message', text: 'Creo el archivo.' } },
      {
        type: 'item.started',
        item: { type: 'command_execution', command: 'npm test', status: 'in_progress' },
      },
      { type: 'item.completed', item: { type: 'command_execution', exit_code: 0 } },
      { type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'a.ts' }] } },
      { type: 'item.completed', item: { type: 'agent_message', text: 'Hecho.' } },
      { type: 'turn.completed', usage: { input_tokens: 10 } },
    ]);
    expect(events).toEqual([
      { kind: 'step' },
      { kind: 'text', text: 'Creo el archivo.' },
      { kind: 'tool', tool: 'exec', input: { command: 'npm test' } },
      { kind: 'tool', tool: 'fs_write', input: { changes: [{ path: 'a.ts' }] } },
      { kind: 'text', text: 'Hecho.' },
      { kind: 'usage', inputTokens: 10, outputTokens: 0 },
      { kind: 'result', ok: true, text: 'Hecho.' },
    ]);
  });

  it('reads its thread id and the turn usage (cached input at 0.1)', () => {
    const events = run('codex', [
      { type: 'thread.started', thread_id: '01a27175-9caf-7821-a077-5cfb13737df7' },
      {
        type: 'turn.completed',
        usage: { input_tokens: 24756, cached_input_tokens: 8064, output_tokens: 5 },
      },
    ]);
    expect(events).toEqual([
      { kind: 'session', id: '01a27175-9caf-7821-a077-5cfb13737df7' },
      // 24756 − 8064 + 806.4
      { kind: 'usage', inputTokens: 17499, outputTokens: 5 },
      { kind: 'result', ok: true, text: '' },
    ]);
  });

  it('resumes a thread with the same sandbox as config overrides, and takes model and effort', () => {
    expect(
      CLI_AGENTS.codex.command('/p/x.prompt', '/p', {
        resume: '01a27175-9caf-7821-a077-5cfb13737df7',
        effort: 'high',
      })
    ).toBe(
      `codex exec resume --json --skip-git-repo-check -c sandbox_mode='"workspace-write"' -c sandbox_workspace_write.network_access=true -c model_reasoning_effort='"high"' 01a27175-9caf-7821-a077-5cfb13737df7 - < '/p/x.prompt'`
    );
    expect(
      CLI_AGENTS.codex.command('/p/x.prompt', '/p', { model: 'gpt-x', effort: 'medium' })
    ).toBe(
      `codex exec --json --sandbox workspace-write -c sandbox_workspace_write.network_access=true --skip-git-repo-check -m gpt-x -c model_reasoning_effort='"medium"' -C '/p' - < '/p/x.prompt'`
    );
  });

  it('never puts a session id that is not one into the command', () => {
    expect(CLI_AGENTS.codex.command('/p/x.prompt', '/p', { resume: 'x; rm -rf /' })).not.toContain(
      'rm -rf'
    );
  });

  it('a failed turn is a failure with its message', () => {
    const events = run('codex', [
      { type: 'turn.failed', error: { message: 'usage limit reached' } },
    ]);
    expect(events).toEqual([{ kind: 'result', ok: false, text: '', error: 'usage limit reached' }]);
  });

  it('signed in from its status line', () => {
    expect(CLI_AGENTS.codex.signedIn('Logged in using ChatGPT')).toBe(true);
    expect(CLI_AGENTS.codex.signedIn('Not logged in')).toBe(false);
  });

  it('runs in the project with workspace-write sandbox', () => {
    expect(CLI_AGENTS.codex.command('/p/x.prompt', '/p')).toBe(
      "codex exec --json --sandbox workspace-write -c sandbox_workspace_write.network_access=true --skip-git-repo-check -C '/p' - < '/p/x.prompt'"
    );
  });
});

describe('detectAgents', () => {
  it('asks each CLI for its own status; missing ones are not installed', async () => {
    const { detectAgents } = await import('./cli-agents');
    const computer = {
      exec: async (_u: string, i: { command: string }) =>
        i.command.includes('claude auth status')
          ? { exitCode: 0, stdout: '{"loggedIn":true}' }
          : { exitCode: 0, stdout: '__RT_MISSING__\n' },
    };
    expect(await detectAgents(computer as never, 'u1')).toEqual([
      { id: 'claude-code', label: 'Claude Code', installed: true, signedIn: true },
      { id: 'codex', label: 'Codex', installed: false, signedIn: false },
    ]);
  });
});
