/**
 * Transactional email templates, ES (neutral, tú) and EN. Plain and quiet:
 * one column, the brand's ink and its one accent (cobalt, for the action),
 * system fonts (mail clients block web fonts), inline styles only, and a
 * plain-text alternative with the same content. Colours mirror
 * packages/brand/tokens.css (--rt-ink, --rt-ink-secondary, --rt-cobalt,
 * --rt-hairline, --rt-warm-neutral).
 */
export type EmailLocale = 'es' | 'en';

const BRAND = {
  ink: '#141413',
  inkSecondary: '#55534d',
  cobalt: '#2f5bea',
  hairline: '#e7e4dc',
  paper: '#ffffff',
  warm: '#f6f5f1',
} as const;

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Spanish when the stored or requested language starts with «es»; English otherwise. */
export function emailLocale(language?: string | null): EmailLocale {
  return (language ?? '').trim().toLowerCase().startsWith('es') ? 'es' : 'en';
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface Copy {
  subject: string;
  preheader: string;
  heading: string;
  body: string;
  button: string;
  fallback: string;
  expiry: string;
  ignore: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function render(copy: Copy, url: string, locale: EmailLocale): RenderedEmail {
  const u = escapeHtml(url);
  const footer =
    locale === 'es'
      ? 'Roundtable · Este es un mensaje automático; no hace falta responderlo.'
      : 'Roundtable · This is an automated message; no need to reply.';
  const html = `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(copy.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.warm};">
<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(copy.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.warm};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:${BRAND.paper};border:1px solid ${BRAND.hairline};border-radius:12px;">
<tr><td style="padding:28px 28px 8px;font-family:${FONT};font-size:15px;font-weight:600;color:${BRAND.ink};">Roundtable</td></tr>
<tr><td style="padding:8px 28px 0;font-family:${FONT};">
<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:${BRAND.ink};">${escapeHtml(copy.heading)}</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:1.55;color:${BRAND.inkSecondary};">${escapeHtml(copy.body)}</p>
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:999px;background:${BRAND.cobalt};">
<a href="${u}" style="display:inline-block;padding:12px 22px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:999px;">${escapeHtml(copy.button)}</a>
</td></tr></table>
<p style="margin:24px 0 6px;font-size:13px;line-height:1.5;color:${BRAND.inkSecondary};">${escapeHtml(copy.fallback)}</p>
<p style="margin:0 0 20px;font-size:13px;line-height:1.5;word-break:break-all;"><a href="${u}" style="color:${BRAND.cobalt};">${u}</a></p>
<p style="margin:0 0 6px;font-size:13px;line-height:1.5;color:${BRAND.inkSecondary};">${escapeHtml(copy.expiry)}</p>
<p style="margin:0 0 28px;font-size:13px;line-height:1.5;color:${BRAND.inkSecondary};">${escapeHtml(copy.ignore)}</p>
</td></tr>
<tr><td style="padding:16px 28px 24px;border-top:1px solid ${BRAND.hairline};font-family:${FONT};font-size:12px;line-height:1.5;color:${BRAND.inkSecondary};">${escapeHtml(footer)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  const text = [
    copy.heading,
    '',
    copy.body,
    '',
    `${copy.button}: ${url}`,
    '',
    copy.expiry,
    copy.ignore,
    '',
    '--',
    footer,
  ].join('\n');
  return { subject: copy.subject, html, text };
}

const VERIFY: Record<EmailLocale, Copy> = {
  es: {
    subject: 'Confirma tu correo en Roundtable',
    preheader: 'Un clic para confirmar que este correo es tuyo.',
    heading: 'Confirma tu correo',
    body: 'Hola. Confirma que este correo es tuyo para terminar de configurar tu cuenta de Roundtable.',
    button: 'Confirmar correo',
    fallback: 'Si el botón no funciona, copia este enlace en tu navegador:',
    expiry: 'El enlace vence en 24 horas y solo sirve una vez.',
    ignore: 'Si no creaste una cuenta en Roundtable, ignora este mensaje.',
  },
  en: {
    subject: 'Confirm your email for Roundtable',
    preheader: 'One click to confirm this email is yours.',
    heading: 'Confirm your email',
    body: 'Hi. Confirm this email address is yours to finish setting up your Roundtable account.',
    button: 'Confirm email',
    fallback: 'If the button does not work, copy this link into your browser:',
    expiry: 'The link expires in 24 hours and works only once.',
    ignore: 'If you did not create a Roundtable account, you can ignore this message.',
  },
};

const RESET: Record<EmailLocale, Copy> = {
  es: {
    subject: 'Restablece tu contraseña de Roundtable',
    preheader: 'Elige una contraseña nueva para tu cuenta.',
    heading: 'Restablece tu contraseña',
    body: 'Recibimos una solicitud para restablecer la contraseña de tu cuenta de Roundtable. Usa el botón para elegir una nueva. Al hacerlo, se cerrarán tus otras sesiones.',
    button: 'Elegir contraseña nueva',
    fallback: 'Si el botón no funciona, copia este enlace en tu navegador:',
    expiry: 'El enlace vence en 1 hora y solo sirve una vez.',
    ignore: 'Si no lo pediste tú, ignora este mensaje: tu contraseña no cambia.',
  },
  en: {
    subject: 'Reset your Roundtable password',
    preheader: 'Choose a new password for your account.',
    heading: 'Reset your password',
    body: 'We received a request to reset the password of your Roundtable account. Use the button to choose a new one. Doing so signs out your other sessions.',
    button: 'Choose a new password',
    fallback: 'If the button does not work, copy this link into your browser:',
    expiry: 'The link expires in 1 hour and works only once.',
    ignore: 'If you did not ask for this, ignore this message: your password stays the same.',
  },
};

export function verifyEmailTemplate(locale: EmailLocale, url: string): RenderedEmail {
  return render(VERIFY[locale], url, locale);
}

export function resetPasswordTemplate(locale: EmailLocale, url: string): RenderedEmail {
  return render(RESET[locale], url, locale);
}
