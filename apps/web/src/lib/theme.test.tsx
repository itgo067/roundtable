import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import {
  applyThemePref,
  bindThemeToUser,
  nextThemePref,
  readThemePref,
  resolveTheme,
} from './theme';
import { ThemeControl } from '../components/shell/UserMenu';
import '../i18n';

describe('theme', () => {
  beforeEach(() => {
    localStorage.clear();
    bindThemeToUser(null);
    document.documentElement.removeAttribute('data-theme');
  });

  it('defaults to following the system, resolving to light without a preference', () => {
    expect(readThemePref()).toBe('system');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(nextThemePref('system')).toBe('light');
  });

  it('applies the choice to the root and persists it (system clears storage)', () => {
    applyThemePref('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
    applyThemePref('system');
    expect(localStorage.getItem('theme')).toBeNull();
  });

  it('ThemeControl toggles the theme as a radio group', () => {
    render(<ThemeControl />);
    const dark = screen.getByRole('radio', { name: /dark/i });
    expect(screen.getByRole('radio', { name: /system/i })).toHaveAttribute('aria-checked', 'true');
    act(() => {
      fireEvent.click(dark);
    });
    expect(dark).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
  });

  it('persists the choice per user: each account gets its own theme', () => {
    bindThemeToUser('ana');
    applyThemePref('dark');
    expect(localStorage.getItem('theme:ana')).toBe('dark');
    bindThemeToUser('beto');
    expect(readThemePref()).toBe('system');
    expect(document.documentElement.getAttribute('data-theme')).toBe('system');
    bindThemeToUser('ana');
    expect(readThemePref()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});
