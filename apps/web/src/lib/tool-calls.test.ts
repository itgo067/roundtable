import { describe, it, expect } from 'vitest';
import { pairToolResult, settleToolCalls } from './tool-calls';
import type { ToolCallRecord } from '../types/chat';

describe('tool calls of a turn', () => {
  it('pairs parallel results FIFO, one per call', () => {
    let calls: ToolCallRecord[] = [
      { name: 'web_search', args: { query: 'a' } },
      { name: 'web_search', args: { query: 'b' } },
    ];
    calls = pairToolResult(calls, 'web_search', { results: ['A'] });
    calls = pairToolResult(calls, 'web_search', { results: ['B'] });
    expect(calls.map((c) => c.result)).toEqual([{ results: ['A'] }, { results: ['B'] }]);
  });

  it('settles calls without a result once the turn is not running', () => {
    const settled = settleToolCalls([
      { name: 'web_search', args: {}, result: { results: [] } },
      { name: 'web_search', args: {} },
    ]);
    expect(settled[0]!.result).toEqual({ results: [] });
    expect(settled[1]!.result).toEqual({ status: 'incomplete' });
  });
});
