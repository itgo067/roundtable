import { describe, expect, it } from 'vitest';
import { modelTraits, prettyModelId, providerName } from './model-labels';
import { usageModelName } from './usage-helpers';

describe('prettyModelId', () => {
  it('turns raw ids into catalog-like names, never the raw id', () => {
    expect(prettyModelId('claude-sonnet-4-5')).toBe('Claude Sonnet 4.5');
    expect(prettyModelId('gpt-4o')).toBe('GPT-4o');
    expect(prettyModelId('gpt-4o-mini')).toBe('GPT-4o mini');
    expect(prettyModelId('gemini-2.5-pro')).toBe('Gemini 2.5 Pro');
    expect(prettyModelId('openai:gpt-5')).toBe('GPT-5');
    expect(prettyModelId('meta-llama/llama-4-maverick')).toBe('Llama 4 Maverick');
  });
});

describe('usageModelName (Ajustes → Uso)', () => {
  it('uses a real display name, else the readable id; Council and Mixing have none', () => {
    const row = (providerId: string, modelId: string, displayName: string) => ({
      providerId,
      modelId,
      displayName,
    });
    expect(usageModelName(row('anthropic', 'claude-haiku-4-5', 'claude-haiku-4-5'))).toBe(
      'Claude Haiku 4.5'
    );
    expect(usageModelName(row('openai', 'gpt-4o', 'GPT-4o'))).toBe('GPT-4o');
    expect(usageModelName(row('council', 'council', 'council'))).toBe(null);
    expect(usageModelName(row('mixin', 'gpt-5', ''))).toBe(null);
  });
});

describe('modelTraits', () => {
  it('humanizes the catalog shorthand', () => {
    expect(modelTraits('text + image + reasoning + tools, 1M context')).toEqual({
      traits: ['images', 'reasoning', 'tools', 'veryLongContext'],
      rest: null,
    });
  });

  it('maps context sizes to long / very long, and drops short ones', () => {
    expect(modelTraits('text, 200K context').traits).toEqual(['longContext']);
    expect(modelTraits('text + tools, 32K context').traits).toEqual(['tools']);
    expect(modelTraits('text, 2M context').traits).toEqual(['veryLongContext']);
  });

  it('reads pdf and audio, and merges the capability list without duplicates', () => {
    expect(modelTraits('text + pdf + audio', ['image', 'pdf']).traits).toEqual([
      'images',
      'pdf',
      'audio',
    ]);
  });

  it('keeps a human description untouched', () => {
    expect(modelTraits('Fast and cheap for everyday tasks')).toEqual({
      traits: [],
      rest: 'Fast and cheap for everyday tasks',
    });
    expect(modelTraits('')).toEqual({ traits: [], rest: null });
    expect(modelTraits(undefined)).toEqual({ traits: [], rest: null });
  });
});

describe('providerName', () => {
  it('uses brand names, the catalog first, and title-cases unknown ids', () => {
    expect(providerName('deepseek')).toBe('DeepSeek');
    expect(providerName('openai')).toBe('OpenAI');
    expect(providerName('my-gateway')).toBe('My Gateway');
    expect(providerName('deepseek', new Map([['deepseek', 'DeepSeek AI']]))).toBe('DeepSeek AI');
    expect(providerName(null)).toBe('');
  });
});
