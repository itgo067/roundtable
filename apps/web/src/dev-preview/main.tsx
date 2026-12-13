/**
 * DEV-ONLY fixture preview (served by `vite` at /preview.html; NOT part of the
 * production build, whose only entry is index.html). It renders the real app
 * with every `/api` call answered from fixtures, so states that need model
 * keys (running entries, results, Council decisions) can be reviewed and
 * screenshotted. Query params: ?route=/c/demo-research&theme=dark&lang=en&scenario=empty
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import App from '../App';
import { GoogleProvider } from '../components/GoogleSignInButton';
import i18n from '../i18n';
import { installFixtureApi } from './fixtures';
import '../index.css';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme');
document.documentElement.setAttribute(
  'data-theme',
  theme === 'dark' || theme === 'light' ? theme : 'system'
);
void i18n.changeLanguage(params.get('lang') ?? 'es');
// ?auth=0 previews the signed-out screens (login, register).
if (params.get('auth') === '0') localStorage.removeItem('token');
else localStorage.setItem('token', 'header.eyJlbWFpbCI6ImFuYUBleGFtcGxlLmNvbSJ9.sig');
installFixtureApi(params.get('scenario') ?? 'full');
// ?tabs=demo-running,demo-spine previews open mesas (MesasAbiertas); the
// fixture user is «u1». ?tabs= (empty) clears them.
const tabs = params.get('tabs');
if (tabs !== null) {
  const ids = tabs.split(',').filter(Boolean);
  localStorage.setItem(
    'openMesas:u1',
    JSON.stringify({
      tabs: ids.map((id) => ({ id, title: '', mode: 'single', seats: [] })),
      background: [],
    })
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* Same provider as main.tsx so the Google button renders when
        VITE_GOOGLE_CLIENT_ID is set for the preview. */}
    <GoogleProvider>
      <MemoryRouter initialEntries={[params.get('route') ?? '/']}>
        <App />
      </MemoryRouter>
    </GoogleProvider>
  </React.StrictMode>
);
