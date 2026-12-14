import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useMesaComposer } from './useMesaComposer';
import { loadMesaComposer, saveMesaComposer, MESA_COMPOSER_MAX } from '../lib/mesa-composer';
import { storage } from '../lib/storage';
import type { ComposerMode } from '../lib/modes';

type P = {
  mesaId: string | null;
  lastMode?: ComposerMode | null;
  lastSeats?: string[];
  historyReady?: boolean;
};

const hook = (initial: P) =>
  renderHook(
    (p: P) =>
      useMesaComposer({
        userId: 'u1',
        mesaId: p.mesaId,
        lastMode: p.lastMode ?? null,
        lastSeats: p.lastSeats,
        historyReady: p.historyReady ?? false,
      }),
    { initialProps: initial }
  );

beforeEach(() => {
  window.localStorage.clear();
  storage.remove('composerMode');
  storage.remove('selectedModel');
});

describe('the composer per open mesa (useMesaComposer)', () => {
  it('the home is the user default; changing it there changes the default', () => {
    storage.set('composerMode', 'mixin');
    const { result } = hook({ mesaId: null });
    expect(result.current.mode).toBe('mixin');
    expect(result.current.own).toBeNull();
    expect(result.current.setOwn).toBeNull();
    act(() => result.current.setMode('council'));
    expect(storage.get('composerMode')).toBe('council');
  });

  it('switching tabs restores each mesa’s mode, fixed model and seats', () => {
    const { result, rerender } = hook({ mesaId: 'a' });
    act(() => result.current.setMode('council'));
    act(() => result.current.setOwn!('council', ['openai:gpt-5', 'anthropic:claude-sonnet-4-5']));
    rerender({ mesaId: 'b' });
    expect(result.current.mode).toBe('single');
    act(() => result.current.setSelectedModel('google:gemini-2.5-pro'));
    rerender({ mesaId: 'a' });
    expect(result.current.mode).toBe('council');
    expect(result.current.own?.council).toEqual(['openai:gpt-5', 'anthropic:claude-sonnet-4-5']);
    rerender({ mesaId: 'b' });
    expect(result.current.selectedModel).toBe('google:gemini-2.5-pro');
    // A mesa's changes never become the default for new mesas.
    expect(storage.get('composerMode')).toBeNull();
    expect(storage.get('selectedModel')).toBeNull();
    rerender({ mesaId: null });
    expect(result.current.mode).toBe('single');
    expect(result.current.selectedModel).toBeNull();
  });

  it('a new mesa created from the home keeps the composer it was sent with', () => {
    const { result, rerender } = hook({ mesaId: null });
    act(() => result.current.setMode('mixin'));
    rerender({ mesaId: 'new1' });
    expect(result.current.mode).toBe('mixin');
    expect(loadMesaComposer('u1', 'new1')?.mode).toBe('mixin');
  });

  it('a mesa never kept here takes the mode and seats of its last turn, once loaded', () => {
    // Opened from Historial or a tab (not created from the home).
    const { result, rerender } = hook({ mesaId: 'other' });
    rerender({ mesaId: 'old', lastMode: 'single', historyReady: false });
    expect(result.current.mode).toBe('single');
    rerender({
      mesaId: 'old',
      lastMode: 'council',
      lastSeats: ['anthropic:claude-haiku-5-5', 'deepseek:deepseek-flash'],
      historyReady: true,
    });
    expect(result.current.mode).toBe('council');
    expect(result.current.own?.council).toEqual([
      'anthropic:claude-haiku-5-5',
      'deepseek:deepseek-flash',
    ]);
  });

  it('a stored mesa wins over its history', () => {
    saveMesaComposer('u1', 'kept', { mode: 'mixin', model: null, mixin: ['a:x', 'b:y'] });
    const { result, rerender } = hook({ mesaId: 'other' });
    rerender({ mesaId: 'kept', lastMode: 'council', historyReady: true });
    expect(result.current.mode).toBe('mixin');
    expect(result.current.own?.mixin).toEqual(['a:x', 'b:y']);
  });
});

describe('lib/mesa-composer', () => {
  it('keeps the most recent mesas only and ignores a broken store', () => {
    for (let i = 0; i < MESA_COMPOSER_MAX + 5; i++)
      saveMesaComposer('u1', `m${i}`, { mode: 'single', model: null });
    expect(loadMesaComposer('u1', 'm0')).toBeNull();
    expect(loadMesaComposer('u1', `m${MESA_COMPOSER_MAX + 4}`)).not.toBeNull();
    window.localStorage.setItem('mesaComposer:u1', '{broken');
    expect(loadMesaComposer('u1', 'm1')).toBeNull();
    window.localStorage.setItem('mesaComposer:u1', JSON.stringify([['x', { mode: 'nope' }]]));
    expect(loadMesaComposer('u1', 'x')).toBeNull();
    expect(loadMesaComposer(null, 'x')).toBeNull();
  });
});
