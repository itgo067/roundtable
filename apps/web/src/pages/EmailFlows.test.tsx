import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';

// Email verification, password reset and the legal links (docs/email.md).

vi.mock('../components/GoogleSignInButton', () => ({ default: () => null }));
vi.mock('../components/GitHubSignInButton', () => ({ default: () => null }));

const api = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock('../lib/api-client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/api-client')>();
  return { ...original, apiPost: api.post, apiGet: api.get };
});

const store = vi.hoisted(() => ({ token: null as string | null }));
vi.mock('../lib/storage', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/storage')>();
  return {
    ...original,
    storage: {
      get: vi.fn((k: string) => (k === 'token' ? store.token : null)),
      set: vi.fn(),
      remove: vi.fn(),
    },
  };
});

const { ApiError } = await import('../lib/api-client');
const { default: VerifyEmailPage } = await import('./VerifyEmailPage');
const { default: ResetPasswordPage } = await import('./ResetPasswordPage');
const { default: ForgotPasswordPage } = await import('./ForgotPasswordPage');
const { default: LoginPage } = await import('./LoginPage');
const { default: RegisterPage } = await import('./RegisterPage');
const { __resetLinkTokenForTests } = await import('../lib/link-token');
const { __resetEmailFeaturesForTests } = await import('../lib/email-features');
const { legalLinks } = await import('../lib/legal');

function at(path: string, el: React.ReactElement) {
  window.history.replaceState(null, '', path);
  return render(<MemoryRouter>{el}</MemoryRouter>);
}

const TOKEN = 'x'.repeat(43);

beforeEach(async () => {
  vi.clearAllMocks();
  store.token = null;
  __resetLinkTokenForTests();
  __resetEmailFeaturesForTests();
  await i18n.changeLanguage('es');
});

describe('VerifyEmailPage', () => {
  it('reads the token from the fragment, POSTs it once and clears it from the URL', async () => {
    api.post.mockResolvedValue({ verified: true });
    at(`/verify-email#token=${TOKEN}`, <VerifyEmailPage />);
    expect(await screen.findByText('Correo confirmado')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/auth/verify-email', { token: TOKEN });
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/login');
  });

  it('expired: explains and, signed in, offers a new link', async () => {
    store.token = 'a.b.c';
    api.post.mockRejectedValueOnce(new ApiError('x', 400, { code: 'expired' }));
    at(`/verify-email#token=${TOKEN}`, <VerifyEmailPage />);
    expect(await screen.findByText('Este enlace venció')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reenviar verificación' })).toBeInTheDocument();
  });

  it('a failure on our side offers ONE «Reintentar» that confirms again', async () => {
    api.post.mockRejectedValueOnce(new ApiError('Verification failed', 500, {}));
    api.post.mockResolvedValueOnce({ verified: true });
    at(`/verify-email#token=${TOKEN}`, <VerifyEmailPage />);
    expect(await screen.findByText('No pudimos confirmar tu correo')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Reintentar' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Correo confirmado')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.post).toHaveBeenLastCalledWith('/auth/verify-email', { token: TOKEN });
  });

  it('without a token it says the link is not valid and calls nothing', () => {
    at('/verify-email', <VerifyEmailPage />);
    expect(screen.getByText('Este enlace no es válido')).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe('ResetPasswordPage', () => {
  it('sets the new password and sends the user to sign in', async () => {
    api.post.mockResolvedValue({ ok: true });
    at(`/reset-password#token=${TOKEN}`, <ResetPasswordPage />);
    fireEvent.change(screen.getByLabelText('Contraseña nueva'), {
      target: { value: 'new-pass-123' },
    });
    fireEvent.change(screen.getByLabelText('Confirmar contraseña'), {
      target: { value: 'new-pass-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(await screen.findByText('Contraseña actualizada')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/auth/password/reset', {
      token: TOKEN,
      password: 'new-pass-123',
    });
  });

  it('checks the passwords match before calling the API', () => {
    at(`/reset-password#token=${TOKEN}`, <ResetPasswordPage />);
    fireEvent.change(screen.getByLabelText('Contraseña nueva'), {
      target: { value: 'new-pass-123' },
    });
    fireEvent.change(screen.getByLabelText('Confirmar contraseña'), {
      target: { value: 'other-1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(screen.getByText('Las contraseñas no coinciden.')).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('an expired link offers a new one', async () => {
    api.post.mockRejectedValueOnce(new ApiError('x', 400, { code: 'expired' }));
    at(`/reset-password#token=${TOKEN}`, <ResetPasswordPage />);
    fireEvent.change(screen.getByLabelText('Contraseña nueva'), {
      target: { value: 'new-pass-123' },
    });
    fireEvent.change(screen.getByLabelText('Confirmar contraseña'), {
      target: { value: 'new-pass-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(await screen.findByText('Este enlace venció')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pedir otro enlace' })).toHaveAttribute(
      'href',
      '/forgot-password'
    );
  });
});

describe('ForgotPasswordPage', () => {
  it('always shows the same «if an account exists» answer', async () => {
    api.post.mockResolvedValue({ ok: true });
    at('/forgot-password', <ForgotPasswordPage />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), {
      target: { value: 'ana@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }));
    expect(await screen.findByText(/Si existe una cuenta con ana@example.com/)).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/auth/password/forgot', {
      email: 'ana@example.com',
      locale: 'es',
    });
  });
});

describe('Login and register', () => {
  it('shows «¿Olvidaste tu contraseña?» only when the instance sends email', async () => {
    api.get.mockResolvedValueOnce({ email: true });
    const { unmount } = at('/login', <LoginPage />);
    expect(await screen.findByRole('link', { name: '¿Olvidaste tu contraseña?' })).toHaveAttribute(
      'href',
      '/forgot-password'
    );
    unmount();
    __resetEmailFeaturesForTests();
    api.get.mockResolvedValueOnce({ email: false });
    at('/login', <LoginPage />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('link', { name: '¿Olvidaste tu contraseña?' })).toBeNull();
  });

  it('register shows the consent line with both legal links and sends the mail locale', async () => {
    api.post.mockResolvedValue({ token: 'a.b.c', created: true });
    at('/register', <RegisterPage />);
    const consent = screen.getByTestId('register-consent');
    expect(consent).toHaveTextContent(
      'Al crear tu cuenta aceptas los Términos de servicio y la Política de privacidad.'
    );
    expect(screen.getByRole('link', { name: 'Términos de servicio' })).toHaveAttribute(
      'href',
      'https://r8e.org/es/terminos'
    );
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText('Confirmar contraseña'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/auth/register', {
        email: 'a@b.co',
        password: 'password123',
        locale: 'es',
      })
    );
  });

  it('a wrong password reads as one human sentence, never the API English', async () => {
    api.get.mockResolvedValue({ email: false });
    api.post.mockRejectedValueOnce(
      new ApiError('Invalid credentials', 401, { error: 'Invalid credentials' })
    );
    at('/login', <LoginPage />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('El correo o la contraseña no son correctos.');
    expect(alert.textContent).not.toMatch(/Invalid credentials/);
  });

  it('a dropped connection says «revisa tu conexión», never «Failed to fetch»', async () => {
    api.get.mockResolvedValue({ email: false });
    api.post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    at('/login', <LoginPage />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Revisa tu conexión a internet/);
    expect(alert.textContent).not.toMatch(/fetch/i);
  });

  it('an existing account on sign up points to sign in, never «User already exists»', async () => {
    api.get.mockResolvedValue({ email: false });
    api.post.mockRejectedValueOnce(
      new ApiError('User already exists', 409, { error: 'User already exists' })
    );
    at('/register', <RegisterPage />);
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText('Confirmar contraseña'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Ya hay una cuenta con este correo/);
  });

  it('legal links follow the language', () => {
    expect(legalLinks('es')).toEqual({
      privacy: 'https://r8e.org/es/privacidad',
      terms: 'https://r8e.org/es/terminos',
    });
    expect(legalLinks('en')).toEqual({
      privacy: 'https://r8e.org/en/privacy',
      terms: 'https://r8e.org/en/terms',
    });
  });
});
