import { describe, it, expect } from 'vitest';
import { pairToolResult, settleToolCalls, type ToolCallEntry } from './tool-call-log';

describe('tool call log', () => {
  it('pairs results FIFO so parallel calls of the same tool each get theirs', () => {
    const calls: ToolCallEntry[] = [
      { name: 'web_search', args: { query: 'a' } },
      { name: 'web_search', args: { query: 'b' } },
      { name: 'todo_write', args: {} },
    ];
    pairToolResult(calls, 'web_search', { results: ['A'] });
    pairToolResult(calls, 'web_search', { results: ['B'] });
    expect(calls.map((c) => c.result)).toEqual([{ results: ['A'] }, { results: ['B'] }, undefined]);
  });

  it('records a result without a call, and lets a late duplicate replace the newest', () => {
    const calls: ToolCallEntry[] = [];
    pairToolResult(calls, 'create_file', { id: 'f1' });
    expect(calls).toEqual([{ name: 'create_file', result: { id: 'f1' } }]);
    pairToolResult(calls, 'create_file', { id: 'f2' });
    expect(calls).toEqual([{ name: 'create_file', result: { id: 'f2' } }]);
  });

  it('settles every call still waiting when the turn ends (finished, aborted, failed)', () => {
    const make = (): ToolCallEntry[] => [
      { name: 'web_search', args: {}, result: { results: [] } },
      { name: 'web_search', args: {} },
    ];
    expect(settleToolCalls(make(), 'incomplete')[1]!.result).toEqual({ status: 'incomplete' });
    expect(settleToolCalls(make(), 'aborted')[1]!.result).toEqual({ status: 'aborted' });
    expect(settleToolCalls(make(), 'failed')[1]!.result).toEqual({ status: 'error' });
    // Finished calls keep their result.
    expect(settleToolCalls(make(), 'failed')[0]!.result).toEqual({ results: [] });
  });

  it('times each call from its start to its result («Cómo se hizo»)', () => {
    const calls: ToolCallEntry[] = [{ name: 'web_search', args: {}, at: Date.now() - 1200 }];
    pairToolResult(calls, 'web_search', { results: [] });
    expect(calls[0]!.ms).toBeGreaterThanOrEqual(1200);
    // A call without a start time is paired as before, without a duration.
    const old: ToolCallEntry[] = [{ name: 'x' }];
    pairToolResult(old, 'x', 1);
    expect(old[0]).toEqual({ name: 'x', result: 1 });
  });
});
