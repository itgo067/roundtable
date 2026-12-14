import { describe, it, expect } from 'vitest';
import {
  availableModes,
  findModeSuggestion,
  isSuggestableMode,
  modeFlags,
  modeFromProvider,
  replyMode,
} from './modes';

describe('modes', () => {
  it('hides Imagine unless its feature flag is on', () => {
    expect(availableModes(false)).toEqual(['single', 'mixin', 'council']);
    expect(availableModes(true)).toEqual(['single', 'mixin', 'council', 'imagine']);
  });

  it('maps modes to the chat route flags and back from persisted providers', () => {
    expect(modeFlags('council')).toEqual({ multiMode: true, mixinMode: false });
    expect(modeFlags('mixin')).toEqual({ multiMode: false, mixinMode: true });
    expect(modeFromProvider('consensus')).toBe('council');
    expect(modeFromProvider('mixin')).toBe('mixin');
    expect(modeFromProvider('openai')).toBe('single');
  });

  it('reads the agent suggestion from suggest_mode, respecting the Imagine flag', () => {
    const calls = [
      { name: 'web_search' },
      { name: 'suggest_mode', args: { mode: 'council', reason: 'Decisión importante' } },
    ];
    expect(findModeSuggestion(calls, false)).toEqual({
      mode: 'council',
      reason: 'Decisión importante',
    });
    const imagine = [{ name: 'suggest_mode', args: { mode: 'imagine', reason: 'x' } }];
    expect(findModeSuggestion(imagine, false)).toBeNull();
    expect(findModeSuggestion(imagine, true)?.mode).toBe('imagine');
    expect(isSuggestableMode('single')).toBe(false);
  });
});

describe('internal mode ids never reach the UI', () => {
  it('providerDisplayName turns synthetic ids into the mode name', async () => {
    const { providerDisplayName } = await import('./modes');
    const t = (k: string) =>
      ({ 'app.mode.mixin': 'Mezcla', 'app.mode.council': 'Consejo' })[k] ?? k;
    expect(providerDisplayName('mixin', t)).toBe('Mezcla');
    expect(providerDisplayName('council', t)).toBe('Consejo');
    expect(providerDisplayName('consensus', t)).toBe('Consejo');
    expect(providerDisplayName('openai', t)).toBe('OpenAI');
    expect(providerDisplayName(null, t)).toBe('');
  });

  it('no translation shows "mixin", and Spanish never says "council" / "consensus"', async () => {
    const es = (await import('../i18n/locales/es.json')).default as Record<string, unknown>;
    const en = (await import('../i18n/locales/en.json')).default as Record<string, unknown>;
    const values = (node: unknown): string[] =>
      typeof node === 'string'
        ? [node]
        : node && typeof node === 'object'
          ? Object.values(node).flatMap(values)
          : [];
    for (const v of values(en)) expect(v).not.toMatch(/\bmixin\b/i);
    for (const v of values(es)) expect(v).not.toMatch(/\bmixin\b|\bcouncil\b|\bconsensus\b/i);
  });

  it('a factory reply is Imagine before it has a provider; a bare reply waits', () => {
    expect(replyMode({ imagineFactory: {} })).toBe('imagine');
    expect(replyMode({ provider: '', imagine: {} })).toBe('imagine');
    expect(replyMode({ provider: '' })).toBeNull();
    expect(replyMode({ provider: 'mixin' })).toBe('mixin');
    expect(replyMode({ provider: 'openai' })).toBe('single');
    expect(replyMode(undefined)).toBeNull();
  });
});
