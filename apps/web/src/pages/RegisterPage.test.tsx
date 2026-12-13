import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RegisterPage from './RegisterPage';
import { IS_NEW_KEY } from '../lib/onboarding-helpers';

// ─── In-memory storage stub ───────────────────────────────────────────────────

const { storeRef, storageStub } = vi.hoisted(() => {
  let currentStore: Map<string, string> = new Map();

  const ref = {
    reset: () => {
      currentStore = new Map();
    },
    get: (k: string): string | null => currentStore.get(k) ?? null,
    set: (k: string, v: string) => {
      currentStore.set(k, v);
    },
    remove: (k: string) => {
      currentStore.delete(k);
    },
  };

  const stub = {
    get: (k: string) => ref.get(k),
    set: (k: string, v: string) => ref.set(k, v),
    remove: (k: string) => ref.remove(k),
  };

  return { storeRef: ref, storageStub: stub };
});

vi.mock('../lib/storage', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/storage')>();
  return { ...original, storage: storageStub };
});

// ─── Mock navigate ────────────────────────────────────────────────────────────

const mockNavigate = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', async (importOriginal) => {
  const original = await importOriginal<typeof import('react-router-dom')>();
  return { ...original, useNavigate: () => mockNavigate };
});

// ─── Mock apiPost ─────────────────────────────────────────────────────────────

const mockApiPost = vi.hoisted(() => vi.fn());

vi.mock('../lib/api-client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/api-client')>();
  return { ...original, apiPost: mockApiPost };
});

// ─── Mock OAuth buttons (they use navigate + apiPost internally) ──────────────

vi.mock('../components/GoogleSignInButton', () => ({
  default: () => null,
}));

vi.mock('../components/GitHubSignInButton', () => ({
  default: () => null,
}));

// ─── Helpers ──────────────────────────────────────────────────────────────────

function renderRegisterPage() {
  return render(
    <MemoryRouter>
      <RegisterPage />
    </MemoryRouter>
  );
}

function fillAndSubmit(email = 'new@example.com', password = 'password123') {
  fireEvent.change(screen.getByPlaceholderText(/you@example.com/i), { target: { value: email } });
  fireEvent.change(screen.getByPlaceholderText(/at least 8/i), { target: { value: password } });
  fireEvent.change(screen.getByPlaceholderText(/repeat your password/i), {
    target: { value: password },
  });
  fireEvent.click(screen.getByRole('button', { name: /create account/i }));
}

// ─── Tests ───────────────────────────────────────────────────────────────────

// ─── Mock LanguageSwitcher ────────────────────────────────────────────────────

vi.mock('../components/LanguageSwitcher', () => ({
  default: () => null,
}));

// ─── Auth-ui visual polish tests ──────────────────────────────────────────────

function renderRegisterPage2() {
  return render(
    <MemoryRouter>
      <RegisterPage />
    </MemoryRouter>
  );
}

describe('RegisterPage — stage-2 auth system', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('labels all three fields and uses the system input', () => {
    renderRegisterPage2();
    for (const label of ['Email', 'Password', 'Confirm password']) {
      expect(screen.getByLabelText(label)).toHaveClass('input');
    }
  });

  it('describes the password rule next to the field', () => {
    renderRegisterPage2();
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(
      'Use at least 8 characters.'
    );
  });

  it('shows the register title as the h1 inside the column', () => {
    renderRegisterPage2();
    const column = screen.getByTestId('auth-card');
    expect(within(column).getByRole('heading', { level: 1 })).toHaveTextContent('Create account');
    expect(column.querySelector('form')).not.toBeNull();
  });

  it('marks the confirmation invalid when the passwords differ', () => {
    renderRegisterPage2();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'password124' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('Passwords do not match');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('RegisterPage — onboarding flag on created', () => {
  beforeEach(() => {
    storeRef.reset();
    mockNavigate.mockReset();
    mockApiPost.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sets IS_NEW_KEY='1' when backend returns created: true", async () => {
    mockApiPost.mockResolvedValueOnce({ token: 'tok-abc', created: true });

    renderRegisterPage();
    fillAndSubmit();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/'));
    expect(storageStub.get(IS_NEW_KEY)).toBe('1');
    expect(storageStub.get('token')).toBe('tok-abc');
  });

  it('does NOT set IS_NEW_KEY when backend returns created: false', async () => {
    mockApiPost.mockResolvedValueOnce({ token: 'tok-def', created: false });

    renderRegisterPage();
    fillAndSubmit();

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/'));
    expect(storageStub.get(IS_NEW_KEY)).toBeNull();
    expect(storageStub.get('token')).toBe('tok-def');
  });
});

describe('RegisterPage — switch link', () => {
  it('links back to sign in', () => {
    renderRegisterPage2();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  });
});

describe('RegisterPage — landing attribution', () => {
  const visit = '0b1f6a7e-4c2d-4e8f-9a10-1234567890ab';

  beforeEach(() => {
    mockNavigate.mockReset();
    mockApiPost.mockReset();
    sessionStorage.clear();
  });

  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('sends the landing visit (`?lv=`) as `ref` and keeps it for the tab', async () => {
    window.history.replaceState(null, '', `/register?lv=${visit}`);
    mockApiPost.mockResolvedValueOnce({ token: 'tok', created: true });
    renderRegisterPage();
    fillAndSubmit();
    await waitFor(() => expect(mockApiPost).toHaveBeenCalled());
    expect(mockApiPost.mock.calls[0]![1]).toMatchObject({ ref: visit });
    expect(sessionStorage.getItem('r8e-signup-ref')).toBe(visit);
  });

  it('sends no `ref` without a visit and ignores malformed values', async () => {
    window.history.replaceState(null, '', '/register?lv=%3Cscript%3E');
    mockApiPost.mockResolvedValueOnce({ token: 'tok', created: true });
    renderRegisterPage();
    fillAndSubmit();
    await waitFor(() => expect(mockApiPost).toHaveBeenCalled());
    expect(mockApiPost.mock.calls[0]![1]).not.toHaveProperty('ref');
  });
});
