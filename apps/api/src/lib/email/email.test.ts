import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  EmailDisabledError,
  disabledEmailProvider,
  emailProviderFromEnv,
  getEmailProvider,
  isEmailEnabled,
  sendEmail,
  setEmailProviderForTests,
} from './index';
import { RESEND_ENDPOINT } from './resend';
import { emailLocale, resetPasswordTemplate, verifyEmailTemplate } from './templates';

afterEach(() => {
  vi.unstubAllGlobals();
  setEmailProviderForTests(null);
});

describe('email provider selection', () => {
  it('is disabled by default (self-host needs nothing)', () => {
    expect(emailProviderFromEnv({}).enabled).toBe(false);
    expect(emailProviderFromEnv({}).name).toBe('disabled');
  });

  it('uses Resend when the key and the sender are set', () => {
    const p = emailProviderFromEnv({ RESEND_API_KEY: 're_x', EMAIL_FROM: 'R <no-reply@r8e.org>' });
    expect(p.name).toBe('resend');
    expect(p.enabled).toBe(true);
  });

  it('a half-configured Resend falls back to disabled', () => {
    expect(emailProviderFromEnv({ RESEND_API_KEY: 're_x' }).enabled).toBe(false);
    expect(emailProviderFromEnv({ EMAIL_FROM: 'a@b.co' }).enabled).toBe(false);
  });

  it('EMAIL_PROVIDER=disabled wins over a configured key', () => {
    expect(
      emailProviderFromEnv({
        EMAIL_PROVIDER: 'disabled',
        RESEND_API_KEY: 're_x',
        EMAIL_FROM: 'a@b.co',
      }).enabled
    ).toBe(false);
  });

  it('the disabled path throws a typed error and never calls the network', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    setEmailProviderForTests(disabledEmailProvider);
    expect(isEmailEnabled()).toBe(false);
    expect(getEmailProvider().name).toBe('disabled');
    await expect(
      sendEmail({ to: 'a@b.co', subject: 's', html: 'h', text: 't' })
    ).rejects.toBeInstanceOf(EmailDisabledError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('Resend provider (mocked HTTP, no real mail)', () => {
  it('POSTs from/to/subject/html/text with the bearer key and an idempotency key', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ id: 'e1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const p = emailProviderFromEnv({
      RESEND_API_KEY: 're_secret',
      EMAIL_FROM: 'Roundtable <no-reply@r8e.org>',
    });
    await p.send({ to: 'u@x.co', subject: 'Hi', html: '<p>h</p>', text: 'h', tag: 'verify' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RESEND_ENDPOINT);
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer re_secret');
    expect(headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(String(init.body))).toEqual({
      from: 'Roundtable <no-reply@r8e.org>',
      to: ['u@x.co'],
      subject: 'Hi',
      html: '<p>h</p>',
      text: 'h',
      tags: [{ name: 'kind', value: 'verify' }],
    });
  });

  it('errors carry the status, never the key or the recipient', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ name: 'validation_error' }), { status: 422 }))
    );
    const p = emailProviderFromEnv({ RESEND_API_KEY: 're_secret', EMAIL_FROM: 'a@r8e.org' });
    const err = await p
      .send({ to: 'victim@x.co', subject: 's', html: 'h', text: 't' })
      .catch((e) => e);
    expect(String(err.message)).toBe('Resend responded 422 (validation_error)');
    expect(String(err.message)).not.toContain('re_secret');
    expect(String(err.message)).not.toContain('victim@x.co');
  });
});

describe('templates', () => {
  const url = 'https://cloud.r8e.org/verify-email#token=abc&x=<y>';

  it('picks Spanish for es*, English otherwise', () => {
    expect(emailLocale('es')).toBe('es');
    expect(emailLocale('es-EC')).toBe('es');
    expect(emailLocale('en')).toBe('en');
    expect(emailLocale(null)).toBe('en');
  });

  it('verification: ES and EN, HTML and plain text, link escaped in HTML', () => {
    const es = verifyEmailTemplate('es', url);
    expect(es.subject).toBe('Confirma tu correo en Roundtable');
    expect(es.text).toContain(url);
    expect(es.text).toContain('24 horas');
    expect(es.html).toContain('lang="es"');
    expect(es.html).toContain('&amp;x=&lt;y&gt;');
    expect(es.html).not.toContain('<y>');
    const en = verifyEmailTemplate('en', url);
    expect(en.subject).toBe('Confirm your email for Roundtable');
    expect(en.text).toContain('24 hours');
  });

  it('reset: says 1 hour and that other sessions end', () => {
    const es = resetPasswordTemplate('es', url);
    expect(es.text).toContain('1 hora');
    expect(es.text).toContain('otras sesiones');
    const en = resetPasswordTemplate('en', url);
    expect(en.text).toContain('1 hour');
  });

  it('Spanish copy uses tú, never voseo', () => {
    const all = verifyEmailTemplate('es', url).text + resetPasswordTemplate('es', url).text;
    expect(all).not.toMatch(/\b(tenés|podés|querés|confirmá|elegí|ignorá|usá)\b/i);
  });
});
