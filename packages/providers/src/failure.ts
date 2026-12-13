/**
 * Typed provider failures: what kind of failure a model call hit, decided only
 * from structured fields (HTTP status, response headers, the provider's error
 * code in the response body, Node network error codes), never from the
 * human-readable message text.
 *
 *   rate_limited  429 (not a quota code)        retry the same model, honoring retry-after
 *   transient     408, 425, 5xx, 529, network   retry the same model with backoff
 *   auth          401, 403                      next candidate (the key is wrong or revoked)
 *   quota         402, 429 with a quota code    next candidate (the plan ran out)
 *   bad_request   400, 404, 409, 413, 422       next candidate (this model refuses the call)
 *   aborted       the caller aborted            stop
 *   unknown       none of the above             next candidate
 *
 * Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 */

export type ProviderFailureKind =
  | 'rate_limited'
  | 'transient'
  | 'auth'
  | 'quota'
  | 'bad_request'
  | 'aborted'
  | 'unknown';

export interface ProviderFailure {
  kind: ProviderFailureKind;
  /** HTTP status, when the provider answered. */
  status?: number;
  /** How long the provider asked us to wait (retry-after / retry-after-ms). */
  retryAfterMs?: number;
  /** True when retrying the SAME model can help (rate_limited, transient). */
  retryable: boolean;
}

/** Provider error codes (in the JSON body) that mean the plan ran out, not a throttle. */
const QUOTA_CODES = new Set([
  'insufficient_quota',
  'billing_hard_limit_reached',
  'billing_not_active',
  'credit_balance_too_low',
  'payment_required',
  'quota_exceeded',
]);

/** Node / undici network error codes worth a retry. */
const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | null {
  return v && typeof v === 'object' ? (v as Rec) : null;
}

/** The innermost provider error: AI SDK RetryError → lastError, then `cause`. */
function candidates(err: unknown): Rec[] {
  const out: Rec[] = [];
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur; depth++) {
    const r = rec(cur);
    if (!r) break;
    out.push(r);
    cur = r.lastError ?? r.cause;
  }
  return out;
}

function statusOf(r: Rec): number | undefined {
  for (const v of [r.statusCode, r.status, rec(r.response)?.status]) {
    if (typeof v === 'number' && Number.isInteger(v) && v >= 100 && v < 600) return v;
  }
  return undefined;
}

function headersOf(r: Rec): Record<string, string> {
  const raw = r.responseHeaders ?? rec(r.response)?.headers;
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  const h = raw as { forEach?: unknown };
  if (typeof h.forEach === 'function' && !(raw instanceof Array)) {
    try {
      (raw as Headers).forEach((value, key) => (out[key.toLowerCase()] = String(value)));
      return out;
    } catch {
      /* fall through to a plain record */
    }
  }
  for (const [k, v] of Object.entries(raw as Rec))
    if (typeof v === 'string' || typeof v === 'number') out[k.toLowerCase()] = String(v);
  return out;
}

/** retry-after-ms, then retry-after (seconds or an HTTP date). */
export function retryAfterMs(
  headers: Record<string, string>,
  now = Date.now()
): number | undefined {
  const ms = Number(headers['retry-after-ms']);
  if (Number.isFinite(ms) && ms >= 0) return Math.round(ms);
  const raw = headers['retry-after']?.trim();
  if (!raw) return undefined;
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.round(Number(raw) * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** The provider's error code / type / status fields from the JSON body or `data`. */
function bodyCodes(r: Rec): string[] {
  const codes: string[] = [];
  const add = (o: unknown) => {
    const e = rec(o);
    if (!e) return;
    for (const k of ['code', 'type', 'status']) {
      const v = e[k];
      if (typeof v === 'string' && v.length < 80) codes.push(v.toLowerCase());
    }
    const inner = rec(e.error);
    if (inner && inner !== e) add(inner);
  };
  add(r.data);
  if (typeof r.responseBody === 'string' && r.responseBody.length < 20_000) {
    try {
      add(JSON.parse(r.responseBody));
    } catch {
      /* not JSON: ignored (we never read prose) */
    }
  }
  return codes;
}

function isAbort(r: Rec): boolean {
  return r.name === 'AbortError' || r.name === 'TimeoutError' || r.code === 'ABORT_ERR';
}

/** Classifies a failed model call (see the table at the top of the file). */
export function classifyProviderError(err: unknown, now = Date.now()): ProviderFailure {
  const chain = candidates(err);
  if (chain.some(isAbort)) return { kind: 'aborted', retryable: false };
  for (const r of chain) {
    const status = statusOf(r);
    if (status === undefined) continue;
    const wait = retryAfterMs(headersOf(r), now);
    const after = wait !== undefined ? { retryAfterMs: wait } : {};
    if (status === 429) {
      const quota = bodyCodes(r).some((c) => QUOTA_CODES.has(c));
      return quota
        ? { kind: 'quota', status, retryable: false }
        : { kind: 'rate_limited', status, retryable: true, ...after };
    }
    if (status === 402) return { kind: 'quota', status, retryable: false };
    if (status === 401 || status === 403) return { kind: 'auth', status, retryable: false };
    if (status === 408 || status === 425 || status >= 500)
      return { kind: 'transient', status, retryable: true, ...after };
    if (status >= 400) return { kind: 'bad_request', status, retryable: false };
  }
  for (const r of chain)
    if (typeof r.code === 'string' && NETWORK_CODES.has(r.code))
      return { kind: 'transient', retryable: true };
  return { kind: 'unknown', retryable: false };
}
