import { describe, it, expect, beforeAll } from 'vitest';
import i18n from '../i18n';
import { ApiError } from './api-client';
import { authErrorMessage, isNetworkError, oauthPopupMessage } from './auth-errors';

const t = i18n.t.bind(i18n);

describe('authErrorMessage (sign in / sign up never show machine text)', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('es');
  });

  it('a wrong password is one human sentence, not «Invalid credentials»', () => {
    const err = new ApiError('Invalid credentials', 401, { error: 'Invalid credentials' });
    expect(authErrorMessage(err, t, 'login')).toBe('El correo o la contraseña no son correctos.');
  });

  it('an existing account on sign up points to sign in / reset', () => {
    const err = new ApiError('User already exists', 409, { error: 'User already exists' });
    expect(authErrorMessage(err, t, 'register')).toMatch(/^Ya hay una cuenta con este correo/);
  });

  it('a dropped connection is «revisa tu conexión», never «Failed to fetch»', () => {
    const msg = authErrorMessage(new TypeError('Failed to fetch'), t, 'login');
    expect(msg).toMatch(/Revisa tu conexión/);
    expect(msg).not.toMatch(/fetch/i);
    expect(isNetworkError(new TypeError('Load failed'))).toBe(true);
  });

  it('a proxy page (502, not JSON) is «no responde», never «HTTP 502»', () => {
    const err = new ApiError('HTTP 502', 502, null);
    const msg = authErrorMessage(err, t, 'login');
    expect(msg).toMatch(/no responde/);
    expect(msg).not.toMatch(/HTTP/);
  });

  it('rate limiting asks to wait', () => {
    const err = new ApiError('Too many authentication attempts, try again later', 429, {});
    expect(authErrorMessage(err, t, 'login')).toMatch(/Espera unos minutos/);
  });

  it('an account block keeps the API sentence (written for people, in their language)', () => {
    const err = new ApiError('Tu cuenta está suspendida.', 403, {
      error: 'Tu cuenta está suspendida.',
      code: 'ACCOUNT_SUSPENDED',
    });
    expect(authErrorMessage(err, t, 'login')).toBe('Tu cuenta está suspendida.');
  });

  it('a refused Google link follows the UI language through its code', async () => {
    await i18n.changeLanguage('en');
    const err = new ApiError('Ya existe una cuenta con este correo.', 409, {
      code: 'link_requires_password',
    });
    expect(authErrorMessage(err, t, 'google')).toMatch(/^An account with this email already exists/);
    await i18n.changeLanguage('es');
  });
});

describe('oauthPopupMessage (the GitHub popup posts the API text back)', () => {
  it('maps the API English and bare codes to human sentences', () => {
    expect(oauthPopupMessage('GitHub sign-in is not configured', t)).toMatch(/no está disponible/);
    expect(oauthPopupMessage('Invalid OAuth state', t)).not.toMatch(/OAuth/);
    expect(oauthPopupMessage('github_already_linked', t)).not.toMatch(/_/);
    expect(oauthPopupMessage('GitHub account email not verified', t)).toMatch(/no está verificado/);
  });

  it('keeps a human sentence as is (an account block, the popup-blocked notice)', () => {
    const human = 'Tu cuenta está suspendida. Te enviamos un correo con el motivo.';
    expect(oauthPopupMessage(human, t)).toBe(human);
  });
});
