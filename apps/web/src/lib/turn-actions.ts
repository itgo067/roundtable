import { createContext, useContext } from 'react';

/**
 * What a card inside a turn can ask the page to do: re-run the turn (a failed
 * tool card's «Reintentar»). Absent on turns that are not the latest or while
 * the agent is still running.
 */
export interface TurnActions {
  retry?: () => void;
}

export const TurnActionsContext = createContext<TurnActions>({});

export function useTurnActions(): TurnActions {
  return useContext(TurnActionsContext);
}
