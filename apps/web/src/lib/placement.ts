/**
 * Where a floating panel (menu, popover, autocomplete) goes next to its anchor
 * so it is never clipped by the viewport. Pure: give it rects, get a position.
 *
 * Vertical: open on the preferred side when the panel fits there (or that side
 * has at least as much room as the other); otherwise flip. The panel's
 * max-height is the room left on the chosen side, so a long list scrolls
 * inside the panel instead of running off-screen.
 * Horizontal: align the panel's start (left edge) or end (right edge) with the
 * anchor, then clamp it inside the viewport margin.
 */
export type PlacementSide = 'top' | 'bottom';
export type PlacementAlign = 'start' | 'end';

export interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface PlacementInput {
  anchor: AnchorRect;
  viewport: { width: number; height: number };
  /** Natural size of the panel (its content). */
  size: { width: number; height: number };
  preferredSide?: PlacementSide;
  align?: PlacementAlign;
  /** Space between anchor and panel. */
  offset?: number;
  /** Minimum distance to every viewport edge. */
  margin?: number;
}

export interface Placement {
  top: number;
  left: number;
  maxHeight: number;
  side: PlacementSide;
}

export const VIEWPORT_MARGIN = 8;

export function computePlacement({
  anchor,
  viewport,
  size,
  preferredSide = 'bottom',
  align = 'start',
  offset = 6,
  margin = VIEWPORT_MARGIN,
}: PlacementInput): Placement {
  const below = Math.max(0, viewport.height - anchor.bottom - offset - margin);
  const above = Math.max(0, anchor.top - offset - margin);
  const roomOn = (s: PlacementSide) => (s === 'bottom' ? below : above);
  const other: PlacementSide = preferredSide === 'bottom' ? 'top' : 'bottom';

  let side: PlacementSide = preferredSide;
  if (size.height > roomOn(preferredSide) && roomOn(other) > roomOn(preferredSide)) side = other;

  const maxHeight = roomOn(side);
  const height = Math.min(size.height, maxHeight);
  const top = side === 'bottom' ? anchor.bottom + offset : anchor.top - offset - height;

  const width = Math.min(size.width, Math.max(0, viewport.width - margin * 2));
  let left = align === 'start' ? anchor.left : anchor.right - width;
  left = Math.min(left, viewport.width - margin - width);
  left = Math.max(left, margin);

  return { top, left, maxHeight, side };
}
