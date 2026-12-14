/**
 * A tool's raw error (model-facing English, provider text) as one plain
 * sentence for the user, ES/EN through i18n keys `app.error.*`. The raw text
 * stays available as technical detail.
 */
export type ErrorKind =
  | 'timeout'
  | 'rateLimit'
  | 'quota'
  | 'auth'
  | 'notConnected'
  | 'network'
  | 'tooLong'
  | 'invalid'
  | 'cutOff'
  | 'searchBusy'
  | 'gaveUp'
  | 'stopped'
  | 'generic';

export function errorKind(raw: string | undefined | null): ErrorKind {
  const s = (raw ?? '').toLowerCase();
  if (!s) return 'generic';
  if (/stopped after \d+ failed attempts/.test(s)) return 'gaveUp';
  if (/aborted|stopped by the user|incomplete/.test(s)) return 'stopped';
  if (/time(d)? ?out|did not settle|deadline/.test(s)) return 'timeout';
  // The model's tool call came out cut or malformed (before «429» checks:
  // «at position 429» is a JSON offset, not an HTTP status).
  if (/search engines are busy|search unavailable|search timeout/.test(s)) return 'searchBusy';
  if (/invalidtoolinput|jsonparseerror|json parsing failed|unterminated string/.test(s))
    return 'cutOff';
  if (/rate.?limit|(status|http|code)\D{0,3}429\b|\b429 too many|too many requests/.test(s))
    return 'rateLimit';
  if (/quota|limit is \d|storage (is )?full|insufficient/.test(s)) return 'quota';
  if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid (api )?key|expired token/.test(s))
    return 'auth';
  if (/not connected|needs_google|reconnect|no .* connection/.test(s)) return 'notConnected';
  if (/network|fetch failed|econn|enotfound|unreachable|socket/.test(s)) return 'network';
  if (/too long|max \d+ char|too large/.test(s)) return 'tooLong';
  if (/invalid|not valid|malformed|unsupported/.test(s)) return 'invalid';
  return 'generic';
}

/** Reads the error text out of a tool result ({ error }, { status, message }). */
export function errorOf(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as Record<string, unknown>;
  if (typeof r.error === 'string' && r.error) return r.error;
  if (r.status === 'error' || r.status === 'invalid_input')
    return typeof r.message === 'string' && r.message ? r.message : 'error';
  if (r.status === 'incomplete' || r.status === 'aborted') return String(r.status);
  return null;
}
