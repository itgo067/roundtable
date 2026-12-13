import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { redactPaths } from './logger';

function capture(obj: Record<string, unknown>): string {
  const lines: string[] = [];
  const log = pino(
    { redact: { paths: redactPaths, censor: '[REDACTED]' } },
    { write: (s: string) => void lines.push(s) }
  );
  log.info(obj, 'x');
  return lines.join('');
}

describe('log redaction', () => {
  it('never logs the refresh-token cookie set on a response', () => {
    const out = capture({
      res: { statusCode: 200, headers: { 'set-cookie': 'refreshToken=secret-value; HttpOnly' } },
    });
    expect(out).not.toContain('secret-value');
    expect(out).toContain('[REDACTED]');
  });

  it('never logs request credentials', () => {
    const out = capture({
      req: { headers: { authorization: 'Bearer abc.def', cookie: 'refreshToken=zzz' } },
    });
    expect(out).not.toContain('abc.def');
    expect(out).not.toContain('zzz');
  });
});
