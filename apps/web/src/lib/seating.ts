import { cleanModelName } from './model-labels';
import { familyName, voiceOf } from './voices';
import type { ComposerMode } from './modes';

/**
 * Seating: which models sit at the mesa. Único seats one (Automático: none
 * yet); Mezcla and Consejo seat several, and the same model may sit more
 * than once (each seat its own angle in the Council, its own instance in
 * Mezcla). A seat is identified by its SEAT ID, mirroring the API
 * (apps/api/src/lib/seats.ts): the model id for a model's first seat,
 * «modelId#n» for the next ones. The user seats models from the
 * composer's model chip (the seated menu, or «Sentar modelos en la mesa…»,
 * the big mesa). The Council's seats live on the server (`/council/config`,
 * manual); Mezcla's are sent with each request (`preferences.mixinModelIds`)
 * and remembered in this browser. Without a choice each mode shows the
 * models it would seat on its own. Keys are "provider:modelId".
 */

/** The minimum a model needs to be seated. */
export interface SeatSource {
  id: string;
  name: string;
  provider: string;
  capabilities?: string[];
}

export interface Seat {
  /** "provider:modelId" (repeats for a model seated twice). */
  key: string;
  /** The seat id: the model id, or «modelId#n» from its second seat on. */
  seatId: string;
  /** Unique per seat ("provider:seatId"): React keys, removal. */
  uid: string;
  id: string;
  provider: string;
  name: string;
  voice: string;
}

/** The most models a multi-model mesa seats (the API's guardrail). */
export const MAX_SEATS = 8;

export const seatKey = (m: { provider: string; id: string }) => `${m.provider}:${m.id}`;

const SEAT_SUFFIX = /#(\d+)$/;

/** Seat ids for models in seating order (the API's `seatIdsFor`). */
export function seatIdsFor(ids: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return ids.map((id) => {
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return n === 1 ? id : `${id}#${n}`;
  });
}

/** The model a seat id belongs to («gpt-4o#2» → «gpt-4o»). */
export function seatModelId(seatId: string): string {
  return seatId.replace(SEAT_SUFFIX, '');
}

/** The seat number of a seat id (1 for a model's first seat). */
export function seatNumber(seatId: string): number {
  const m = SEAT_SUFFIX.exec(seatId);
  return m ? Number(m[1]) : 1;
}

/** Models that can take a seat in Mezcla or Consejo (they answer in text). */
export function seatable<T extends SeatSource>(models: readonly T[]): T[] {
  return models.filter((m) => !m.capabilities || m.capabilities.includes('text'));
}

/**
 * The seats for a list of keys, in order, dropping models that no longer
 * exist. A key that repeats is the same model seated again.
 */
export function resolveSeats(keys: readonly string[], models: readonly SeatSource[]): Seat[] {
  const byKey = new Map(models.map((m) => [seatKey(m), m]));
  const found = keys
    .map((key) => ({ key, m: byKey.get(key) }))
    .filter((x): x is { key: string; m: SeatSource } => Boolean(x.m));
  const ids = seatIdsFor(found.map((x) => x.key));
  const out: Seat[] = [];
  for (let i = 0; i < found.length; i++) {
    const { key, m } = found[i]!;
    const n = seatNumber(ids[i]!);
    const seatId = n === 1 ? m.id : `${m.id}#${n}`;
    out.push({
      key,
      seatId,
      uid: `${m.provider}:${seatId}`,
      id: m.id,
      provider: m.provider,
      name: cleanModelName(m.name),
      voice: voiceOf({ id: m.id, name: m.name, provider: m.provider }),
    });
  }
  return out;
}

/**
 * Short names for a seated mesa («Claude · GPT · Gemini»): the family when it
 * is unique among the seats, else the model's own name.
 */
export function seatNames(seats: ReadonlyArray<Pick<Seat, 'id' | 'name'>>): string[] {
  const fam = seats.map((s) => familyName({ id: s.id, name: s.name }));
  return fam.map((f, i) => (fam.filter((x) => x === f).length > 1 ? seats[i]!.name : f));
}

/**
 * True when the seats can hold a Council: 2 to 8 seats. The same model may
 * sit twice (each seat argues from its own angle); the old «two providers»
 * rule is gone (2026-11-11).
 */
export function canHoldCouncil(seats: readonly Seat[]): boolean {
  return seats.length >= 2 && seats.length <= MAX_SEATS;
}

/** How many times each "provider:modelId" sits. */
export function seatCounts(keys: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const k of keys) out.set(k, (out.get(k) ?? 0) + 1);
  return out;
}

/**
 * What seating `keys` means for the composer. None: Único with Automático.
 * One: Único with that model fixed (a multi-model mesa with one seat goes
 * back to Único). Two or more: the multi-model mode the user chose.
 */
export function seatingOutcome(
  keys: readonly string[],
  chosen: Extract<ComposerMode, 'mixin' | 'council'> | null
): { mode: ComposerMode; selectedModel: string | null; seats: string[] } {
  if (keys.length === 0) return { mode: 'single', selectedModel: null, seats: [] };
  if (keys.length === 1 || !chosen) return { mode: 'single', selectedModel: keys[0]!, seats: [] };
  return { mode: chosen, selectedModel: null, seats: keys.slice(0, MAX_SEATS) };
}

/**
 * Why a saved seat can (or cannot) sit right now. `ok`: the model is in the
 * user's usable list. `inactive`: its provider is switched «Inactivo» (the
 * seat comes back when it is switched on). `unavailable`: the provider was
 * disconnected, the model was deactivated in «Modelos activos» or left the
 * catalogue.
 */
export type SeatStatus = 'ok' | 'inactive' | 'unavailable';

export function seatStatus(
  key: string,
  models: readonly SeatSource[],
  providers: ReadonlyArray<{ id: string; enabled: boolean }>
): SeatStatus {
  if (models.some((m) => seatKey(m) === key)) return 'ok';
  const at = key.indexOf(':');
  const provider = at > 0 ? key.slice(0, at) : '';
  return providers.some((p) => p.id === provider && !p.enabled) ? 'inactive' : 'unavailable';
}

/**
 * A manual Council as it will really run (mirrors the API's
 * validateCouncilConfig): the seats that can sit, those that cannot (never
 * counted as participating), and whether the manual set still holds a
 * Council (2 to 8 usable seats; a model may repeat). When it does not, the
 * API falls back to the automatic selection.
 */
export function manualCouncilStatus(
  keys: readonly string[],
  models: readonly SeatSource[],
  providers: ReadonlyArray<{ id: string; enabled: boolean }>
): {
  seats: Array<{ key: string; status: SeatStatus }>;
  usable: string[];
  holds: boolean;
} {
  const seats = keys.map((key) => ({
    key,
    status: seatStatus(key, models, providers),
  }));
  const usable = seats.filter((s) => s.status === 'ok').map((s) => s.key);
  return {
    seats,
    usable,
    holds: usable.length >= 2 && usable.length <= MAX_SEATS,
  };
}

/* ── Tier heuristics (same as backend) ── */
const LIGHT_HINTS = [
  'mini',
  'flash',
  'lite',
  'haiku',
  'nano',
  'small',
  'fast',
  'swift',
  'instant',
  'tiny',
];
const STRONG_HINTS = [
  'pro',
  'max',
  'reasoner',
  'thinking',
  'opus',
  'large',
  'ultra',
  'preview',
  'sonnet',
  'turbo',
  'flagship',
  'plus',
];

export function computeTier(modelId: string): 'strong' | 'light' {
  const name = modelId.toLowerCase();
  if (LIGHT_HINTS.some((h) => name.includes(h))) return 'light';
  if (STRONG_HINTS.some((h) => name.includes(h))) return 'strong';
  return 'strong';
}

/** The minimum of a message needed to know who spoke in it. */
interface SpokenMessage {
  role: string;
  provider?: string;
  model?: string;
  councilInfo?: { members: Array<{ modelId: string; provider: string }> };
  mixinMembers?: Array<{ modelId: string; provider: string }>;
}

/**
 * Who sat at a mesa, from its messages (its signature, FirmaDeMesa): one
 * seat per model, weighted by how many replies it took part in.
 */
export function messageSeats(
  messages: readonly SpokenMessage[]
): Array<{ modelId: string; provider: string | null; weight: number }> {
  const seats = new Map<string, { modelId: string; provider: string | null; weight: number }>();
  const add = (modelId: string, provider: string | null) => {
    const cur = seats.get(modelId);
    if (cur) cur.weight += 1;
    else seats.set(modelId, { modelId, provider, weight: 1 });
  };
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    if (m.councilInfo?.members.length)
      m.councilInfo.members.forEach((x) => add(x.modelId, x.provider));
    else if (m.mixinMembers?.length) m.mixinMembers.forEach((x) => add(x.modelId, x.provider));
    else if (
      m.model &&
      !['council', 'consensus', 'mixin', 'multi', 'imagine'].includes(m.provider ?? '')
    )
      add(m.model, m.provider ?? null);
  }
  return [...seats.values()];
}
