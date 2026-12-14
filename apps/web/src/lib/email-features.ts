import { useEffect, useState } from 'react';
import { apiGet } from './api-client';

/**
 * Whether this instance sends email (GET /auth/features, public). Without an
 * email provider (self-host default) the UI hides «¿Olvidaste tu contraseña?»
 * and the resend button. Fetched once per page load; a failure means «no».
 */
let pending: Promise<boolean> | null = null;

export function fetchEmailEnabled(): Promise<boolean> {
  pending ??= apiGet<{ email?: boolean }>('/auth/features')
    .then((r) => r?.email === true)
    .catch(() => false);
  return pending;
}

/** Test-only: forget the cached answer. */
export function __resetEmailFeaturesForTests(): void {
  pending = null;
}

/** null while loading, then true / false. */
export function useEmailEnabled(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchEmailEnabled().then((v) => {
      if (alive) setEnabled(v);
    });
    return () => {
      alive = false;
    };
  }, []);
  return enabled;
}

/** Language for the transactional emails, from the UI language. */
export function mailLocale(language: string | undefined): 'es' | 'en' {
  return (language ?? '').toLowerCase().startsWith('es') ? 'es' : 'en';
}
