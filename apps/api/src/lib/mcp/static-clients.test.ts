import { describe, expect, it } from 'vitest';
import { staticClientFor } from './static-clients';
import { availableCuratedEntries, CONNECTOR_DIRECTORY, isEntryAvailable } from './directory';

const KEYS = { GITHUB_CONNECTOR_CLIENT_ID: 'Iv23-id', GITHUB_CONNECTOR_CLIENT_SECRET: 'secret' };

describe('our own OAuth apps (GitHub)', () => {
  it('answers only for its authorization server and only with both keys', () => {
    expect(staticClientFor('https://github.com/login/oauth', KEYS)).toEqual({
      clientId: 'Iv23-id',
      clientSecret: 'secret',
      tokenEndpointAuthMethod: 'client_secret_post',
    });
    expect(staticClientFor('https://github.com/login/oauth/', KEYS)?.clientId).toBe('Iv23-id');
    expect(staticClientFor('https://evil.example/login/oauth', KEYS)).toBeNull();
    expect(
      staticClientFor('https://github.com/login/oauth', { GITHUB_CONNECTOR_CLIENT_ID: 'x' })
    ).toBeNull();
  });

  it('lists GitHub in the directory only when its app is configured', () => {
    const github = CONNECTOR_DIRECTORY.find((e) => e.id === 'github')!;
    expect(github.url).toBe('https://api.githubcopilot.com/mcp/');
    expect(isEntryAvailable(github, {})).toBe(false);
    expect(isEntryAvailable(github, KEYS)).toBe(true);
    expect(availableCuratedEntries({}).some((e) => e.id === 'github')).toBe(false);
    expect(availableCuratedEntries(KEYS).some((e) => e.id === 'github')).toBe(true);
  });
});
