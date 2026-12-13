import type { ComposerMode } from './modes';

/*
 * The composer's mode and seats belong to the MESA (design system
 * MesaAnatomia: «el modo vive en la mesa»): switching tabs brings back that
 * mesa's mode, fixed model and seated models; a new mesa starts from the
 * user's defaults. Kept per user in this browser
 * (`localStorage["mesaComposer:<userId>"]`, a map by mesa id, the most
 * recent last, capped), every access in try/catch: a broken or missing store
 * is simply the defaults.
 */

export interface MesaComposer {
  mode: ComposerMode;
  /** Único's fixed model ("provider:modelId"); null is Automático. */
  model: string | null;
  /** Mezcla's seats in this mesa ("provider:modelId"). */
  mixin?: string[];
  /** Consejo's seats in this mesa ("provider:modelId"). */
  council?: string[];
}

/** How many mesas keep their composer (the oldest go first). */
export const MESA_COMPOSER_MAX = 60;

const MODES: readonly ComposerMode[] = ['single', 'mixin', 'council', 'imagine'];
const key = (userId: string) => `mesaComposer:${userId}`;

function keys(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.filter((x): x is string => typeof x === 'string' && x.includes(':'));
  return out.length > 0 ? out : undefined;
}

/** A stored entry, or null when it is not one. */
export function sanitizeMesaComposer(raw: unknown): MesaComposer | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!MODES.includes(r.mode as ComposerMode)) return null;
  const out: MesaComposer = {
    mode: r.mode as ComposerMode,
    model: typeof r.model === 'string' && r.model.includes(':') ? r.model : null,
  };
  const mixin = keys(r.mixin);
  const council = keys(r.council);
  if (mixin) out.mixin = mixin;
  if (council) out.council = council;
  return out;
}

function readAll(userId: string): Array<[string, MesaComposer]> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(key(userId)) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const out: Array<[string, MesaComposer]> = [];
    for (const item of raw) {
      if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
      const v = sanitizeMesaComposer(item[1]);
      if (v) out.push([item[0], v]);
    }
    return out;
  } catch {
    return [];
  }
}

/** The composer a mesa kept, or null (never stored, or no user). */
export function loadMesaComposer(userId: string | null, mesaId: string): MesaComposer | null {
  if (!userId) return null;
  return readAll(userId).find(([id]) => id === mesaId)?.[1] ?? null;
}

/** Keeps a mesa's composer (most recent last; the oldest beyond the cap go). */
export function saveMesaComposer(userId: string | null, mesaId: string, value: MesaComposer): void {
  if (!userId) return;
  const next = readAll(userId).filter(([id]) => id !== mesaId);
  next.push([mesaId, value]);
  try {
    window.localStorage.setItem(key(userId), JSON.stringify(next.slice(-MESA_COMPOSER_MAX)));
  } catch {
    // Storage full or blocked: the mesa simply starts from the defaults next time.
  }
}
