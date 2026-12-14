import { useTranslation } from 'react-i18next';
import './brand.css';

export type AnilloState = 'running' | 'paused' | 'done' | 'failed';

const R = 22;
const C = 2 * Math.PI * R;
const GAP = 4;

/**
 * The brand ring as progress and state: it fills by real plan steps, spins
 * only while running, closes with a POP on «Listo» and breaks in `danger` on
 * «No se completó». Done segments in ink, the current step in cobalt, the
 * pending ones in the control line. The ring is `aria-hidden`; the text next
 * to it (or `label`, read by screen readers only) carries the meaning:
 * «3 de 5 pasos». Sizes: 16px in the Mesa strip, 28px in the Plan card,
 * 96px+ only in the brand register. Reduced motion paints the state.
 */
export function Anillo({
  steps,
  done,
  state,
  size = 16,
  label,
  className,
}: {
  steps: number;
  done: number;
  state: AnilloState;
  size?: number;
  /** Screen-reader text; defaults to «N de M pasos». Pass null when the caller says it. */
  label?: string | null;
  className?: string;
}) {
  const { t } = useTranslation();
  const total = Math.max(1, Math.round(steps));
  const finished = Math.min(Math.max(0, Math.round(done)), total);
  const seg = C / total;
  const len = Math.max(1, seg - (total > 1 ? GAP : 0));
  const sr = label === undefined ? t('brand.ring.steps', { done: finished, count: total }) : label;

  const kind = (i: number): 'done' | 'cur' | 'todo' | 'fail' => {
    if (i < finished) return 'done';
    if (i === finished) {
      if (state === 'failed') return 'fail';
      if (state === 'running') return 'cur';
    }
    return 'todo';
  };

  return (
    <span className={`anillo${className ? ` ${className}` : ''}`} data-state={state}>
      <svg width={size} height={size} viewBox="0 0 56 56" aria-hidden focusable="false">
        {state === 'done' ? (
          <g className="anillo__pop">
            <circle className="anillo__seg" data-kind="done" cx="28" cy="28" r={R} />
            <path className="anillo__check" d="M19 28.5l6 6 12-13" />
          </g>
        ) : (
          <g transform="rotate(-90 28 28)" className="anillo__ring">
            {Array.from({ length: total }, (_, i) => (
              <circle
                key={i}
                className="anillo__seg"
                data-kind={kind(i)}
                cx="28"
                cy="28"
                r={R}
                strokeDasharray={`${len.toFixed(2)} ${(C - len).toFixed(2)}`}
                strokeDashoffset={(-i * seg).toFixed(2)}
              />
            ))}
          </g>
        )}
      </svg>
      {sr ? <span className="sr-only">{sr}</span> : null}
    </span>
  );
}
