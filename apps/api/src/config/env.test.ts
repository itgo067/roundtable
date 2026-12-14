import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getAdminEmails, placeholderSecrets } from './env';

const OLD_ENV = process.env;

describe('getAdminEmails', () => {
  beforeEach(() => {
    process.env = { ...OLD_ENV };
    delete process.env.ADMIN_EMAILS;
  });

  afterEach(() => {
    process.env = OLD_ENV;
  });

  it('returns empty set when ADMIN_EMAILS is unset', () => {
    expect(getAdminEmails().size).toBe(0);
  });

  it('returns empty set when ADMIN_EMAILS is empty string', () => {
    process.env.ADMIN_EMAILS = '';
    expect(getAdminEmails().size).toBe(0);
  });

  it('returns empty set when ADMIN_EMAILS is only commas', () => {
    process.env.ADMIN_EMAILS = ' , , ';
    expect(getAdminEmails().size).toBe(0);
  });

  it('parses a single email', () => {
    process.env.ADMIN_EMAILS = 'admin@example.com';
    const result = getAdminEmails();
    expect(result.size).toBe(1);
    expect(result.has('admin@example.com')).toBe(true);
  });

  it('parses comma-separated emails', () => {
    process.env.ADMIN_EMAILS = 'admin@example.com, another@test.com';
    const result = getAdminEmails();
    expect(result.size).toBe(2);
    expect(result.has('admin@example.com')).toBe(true);
    expect(result.has('another@test.com')).toBe(true);
  });

  it('trims whitespace', () => {
    process.env.ADMIN_EMAILS = '  admin@example.com  ,  another@test.com  ';
    const result = getAdminEmails();
    expect(result.size).toBe(2);
    expect(result.has('admin@example.com')).toBe(true);
    expect(result.has('another@test.com')).toBe(true);
  });

  it('lowercases all emails', () => {
    process.env.ADMIN_EMAILS = 'Admin@Example.COM, Another@Test.Com';
    const result = getAdminEmails();
    expect(result.size).toBe(2);
    expect(result.has('admin@example.com')).toBe(true);
    expect(result.has('another@test.com')).toBe(true);
  });
});

describe('placeholderSecrets', () => {
  const example = {
    JWT_SECRET: 'change-this-to-a-secure-random-string-min-32-chars',
    ENCRYPTION_SECRET: 'another-secure-random-string-min-32-chars',
    ENCRYPTION_SALT: 'change-this-to-a-secure-random-salt-min-16-chars',
  };
  it('flags the .env.example values in production', () => {
    expect(placeholderSecrets({ ...example, NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toEqual(
      ['JWT_SECRET', 'ENCRYPTION_SECRET', 'ENCRYPTION_SALT']
    );
  });
  it('ignores dev / test and real secrets', () => {
    expect(
      placeholderSecrets({ ...example, NODE_ENV: 'development' } as NodeJS.ProcessEnv)
    ).toEqual([]);
    expect(
      placeholderSecrets({
        NODE_ENV: 'production',
        JWT_SECRET: 'a'.repeat(64),
        ENCRYPTION_SECRET: 'b'.repeat(64),
        ENCRYPTION_SALT: 'c'.repeat(32),
      } as NodeJS.ProcessEnv)
    ).toEqual([]);
  });
});
