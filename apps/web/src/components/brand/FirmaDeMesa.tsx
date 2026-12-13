import { voiceColor, voiceOf, type Voice } from './voices';
import './brand.css';

/** One model that sat at the mesa and how much it spoke there. */
export interface FirmaSeat {
  modelId: string;
  provider?: string | null;
  /** Relative weight in the conversation (turns, votes…); any positive number. */
  weight: number;
}

const R = 30;
const C = 2 * Math.PI * R;
const GAP = 5;
/** More arcs than this stop reading as seats; the rest merge into the last. */
const MAX_ARCS = 5;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h >>> 0;
}

export interface FirmaArc {
  voice: Voice;
  /** Arc length and offset along the ring (circumference units). */
  length: number;
  offset: number;
}

/**
 * The arcs of a firma, reproducible from the mesa id: one per model (in its
 * family's voice; repeated ids merge), proportional to its weight, starting
 * at an angle drawn from the seed. A single model is an almost closed ring.
 */
export function firmaArcs(seed: string, seats: readonly FirmaSeat[]): FirmaArc[] {
  const byVoiceModel = new Map<string, { voice: Voice; weight: number }>();
  for (const s of seats) {
    if (!(s.weight > 0)) continue;
    const key = s.modelId.toLowerCase();
    const prev = byVoiceModel.get(key);
    if (prev) prev.weight += s.weight;
    else byVoiceModel.set(key, { voice: voiceOf(s.modelId, s.provider), weight: s.weight });
  }
  let list = [...byVoiceModel.values()].sort((a, b) => b.weight - a.weight);
  if (list.length > MAX_ARCS) {
    const rest = list.slice(MAX_ARCS - 1).reduce((n, x) => n + x.weight, 0);
    list = [...list.slice(0, MAX_ARCS - 1), { voice: list[MAX_ARCS - 1]!.voice, weight: rest }];
  }
  if (list.length === 0) return [];
  const h = hash(seed);
  // Shuffle the order by seed so two mesas of the same models still differ.
  const rot = h % list.length;
  list = [...list.slice(rot), ...list.slice(0, rot)];
  const total = list.reduce((n, x) => n + x.weight, 0);
  const room = C - GAP * list.length;
  let at = (h >>> 8) % Math.round(C);
  return list.map((x) => {
    const length = Math.max(6, (x.weight / total) * room);
    const arc = { voice: x.voice, length, offset: at };
    at += length + GAP;
    return arc;
  });
}

/**
 * FirmaDeMesa: the mesa's signature, generated from its history. A ring with
 * one arc per model that took part (its voice, its weight) and the cobalt
 * stake that stands for you. Shape only: no text over it; the title, the
 * date and the state words go next to it. Decorative (`aria-hidden`).
 */
export function FirmaDeMesa({
  seed,
  seats,
  size = 32,
  className,
}: {
  seed: string;
  seats: readonly FirmaSeat[];
  size?: number;
  className?: string;
}) {
  const arcs = firmaArcs(seed, seats);
  return (
    <svg
      className={`firma${className ? ` ${className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 80 80"
      aria-hidden
      focusable="false"
      data-arcs={arcs.length}
    >
      {arcs.length === 0 ? (
        <circle className="firma__empty" cx="40" cy="40" r={R} />
      ) : (
        arcs.map((a, i) => (
          <circle
            key={i}
            cx="40"
            cy="40"
            r={R}
            stroke={voiceColor(a.voice)}
            strokeDasharray={`${a.length.toFixed(2)} ${(C - a.length).toFixed(2)}`}
            strokeDashoffset={(-a.offset).toFixed(2)}
            data-voice={a.voice}
          />
        ))
      )}
      <rect className="firma__stake" x="44" y="4" width="7" height="72" rx="1.5" />
    </svg>
  );
}
