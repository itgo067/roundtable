import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GoogleSignInButton from './GoogleSignInButton';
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

// ─── Mock @react-oauth/google: the button calls useGoogleLogin's login();
// tests capture the hook's onSuccess and feed it an access token. ──────────

let capturedOptions: {
  flow?: string;
  scope?: string;
  onSuccess?: (res: { access_token: string }) => void;
} = {};
const loginSpy = vi.fn();

vi.mock('@react-oauth/google', () => ({
  GoogleOAuthProvider: ({ children }: { children: unknown }) => children,
  useGoogleLogin: (opts: typeof capturedOptions) => {
    capturedOptions = opts;
    return loginSpy;
  },
}));

async function signIn(accessToken = 'google-access-token') {
  capturedOptions.onSuccess?.({ access_token: accessToken });
  await new Promise((r) => setTimeout(r, 0));
}

const renderButton = () =>
  render(
    <MemoryRouter>
      <GoogleSignInButton />
    </MemoryRouter>
  );

describe("GoogleSignInButton — the app's own button", () => {
  beforeEach(() => {
    capturedOptions = {};
    loginSpy.mockReset();
    (import.meta.env as Record<string, string>).VITE_GOOGLE_CLIENT_ID = 'test-client-id';
  });
  afterEach(() => {
    delete (import.meta.env as Record<string, string | undefined>).VITE_GOOGLE_CLIENT_ID;
    vi.restoreAllMocks();
  });

  it('is a real button with the same class as GitHub (no GIS iframe)', () => {
    renderButton();
    const btn = screen.getByTestId('google-signin');
    expect(btn.tagName).toBe('BUTTON');
    expect(btn).toHaveClass('oauth-btn');
  });

  it("opens Google's popup with the implicit flow and openid email scopes", () => {
    renderButton();
    fireEvent.click(screen.getByTestId('google-signin'));
    expect(loginSpy).toHaveBeenCalledTimes(1);
    expect(capturedOptions.flow).toBe('implicit');
    expect(capturedOptions.scope).toContain('email');
  });

  it('renders nothing without a client id', () => {
    delete (import.meta.env as Record<string, string | undefined>).VITE_GOOGLE_CLIENT_ID;
    const { container } = renderButton();
    expect(container.firstChild).toBeNull();
  });
});

describe('GoogleSignInButton — onboarding flag', () => {
  beforeEach(() => {
    storeRef.reset();
    mockNavigate.mockReset();
    mockApiPost.mockReset();
    capturedOptions = {};
    (import.meta.env as Record<string, string>).VITE_GOOGLE_CLIENT_ID = 'test-client-id';
  });
  afterEach(() => {
    delete (import.meta.env as Record<string, string | undefined>).VITE_GOOGLE_CLIENT_ID;
    vi.restoreAllMocks();
  });

  it("sends the access token and sets IS_NEW_KEY='1' when created", async () => {
    mockApiPost.mockResolvedValueOnce({ token: 'tok-google', created: true });
    renderButton();
    await signIn();
    expect(mockApiPost).toHaveBeenCalledWith(
      '/auth/google',
      expect.objectContaining({ accessToken: 'google-access-token' })
    );
    expect(storageStub.get('token')).toBe('tok-google');
    expect(storageStub.get(IS_NEW_KEY)).toBe('1');
    expect(mockNavigate).toHaveBeenCalledWith('/');
  });

  it('does NOT set IS_NEW_KEY for an existing account', async () => {
    mockApiPost.mockResolvedValueOnce({ token: 'tok-google-existing', created: false });
    renderButton();
    await signIn();
    expect(storageStub.get('token')).toBe('tok-google-existing');
    expect(storageStub.get(IS_NEW_KEY)).toBeNull();
  });
});
