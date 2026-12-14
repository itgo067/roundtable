import { createContext, useContext } from 'react';
import { requestLivePreview } from './imagine-factory';

/**
 * What the factory's cards can ask of the API for THIS mesa. ChatPage
 * provides it (it knows the conversation and re-attaches to the stream when
 * a waiting run continues); without a provider the controls are not shown.
 */
export interface FactoryActions {
  /** «Aprobar» / «Rechazar»; a run that was waiting continues on a new stream. */
  decide?: (approvalId: string, approved: boolean) => Promise<unknown>;
  raiseLimits?: (limits: { tokens: number; minutes: number }) => Promise<unknown>;
  control?: (action: 'pause' | 'resume' | 'stop') => Promise<unknown>;
  livePreview: (slug: string, port: number) => Promise<{ path: string; expiresAt: string }>;
  /** A capture inside the person's computer as a browser URL (an object URL). */
  loadShot?: (path: string) => Promise<string>;
}

export const FactoryActionsContext = createContext<FactoryActions>({
  livePreview: requestLivePreview,
});

export function useFactoryActions(): FactoryActions {
  return useContext(FactoryActionsContext);
}
