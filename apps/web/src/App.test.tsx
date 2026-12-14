import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from './App';

// storage backs both auth guards; we drive it per-test to simulate logged
// in / out without touching real localStorage.
const mockGet = vi.hoisted(() => vi.fn());
const mockApiGet = vi.hoisted(() => vi.fn(() => Promise.resolve({ enabled: false })));
const mockApiPost = vi.hoisted(() => vi.fn(() => new Promise(() => undefined)));
vi.mock('./lib/storage', () => ({
  storage: { get: mockGet, set: vi.fn(), remove: vi.fn() },
}));
vi.mock('./lib/api-client', () => ({
  apiGet: mockApiGet,
  apiPost: mockApiPost,
}));

// Replace the real pages with markers so routing is the only thing under test
// (the pages pull in data hooks we don't care about here).
vi.mock('./components/Layout', () => ({
  default: () => <div>layout-shell</div>,
}));
vi.mock('./pages/ChatPage', () => ({ default: () => <div>chat-page</div> }));
vi.mock('./pages/SettingsPage', () => ({ default: () => <div>settings-page</div> }));
vi.mock('./pages/LoginPage', () => ({ default: () => <div>login-page</div> }));
vi.mock('./pages/RegisterPage', () => ({ default: () => <div>register-page</div> }));

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>
  );
}

describe('App routing guards', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    mockGet.mockReset();
    mockApiGet.mockReset();
    mockApiGet.mockResolvedValue({ enabled: false });
    mockApiPost.mockReset();
    mockApiPost.mockReturnValue(new Promise(() => undefined));
    vi.unstubAllEnvs();
    window.history.replaceState(null, '', '/');
  });

  it('shows the login page to a logged-out user', async () => {
    mockGet.mockReturnValue(null);
    renderAt('/login');
    expect(await screen.findByText('login-page')).toBeInTheDocument();
  });

  it('redirects a logged-out user away from the app to /login', async () => {
    mockGet.mockReturnValue(null);
    renderAt('/');
    expect(await screen.findByText('login-page')).toBeInTheDocument();
    expect(screen.queryByText('layout-shell')).not.toBeInTheDocument();
  });

  it('redirects a logged-in user away from /login into the app', () => {
    mockGet.mockReturnValue('a-token');
    renderAt('/login');
    expect(screen.getByText('layout-shell')).toBeInTheDocument();
    expect(screen.queryByText('login-page')).not.toBeInTheDocument();
  });

  it('keeps a signed-in user on an unknown URL inside the shell (404 page)', () => {
    mockGet.mockReturnValue('a-token');
    renderAt('/this/does/not/exist');
    expect(screen.getByText('layout-shell')).toBeInTheDocument();
  });

  it('sends a logged-out user on an unknown URL to /login', async () => {
    mockGet.mockReturnValue(null);
    renderAt('/nope');
    expect(await screen.findByText('login-page')).toBeInTheDocument();
  });

  it('redirects a logged-in user away from /register into the app', () => {
    mockGet.mockReturnValue('a-token');
    renderAt('/register');
    expect(screen.getByText('layout-shell')).toBeInTheDocument();
    expect(screen.queryByText('register-page')).not.toBeInTheDocument();
  });

  it('still shows the login page first when Lazycat auth is enabled', async () => {
    vi.stubEnv('VITE_LAZYCAT_AUTH_ENABLED', 'true');
    mockGet.mockReturnValue(null);
    renderAt('/');
    expect(await screen.findByText('login-page')).toBeInTheDocument();
    expect(mockApiGet).not.toHaveBeenCalled();
  });

  it('starts Lazycat passwordless sign-in only on the explicit Lazycat route', async () => {
    vi.stubEnv('VITE_LAZYCAT_AUTH_ENABLED', 'true');
    mockGet.mockReturnValue(null);
    renderAt('/lazycat-signin');
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(screen.queryByText('login-page')).not.toBeInTheDocument();
    expect(mockApiGet).toHaveBeenCalledWith('/auth/lazycat/oidc/config');
  });

  it('stores Lazycat callback token from the URL fragment', async () => {
    const storageModule = await import('./lib/storage');
    const replace = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, hash: '#token=callback-token', replace },
    });
    mockGet.mockReturnValue(null);

    renderAt('/lazycat-callback#token=callback-token');

    await screen.findByRole('status');
    expect(storageModule.storage.set).toHaveBeenCalledWith('token', 'callback-token');
    expect(replace).toHaveBeenCalledWith('/');
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });
});
