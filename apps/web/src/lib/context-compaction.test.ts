import { describe, it, expect } from 'vitest';
import { markSummarizedBefore } from './context-compaction';
import { parseAgentEvent } from '../hooks/useSSE';
import type { ChatMessage } from '../types/chat';

const msgs = (n: number): ChatMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i),
    role: i % 2 ? 'assistant' : 'user',
    content: `m${i}`,
  }));

describe('markSummarizedBefore', () => {
  it('marks exactly the first verbatim message', () => {
    const out = markSummarizedBefore(msgs(6), 4);
    expect(out.map((m) => Boolean(m.summarizedBefore))).toEqual([
      false,
      false,
      false,
      false,
      true,
      false,
    ]);
  });

  it('moves the marker on a later compaction and clears it on 0', () => {
    const once = markSummarizedBefore(msgs(8), 2);
    const twice = markSummarizedBefore(once, 6);
    expect(twice.findIndex((m) => m.summarizedBefore)).toBe(6);
    expect(twice.filter((m) => m.summarizedBefore)).toHaveLength(1);
    expect(markSummarizedBefore(twice, 0).some((m) => m.summarizedBefore)).toBe(false);
  });

  it('returns the same array when nothing changes', () => {
    const list = msgs(3);
    expect(markSummarizedBefore(list, 0)).toBe(list);
  });
});

describe('parseAgentEvent', () => {
  it('parses the agent-core events and ignores the rest', () => {
    expect(parseAgentEvent({ type: 'agent.step', step: 3, maxSteps: 40 })).toEqual({
      type: 'agent.step',
      step: 3,
      maxSteps: 40,
    });
    expect(parseAgentEvent({ type: 'context.compacted', summarizedCount: 12 })).toEqual({
      type: 'context.compacted',
      summarizedCount: 12,
    });
    expect(parseAgentEvent({ type: 'assistant.content', content: 'clean' })).toEqual({
      type: 'assistant.content',
      content: 'clean',
    });
    expect(parseAgentEvent({ type: 'agent.step' })).toBeNull();
    expect(parseAgentEvent({ token: 'x' })).toBeNull();
  });
});
