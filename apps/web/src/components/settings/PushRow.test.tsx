import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../i18n';
import { PushRow } from './PushRow';

const api = vi.hoisted(() => ({
  push: vi.fn(),
  savePushSubscription: vi.fn(),
  removePushSubscription: vi.fn(),
}));
vi.mock('../../lib/assistant-api', async (orig) => ({
  ...(await orig<typeof import('../../lib/assistant-api')>()),
  assistantApi: api,
}));
const push = vi.hoisted(() => ({
  pushSupported: vi.fn(),
  currentPushSubscription: vi.fn(),
  enablePush: vi.fn(),
  disablePush: vi.fn(),
}));
vi.mock('../../lib/push', () => push);

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('es');
  push.pushSupported.mockReturnValue(true);
  push.currentPushSubscription.mockResolvedValue(null);
  api.push.mockResolvedValue({ configured: true, publicKey: 'BKey', subscriptions: 0 });
});

describe('Ajustes → Preferencias: avisos del navegador', () => {
  it('turns them on in this browser (the user chooses; never automatic)', async () => {
    push.enablePush.mockResolvedValue('on');
    render(<PushRow />);
    const toggle = await screen.findByRole('switch', { name: 'Avisos del navegador' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(push.enablePush).not.toHaveBeenCalled();
    await userEvent.click(toggle);
    expect(push.enablePush).toHaveBeenCalledWith('BKey', api.savePushSubscription);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(screen.getByText('Activos en este navegador.')).toBeInTheDocument();
  });

  it('turns them off', async () => {
    push.currentPushSubscription.mockResolvedValue({ endpoint: 'https://x' });
    push.disablePush.mockResolvedValue(undefined);
    render(<PushRow />);
    const toggle = await screen.findByRole('switch', { name: 'Avisos del navegador' });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    await userEvent.click(toggle);
    expect(push.disablePush).toHaveBeenCalledWith(api.removePushSubscription);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
  });

  it('says why it cannot: blocked, not configured on the server, unsupported', async () => {
    push.enablePush.mockResolvedValue('denied');
    const { unmount } = render(<PushRow />);
    await userEvent.click(await screen.findByRole('switch', { name: 'Avisos del navegador' }));
    expect(await screen.findByText(/El navegador los tiene bloqueados/)).toBeInTheDocument();
    unmount();

    api.push.mockResolvedValue({ configured: false, publicKey: null, subscriptions: 0 });
    const second = render(<PushRow />);
    expect(
      await screen.findByText(/no tiene avisos del navegador configurados/)
    ).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Avisos del navegador' })).toBeDisabled();
    second.unmount();

    push.pushSupported.mockReturnValue(false);
    render(<PushRow />);
    expect(await screen.findByText(/no admite avisos/)).toBeInTheDocument();
  });
});
