import { createContext, useContext } from 'react';

/**
 * Whether the turn a card belongs to is actually running right now. Cards
 * use it to decide whether anything may animate: a plan step «in progress»
 * spins only while its turn runs; when the turn ended (finished, stopped, or
 * paused waiting for the user) it shows a static «en pausa» instead.
 * Defaults to true so a card rendered outside a turn keeps its own state.
 */
export const TurnRunningContext = createContext<boolean>(true);

export function useTurnRunning(): boolean {
  return useContext(TurnRunningContext);
}

/**
 * Whether the turn a card belongs to ended in a failure («No se completó»):
 * the Plan's Anillo breaks in danger at the step it was on.
 */
export const TurnFailedContext = createContext<boolean>(false);

export function useTurnFailed(): boolean {
  return useContext(TurnFailedContext);
}
