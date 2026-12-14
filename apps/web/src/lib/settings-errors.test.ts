import { describe, it, expect, afterEach } from 'vitest';
import i18n from '../i18n';
import { ApiError } from './api-client';
import { friendlyError, keyTestError } from './settings-errors';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('friendlyError (Ajustes never shows the server’s raw text)', () => {
  it('reads log-style texts as the action’s fallback', async () => {
    await i18n.changeLanguage('es');
    const err = new ApiError('Internal error', 500, { error: 'Internal error' });
    expect(friendlyError(err, 'No se pudo cargar.')).toBe('No se pudo cargar.');
    expect(friendlyError(new Error('Failed to fetch sessions'), 'X')).toBe('X');
    expect(friendlyError(new Error('HTTP 502'), 'X')).toBe('X');
  });

  it('a Spanish UI never shows an English reason, but keeps a Spanish one', async () => {
    await i18n.changeLanguage('es');
    expect(friendlyError(new Error('No capacity right now'), 'No se pudo encender.')).toBe(
      'No se pudo encender.'
    );
    expect(friendlyError(new Error('Tu cuenta no tiene una computadora en la nube.'), 'X')).toBe(
      'Tu cuenta no tiene una computadora en la nube.'
    );
  });

  it('an English UI keeps a reason written for people', () => {
    expect(friendlyError(new Error('No capacity right now'), 'Could not turn on.')).toBe(
      'No capacity right now'
    );
  });

  it('names a lost connection and the known connector refusals in plain words', async () => {
    await i18n.changeLanguage('es');
    expect(friendlyError(new TypeError('Failed to fetch'), 'X')).toMatch(/conexión/);
    expect(friendlyError(new Error('Invalid server URL'), 'X')).toMatch(/https:\/\//);
    expect(friendlyError(new Error('MCP server limit reached'), 'X')).toMatch(/máximo/);
  });
});

describe('keyTestError («Probar» on a provider key)', () => {
  it('turns the provider’s raw answer into what to do', async () => {
    await i18n.changeLanguage('es');
    expect(keyTestError('401 Incorrect API key provided: sk-…')).toBe(
      'El proveedor rechazó la clave. Revisa que esté completa y activa.'
    );
    expect(keyTestError('You exceeded your current quota')).toMatch(/saldo o cuota/);
    expect(keyTestError('fetch failed: ENOTFOUND')).toMatch(/comunicarnos/);
    expect(keyTestError(undefined)).toBe('La conexión falló');
  });
});
