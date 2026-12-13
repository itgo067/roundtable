import { describe, it, expect } from 'vitest';
import { IMAGINE_TEAM_VOICES, familyName, roleVoice, voiceIndex, voiceOf } from './voices';

describe('voices: fixed per model family', () => {
  it.each([
    [{ id: 'claude-sonnet-4-5', provider: 'anthropic' }, 0],
    [{ id: 'gpt-5', provider: 'openai' }, 1],
    [{ id: 'o3-mini', provider: 'openai' }, 1],
    [{ id: 'gemini-2.5-pro', provider: 'google' }, 2],
    [{ id: 'llama-4-maverick', provider: 'groq' }, 3],
    [{ id: 'deepseek-chat', provider: 'deepseek' }, 4],
  ])('%o → voice %i', (m, v) => expect(voiceIndex(m)).toBe(v));

  it('the model decides before its provider (Llama on Groq, DeepSeek on OpenRouter)', () => {
    expect(voiceIndex({ id: 'meta-llama/llama-3.3-70b', provider: 'openrouter' })).toBe(3);
    expect(voiceIndex({ id: 'deepseek/deepseek-r1', provider: 'openrouter' })).toBe(4);
  });

  it('falls back to the provider, then cycles by name, always the same', () => {
    expect(voiceIndex({ id: 'x-1', provider: 'anthropic' })).toBe(0);
    const a = voiceIndex({ name: 'Mistral Large', provider: 'mistral' });
    expect(voiceIndex({ name: 'Mistral Large', provider: 'mistral' })).toBe(a);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(5);
  });

  it('never depends on seat order', () => {
    const seats = ['gemini-2.5-pro', 'claude-opus-4', 'gpt-5'].map((id) => voiceOf({ id }));
    expect(seats).toEqual(['var(--voice-3)', 'var(--voice-1)', 'var(--voice-2)']);
  });

  it('Imagine roles keep their voice: Planifica 1, Diseña 4, Construye 2, Revisa 3, Publica 5', () => {
    expect(roleVoice('plan')).toBe('var(--voice-1)');
    expect(roleVoice('design')).toBe('var(--voice-4)');
    expect(IMAGINE_TEAM_VOICES).toEqual([
      'var(--voice-1)',
      'var(--voice-4)',
      'var(--voice-2)',
      'var(--voice-3)',
      'var(--voice-5)',
    ]);
  });

  it('short family names for compact labels', () => {
    expect(familyName({ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' })).toBe('Claude');
    expect(familyName({ id: 'gpt-5' })).toBe('GPT');
    expect(familyName({ id: 'mistral-large', name: 'Mistral Large' })).toBe('Mistral Large');
  });
});
