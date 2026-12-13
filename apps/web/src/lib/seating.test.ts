import { describe, it, expect } from 'vitest';
import {
  canHoldCouncil,
  resolveSeats,
  seatCounts,
  seatIdsFor,
  seatModelId,
  seatNames,
  seatNumber,
  seatingOutcome,
} from './seating';

const M = [
  {
    id: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    provider: 'anthropic',
    capabilities: ['text'],
  },
  { id: 'claude-haiku-5', name: 'Claude Haiku 5', provider: 'anthropic', capabilities: ['text'] },
  { id: 'gpt-5', name: 'GPT-5', provider: 'openai', capabilities: ['text'] },
  { id: 'dall-e', name: 'DALL·E', provider: 'openai', capabilities: ['image'] },
];

describe('seating', () => {
  it('resolves seats in order with their fixed voice, dropping unknown keys; a repeated key is the model seated again', () => {
    const seats = resolveSeats(
      ['openai:gpt-5', 'x:gone', 'anthropic:claude-sonnet-4-5', 'openai:gpt-5'],
      M
    );
    expect(seats.map((s) => [s.name, s.voice, s.seatId, s.uid])).toEqual([
      ['GPT-5', 'var(--voice-2)', 'gpt-5', 'openai:gpt-5'],
      ['Claude Sonnet 4.5', 'var(--voice-1)', 'claude-sonnet-4-5', 'anthropic:claude-sonnet-4-5'],
      ['GPT-5', 'var(--voice-2)', 'gpt-5#2', 'openai:gpt-5#2'],
    ]);
  });

  it('seat ids mirror the API: the first seat is the model id, the next ones «#n»', () => {
    expect(seatIdsFor(['a', 'b', 'a', 'a'])).toEqual(['a', 'b', 'a#2', 'a#3']);
    expect(seatModelId('a#3')).toBe('a');
    expect(seatNumber('a#3')).toBe(3);
    expect(seatNumber('a')).toBe(1);
    expect([...seatCounts(['k', 'j', 'k']).entries()]).toEqual([
      ['k', 2],
      ['j', 1],
    ]);
  });

  it('short names use the family unless two seats share it', () => {
    expect(seatNames(resolveSeats(['anthropic:claude-sonnet-4-5', 'openai:gpt-5'], M))).toEqual([
      'Claude',
      'GPT',
    ]);
    expect(
      seatNames(resolveSeats(['anthropic:claude-sonnet-4-5', 'anthropic:claude-haiku-5'], M))
    ).toEqual(['Claude Sonnet 4.5', 'Claude Haiku 5']);
  });

  it('a Council needs two seats: one provider, or one model seated twice, is enough', () => {
    expect(
      canHoldCouncil(resolveSeats(['anthropic:claude-sonnet-4-5', 'anthropic:claude-haiku-5'], M))
    ).toBe(true);
    expect(
      canHoldCouncil(
        resolveSeats(['anthropic:claude-sonnet-4-5', 'anthropic:claude-sonnet-4-5'], M)
      )
    ).toBe(true);
    expect(canHoldCouncil(resolveSeats(['anthropic:claude-sonnet-4-5'], M))).toBe(false);
    expect(canHoldCouncil(resolveSeats(['anthropic:claude-sonnet-4-5', 'openai:gpt-5'], M))).toBe(
      true
    );
  });

  it('none → Automatic, one → Single with it fixed, two or more → the chosen mode', () => {
    expect(seatingOutcome([], 'council')).toEqual({
      mode: 'single',
      selectedModel: null,
      seats: [],
    });
    expect(seatingOutcome(['openai:gpt-5'], 'mixin')).toEqual({
      mode: 'single',
      selectedModel: 'openai:gpt-5',
      seats: [],
    });
    expect(seatingOutcome(['a:1', 'b:2'], 'mixin')).toEqual({
      mode: 'mixin',
      selectedModel: null,
      seats: ['a:1', 'b:2'],
    });
  });
});
