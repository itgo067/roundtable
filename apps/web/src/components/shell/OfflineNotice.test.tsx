import { describe, it, expect, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { OfflineNotice } from './OfflineNotice';

function setOnline(value: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

afterEach(() => setOnline(true));

describe('OfflineNotice', () => {
  it('stays out of the way while online', () => {
    setOnline(true);
    render(<OfflineNotice />);
    expect(screen.queryByTestId('offline-notice')).toBeNull();
  });

  it('says «offline» in one quiet status line and goes away when the network is back', () => {
    setOnline(true);
    render(<OfflineNotice />);
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    const note = screen.getByRole('status');
    expect(note).toHaveTextContent(/offline/i);
    act(() => {
      setOnline(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByTestId('offline-notice')).toBeNull();
  });

  it('shows at once when the page opens without network', () => {
    setOnline(false);
    render(<OfflineNotice />);
    expect(screen.getByTestId('offline-notice')).toBeInTheDocument();
  });
});
