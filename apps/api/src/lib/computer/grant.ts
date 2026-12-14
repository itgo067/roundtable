import crypto from 'node:crypto';
import type { ComputerResources } from './config';

/**
 * Per-request grants for the computer service (docs/computer.md, «Auth»).
 * The API signs WHO it acts for and WITH WHAT RESOURCES; the service never
 * takes limits from a request body. Same format and key derivation as
 * docker/computer/grant.mjs (a parity test signs here and verifies there):
 *
 *   v1.<base64url(JSON { sub, plan?, iat, exp })>.<base64url(HMAC-SHA256)>
 *   key = HMAC-SHA256(COMPUTER_SERVICE_TOKEN, 'roundtable-computer-grant-v1')
 */

const LABEL = 'roundtable-computer-grant-v1';
const TTL_S = 120;

export function signComputerGrant(
  serviceToken: string,
  sub: string,
  plan?: ComputerResources | null,
  nowMs = Date.now()
): string {
  const iat = Math.floor(nowMs / 1000);
  const payload: Record<string, unknown> = { sub, iat, exp: iat + TTL_S };
  if (plan) {
    payload.plan = {
      id: plan.id,
      vcpu: plan.vcpu,
      ramGb: plan.ramGb,
      diskGb: plan.diskGb,
      persistent: plan.persistent,
      idleMinutes: plan.idleMinutes,
      ...(plan.full ? { full: true } : {}),
    };
  }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const key = crypto.createHmac('sha256', serviceToken).update(LABEL).digest();
  const sig = crypto.createHmac('sha256', key).update(`v1.${body}`).digest('base64url');
  return `v1.${body}.${sig}`;
}
