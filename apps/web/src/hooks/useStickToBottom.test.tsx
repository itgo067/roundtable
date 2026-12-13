import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { useStickToBottom } from './useStickToBottom';

/* jsdom has no layout: the pane's geometry is driven by hand, and the
   ResizeObserver callback stands in for content growing. */
let grow: (() => void) | null = null;
class FakeResizeObserver {
  constructor(cb: () => void) {
    grow = cb;
  }
  observe() {}
  disconnect() {}
}

let api: ReturnType<typeof useStickToBottom>;
function Pane() {
  const ref = useRef<HTMLDivElement>(null);
  api = useStickToBottom(ref);
  return (
    <div ref={ref} data-testid="pane">
      <div>
        <div data-own-scroll data-testid="results" />
      </div>
    </div>
  );
}

function geometry(el: HTMLElement, g: { height: number; client?: number; top: number }) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: g.height });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: g.client ?? 500 });
  el.scrollTop = g.top;
}

function setup() {
  const view = render(<Pane />);
  const pane = view.getByTestId('pane');
  geometry(pane, { height: 2000, top: 1500 }); // at the end
  fireEvent.scroll(pane);
  return { pane, results: view.getByTestId('results') };
}

/** Content grew by `by` px (cards, plan updates, images). */
function contentGrows(pane: HTMLElement, by: number) {
  geometry(pane, { height: pane.scrollHeight + by, top: pane.scrollTop });
  act(() => grow?.());
}

describe('useStickToBottom', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('follows the end while the user is there', () => {
    const { pane } = setup();
    contentGrows(pane, 300);
    expect(pane.scrollTop).toBe(2300);
  });

  it('a small scroll up (trackpad) stops following: nothing pulls the user down', () => {
    const { pane } = setup();
    fireEvent.wheel(pane, { deltaY: -12 });
    pane.scrollTop = 1488;
    fireEvent.scroll(pane);
    contentGrows(pane, 400);
    contentGrows(pane, 250);
    expect(pane.scrollTop).toBe(1488);
    expect(api.pinnedRef.current).toBe(false);
  });

  it('dragging the scrollbar or jumping to a request up also stops following', () => {
    const { pane } = setup();
    pane.scrollTop = 900;
    fireEvent.scroll(pane);
    contentGrows(pane, 500);
    expect(pane.scrollTop).toBe(900);
  });

  it('a shrink that clamps the position is not the user', () => {
    const { pane } = setup();
    geometry(pane, { height: 1900, top: 1400 });
    fireEvent.scroll(pane);
    contentGrows(pane, 300);
    expect(pane.scrollTop).toBe(pane.scrollHeight);
  });

  it('scrolling the results column never unpins the conversation', () => {
    const { pane, results } = setup();
    Object.defineProperty(results, 'scrollHeight', { configurable: true, value: 900 });
    Object.defineProperty(results, 'clientHeight', { configurable: true, value: 400 });
    fireEvent.wheel(results, { deltaY: -40 });
    contentGrows(pane, 200);
    expect(pane.scrollTop).toBe(pane.scrollHeight);
  });

  it('re-engages at the very end or with «Ir al final»', () => {
    const { pane } = setup();
    fireEvent.keyDown(pane, { key: 'PageUp' });
    pane.scrollTop = 1000;
    fireEvent.scroll(pane);
    expect(api.showJump).toBe(true);
    act(() => api.jumpToEnd(false));
    contentGrows(pane, 100);
    expect(pane.scrollTop).toBe(pane.scrollHeight);
    // Or scrolling back down to the end by hand.
    fireEvent.wheel(pane, { deltaY: -50 });
    pane.scrollTop = 1200;
    fireEvent.scroll(pane);
    expect(api.pinnedRef.current).toBe(false);
    pane.scrollTop = pane.scrollHeight - pane.clientHeight;
    fireEvent.scroll(pane);
    expect(api.pinnedRef.current).toBe(true);
  });

  it('binds to a scroller that mounts later (the Mesa column, through attach)', () => {
    function Late({ show }: { show: boolean }) {
      const ref = useRef<HTMLElement | null>(null);
      api = useStickToBottom(ref);
      return show ? (
        <div ref={api.attach} data-testid="col">
          <div />
        </div>
      ) : null;
    }
    const view = render(<Late show={false} />);
    view.rerender(<Late show />);
    const col = view.getByTestId('col');
    geometry(col, { height: 2000, top: 1500 });
    fireEvent.scroll(col);
    contentGrows(col, 300);
    expect(col.scrollTop).toBe(2300);
    fireEvent.wheel(col, { deltaY: -10 });
    contentGrows(col, 300);
    expect(col.scrollTop).toBe(2300);
    expect(api.pinnedRef.current).toBe(false);
  });
});
