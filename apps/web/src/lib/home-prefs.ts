import { apiGet, apiPost, apiPut } from './api-client';

/** Home suggestion preferences (Ajustes → Preferencias). */
export interface HomePrefs {
  enabled: boolean;
  mutedKinds: string[];
  dismissedCount: number;
}

export const homePrefsApi = {
  get: () => apiGet<HomePrefs>('/home/preferences'),
  setEnabled: (enabled: boolean) => apiPut('/home/preferences', { enabled }),
  reset: () => apiPost('/home/preferences/reset', {}),
  dismiss: (key: string) => apiPost('/home/suggestions/dismiss', { key }),
  undismiss: (key: string) => apiPost('/home/suggestions/undismiss', { key }),
  mute: (kind: string) => apiPost('/home/suggestions/mute', { kind }),
  unmute: (kind: string) => apiPost('/home/suggestions/unmute', { kind }),
};

/** «followup:file:<id>» → «followup». */
export function keyKind(key: string): string {
  return key.split(':')[0] ?? key;
}
