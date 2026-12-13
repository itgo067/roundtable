import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  computePlacement,
  type Placement,
  type PlacementAlign,
  type PlacementSide,
} from '../../lib/placement';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface PopoverProps {
  open: boolean;
  /** The element the panel attaches to (button, input, textarea). */
  anchorRef: RefObject<HTMLElement>;
  /** Called on Escape and on a pointer press outside the panel and the anchor. */
  onClose: () => void;
  align?: PlacementAlign;
  preferredSide?: PlacementSide;
  /** Gap between anchor and panel, px. */
  offset?: number;
  minWidth?: number;
  /** Panel at least as wide as the anchor (autocomplete under an input). */
  matchAnchorWidth?: boolean;
  role?: string;
  ariaLabel?: string;
  id?: string;
  className?: string;
  /** Escape closes (default true). Turn off when the anchor handles keys itself. */
  closeOnEscape?: boolean;
  children: ReactNode;
}

/**
 * A floating panel rendered in a portal and positioned against its anchor with
 * `computePlacement`, so it flips and shrinks instead of being clipped by the
 * viewport or by an `overflow: hidden` ancestor. Fixed positioning; recomputed
 * on open, resize, any scroll, and content size changes. Long content scrolls
 * inside the panel. Focus returns to the anchor when it closes while focus was
 * inside it (or nowhere).
 */
export function Popover({
  open,
  anchorRef,
  onClose,
  align = 'start',
  preferredSide = 'bottom',
  offset = 6,
  minWidth,
  matchAnchorWidth = false,
  role,
  ariaLabel,
  id,
  className = '',
  closeOnEscape = true,
  children,
}: PopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Placement | null>(null);
  const [anchorWidth, setAnchorWidth] = useState(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const update = useCallback(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const r = anchor.getBoundingClientRect();
    setAnchorWidth(r.width);
    setPlace(
      computePlacement({
        anchor: r,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        size: {
          width: Math.max(panel.offsetWidth, matchAnchorWidth ? r.width : 0, minWidth ?? 0),
          height: panel.scrollHeight,
        },
        preferredSide,
        align,
        offset,
      })
    );
  }, [anchorRef, align, preferredSide, offset, minWidth, matchAnchorWidth]);

  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    update();
    const onWin = () => update();
    window.addEventListener('resize', onWin);
    window.addEventListener('scroll', onWin, true);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && panelRef.current) {
      ro = new ResizeObserver(onWin);
      ro.observe(panelRef.current);
    }
    return () => {
      window.removeEventListener('resize', onWin);
      window.removeEventListener('scroll', onWin, true);
      ro?.disconnect();
    };
  }, [open, update]);

  // Escape + outside press.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (closeOnEscape && e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    const onDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open, closeOnEscape, anchorRef]);

  // Focus return: when the panel goes away and focus was inside it (or was
  // dropped to <body> by the unmount), hand it back to the anchor.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const anchor = anchorRef.current;
    return () => {
      const active = document.activeElement;
      if (!anchor || (active && active !== document.body && !panel?.contains(active))) return;
      // The anchor may be a wrapper: focus it, or its first focusable child.
      const target = anchor.matches(FOCUSABLE)
        ? anchor
        : anchor.querySelector<HTMLElement>(FOCUSABLE);
      (target ?? anchor).focus();
    };
  }, [open, anchorRef]);

  if (!open || typeof document === 'undefined') return null;

  const style: CSSProperties = {
    position: 'fixed',
    zIndex: 70,
    top: place?.top ?? 0,
    left: place?.left ?? 0,
    maxHeight: place?.maxHeight,
    minWidth: Math.max(minWidth ?? 0, matchAnchorWidth ? anchorWidth : 0) || undefined,
    maxWidth: `calc(100vw - 16px)`,
    overflowY: 'auto',
    // Measured first, shown once placed: no flash at 0,0.
    visibility: place ? 'visible' : 'hidden',
  };

  return createPortal(
    <div
      ref={panelRef}
      id={id}
      role={role}
      aria-label={ariaLabel}
      data-side={place?.side}
      className={`popover popover--floating ${className}`.trim()}
      style={style}
    >
      {children}
    </div>,
    document.body
  );
}
