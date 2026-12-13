import { describe, it, expect, vi } from 'vitest';
import { useRef, useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { useDialogA11y } from './useDialogA11y';

function Harness({ onClose, canClose = true }: { onClose: () => void; canClose?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDialogA11y({
    open,
    dialogRef: ref,
    onClose: () => {
      onClose();
      setOpen(false);
    },
    canClose,
  });
  return (
    <div>
      <button onClick={() => setOpen(true)}>trigger</button>
      {open && (
        <div ref={ref} role="dialog" tabIndex={-1}>
          <button>first</button>
          <button>last</button>
        </div>
      )}
    </div>
  );
}

describe('useDialogA11y', () => {
  it('focuses the first control on open and restores focus on close', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const trigger = screen.getByText('trigger');
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByText('first'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('wraps Tab from the last control to the first, and Shift+Tab back', () => {
    render(<Harness onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('trigger'));
    screen.getByText('last').focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByText('first'));
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByText('last'));
  });

  it('ignores Escape when canClose is false', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} canClose={false} />);
    fireEvent.click(screen.getByText('trigger'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
