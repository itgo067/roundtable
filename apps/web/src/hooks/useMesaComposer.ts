import { useCallback, useEffect, useRef, useState } from 'react';
import { storage } from '../lib/storage';
import type { ComposerMode } from '../lib/modes';
import { loadMesaComposer, saveMesaComposer, type MesaComposer } from '../lib/mesa-composer';
import type { MultiMode, OwnSeats } from './useSeating';

/** The user's defaults: what a new mesa starts with (the home's composer). */
export function readComposerDefault(): MesaComposer {
  const raw = storage.get('composerMode');
  return {
    mode: raw === 'mixin' || raw === 'council' ? raw : 'single',
    model: storage.get('selectedModel'),
  };
}

function writeComposerDefault(v: MesaComposer): void {
  if (v.mode === 'single') storage.remove('composerMode');
  else if (v.mode !== 'imagine') storage.set('composerMode', v.mode);
  if (v.model) storage.set('selectedModel', v.model);
  else storage.remove('selectedModel');
}

export interface MesaComposerApi {
  mode: ComposerMode;
  setMode: (mode: ComposerMode) => void;
  /** Único's fixed model ("provider:modelId"); null is Automático. */
  selectedModel: string | null;
  setSelectedModel: (model: string | null) => void;
  /** This mesa's own seats (null on the home, where the defaults apply). */
  own: OwnSeats | null;
  /** Seats only this mesa (null on the home). */
  setOwn: ((mode: MultiMode, keys: string[]) => void) | null;
}

/**
 * The composer's mode, fixed model and seats PER MESA (design system: «el
 * modo vive en la mesa»). Switching tabs restores that mesa's composer; a
 * mesa never seen here takes its mode and seated models from its last turn
 * (a Consejo stays that Consejo) and the user's defaults for the rest; a new
 * mesa created from the home keeps the composer it was sent with. Changes in a mesa are that
 * mesa's; changes on the home are the user's defaults.
 */
export function useMesaComposer({
  userId,
  mesaId,
  lastMode,
  lastSeats,
  historyReady,
}: {
  userId: string | null;
  /** The mesa on screen; null on the home (a new mesa). */
  mesaId: string | null;
  /** The mode of the mesa's last turn, once its history is loaded (null: none). */
  lastMode: ComposerMode | null;
  /** Who sat at that last turn when it was Mezcla / Consejo ("provider:modelId"). */
  lastSeats?: string[];
  /** True when the mesa on screen has loaded its history. */
  historyReady: boolean;
}): MesaComposerApi {
  const [state, setState] = useState<MesaComposer>(readComposerDefault);
  const stateRef = useRef(state);
  const where = useRef<{ mesaId: string | null; userId: string | null } | null>(null);
  const derive = useRef<string | null>(null);

  const apply = useCallback((next: MesaComposer) => {
    stateRef.current = next;
    setState(next);
  }, []);

  // Another mesa (or another account): bring back its composer.
  useEffect(() => {
    const prev = where.current;
    if (prev && prev.mesaId === mesaId && prev.userId === userId) return;
    where.current = { mesaId, userId };
    derive.current = null;
    if (!mesaId) {
      apply(readComposerDefault());
      return;
    }
    const stored = loadMesaComposer(userId, mesaId);
    if (stored) {
      apply(stored);
      return;
    }
    // A new mesa created from the home keeps what it was sent with.
    if (prev && prev.mesaId === null && prev.userId === userId) {
      saveMesaComposer(userId, mesaId, stateRef.current);
      return;
    }
    apply(readComposerDefault());
    derive.current = mesaId;
  }, [mesaId, userId, apply]);

  // A mesa never kept here: its mode is the one its last turn used.
  useEffect(() => {
    if (!historyReady || !mesaId || derive.current !== mesaId) return;
    // No reply yet (a run re-attached mid-way): wait for its first reply.
    if (!lastMode) return;
    derive.current = null;
    const seats =
      (lastMode === 'mixin' || lastMode === 'council') && lastSeats && lastSeats.length >= 2
        ? { [lastMode]: lastSeats }
        : {};
    apply({ ...stateRef.current, mode: lastMode, ...seats });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seats are read with the mode, once
  }, [historyReady, lastMode, mesaId, apply]);

  const commit = useCallback(
    (patch: Partial<MesaComposer>) => {
      const next = { ...stateRef.current, ...patch };
      apply(next);
      derive.current = null;
      const id = where.current?.mesaId ?? null;
      if (id) saveMesaComposer(where.current?.userId ?? null, id, next);
      else writeComposerDefault(next);
    },
    [apply]
  );

  const setMode = useCallback((mode: ComposerMode) => commit({ mode }), [commit]);
  const setSelectedModel = useCallback((model: string | null) => commit({ model }), [commit]);
  const setOwnSeats = useCallback(
    (mode: MultiMode, keys: string[]) =>
      commit(mode === 'council' ? { council: keys } : { mixin: keys }),
    [commit]
  );

  return {
    mode: state.mode,
    setMode,
    selectedModel: state.model,
    setSelectedModel,
    own: mesaId ? { mixin: state.mixin, council: state.council } : null,
    setOwn: mesaId ? setOwnSeats : null,
  };
}
