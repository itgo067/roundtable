import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../i18n';
import type { UserProfile, UserSession } from '../../hooks/useProfile';

const state = vi.hoisted(() => ({
  profile: null as Partial<UserProfile> | null,
  sessions: [] as UserSession[],
  loading: false,
  error: false,
  revoke: vi.fn(),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useProfile', () => ({
  useProfile: () => ({
    profile: state.profile,
    sessions: state.sessions,
    loading: state.loading,
    error: state.error,
    saving: false,
    updateProfile: vi.fn(),
    revokeSession: state.revoke,
  }),
  refreshProfile: refresh,
}));

const { SessionsSection, ProfileSection, describeDevice } = await import('./AccountSections');
const { SignInMethods } = await import('./SignInMethods');
const { CouncilSection, ModelsSection } = await import('./ModelSections');
const { SectionBoundary } = await import('./SectionBoundary');

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const session = (id: string, userAgent: string): UserSession => ({
  id,
  userAgent,
  ip: '190.95.12.4',
  lastSeenAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});

beforeEach(async () => {
  vi.clearAllMocks();
  state.profile = null;
  state.sessions = [];
  state.loading = false;
  state.error = false;
  await i18n.changeLanguage('es');
});

describe('Sesiones', () => {
  it('names each device in words and its icon by kind', () => {
    expect(describeDevice(IPHONE)).toEqual({ name: 'Safari en iPhone', icon: 'smartphone' });
    expect(describeDevice(MAC_CHROME)).toEqual({ name: 'Chrome en Mac', icon: 'monitor' });
    expect(describeDevice(null).name).toBe('Dispositivo desconocido');
  });

  it('lists sessions with «Cerrar sesión» and when each was last active', () => {
    state.sessions = [session('s1', MAC_CHROME)];
    render(<SessionsSection headingId="h" />);
    expect(screen.getByText('Chrome en Mac')).toBeInTheDocument();
    expect(screen.getByText(/Activa hace 5 min/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cerrar la sesión de Chrome en Mac' })
    ).toHaveTextContent('Cerrar sesión');
  });

  it('says so when closing a session fails, instead of failing silently', async () => {
    state.sessions = [session('s1', IPHONE)];
    state.revoke.mockRejectedValue(new Error('Failed'));
    render(<SessionsSection headingId="h" />);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar la sesión de Safari en iPhone' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo cerrar la sesión de Safari en iPhone.'
    );
  });

  it('a failed load offers «Reintentar», never «No hay sesiones activas»', () => {
    state.error = true;
    render(<SessionsSection headingId="h" />);
    expect(screen.queryByText('No hay sesiones activas.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(refresh).toHaveBeenCalled();
  });
});

describe('Perfil', () => {
  it('a failed load offers «Reintentar» instead of an endless placeholder', () => {
    state.error = true;
    render(<ProfileSection email="ana@example.com" headingId="h" />);
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo cargar tu perfil.');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(refresh).toHaveBeenCalled();
  });

  it('sign-in methods render without a Google client id (no crash, GitHub only)', () => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '');
    state.profile = { id: 'u1', email: 'a@b.co', googleLinked: false, githubLinked: false };
    render(<SignInMethods />);
    expect(screen.queryByRole('button', { name: 'Vincular Google' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Vincular GitHub' })).toBeInTheDocument();
    vi.unstubAllEnvs();
  });
});

describe('Modelos activos y Consejo', () => {
  it('a failed load is said as such, not as «Sin proveedores conectados»', () => {
    const onRetry = vi.fn();
    render(
      <ModelsSection
        headingId="h"
        connected={[]}
        summaries={[]}
        onManage={vi.fn()}
        loadError
        onRetry={onRetry}
      />
    );
    expect(screen.queryByText('Sin proveedores conectados')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('Consejo with no provider: no «Automático» claim, one way forward to Proveedores', () => {
    render(
      <MemoryRouter>
        <CouncilSection
          headingId="h"
          config={null}
          models={[]}
          providers={[]}
          autoIds={[]}
          enabledCount={0}
          onEdit={vi.fn()}
          onReset={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.queryByText('Automático')).toBeNull();
    expect(screen.getByText(/Nadie todavía/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir a Proveedores' })).toHaveAttribute(
      'href',
      '/settings?tab=providers'
    );
    expect(screen.queryByRole('button', { name: 'Miembros del Consejo' })).toBeNull();
  });
});

describe('SectionBoundary', () => {
  it('a section that throws shows a message and «Reintentar»; the rest keeps working', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = true;
    function Flaky() {
      if (broken) throw new Error('boom');
      return <p>Listo</p>;
    }
    render(
      <SectionBoundary>
        <Flaky />
      </SectionBoundary>
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Esta sección no se pudo mostrar');
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.getByText('Listo')).toBeInTheDocument());
  });
});
