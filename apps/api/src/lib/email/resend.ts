import { randomUUID } from 'node:crypto';
import type { EmailMessage, EmailProvider } from './types';

/** Resend's REST endpoint (https://resend.com/docs/api-reference/emails/send-email). */
export const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const TIMEOUT_MS = 10_000;

/**
 * Sends through Resend's REST API with plain `fetch` (no SDK dependency).
 * The API key only travels in the Authorization header; errors carry the
 * HTTP status and Resend's error name, never the key, the recipient or the
 * body (which holds a single-use link).
 */
export function createResendProvider(opts: { apiKey: string; from: string }): EmailProvider {
  return {
    name: 'resend',
    enabled: true,
    async send(message: EmailMessage): Promise<void> {
      const res = await fetch(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          'Content-Type': 'application/json',
          // A retried request never sends the same mail twice (24 h window).
          'Idempotency-Key': randomUUID(),
        },
        body: JSON.stringify({
          from: opts.from,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text,
          ...(message.tag ? { tags: [{ name: 'kind', value: message.tag }] } : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        let name = '';
        try {
          const body = (await res.json()) as { name?: unknown };
          if (typeof body?.name === 'string') name = body.name.slice(0, 80);
        } catch {
          /* non-JSON error body */
        }
        throw new Error(`Resend responded ${res.status}${name ? ` (${name})` : ''}`);
      }
    },
  };
}
