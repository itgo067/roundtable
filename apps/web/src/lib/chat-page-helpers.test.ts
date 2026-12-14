import { describe, it, expect } from 'vitest';
import { buildGreeting, getMixinEligibleCount } from './chat-page-helpers';

describe('buildGreeting (Capability 9)', () => {
  it('profileLoading=true: returns just the prefix, ignoring name and incognito', () => {
    expect(buildGreeting('Good morning', 'Elias', true, false)).toBe('Good morning');
    expect(buildGreeting('Good morning', 'Elias', true, true)).toBe('Good morning');
  });

  it('incognito=true: returns just the prefix, ignoring name', () => {
    expect(buildGreeting('Good morning', 'Elias', false, true)).toBe('Good morning');
  });

  it('normal + non-empty name: returns "prefix, name"', () => {
    expect(buildGreeting('Good morning', 'Elias', false, false)).toBe('Good morning, Elias');
  });

  it('normal + empty name: returns just the prefix', () => {
    expect(buildGreeting('Good morning', '', false, false)).toBe('Good morning');
  });

  it("preserves the prefix verbatim (time-of-day is the caller's responsibility)", () => {
    expect(buildGreeting('Buenos días', 'Carlos', false, true)).toBe('Buenos días');
  });
});

describe('getMixinEligibleCount', () => {
  it('counts only chat-capable models for the Mixing notice', () => {
    expect(
      getMixinEligibleCount([
        { capabilities: ['text', 'image'] },
        { capabilities: ['image'] },
        { capabilities: undefined },
      ])
    ).toBe(2);
  });
});
