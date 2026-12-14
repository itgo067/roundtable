import { useCallback, useMemo, useState } from 'react';
import { storage } from '../lib/storage';
import { useCouncilConfig } from './useCouncilConfig';
import type { ComposerMode } from '../lib/modes';
import type { AutoSeatsPreview } from '@chat/sdk';
import {
  canHoldCouncil,
  resolveSeats,
  seatable,
  seatingOutcome,
  type Seat,
  type SeatSource,
} from '../lib/seating';

const MIXIN_KEY = 'mixinSeated';

function readMixin(): string[] {
  try {
    const raw = storage.get(MIXIN_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export type MultiMode = Extract<ComposerMode, 'mixin' | 'council'>;

export interface Seating {
  /** Who sits at a multi-model mesa (the chosen seats, else the automatic preview). */
  seatsFor: (mode: MultiMode) => Seat[];
  /** True when the user seated them (false: the mode picks on its own). */
  chosenFor: (mode: MultiMode) => boolean;
  /**
   * Seats `keys`: none → Único Automático, one → Único with it fixed, two or
   * more → `chosen` (Mezcla / Consejo). Rejects when the Council cannot be
   * saved (fewer than two providers).
   */
  seat: (keys: readonly string[], chosen: MultiMode | null) => Promise<void>;
  /** Mezcla's seated models for the request (undefined: the automatic group). */
  mixinModelIds: string[] | undefined;
  /** The mesa's own Council seats for the request (undefined: the default config). */
  councilModelIds: string[] | undefined;
}

/** The seats a mesa keeps for itself (per open mesa; none on the home). */
export interface OwnSeats {
  mixin?: string[];
  council?: string[];
}

/**
 * The seating of the mesa for the composer. On the home (a new mesa) the
 * user's defaults: the Council's seats from the server (Ajustes → Consejo),
 * Mezcla's from this browser. In an open mesa its OWN seats (`own`, kept per
 * mesa by useMesaComposer) win, and seating there changes only that mesa
 * (`setOwn`). The one-step change of seats and mode is what the user asked
 * for: the mode never changes on its own.
 */
export function useSeating({
  models,
  auto,
  setMode,
  setSelectedModel,
  own,
  setOwn,
}: {
  models: readonly SeatSource[];
  /**
   * Who Consejo / Mezcla seat on their own, as the API computes them
   * (`/providers/connected`): the preview and its count match what runs.
   */
  auto?: AutoSeatsPreview;
  setMode: (m: ComposerMode) => void;
  setSelectedModel: (key: string | null) => void;
  /** The mesa's own seats; null on the home. */
  own?: OwnSeats | null;
  /** Seats only this mesa (null on the home: seating sets the defaults). */
  setOwn?: ((mode: MultiMode, keys: string[]) => void) | null;
}): Seating {
  const { config, updateConfig } = useCouncilConfig();
  const [mixinKeys, setMixinKeys] = useState<string[]>(readMixin);
  const pool = useMemo(() => seatable(models), [models]);

  const ownCouncil = useMemo(
    () => (own?.council ? resolveSeats(own.council, pool) : []),
    [own?.council, pool]
  );
  const councilResolved = useMemo(
    () =>
      canHoldCouncil(ownCouncil)
        ? ownCouncil
        : config?.mode === 'manual'
          ? resolveSeats(config.modelIds, pool)
          : [],
    [ownCouncil, config, pool]
  );
  // Same rule as the API: a hand-picked Council runs only while 2+ of its
  // seats from 2+ providers are usable; otherwise the automatic one does.
  const councilChosen = canHoldCouncil(councilResolved);
  const council = useMemo(
    () => (councilChosen ? councilResolved : resolveSeats(auto?.council ?? [], pool)),
    [councilChosen, councilResolved, pool, auto?.council]
  );
  const mixinResolved = useMemo(
    () => resolveSeats(own?.mixin && own.mixin.length >= 2 ? own.mixin : mixinKeys, pool),
    [own?.mixin, mixinKeys, pool]
  );
  const mixinChosen = mixinResolved.length >= 2;
  const mixin = useMemo(
    () => (mixinChosen ? mixinResolved : resolveSeats(auto?.mixin ?? [], pool)),
    [mixinChosen, mixinResolved, pool, auto?.mixin]
  );

  const seat = useCallback(
    async (keys: readonly string[], chosen: MultiMode | null) => {
      const out = seatingOutcome(keys, chosen);
      if ((out.mode === 'council' || out.mode === 'mixin') && setOwn) {
        // In an open mesa: these seats belong to this mesa only.
        setOwn(out.mode, out.seats);
      } else {
        if (out.mode === 'council') await updateConfig(out.seats, 'manual');
        if (out.mode === 'mixin') {
          setMixinKeys(out.seats);
          storage.set(MIXIN_KEY, JSON.stringify(out.seats));
        }
      }
      if (out.mode === 'single') setSelectedModel(out.selectedModel);
      setMode(out.mode);
    },
    [updateConfig, setMode, setSelectedModel, setOwn]
  );

  return {
    seatsFor: (m) => (m === 'council' ? council : mixin),
    chosenFor: (m) => (m === 'council' ? councilChosen : mixinChosen),
    seat,
    mixinModelIds: mixinChosen ? mixinResolved.map((s) => s.key) : undefined,
    councilModelIds: canHoldCouncil(ownCouncil) ? ownCouncil.map((s) => s.key) : undefined,
  };
}
