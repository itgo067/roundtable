/** One outgoing email: always both an HTML body and its plain-text alternative. */
export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Short ASCII label for the provider's dashboard (e.g. «verify», «reset»). */
  tag?: string;
}

/**
 * Where outgoing email goes (docs/email.md). `enabled: false` means the
 * instance sends no email at all (self-host default): features that need a
 * mail (verification link, password reset) hide themselves and everything
 * else keeps working.
 */
export interface EmailProvider {
  readonly name: 'resend' | 'disabled';
  readonly enabled: boolean;
  /** Sends the message. Throws on failure; never logs addresses or the API key. */
  send(message: EmailMessage): Promise<void>;
}

export class EmailDisabledError extends Error {
  constructor() {
    super('Email is not configured on this instance');
    this.name = 'EmailDisabledError';
  }
}
