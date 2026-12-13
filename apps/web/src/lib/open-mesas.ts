import type { ComposerMode } from './modes';
import type { FirmaSeat } from '../components/brand/FirmaDeMesa';
import { isMac } from './keyboard-helpers';

/**
 * Open mesas (MesasAbiertas): the mesas the user has open right now, as tabs
 * in the top bar, in the user's order. ONE is on screen (the route's); the
 * others keep working in the background (closing or leaving a mesa never
 * stops it: only «Detener» does). The list lives in this browser, per user
 * (`localStorage["openMesas:<userId>"]`, every access in try/catch), so it
 * survives reloads. «Todas las mesas» shows the same list as miniatures.
 * Pure helpers here; the React side is `hooks/useOpenMesas.tsx`.
 */

export interface OpenMesa {
  id: string;
  title: string;
  mode: ComposerMode;
  /** Who sat at the mesa and how much (its signature, FirmaDeMesa). */
  seats: FirmaSeat[];
}

export interface OpenMesasState {
  tabs: OpenMesa[];
  /** Mesas closed while they worked: the bell says «Listo» when they finish. */
  background: Array<{ id: string; title: string }>;
}

export const EMPTY: OpenMesasState = { tabs: [], background: [] };

const key = (userId: string) => `openMesas:${userId}`;

/** Reads the user's open mesas (an unreadable or missing store is no tabs). */
export function loadOpenMesas(userId: string | null): OpenMesasState {
  if (!userId) return EMPTY;
  try {
    const raw = window.localStorage.getItem(key(userId));
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as Partial<OpenMesasState>;
    const tabs = Array.isArray(parsed.tabs)
      ? parsed.tabs.filter((t): t is OpenMesa => !!t && typeof t.id === 'string')
      : [];
    const background = Array.isArray(parsed.background)
      ? parsed.background.filter((b) => !!b && typeof b.id === 'string')
      : [];
    return {
      tabs: tabs.map((t) => ({
        id: t.id,
        title: typeof t.title === 'string' ? t.title : '',
        mode: t.mode ?? 'single',
        seats: Array.isArray(t.seats) ? t.seats : [],
      })),
      background,
    };
  } catch {
    return EMPTY;
  }
}

export function saveOpenMesas(userId: string | null, state: OpenMesasState): void {
  if (!userId) return;
  try {
    window.localStorage.setItem(key(userId), JSON.stringify(state));
  } catch {
    // Private mode or quota: the tabs simply do not survive a reload.
  }
}

/** Opens (or updates) a mesa; a new one goes to the end. */
export function openTab(
  s: OpenMesasState,
  mesa: Pick<OpenMesa, 'id'> & Partial<OpenMesa>
): OpenMesasState {
  const at = s.tabs.findIndex((t) => t.id === mesa.id);
  const background = s.background.filter((b) => b.id !== mesa.id);
  if (at === -1) {
    const tab: OpenMesa = {
      id: mesa.id,
      title: mesa.title ?? '',
      mode: mesa.mode ?? 'single',
      seats: mesa.seats ?? [],
    };
    return { tabs: [...s.tabs, tab], background };
  }
  const cur = s.tabs[at]!;
  const next: OpenMesa = {
    ...cur,
    title: mesa.title || cur.title,
    mode: mesa.mode ?? cur.mode,
    seats: mesa.seats && mesa.seats.length > 0 ? mesa.seats : cur.seats,
  };
  const same =
    next.title === cur.title &&
    next.mode === cur.mode &&
    JSON.stringify(next.seats) === JSON.stringify(cur.seats) &&
    background.length === s.background.length;
  if (same) return s;
  const tabs = [...s.tabs];
  tabs[at] = next;
  return { tabs, background };
}

/**
 * Closes a tab. A mesa that was working goes to `background` (the bell
 * reports it). Returns the tab to show next when the closed one was on
 * screen: the one to its right, else to its left, else none (home).
 */
export function closeTab(
  s: OpenMesasState,
  id: string,
  running: boolean
): { state: OpenMesasState; next: string | null } {
  const at = s.tabs.findIndex((t) => t.id === id);
  if (at === -1) return { state: s, next: null };
  const tab = s.tabs[at]!;
  const tabs = s.tabs.filter((t) => t.id !== id);
  const next = tabs[at]?.id ?? tabs[at - 1]?.id ?? null;
  const background = running
    ? [...s.background.filter((b) => b.id !== id), { id, title: tab.title }]
    : s.background;
  return { state: { tabs, background }, next };
}

/** Moves a tab to another position (drag, or ⌘⇧←/→ by one). */
export function moveTab(s: OpenMesasState, id: string, to: number): OpenMesasState {
  const from = s.tabs.findIndex((t) => t.id === id);
  if (from === -1) return s;
  const target = Math.max(0, Math.min(s.tabs.length - 1, to));
  if (target === from) return s;
  const tabs = [...s.tabs];
  const [tab] = tabs.splice(from, 1);
  tabs.splice(target, 0, tab!);
  return { ...s, tabs };
}

/** Forgets a background mesa (its «Listo» was seen or opened). */
export function dismissBackground(s: OpenMesasState, id: string): OpenMesasState {
  return s.background.some((b) => b.id === id)
    ? { ...s, background: s.background.filter((b) => b.id !== id) }
    : s;
}

/* ------------------------------------------------------------------ */
/*  Keyboard: every drag has its shortcut.                             */
/* ------------------------------------------------------------------ */

export type MesaShortcut =
  | { kind: 'goto'; index: number }
  | { kind: 'last' }
  | { kind: 'next' }
  | { kind: 'prev' }
  | { kind: 'close' }
  | { kind: 'move'; delta: -1 | 1 }
  | { kind: 'overview' };

function inTextField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable === true
  );
}

/**
 * The open-mesas shortcut an event asks for, or null. ⌘ on Mac, Ctrl
 * elsewhere: ⌘1…8 go to a mesa and ⌘9 to the last, ⌃Tab / ⌃⇧Tab next /
 * previous, ⌘W closes, ⌘⇧←/→ move the mesa (not while typing: there they
 * select text), ⌘⇧M «Todas las mesas». A browser keeps ⌘1…9, ⌘W and ⌃Tab
 * for its own tabs, so the same actions also answer to ⌥ (Alt): ⌥1…9, ⌥W,
 * ⌥⇧←/→ and ⌥⇧M, which browsers leave to pages.
 */
export function mesaShortcut(e: KeyboardEvent, mac: boolean = isMac()): MesaShortcut | null {
  const mod = mac ? e.metaKey : e.ctrlKey;
  const alt = e.altKey && !e.metaKey && !e.ctrlKey;
  const digit = /^Digit([1-9])$/.exec(e.code)?.[1] ?? (/^[1-9]$/.test(e.key) ? e.key : null);
  if ((mod || alt) && !e.shiftKey && digit) {
    const n = Number(digit);
    return n === 9 ? { kind: 'last' } : { kind: 'goto', index: n - 1 };
  }
  if (e.ctrlKey && e.key === 'Tab') return { kind: e.shiftKey ? 'prev' : 'next' };
  if ((mod || alt) && !e.shiftKey && (e.code === 'KeyW' || e.key.toLowerCase() === 'w'))
    return { kind: 'close' };
  if ((mod || alt) && e.shiftKey && (e.code === 'KeyM' || e.key.toLowerCase() === 'm'))
    return { kind: 'overview' };
  if ((mod || alt) && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    if (inTextField(e.target)) return null;
    return { kind: 'move', delta: e.key === 'ArrowLeft' ? -1 : 1 };
  }
  return null;
}
