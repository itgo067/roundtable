import { describe, it, expect } from 'vitest';
import { encrypt, decrypt, maskKey } from '../src/index';

process.env.ENCRYPTION_SECRET = 'test-secret-32-chars-long-!!!!!!!';
process.env.ENCRYPTION_SALT = 'test-salt-16-chars-min';

describe('crypto', () => {
  it('encrypts and decrypts plaintext', () => {
    const original = 'hello-world-api-key';
    const encrypted = encrypt(original);
    expect(encrypted).not.toBe(original);
    expect(encrypted).toContain(':');

    const decrypted = decrypt(encrypted);
    expect(decrypted).toBe(original);
  });

  it('refuses a truncated authentication tag', () => {
    const [iv, tag, data] = encrypt('secret').split(':');
    expect(() => decrypt(`${iv}:${tag!.slice(0, 8)}:${data}`)).toThrow();
    expect(() => decrypt(`${iv}:${tag}:${data}`)).not.toThrow();
  });

  it('still decrypts after the secret changes back (key cache follows the env)', () => {
    const encrypted = encrypt('x');
    const old = process.env.ENCRYPTION_SECRET;
    process.env.ENCRYPTION_SECRET = 'another-secret-32-chars-long-!!!!';
    expect(() => decrypt(encrypted)).toThrow();
    process.env.ENCRYPTION_SECRET = old;
    expect(decrypt(encrypted)).toBe('x');
  });

  it('masks keys correctly', () => {
    expect(maskKey('sk-abc123def456')).toBe('sk-a...f456');
    expect(maskKey('short')).toBe('****');
  });
});
