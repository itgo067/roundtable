// Grants: what the API allows for one request (docs/computer.md, «Auth»).
//
// The API authenticates with the shared secret (Bearer COMPUTER_SERVICE_TOKEN)
// and signs, per request, WHO it acts for and WITH WHAT RESOURCES:
//
//   x-computer-grant: v1.<base64url(JSON payload)>.<base64url(HMAC-SHA256)>
//   payload = { sub: userId | '*', plan?: { id, vcpu, ramGb, diskGb, persistent?, idleMinutes? }, iat, exp }
//
// The HMAC key is derived from the shared secret (label below), so there is
// one secret to manage. The service never takes limits from a request body:
// a computer's resources come only from a valid grant, checked against the
// service's own ceilings. apps/api/src/lib/computer/grant.ts is the API's copy;
// a parity test signs there and verifies here.

import crypto from 'node:crypto';

const LABEL = 'roundtable-computer-grant-v1';
/** A grant lives at most this long (clock skew included). */
export const GRANT_MAX_TTL_S = 300;

export function grantKey(serviceToken) {
  return crypto.createHmac('sha256', serviceToken).update(LABEL).digest();
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');

export function signGrant(payload, serviceToken) {
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', grantKey(serviceToken)).update(`v1.${body}`).digest();
  return `v1.${body}.${b64u(sig)}`;
}

/** A user id the service accepts in paths and grants (uuid-like, no separators). */
export const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function validPlan(p) {
  if (!p || typeof p !== 'object') return null;
  const finite = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (typeof p.id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(p.id)) return null;
  if (!finite(p.vcpu) || !finite(p.ramGb) || !finite(p.diskGb)) return null;
  return {
    id: p.id,
    vcpu: p.vcpu,
    ramGb: p.ramGb,
    diskGb: p.diskGb,
    // false: nothing survives sleep (the volume is wiped when it sleeps).
    persistent: p.persistent !== false,
    // Minutes without use before it sleeps; null = COMPUTER_IDLE_MINUTES.
    idleMinutes:
      typeof p.idleMinutes === 'number' && p.idleMinutes >= 1 && p.idleMinutes <= 24 * 60
        ? p.idleMinutes
        : null,
    // No plan limits: the computer gets the whole host (the service's
    // ceilings). Self-host only; the API never signs it on cloud.
    ...(p.full === true ? { full: true } : {}),
  };
}

/**
 * Verifies a grant. Returns `{ ok: true, sub, plan }` (plan may be null) or
 * `{ ok: false, reason }`. Constant-time signature check; expired, not yet
 * valid or too-long-lived grants are refused.
 */
export function verifyGrant(token, serviceToken, nowMs = Date.now()) {
  if (typeof token !== 'string' || token.length > 4096) return { ok: false, reason: 'missing' };
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return { ok: false, reason: 'malformed' };
  const expected = crypto
    .createHmac('sha256', grantKey(serviceToken))
    .update(`v1.${parts[1]}`)
    .digest();
  let given;
  try {
    given = Buffer.from(parts[2], 'base64url');
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'bad_signature' };
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const now = Math.floor(nowMs / 1000);
  const { sub, iat, exp } = payload ?? {};
  if (typeof sub !== 'string' || (sub !== '*' && !USER_ID_RE.test(sub))) {
    return { ok: false, reason: 'bad_subject' };
  }
  if (!Number.isInteger(iat) || !Number.isInteger(exp)) return { ok: false, reason: 'malformed' };
  if (exp < now || iat > now + 30) return { ok: false, reason: 'expired' };
  if (exp - iat > GRANT_MAX_TTL_S) return { ok: false, reason: 'ttl_too_long' };
  const plan = payload.plan === undefined || payload.plan === null ? null : validPlan(payload.plan);
  if (payload.plan && !plan) return { ok: false, reason: 'bad_plan' };
  return { ok: true, sub, plan };
}

/** Constant-time comparison of the Bearer secret. */
export function tokenMatches(given, expected) {
  if (typeof given !== 'string' || !expected) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b) && given.length === expected.length;
}
