import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import capabilitiesRoutes from './capabilities';
import { computerKind, getEdition } from '../lib/edition';

const VARS = [
  'EDITION',
  'COMPUTER_PROVIDER',
  'COMPUTER_SERVICE_URL',
  'COMPUTER_SERVICE_TOKEN',
  'COMPUTER_POOL_ENABLED',
];

function app() {
  const a = express();
  a.use('/capabilities', capabilitiesRoutes);
  return a;
}

describe('editions and capabilities', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function clean() {
    for (const v of VARS) vi.stubEnv(v, '');
  }

  it('defaults to self_host and accepts desktop', () => {
    expect(getEdition({})).toBe('self_host');
    expect(getEdition({ EDITION: 'DESKTOP' })).toBe('desktop');
    expect(getEdition({ EDITION: 'desktop' })).toBe('desktop');
    // The old hosted edition no longer exists: it falls back to self_host.
    expect(getEdition({ EDITION: 'cloud' })).toBe('self_host');
    expect(getEdition({ EDITION: 'self-host' })).toBe('self_host');
    expect(getEdition({ EDITION: 'anything' })).toBe('self_host');
  });

  it('self-host: no billing field, no computer by default', async () => {
    clean();
    const res = await request(app()).get('/capabilities');
    expect(res.body).toMatchObject({ edition: 'self_host', computer: false });
    expect(res.body).not.toHaveProperty('billing');
  });
});

describe('GET /capabilities: which computer runs the agent (Ajustes → Computadora)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function env(vars: Record<string, string>) {
    for (const v of VARS) vi.stubEnv(v, '');
    for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  }

  it('self-host without the pool: kind self, no pool, no service', async () => {
    env({});
    const res = await request(app()).get('/capabilities');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      edition: 'self_host',
      computer: false,
      computerKind: 'self',
      computerPool: false,
    });
  });

  it('self-host with the pool and the service: kind self, pool on', async () => {
    env({
      COMPUTER_POOL_ENABLED: 'true',
      COMPUTER_SERVICE_URL: 'http://computer:3000',
      COMPUTER_SERVICE_TOKEN: 't'.repeat(40),
    });
    const res = await request(app()).get('/capabilities');
    expect(res.body).toMatchObject({ computer: true, computerKind: 'self', computerPool: true });
  });

  it('desktop: kind local (this device), no pool', async () => {
    env({ EDITION: 'desktop' });
    const res = await request(app()).get('/capabilities');
    expect(res.body).toMatchObject({
      edition: 'desktop',
      computerKind: 'local',
      computerPool: false,
    });
  });

  it('maps every edition to a neutral kind', () => {
    expect(computerKind('desktop')).toBe('local');
    expect(computerKind('self_host')).toBe('self');
  });
});
