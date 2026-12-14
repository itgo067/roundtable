import { Routes, Route, Navigate, Outlet, useParams } from 'react-router-dom';
import { Suspense, lazy, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { storage } from './lib/storage';
import { apiGet, apiPost } from './lib/api-client';
import Layout from './components/Layout';
import ChatPage from './pages/ChatPage';
import NotFoundPage from './pages/NotFoundPage';
import { OfflineNotice } from './components/shell/OfflineNotice';
import { AdminPage } from './lib/optional-admin';

const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const TasksPage = lazy(() => import('./pages/TasksPage'));
const MesasPage = lazy(() => import('./pages/MesasPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'));
const VerifyEmailPage = lazy(() => import('./pages/VerifyEmailPage'));

function LoadingScreen() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      aria-live="polite"
      className="min-h-dvh flex items-center justify-center"
      style={{ backgroundColor: 'var(--bg-app)', color: 'var(--text-4)', fontSize: 13 }}
    >
      {t('shell.loading')}
    </div>
  );
}

function LazycatCallback() {
  const { t } = useTranslation();
  const [state, setState] = useState<'loading' | 'failed'>('loading');

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const token = params.get('token');
    if (token) {
      storage.set('token', token);
      window.history.replaceState(null, '', '/lazycat-callback');
      window.location.replace('/');
      return;
    }
    setState('failed');
  }, []);

  if (state === 'failed') {
    return (
      <div
        className="min-h-dvh flex items-center justify-center px-4"
        style={{ backgroundColor: 'var(--bg-app)' }}
      >
        <div className="auth-card w-full max-w-md text-center">
          <p className="text-sm text-red-400">{t('auth.login.errors.failed')}</p>
        </div>
      </div>
    );
  }
  return <LoadingScreen />;
}

function LazycatSignIn() {
  const { t } = useTranslation();
  const [state, setState] = useState<'loading' | 'failed'>('loading');

  useEffect(() => {
    let cancelled = false;
    const signIn = async () => {
      try {
        const oidc = await apiGet<{ enabled?: boolean }>('/auth/lazycat/oidc/config').catch(() => ({
          enabled: false,
        }));
        if (cancelled) return;
        if (oidc.enabled) {
          window.location.replace('/api/auth/lazycat/oidc/start');
          return;
        }

        const data = await apiPost<{ token?: string }>('/auth/lazycat', {});
        if (cancelled) return;
        if (data.token) {
          storage.set('token', data.token);
          window.location.replace('/');
          return;
        }
        setState('failed');
      } catch {
        if (!cancelled) setState('failed');
      }
    };
    void signIn();
    return () => {
      cancelled = true;
    };
  }, []);

  if (state === 'failed') {
    return (
      <div
        className="min-h-dvh flex items-center justify-center px-4"
        style={{ backgroundColor: 'var(--bg-app)' }}
      >
        <div className="auth-card w-full max-w-md text-center">
          <p className="text-sm text-red-400">{t('auth.login.errors.failed')}</p>
        </div>
      </div>
    );
  }
  return <LoadingScreen />;
}

/**
 * Gate for the authenticated app. Without a token there is nothing functional
 * to show (no conversations, no providers), so we send the user to /login
 * instead of rendering an empty chat shell and a sidebar full of dead options.
 */
function RequireAuth() {
  const token = storage.get('token');
  if (!token) return <Navigate to="/login" replace />;
  return <Outlet />;
}

/**
 * Inverse of RequireAuth: an already-authenticated user has no business on the
 * login/register screens, so bounce them back into the app instead of letting
 * them re-authenticate (or get confused by a form they don't need).
 */
function RedirectIfAuth({ children }: { children: React.ReactNode }) {
  const token = storage.get('token');
  if (token) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/**
 * Forces ChatPage to remount whenever the conversationId in the URL changes.
 *
 * Without this `key`, React Router DOM reuses the same ChatPage instance
 * across `/c/A` → `/c/B` navigations (both routes map to the same component).
 * The local state — including `useSSE.streaming` and the active AbortController
 * — therefore persists across conversations. Concretely: if a user starts a
 * stream in chat A that hangs on a network error, then navigates to chat B
 * (accepting the "response in progress" confirmation), the leftover
 * `streaming=true` state from chat A makes chat B render a phantom
 * "Respondiendo…" indicator on its last assistant message. The remount
 * guarantees a clean slate per conversation.
 */
function ChatPageRoute() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  return <ChatPage key={conversationId ?? 'new'} />;
}

/** Full-height shell for the standalone auth pages (no chat sidebar). */
function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh flex flex-col" style={{ backgroundColor: 'var(--bg-app)' }}>
      {children}
    </div>
  );
}

/** Lightweight fallback for lazy-loaded routes. Keeps the app shell visible
 *  (sidebar / topbar) so navigation feels stable while a chunk loads. */
function RouteFallback() {
  const { t } = useTranslation();
  return (
    <div role="status" aria-live="polite" className="route-fallback">
      <span className="rt-spinner" aria-hidden="true" />
      <span className="sr-only">{t('shell.loading')}</span>
    </div>
  );
}

function App() {
  return (
    <>
      {/* «Estás sin conexión», on every screen while the network is down. */}
      <OfflineNotice />
      <Routes>
        <Route path="/lazycat-signin" element={<LazycatSignIn />} />
        <Route path="/lazycat-callback" element={<LazycatCallback />} />
      {/* Public auth routes — rendered without the chat layout. A logged-in
          user is redirected to the app instead of seeing the auth forms.
          The auth pages are lazy-loaded so the Google SDK only downloads
          when a user actually needs to sign in. */}
      <Route
        path="/login"
        element={
          <RedirectIfAuth>
            <AuthShell>
              <Suspense fallback={<RouteFallback />}>
                <LoginPage />
              </Suspense>
            </AuthShell>
          </RedirectIfAuth>
        }
      />
      <Route
        path="/register"
        element={
          <RedirectIfAuth>
            <AuthShell>
              <Suspense fallback={<RouteFallback />}>
                <RegisterPage />
              </Suspense>
            </AuthShell>
          </RedirectIfAuth>
        }
      />

      <Route
        path="/forgot-password"
        element={
          <RedirectIfAuth>
            <AuthShell>
              <Suspense fallback={<RouteFallback />}>
                <ForgotPasswordPage />
              </Suspense>
            </AuthShell>
          </RedirectIfAuth>
        }
      />
      {/* Pages behind emailed links (docs/email.md): open signed in or out. */}
      <Route
        path="/reset-password"
        element={
          <AuthShell>
            <Suspense fallback={<RouteFallback />}>
              <ResetPasswordPage />
            </Suspense>
          </AuthShell>
        }
      />
      <Route
        path="/verify-email"
        element={
          <AuthShell>
            <Suspense fallback={<RouteFallback />}>
              <VerifyEmailPage />
            </Suspense>
          </AuthShell>
        }
      />

      {/* Authenticated app — Settings (and its Usage tab with recharts) is
          lazy-loaded so the dashboard's ~200KB of charting code doesn't
          ship with the initial chat bundle. */}
      <Route element={<RequireAuth />}>
        <Route path="/" element={<Layout />}>
          <Route index element={<ChatPageRoute />} />
          <Route path="c/:conversationId" element={<ChatPageRoute />} />
          <Route
            path="settings"
            element={
              <Suspense fallback={<RouteFallback />}>
                <SettingsPage />
              </Suspense>
            }
          />
          {/* Legacy deep-link → the Usage tab now lives inside Settings */}
          <Route
            path="settings/usage"
            element={
              <Suspense fallback={<RouteFallback />}>
                <SettingsPage />
              </Suspense>
            }
          />
          <Route
            path="mesas"
            element={
              <Suspense fallback={<RouteFallback />}>
                <MesasPage />
              </Suspense>
            }
          />
          <Route
            path="tasks"
            element={
              <Suspense fallback={<RouteFallback />}>
                <TasksPage />
              </Suspense>
            }
          />
          {AdminPage && (
            <Route
              path="admin/*"
              element={
                <Suspense fallback={<RouteFallback />}>
                  <AdminPage />
                </Suspense>
              }
            />
          )}
          {/* Signed-in unknown URL: a real 404 inside the shell, with a way home. */}
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>

      {/* Fallback for anything the guarded tree did not match: home (which in
          turn redirects to /login when signed out). */}
      <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}

export default App;
