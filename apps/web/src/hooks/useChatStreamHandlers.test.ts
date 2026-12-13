import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import {
  placePreparing,
  placeToolCall,
  useChatStreamHandlers,
  withLiveAssistant,
} from './useChatStreamHandlers';
import type { ChatMessage, CouncilInfo } from '../types/chat';

describe('live tool calls being written (tool.preparing)', () => {
  it('adds a pending record, then fills in the file name by id', () => {
    let calls = placePreparing([], { toolCallId: 'c1', name: 'create_file' });
    expect(calls).toEqual([{ name: 'create_file', id: 'c1', args: {}, preparing: true }]);
    calls = placePreparing(calls, {
      toolCallId: 'c1',
      name: 'create_file',
      filename: 'ensayo.pdf',
      format: 'pdf',
    });
    expect(calls).toEqual([
      {
        name: 'create_file',
        id: 'c1',
        args: { filename: 'ensayo.pdf', format: 'pdf' },
        preparing: true,
      },
    ]);
  });

  it('the real call replaces its preparing record in place (by id, else by name)', () => {
    const before = [
      { name: 'web_search', args: { query: 'x' }, result: { results: [] } },
      { name: 'create_file', id: 'c1', args: { filename: 'a.pdf' }, preparing: true },
    ];
    const byId = placeToolCall(before, {
      name: 'create_file',
      id: 'c1',
      args: { filename: 'a.pdf', content: '…' },
    });
    expect(byId).toHaveLength(2);
    expect(byId[1]).toEqual({
      name: 'create_file',
      id: 'c1',
      args: { filename: 'a.pdf', content: '…' },
    });
    const byName = placeToolCall(before, { name: 'create_file', args: {} });
    expect(byName).toHaveLength(2);
    expect(byName[1]!.preparing).toBeUndefined();
    // No preparing record: appended as before.
    expect(placeToolCall([], { name: 'web_search', args: {} })).toEqual([
      { name: 'web_search', args: {} },
    ]);
  });

  it('a late preparing note never reopens a call that already landed', () => {
    const landed = [{ name: 'create_file', id: 'c1', args: { filename: 'a.pdf' } }];
    expect(placePreparing(landed, { toolCallId: 'c1', name: 'create_file' })).toEqual(landed);
  });

  it('model.selected creates the in-flight assistant message when there is none yet', () => {
    const prev: ChatMessage[] = [{ id: 'u1', role: 'user', content: 'Hola' }];
    const next = withLiveAssistant(prev, (m) => ({ ...m, provider: 'x', model: 'm' }));
    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({ role: 'assistant', content: '', provider: 'x', model: 'm' });
    // An existing in-flight message is updated instead.
    const again = withLiveAssistant(next, (m) => ({ ...m, model: 'm2' }));
    expect(again).toHaveLength(2);
    expect(again[1]!.model).toBe('m2');
  });
});

describe('the Council events (La Ronda)', () => {
  it('keeps whose proposal each vote backed (vote.cast.targetModelId) through the decision', () => {
    let info: CouncilInfo | null = null;
    const setCouncilInfo = vi.fn((u: unknown) => {
      info =
        typeof u === 'function'
          ? (u as (p: CouncilInfo | null) => CouncilInfo | null)(info)
          : (u as CouncilInfo);
    });
    const { result } = renderHook(() =>
      useChatStreamHandlers({
        setMessages: vi.fn(),
        setConversationId: vi.fn(),
        setConversationTitleState: vi.fn(),
        setMultiInfo: vi.fn(),
        setCouncilInfo: setCouncilInfo as never,
        navigate: vi.fn() as never,
        routeConversationId: undefined,
      })
    );
    const on = result.current.onCouncilEvent!;
    const members = [
      { modelId: 'a', provider: 'anthropic', displayName: 'a', color: '' },
      { modelId: 'b', provider: 'openai', displayName: 'b', color: '' },
    ];
    on({ type: 'council.start', members, plannedRounds: 3 });
    on({ type: 'voice.proposal', modelId: 'a', approachLabel: 'A.' });
    on({ type: 'voice.proposal', modelId: 'b', approachLabel: 'B.' });
    on({ type: 'round.start', round: 3, kind: 'vote' });
    on({ type: 'vote.cast', modelId: 'a', vote: 'changed', targetModelId: 'b' });
    on({ type: 'vote.cast', modelId: 'b', vote: 'for', targetModelId: 'b' });
    expect(info!.votes.map((v) => v.targetModelId)).toEqual(['b', 'b']);
    on({ type: 'council.decision', winnerModelId: 'b', tally: { for: 2, total: 2 } });
    expect(info!.votes.map((v) => v.targetModelId)).toEqual(['b', 'b']);
    expect(info!.winnerModelId).toBe('b');
  });
});
