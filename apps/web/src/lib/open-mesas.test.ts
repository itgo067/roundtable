import { describe, it, expect, beforeEach } from 'vitest';
import {
  EMPTY,
  closeTab,
  dismissBackground,
  loadOpenMesas,
  mesaShortcut,
  moveTab,
  openTab,
  saveOpenMesas,
} from './open-mesas';

const three = ['a', 'b', 'c'].reduce((s, id) => openTab(s, { id, title: id.toUpperCase() }), EMPTY);

describe('open mesas (pure)', () => {
  beforeEach(() => localStorage.clear());

  it('opens a mesa at the end once, and updates its title in place', () => {
    expect(three.tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    const again = openTab(three, { id: 'b', title: 'Plan de viaje' });
    expect(again.tabs.map((t) => t.title)).toEqual(['A', 'Plan de viaje', 'C']);
    expect(openTab(again, { id: 'b' })).toBe(again);
  });

  it('closing shows the tab to the right, else to the left, else home', () => {
    expect(closeTab(three, 'b', false).next).toBe('c');
    expect(closeTab(three, 'c', false).next).toBe('b');
    const one = openTab(EMPTY, { id: 'x' });
    expect(closeTab(one, 'x', false)).toEqual({ state: EMPTY, next: null });
  });

  it('closing a working mesa keeps it in the background for the bell', () => {
    const { state } = closeTab(three, 'a', true);
    expect(state.background).toEqual([{ id: 'a', title: 'A' }]);
    expect(dismissBackground(state, 'a').background).toEqual([]);
    // Opening it again takes it out of the background.
    expect(openTab(state, { id: 'a' }).background).toEqual([]);
  });

  it('reorders by index and clamps at the ends', () => {
    expect(moveTab(three, 'a', 2).tabs.map((t) => t.id)).toEqual(['b', 'c', 'a']);
    expect(moveTab(three, 'c', -5).tabs.map((t) => t.id)).toEqual(['c', 'a', 'b']);
    expect(moveTab(three, 'b', 1)).toBe(three);
  });

  it('persists per user, and survives a broken store', () => {
    saveOpenMesas('u1', three);
    expect(loadOpenMesas('u1').tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(loadOpenMesas('u2')).toEqual(EMPTY);
    localStorage.setItem('openMesas:u1', '{not json');
    expect(loadOpenMesas('u1')).toEqual(EMPTY);
    expect(loadOpenMesas(null)).toEqual(EMPTY);
  });
});

describe('open mesas: every drag has its shortcut', () => {
  const key = (init: KeyboardEventInit, target?: HTMLElement) => {
    const e = new KeyboardEvent('keydown', init);
    if (target) Object.defineProperty(e, 'target', { value: target });
    return e;
  };

  it('⌘1…8 go to a mesa, ⌘9 to the last (Ctrl off Mac), with ⌥ as the browser-safe twin', () => {
    expect(mesaShortcut(key({ key: '1', code: 'Digit1', metaKey: true }), true)).toEqual({
      kind: 'goto',
      index: 0,
    });
    expect(mesaShortcut(key({ key: '9', code: 'Digit9', ctrlKey: true }), false)).toEqual({
      kind: 'last',
    });
    expect(mesaShortcut(key({ key: '¡', code: 'Digit1', altKey: true }), true)).toEqual({
      kind: 'goto',
      index: 0,
    });
    expect(mesaShortcut(key({ key: '1', code: 'Digit1' }), true)).toBeNull();
  });

  it('⌃Tab / ⌃⇧Tab, ⌘W, ⌘⇧M', () => {
    expect(mesaShortcut(key({ key: 'Tab', ctrlKey: true }), true)).toEqual({ kind: 'next' });
    expect(mesaShortcut(key({ key: 'Tab', ctrlKey: true, shiftKey: true }), true)).toEqual({
      kind: 'prev',
    });
    expect(mesaShortcut(key({ key: 'w', code: 'KeyW', metaKey: true }), true)).toEqual({
      kind: 'close',
    });
    expect(
      mesaShortcut(key({ key: 'M', code: 'KeyM', metaKey: true, shiftKey: true }), true)
    ).toEqual({
      kind: 'overview',
    });
  });

  it('⌘⇧←/→ move the mesa, but never while typing (there they select text)', () => {
    expect(mesaShortcut(key({ key: 'ArrowLeft', metaKey: true, shiftKey: true }), true)).toEqual({
      kind: 'move',
      delta: -1,
    });
    const ta = document.createElement('textarea');
    expect(
      mesaShortcut(key({ key: 'ArrowRight', metaKey: true, shiftKey: true }, ta), true)
    ).toBeNull();
  });
});
