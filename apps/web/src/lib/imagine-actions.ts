import { createContext, useContext } from 'react';
import type { ImaginePublish } from './imagine';

/**
 * What the Imagine cards can tell the page: the user approved or declined a
 * publish, so the reply's state (and the strip's «Te necesita») updates
 * without a reload (the server already saved it on the reply); and «tell the
 * team» (a one-tap change from «Decidí»): queued as a follow-up while the run
 * works, else sent as a new Imagine request. Resolves false when it could not
 * be sent.
 */
export interface ImagineActions {
  onPublishChange?: (projectId: string, publish: ImaginePublish) => void;
  tellTeam?: (text: string) => Promise<boolean>;
}

export const ImagineActionsContext = createContext<ImagineActions>({});

export function useImagineActions(): ImagineActions {
  return useContext(ImagineActionsContext);
}
