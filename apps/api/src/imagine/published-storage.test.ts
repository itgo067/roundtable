import { describe, it, expect } from 'vitest';
import { publishedStorageAllowed } from './config';
import { hostOf, sandboxCsp } from './serve';

describe('published app storage', () => {
  it('only on a different site than the instance', () => {
    expect(
      publishedStorageAllowed({
        IMAGINE_PUBLISH_DOMAIN: 'r8e.app',
        WEB_URL: 'https://cloud.r8e.org',
      } as NodeJS.ProcessEnv)
    ).toBe(true);
  });
  it('never on the same site (cookie tossing)', () => {
    expect(
      publishedStorageAllowed({
        IMAGINE_PUBLISH_DOMAIN: 'r8e.org',
        WEB_URL: 'https://cloud.r8e.org',
      } as NodeJS.ProcessEnv)
    ).toBe(false);
  });
  it('fails closed without a publish domain or app url', () => {
    expect(publishedStorageAllowed({ WEB_URL: 'https://a.b' } as NodeJS.ProcessEnv)).toBe(false);
    expect(
      publishedStorageAllowed({ IMAGINE_PUBLISH_DOMAIN: 'r8e.app' } as NodeJS.ProcessEnv)
    ).toBe(false);
  });
  it('the opaque sandbox never allows same origin', () => {
    expect(sandboxCsp()).not.toContain('allow-same-origin');
    expect(sandboxCsp(true)).toContain('allow-same-origin');
    // Even with storage, no cookies can reach a server: forms and fetch stay locked.
    expect(sandboxCsp(true)).toContain("form-action 'none'");
  });
});

describe('published app hardening', () => {
  it('never allows service workers (they outlive a deleted app)', () => {
    for (const own of [false, true]) expect(sandboxCsp(own)).toContain('worker-src blob:');
  });
  it('reads the Host header without the port', () => {
    expect(hostOf('Shop.R8E.app:443')).toBe('shop.r8e.app');
    expect(hostOf(undefined)).toBe('');
    expect(hostOf('[::1]:4000')).toBe('[::1]:4000');
  });
});
