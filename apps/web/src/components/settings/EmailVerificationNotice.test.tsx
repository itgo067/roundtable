import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../i18n';
import type { UserProfile } from '../../hooks/useProfile';

const state = vi.hoisted(() => ({ profile: null as Partial<UserProfile> | null }));
vi.mock('../../hooks/useProfile', () => ({
  useProfile: () => ({ profile: state.profile }),
  refreshProfile: vi.fn(),
}));
const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('../../lib/api-client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../lib/api-client')>();
  return { ...original, apiPost: api.post };
});

const { ApiError } = await import('../../lib/api-client');
const { EmailVerificationNotice } = await import('./EmailVerificationNotice');

const unverified = {
  id: 'u1',
  email: 'ana@example.com',
  emailVerified: false,
  hasPassword: true,
  googleLinked: false,
  githubLinked: false,
  emailEnabled: true,
  verificationRequired: false,
};

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('es');
});

describe('EmailVerificationNotice', () => {
  it('renders nothing for verified accounts or API builds that do not report it', () => {
    state.profile = { ...unverified, emailVerified: true };
    const { container, rerender } = render(<EmailVerificationNotice />);
    expect(container).toBeEmptyDOMElement();
    state.profile = { id: 'u1', email: 'a@b.co' };
    rerender(<EmailVerificationNotice />);
    expect(container).toBeEmptyDOMElement();
  });

  it('cloud: says the computer and purchases need it', () => {
    state.profile = { ...unverified, verificationRequired: true };
    render(<EmailVerificationNotice />);
    expect(
      screen.getByText('Confirma tu correo para usar tu computadora en la nube y hacer compras.')
    ).toBeInTheDocument();
  });

  it('self-host: speaks of account recovery, not of purchases', () => {
    state.profile = unverified;
    render(<EmailVerificationNotice />);
    expect(screen.getByText(/recuperar tu cuenta/)).toBeInTheDocument();
    expect(screen.queryByText(/compras/)).toBeNull();
  });

  it('resend: sent, then throttled is explained', async () => {
    state.profile = unverified;
    api.post.mockResolvedValueOnce({ sent: true });
    const { unmount } = render(<EmailVerificationNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar verificación' }));
    expect(await screen.findByText('Enviado a ana@example.com.')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/auth/verify-email/resend', { locale: 'es' });
    unmount();
    api.post.mockRejectedValueOnce(new ApiError('x', 429, { code: 'throttled' }));
    render(<EmailVerificationNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar verificación' }));
    expect(await screen.findByText(/Espera un momento/)).toBeInTheDocument();
  });

  it('without email on the instance: no resend button, suggests linking', () => {
    state.profile = { ...unverified, emailEnabled: false };
    render(<EmailVerificationNotice />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/vincular Google o GitHub/)).toBeInTheDocument();
  });
});
