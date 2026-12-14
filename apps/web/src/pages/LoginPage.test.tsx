import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LoginPage from './LoginPage';

// ─── Mock navigate ────────────────────────────────────────────────────────────

const mockNavigate = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', async (importOriginal) => {
  const original = await importOriginal<typeof import('react-router-dom')>();
  return { ...original, useNavigate: () => mockNavigate };
});

// ─── Mock child components that have their own deps ───────────────────────────

vi.mock('../components/GoogleSignInButton', () => ({
  default: () => null,
}));

vi.mock('../components/GitHubSignInButton', () => ({
  default: () => null,
}));

vi.mock('../components/LanguageSwitcher', () => ({
  default: () => null,
}));

// ─── Mock apiPost ─────────────────────────────────────────────────────────────

vi.mock('../lib/api-client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/api-client')>();
  return { ...original, apiPost: vi.fn() };
});

// ─── Mock storage ─────────────────────────────────────────────────────────────

vi.mock('../lib/storage', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/storage')>();
  return {
    ...original,
    storage: { get: vi.fn(), set: vi.fn(), remove: vi.fn() },
  };
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

function renderLoginPage() {
  return render(
    <MemoryRouter>
      <LoginPage />
    </MemoryRouter>
  );
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('LoginPage — stage-2 auth system', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the auth frame with its column and header', () => {
    renderLoginPage();
    expect(screen.getByTestId('auth-bg')).toHaveClass('auth');
    expect(screen.getByTestId('auth-card')).toHaveClass('auth__column');
    expect(screen.getByTestId('auth-header')).toBeInTheDocument();
  });

  it('keeps the submit button inside the column', () => {
    renderLoginPage();
    const column = screen.getByTestId('auth-card');
    expect(within(column).getByRole('button', { name: /sign in/i })).toHaveAttribute(
      'type',
      'submit'
    );
  });

  it('labels every field and uses the system input', () => {
    renderLoginPage();
    const email = screen.getByLabelText('Email');
    const password = screen.getByLabelText('Password');
    expect(email).toHaveClass('input');
    expect(password).toHaveClass('input');
    expect(email).toHaveAttribute('autocomplete', 'email');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
  });

  it('shows the title as the only h1', () => {
    renderLoginPage();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent('Welcome back');
    expect(h1).toHaveClass('auth__title');
  });

  it('links to registration', () => {
    renderLoginPage();
    expect(screen.getByRole('link', { name: 'Create account' })).toHaveAttribute(
      'href',
      '/register'
    );
  });

  it('names the product side with the brand line', () => {
    renderLoginPage();
    expect(
      screen.getByRole('complementary', { name: 'An assistant that gets things done for you.' })
    ).toBeInTheDocument();
  });

  it('offers a password visibility toggle', () => {
    renderLoginPage();
    const password = screen.getByLabelText('Password');
    expect(password).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('has no language or theme controls (browser language, system theme)', () => {
    renderLoginPage();
    expect(screen.queryByRole('radiogroup', { name: 'Language' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Dark' })).toBeNull();
  });
});

describe('LoginPage — suspended account', () => {
  it('explains the suspension when the API sent the user here (?suspended=1)', () => {
    render(
      <MemoryRouter initialEntries={['/login?suspended=1']}>
        <LoginPage />
      </MemoryRouter>
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/account is suspended/i);
  });

  it('shows no notice on a normal visit', () => {
    renderLoginPage();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe('Lazycat sign-in', () => {
    it('shows the Lazycat account button only when Lazycat auth is enabled', () => {
      vi.stubEnv('VITE_LAZYCAT_AUTH_ENABLED', 'true');
      renderLoginPage();
      expect(screen.getByRole('button', { name: /lazycat account/i })).toBeInTheDocument();
    });

    it('does not automatically start Lazycat auth before the user clicks', () => {
      vi.stubEnv('VITE_LAZYCAT_AUTH_ENABLED', 'true');
      renderLoginPage();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('navigates to Lazycat sign-in when the Lazycat account button is clicked', async () => {
      vi.stubEnv('VITE_LAZYCAT_AUTH_ENABLED', 'true');
      renderLoginPage();
      screen.getByRole('button', { name: /lazycat account/i }).click();
      expect(mockNavigate).toHaveBeenCalledWith('/lazycat-signin');
    });
  });
});
