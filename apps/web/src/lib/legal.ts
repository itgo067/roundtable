/**
 * Where the Privacy Policy and Terms of Service live (the landing site,
 * apps/landing). VITE_LEGAL_BASE_URL overrides the base (a self-host operator
 * publishes their own); set it to an empty string to hide the links.
 */
const RAW_BASE = import.meta.env.VITE_LEGAL_BASE_URL;
const BASE = (RAW_BASE === undefined ? 'https://r8e.org' : RAW_BASE).replace(/\/+$/, '');

export interface LegalLinks {
  privacy: string;
  terms: string;
}

/** Links for the UI language (/es/… or /en/…, the landing keeps the language in the URL). */
export function legalLinks(language: string | undefined): LegalLinks | null {
  if (!BASE) return null;
  const es = (language ?? '').toLowerCase().startsWith('es');
  return es
    ? { privacy: `${BASE}/es/privacidad`, terms: `${BASE}/es/terminos` }
    : { privacy: `${BASE}/en/privacy`, terms: `${BASE}/en/terms` };
}
