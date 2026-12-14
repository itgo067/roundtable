import { describe, expect, it } from 'vitest';
import { classifyProviderError, retryAfterMs } from './failure';

function apiError(statusCode: number, extra: Record<string, unknown> = {}) {
  return Object.assign(
    new Error('irrelevant prose'),
    { name: 'AI_APICallError', statusCode },
    extra
  );
}

describe('classifyProviderError', () => {
  it('rate limit with retry-after (seconds) is retryable', () => {
    const f = classifyProviderError(apiError(429, { responseHeaders: { 'retry-after': '7' } }));
    expect(f).toEqual({ kind: 'rate_limited', status: 429, retryable: true, retryAfterMs: 7000 });
  });

  it('429 with a quota code in the body is quota, not a throttle', () => {
    const body = JSON.stringify({ error: { code: 'insufficient_quota', message: 'x' } });
    expect(classifyProviderError(apiError(429, { responseBody: body })).kind).toBe('quota');
    expect(classifyProviderError(apiError(402)).kind).toBe('quota');
  });

  it('auth, bad request and transient by status only', () => {
    expect(classifyProviderError(apiError(401)).kind).toBe('auth');
    expect(classifyProviderError(apiError(403)).kind).toBe('auth');
    expect(classifyProviderError(apiError(400)).kind).toBe('bad_request');
    expect(classifyProviderError(apiError(422)).kind).toBe('bad_request');
    expect(classifyProviderError(apiError(503))).toMatchObject({
      kind: 'transient',
      retryable: true,
    });
    expect(classifyProviderError(apiError(529)).kind).toBe('transient');
  });

  it('never reads the message text', () => {
    expect(classifyProviderError(new Error('429 quota exceeded rate limit')).kind).toBe('unknown');
  });

  it('unwraps RetryError.lastError and cause', () => {
    expect(classifyProviderError({ name: 'AI_RetryError', lastError: apiError(500) }).kind).toBe(
      'transient'
    );
    expect(classifyProviderError(new Error('wrap', { cause: apiError(401) })).kind).toBe('auth');
  });

  it('network codes are transient; aborts are aborted', () => {
    expect(classifyProviderError(Object.assign(new Error('x'), { code: 'ECONNRESET' })).kind).toBe(
      'transient'
    );
    expect(classifyProviderError(new DOMException('a', 'AbortError')).kind).toBe('aborted');
  });

  it('reads retry-after-ms and HTTP dates', () => {
    expect(retryAfterMs({ 'retry-after-ms': '250' })).toBe(250);
    const now = Date.parse('2026-11-09T10:00:00Z');
    expect(retryAfterMs({ 'retry-after': 'Mon, 09 Nov 2026 10:00:05 GMT' }, now)).toBe(5000);
    expect(retryAfterMs({})).toBeUndefined();
  });

  it('reads Headers objects', () => {
    const f = classifyProviderError(
      apiError(429, { responseHeaders: new Headers({ 'Retry-After': '2' }) })
    );
    expect(f.retryAfterMs).toBe(2000);
  });
});
