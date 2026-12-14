import type { FactoryState } from './orchestrator/state';

/**
 * Events of a factory run, in the spirit of the current engine
 * (`engine.ts`, `emit` + `state`): EVERY event carries the whole state
 * snapshot, so a client that re-attaches mid-run (or reloads) draws the same
 * thing from the last event alone. The extra fields only say what changed.
 */

export type FactoryEventType =
  /** The snapshot, unchanged meaning (sent on start and on re-attach). */
  | 'imagine.factory.state'
  /** Planning started / the plan, team and models are ready. */
  | 'imagine.factory.planning'
  | 'imagine.factory.plan'
  /** A task changed status (`taskId`, `status`). */
  | 'imagine.factory.task'
  /** An evaluation finished (`taskId`, `ok`, `failing`). */
  | 'imagine.factory.evidence'
  /** A correction (and re-verification) was added (`taskId`, `added`). */
  | 'imagine.factory.correction'
  /** The quality gate changed (`gate`). */
  | 'imagine.factory.gate'
  /** Something waits for the person's approval (`approval`). */
  | 'imagine.factory.approval'
  /** Something the runtime of a task reported (`taskId`, `event`). */
  | 'imagine.factory.agent'
  | 'imagine.factory.paused'
  | 'imagine.factory.resumed'
  /** Final events: the run ended (or stopped to wait for an approval). */
  | 'imagine.factory.done'
  | 'imagine.factory.waiting'
  | 'imagine.factory.failed'
  | 'imagine.factory.stopped'
  | 'imagine.factory.budget';

export interface FactoryEvent {
  type: FactoryEventType;
  state: FactoryState;
  [key: string]: unknown;
}

export type FactoryEmit = (event: FactoryEvent) => void;
