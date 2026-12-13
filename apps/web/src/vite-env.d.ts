/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Public Google OAuth Client ID for "Sign in with Google". */
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  /** Base URL of the Privacy Policy and Terms pages (default https://r8e.org; empty hides them). */
  readonly VITE_LEGAL_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
