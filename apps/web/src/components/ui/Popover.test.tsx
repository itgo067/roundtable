import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { Popover } from './Popover';

function Harness({ onClose }: { onClose?: () => void }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(true);
  return (
    <div>
      <div data-testid="host" style={{ overflow: 'hidden' }}>
        <button ref={anchorRef} type="button" onClick={() => setOpen((o) => !o)}>
          anchor
        </button>
      </div>
      <button type="button">outside</button>
      <Popover
        open={open}
        anchorRef={anchorRef}
        role="menu"
        ariaLabel="Menu"
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
      >
        <button type="button" role="menuitem">
          item
        </button>
      </Popover>
    </div>
  );
}

describe('Popover', () => {
  it('renders in a portal on document.body, outside the clipping host', () => {
    render(<Harness />);
    const menu = screen.getByRole('menu', { name: 'Menu' });
    expect(menu.parentElement).toBe(document.body);
    expect(screen.getByTestId('host').contains(menu)).toBe(false);
    expect(menu.style.position).toBe('fixed');
  });

  it('closes on Escape and returns focus to the anchor', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    screen.getByRole('menuitem').focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'anchor' })).toHaveFocus();
  });

  it('closes on an outside press but not on a press inside or on the anchor', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.mouseDown(screen.getByRole('menuitem'));
    fireEvent.mouseDown(screen.getByRole('button', { name: 'anchor' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole('button', { name: 'outside' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
