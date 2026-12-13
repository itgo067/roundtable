import { describe, it, expect } from 'vitest';
import {
  PROVIDER_GUIDES,
  apiKeyPlaceholder,
  getProviderGuide,
  sortProvidersForOnboarding,
} from './provider-guides';

describe('provider-guides', () => {
  it('every key URL is https', () => {
    for (const [id, guide] of Object.entries(PROVIDER_GUIDES)) {
      if (guide.keyUrl) expect(guide.keyUrl, id).toMatch(/^https:\/\//);
    }
  });

  it('cloud-credential providers have no single-key URL', () => {
    expect(getProviderGuide('amazon-bedrock')?.kind).toBe('cloud');
    expect(getProviderGuide('azure')?.kind).toBe('cloud');
    expect(getProviderGuide('amazon-bedrock')?.keyUrl).toBeUndefined();
  });

  it('getProviderGuide returns null for unknown or empty ids', () => {
    expect(getProviderGuide('nope')).toBeNull();
    expect(getProviderGuide(null)).toBeNull();
    expect(getProviderGuide(undefined)).toBeNull();
  });

  it('sorts recommended first, unknown next, cloud last (stable)', () => {
    const input = [
      { id: 'amazon-bedrock' },
      { id: 'anthropic' },
      { id: 'azure' },
      { id: 'cohere' },
      { id: 'zzz' },
      { id: 'google' },
      { id: 'openai' },
    ];
    expect(sortProvidersForOnboarding(input).map((p) => p.id)).toEqual([
      'google',
      'openai',
      'anthropic',
      'cohere',
      'zzz',
      'amazon-bedrock',
      'azure',
    ]);
  });

  it('does not mutate the input array', () => {
    const input = [{ id: 'azure' }, { id: 'google' }];
    sortProvidersForOnboarding(input);
    expect(input.map((p) => p.id)).toEqual(['azure', 'google']);
  });

  it('apiKeyPlaceholder uses the known prefix or a neutral fallback', () => {
    expect(apiKeyPlaceholder('anthropic')).toBe('sk-ant-…');
    expect(apiKeyPlaceholder('mistral')).toBe('…');
    expect(apiKeyPlaceholder('unknown')).toBe('…');
  });
});
