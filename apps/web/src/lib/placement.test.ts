import { describe, it, expect } from 'vitest';
import { computePlacement, type AnchorRect } from './placement';

const viewport = { width: 1000, height: 800 };
function rect(top: number, left: number, width = 100, height = 32): AnchorRect {
  return { top, left, width, height, bottom: top + height, right: left + width };
}

describe('computePlacement', () => {
  it('opens below when it fits', () => {
    const p = computePlacement({
      anchor: rect(100, 100),
      viewport,
      size: { width: 200, height: 300 },
    });
    expect(p.side).toBe('bottom');
    expect(p.top).toBe(138);
    expect(p.left).toBe(100);
  });

  it('flips below -> above when there is more room above', () => {
    const p = computePlacement({
      anchor: rect(700, 100),
      viewport,
      size: { width: 200, height: 300 },
    });
    expect(p.side).toBe('top');
    expect(p.top).toBe(700 - 6 - 300);
  });

  it('flips above -> below when the preferred top side lacks room', () => {
    const p = computePlacement({
      anchor: rect(40, 100),
      viewport,
      size: { width: 200, height: 300 },
      preferredSide: 'top',
    });
    expect(p.side).toBe('bottom');
    expect(p.top).toBe(78);
  });

  it('constrains maxHeight to the room on the chosen side', () => {
    const p = computePlacement({
      anchor: rect(380, 100),
      viewport,
      size: { width: 200, height: 900 },
    });
    // below: 800 - 412 - 6 - 8 = 374; above: 380 - 6 - 8 = 366 -> stays below.
    expect(p.side).toBe('bottom');
    expect(p.maxHeight).toBe(374);
  });

  it('keeps the preferred side when both sides are too small but it has the most room', () => {
    const p = computePlacement({
      anchor: rect(500, 100),
      viewport,
      size: { width: 200, height: 900 },
      preferredSide: 'top',
    });
    expect(p.side).toBe('top');
    expect(p.maxHeight).toBe(486);
    expect(p.top).toBe(8);
  });

  it('clamps horizontally inside the viewport margin', () => {
    const right = computePlacement({
      anchor: rect(100, 900),
      viewport,
      size: { width: 300, height: 100 },
    });
    expect(right.left).toBe(1000 - 8 - 300);
    const left = computePlacement({
      anchor: rect(100, 20, 60),
      viewport,
      size: { width: 300, height: 100 },
      align: 'end',
    });
    expect(left.left).toBe(8);
  });

  it('aligns the end edge with the anchor', () => {
    const p = computePlacement({
      anchor: rect(100, 500, 100),
      viewport,
      size: { width: 240, height: 100 },
      align: 'end',
    });
    expect(p.left).toBe(600 - 240);
  });
});
