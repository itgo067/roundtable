import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../lib/features', () => ({ IMAGINE_ENABLED: true, CODEX_ENABLED: true }));
const api = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../../lib/api-client', async (orig) => ({
  ...(await orig<typeof import('../../lib/api-client')>()),
  ...api,
}));

const { ModeMenu } = await import('../composer/ModeMenu');
const { ImagineLimits } = await import('./ImagineLimits');

const menu = (incognito: boolean, onChange = vi.fn()) =>
  render(
    <ModeMenu
      mode="single"
      onChange={onChange}
      disabled={false}
      voicesFor={() => undefined}
      countFor={() => 3}
      incognito={incognito}
    />
  );

describe('Entering Imagine (ImagineEntrada)', () => {
  it('«Modo» offers Imagine as the fourth mode with its line and cost', async () => {
    const onChange = vi.fn();
    menu(false, onChange);
    await userEvent.click(screen.getByTestId('mode-menu'));
    const tile = screen.getByRole('menuitemradio', { name: /Imagine/ });
    expect(tile).toHaveTextContent('Agent team');
    await userEvent.click(tile);
    expect(onChange).toHaveBeenCalledWith('imagine');
  });

  it('in incognito Imagine shows disabled with its reason', async () => {
    const onChange = vi.fn();
    menu(true, onChange);
    await userEvent.click(screen.getByTestId('mode-menu'));
    const tile = screen.getByRole('menuitemradio', { name: /Imagine/ });
    expect(tile).toHaveAttribute('aria-disabled', 'true');
    expect(tile).toHaveTextContent('Not available in incognito');
    await userEvent.click(tile);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('static apps get no line under the composer; v2 names the user’s own computer', async () => {
    api.apiGet.mockResolvedValueOnce({ runtime: 'static', resources: null });
    const { unmount } = render(<ImagineLimits />);
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
    expect(screen.queryByTestId('imagine-limits')).not.toBeInTheDocument();
    unmount();
    api.apiGet.mockResolvedValueOnce({
      runtime: 'computer',
      resources: { vcpu: 1, ramGb: 1, diskGb: 2, persistent: false },
      hours: { usedSeconds: 12.5 * 3600, limitSeconds: 40 * 3600 },
    });
    render(<ImagineLimits />);
    expect(await screen.findByTestId('imagine-limits')).toHaveTextContent(
      'Server code runs on your computer · 1 vCPU · 1 GB RAM · 2 GB disk. · 12.5 of 40 hours this month'
    );
  });
});
