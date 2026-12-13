import type { ComposerMode } from '../../lib/modes';
import { IMAGINE_TEAM_VOICES, VOICE_VARS } from '../../lib/voices';

/** Seats drawn when a multi-model mode has no seated models yet. */
const DEFAULT_VOICES = [VOICE_VARS[0], VOICE_VARS[1], VOICE_VARS[2]];
/** At most this many seats are drawn (a bigger table reads as a ring of dots). */
const MAX_SEATS = 8;

const f = (x: number) => Math.round(x * 10) / 10;

interface Seat {
  x: number;
  y: number;
  color: string;
}

/** Where each seat sits for a mode (the design system's SelectorDeModo geometry). */
export function seatsOf(mode: ComposerMode, size: number, voices?: readonly string[]): Seat[] {
  const c = size / 2;
  const r = size * 0.36;
  if (mode === 'single') {
    return [{ x: c, y: c - r, color: voices?.[0] ?? 'var(--ink-meta)' }];
  }
  const cols =
    mode === 'imagine'
      ? IMAGINE_TEAM_VOICES
      : (voices && voices.length > 0 ? voices : DEFAULT_VOICES).slice(0, MAX_SEATS);
  const n = cols.length;
  // Two seats sit left and right (never on the stake's vertical).
  const start = n === 2 ? 180 : -90;
  return cols.map((color, k) => {
    const a = ((start + (360 / n) * k) * Math.PI) / 180;
    return { x: c + r * Math.cos(a), y: c + r * Math.sin(a), color };
  });
}

/**
 * The mode as a drawn mesa (SelectorDeModo): a ring, the seats in their
 * voices, and what joins them. Único: one seat and the cobalt stake (you).
 * Mezcla: lines to the centre, where it combines. Consejo: seats joined by
 * vote arcs. Imagine: the five agents and the centre that builds. The same
 * drawing at every size (16 suggestion, 18 / 20 chips and strip, 40 seated
 * menu, 72 mode menu). Seats keep their element across modes, so changing
 * mode moves them in place (`dur-morph`, `ease-out`; reduced motion jumps).
 */
export function ModeGlyph({
  mode,
  size = 20,
  voices,
  className = '',
}: {
  mode: ComposerMode;
  size?: number;
  /** The seated models' voices (single: the fixed model's; none = Automático). */
  voices?: readonly string[];
  className?: string;
}) {
  const S = size;
  const c = S / 2;
  const r = S * 0.36;
  const seatR = Math.max(S * 0.085, 1.6);
  const seatSw = Math.max(S * 0.03, 1.2);
  const lineW = Math.max(S * 0.036, 1.1);
  const seats = seatsOf(mode, S, voices);
  return (
    <svg
      width={S}
      height={S}
      viewBox={`0 0 ${S} ${S}`}
      aria-hidden="true"
      focusable="false"
      className={`mode-glyph ${className}`}
      data-mode={mode}
    >
      <circle
        cx={f(c)}
        cy={f(c)}
        r={f(r)}
        fill="none"
        stroke="var(--control-line)"
        strokeWidth={f(S * 0.06)}
      />
      {mode === 'single' && (
        <rect
          className="mode-glyph__stake"
          x={f(S * 0.569)}
          y={f(S * 0.08)}
          width={f(S * 0.1)}
          height={f(S * 0.84)}
          fill="var(--cobalt)"
        />
      )}
      {mode === 'mixin' && (
        <g className="mode-glyph__links">
          {seats.map((s, k) => (
            <line
              key={k}
              x1={f(s.x)}
              y1={f(s.y)}
              x2={f(c)}
              y2={f(c)}
              stroke="var(--ink-meta)"
              strokeWidth={f(lineW)}
            />
          ))}
          <circle cx={f(c)} cy={f(c)} r={f(S * 0.08)} fill="var(--cobalt)" />
        </g>
      )}
      {mode === 'council' && (
        <g className="mode-glyph__links">
          {seats.map((s, k) => {
            const n = seats[(k + 1) % seats.length]!;
            // Two seats: the vote arcs bow apart (a lens), not one straight line.
            const qy = seats.length === 2 ? c + (k === 0 ? -1 : 1) * r * 0.7 : c;
            return (
              <path
                key={k}
                d={`M${f(s.x)} ${f(s.y)} Q${f(c)} ${f(qy)} ${f(n.x)} ${f(n.y)}`}
                fill="none"
                stroke={s.color}
                strokeWidth={f(lineW)}
              />
            );
          })}
        </g>
      )}
      {mode === 'imagine' && (
        <rect
          className="mode-glyph__links"
          x={f(c - (S * 0.18) / 2)}
          y={f(c - (S * 0.18) / 2)}
          width={f(S * 0.18)}
          height={f(S * 0.18)}
          rx={f(S * 0.03)}
          fill="var(--cobalt)"
        />
      )}
      {seats.map((s, k) => (
        <circle
          key={k}
          className="mode-glyph__seat"
          cx={f(s.x)}
          cy={f(s.y)}
          r={f(seatR)}
          fill={s.color}
          stroke="var(--glyph-ground, var(--elevated))"
          strokeWidth={f(seatSw)}
        />
      ))}
    </svg>
  );
}
