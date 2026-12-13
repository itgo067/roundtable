/**
 * Emailed links carry the token in the URL fragment (`#token=…`) so it never
 * reaches a server log. Reads it, then removes it from the address bar (and
 * history) so it is not left on screen or in a bookmark. The value is kept in
 * memory so a second read (React StrictMode runs initializers twice) still
 * gets it.
 */
let taken = '';

export function takeLinkToken(): string {
  if (typeof window === 'undefined') return '';
  const hash = window.location.hash.replace(/^#/, '');
  const token = new URLSearchParams(hash).get('token') ?? '';
  if (token) {
    taken = token;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  return token || taken;
}

/** Test-only. */
export function __resetLinkTokenForTests(): void {
  taken = '';
}
