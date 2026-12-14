import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';

/** Within this many px of the end, the user is «at the bottom». */
export const BOTTOM_EPS = 4;
/** «Ir al final» shows once the end is this far away. */
const JUMP_AFTER = 80;
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

/**
 * The conversation pane follows the bottom ONLY while the user is there.
 *
 * Any sign that the user moved up (wheel or trackpad up, a finger dragging
 * the page down, ↑ / PageUp / Home, dragging the scrollbar, a jump to an
 * earlier request) unpins it at once, however small the movement: from then
 * on nothing moves the pane (new cards, plan updates, the results column,
 * images loading). It re-pins only when the user scrolls back to the very
 * end or presses «Ir al final». A shrink that makes the browser clamp the
 * scroll position is not the user, so it never unpins.
 *
 * The scroller may mount later than the page (the Mesa's conversation
 * column lives in a lazy chunk): pass `attach` as its `ref` and the hook
 * binds to it whenever it appears.
 */
export function useStickToBottom(scrollRef: MutableRefObject<HTMLElement | null>) {
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const [node, setNode] = useState<HTMLElement | null>(null);

  const attach = useCallback(
    (el: HTMLElement | null) => {
      scrollRef.current = el;
      setNode(el);
    },
    [scrollRef]
  );

  const fromBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;

  const unpin = useCallback(() => {
    pinnedRef.current = false;
  }, []);

  const jumpToEnd = useCallback(
    (smooth = true) => {
      const el = scrollRef.current;
      pinnedRef.current = true;
      setShowJump(false);
      if (!el) return;
      if (el.scrollTo) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
      else el.scrollTop = el.scrollHeight;
    },
    [scrollRef]
  );

  /** Follow the end now if pinned (call after content changed). */
  const follow = useCallback(() => {
    const el = scrollRef.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [scrollRef]);

  useEffect(() => {
    const el = node ?? scrollRef.current;
    if (!el) return;
    let lastTop = el.scrollTop;
    let lastHeight = el.scrollHeight;
    let touchY: number | null = null;
    const canScroll = () => el.scrollHeight > el.clientHeight + 1;
    // Scrolling a region that scrolls on its own (the results column) is not
    // the user leaving the end of the conversation.
    const inOwnScroll = (target: EventTarget | null) => {
      const inner = (target as Element | null)?.closest?.('[data-own-scroll]');
      return !!inner && inner !== el && inner.scrollHeight > inner.clientHeight + 1;
    };

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0 && canScroll() && !inOwnScroll(e.target)) unpin();
    };
    const onTouchStart = (e: TouchEvent) => {
      touchY = e.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY;
      // The finger moving down scrolls the content up.
      if (
        touchY !== null &&
        y !== undefined &&
        y > touchY + 2 &&
        canScroll() &&
        !inOwnScroll(e.target)
      )
        unpin();
      if (y !== undefined) touchY = y;
    };
    const onKey = (e: KeyboardEvent) => {
      const up = UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey);
      if (up && canScroll() && !inOwnScroll(e.target)) unpin();
    };
    const onScroll = () => {
      const top = el.scrollTop;
      const height = el.scrollHeight;
      // Moved up without the content shrinking: the user (scrollbar, a jump
      // to a request, keyboard focus). A clamp after a shrink is not.
      if (top < lastTop - 1 && height >= lastHeight) unpin();
      if (fromBottom(el) <= BOTTOM_EPS) pinnedRef.current = true;
      lastTop = top;
      lastHeight = height;
      setShowJump(!pinnedRef.current && fromBottom(el) > JUMP_AFTER);
    };

    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('keydown', onKey);
    el.addEventListener('scroll', onScroll, { passive: true });

    // Cards arriving, text streaming, images loading, the reserved space
    // under the floating composer changing: follow only if pinned.
    let ro: ResizeObserver | undefined;
    const body = el.firstElementChild;
    if (body && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (pinnedRef.current) el.scrollTop = el.scrollHeight;
        else setShowJump(fromBottom(el) > JUMP_AFTER);
        lastHeight = el.scrollHeight;
        lastTop = el.scrollTop;
      });
      ro.observe(body);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, [node, scrollRef, unpin]);

  return { attach, pinnedRef, showJump, jumpToEnd, follow };
}
