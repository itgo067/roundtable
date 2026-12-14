/**
 * Sign-up attribution: the landing's links to the sign-up page carry
 * `lv=<visit id>` (a random id of that landing visit, no personal data). It is
 * kept for this tab only (sessionStorage) so a Google sign-up started from
 * the same page still carries it, and sent once as `ref` when the account is
 * created. Instances without an operator module simply ignore it.
 */

const KEY = 'r8e-signup-ref';
const VALID = /^[0-9a-f-]{16,64}$/i;

/** Reads `lv` from the current URL (if any) and keeps it for this tab. */
export function captureSignupRef(search: string = window.location.search): void {
  try {
    const lv = new URLSearchParams(search).get('lv');
    if (lv && VALID.test(lv)) sessionStorage.setItem(KEY, lv);
  } catch {
    /* storage blocked: no attribution */
  }
}

/** The kept reference, or undefined. */
export function signupRef(): string | undefined {
  try {
    const v = sessionStorage.getItem(KEY);
    return v && VALID.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
