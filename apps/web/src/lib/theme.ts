import { useCallback, useEffect, useState } from 'react';
import { storage } from './storage';

/**
 * Theme preference. `system` follows the OS (light when it has no
 * preference, and it is the default); `light` / `dark` are explicit choices,
 * persisted per user: `theme:<user>` holds each account's choice and `theme`
 * mirrors the active one so index.html can apply it before first paint. The
 * root's `data-theme` attribute drives the brand tokens
 * (packages/brand/tokens.css).
 */
export type ThemePref = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'theme';
export const THEME_CHANGED_EVENT = 'r8e:theme-changed';

let boundUser: string | null = null;

const userKey = (user: string) => `${THEME_STORAGE_KEY}:${user}`;
const asPref = (raw: string | null): ThemePref =>
  raw === 'light' || raw === 'dark' ? raw : 'system';

export function readThemePref(): ThemePref {
  return asPref(storage.get(boundUser ? userKey(boundUser) : THEME_STORAGE_KEY));
}

/**
 * Scopes the preference to the signed-in user and applies theirs. A user
 * without a saved choice inherits nothing from a previous account on the same
 * browser: they start on «Sistema».
 */
export function bindThemeToUser(user: string | null): void {
  boundUser = user;
  if (!user) return;
  applyThemePref(asPref(storage.get(userKey(user))));
}

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function resolveTheme(pref: ThemePref, prefersDark = systemPrefersDark()): ResolvedTheme {
  if (pref === 'system') return prefersDark ? 'dark' : 'light';
  return pref;
}

/** Writes the preference to the root element (and storage when persisting). */
export function applyThemePref(pref: ThemePref, persist = true): void {
  document.documentElement.setAttribute('data-theme', pref);
  if (persist) {
    const keys = boundUser ? [THEME_STORAGE_KEY, userKey(boundUser)] : [THEME_STORAGE_KEY];
    for (const key of keys) {
      if (pref === 'system') storage.remove(key);
      else storage.set(key, pref);
    }
  }
  window.dispatchEvent(new CustomEvent(THEME_CHANGED_EVENT, { detail: pref }));
}

/** Next preference for the one-tap toggle: system -> light -> dark -> system. */
export function nextThemePref(pref: ThemePref): ThemePref {
  return pref === 'system' ? 'light' : pref === 'light' ? 'dark' : 'system';
}

/** React binding: current preference, the resolved theme and a setter. */
export function useTheme() {
  const [pref, setPrefState] = useState<ThemePref>(readThemePref);
  const [prefersDark, setPrefersDark] = useState<boolean>(systemPrefersDark);

  useEffect(() => {
    const onChange = (e: Event) => setPrefState((e as CustomEvent<ThemePref>).detail);
    window.addEventListener(THEME_CHANGED_EVENT, onChange);
    let mql: MediaQueryList | null = null;
    const onMql = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    try {
      mql = window.matchMedia('(prefers-color-scheme: dark)');
      mql.addEventListener?.('change', onMql);
    } catch {
      mql = null;
    }
    return () => {
      window.removeEventListener(THEME_CHANGED_EVENT, onChange);
      mql?.removeEventListener?.('change', onMql);
    };
  }, []);

  const setPref = useCallback((next: ThemePref) => {
    setPrefState(next);
    applyThemePref(next);
  }, []);

  return { pref, resolved: resolveTheme(pref, prefersDark), setPref };
}
