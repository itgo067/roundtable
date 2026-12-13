import type { FactoryActivity } from '../../lib/imagine-factory';

/*
 * The agent's live state as a 3×3 dot matrix: each kind of work has its own
 * rhythm (writing sweeps, reading scans, running pulses, thinking twinkles),
 * so a glance tells what a node is doing. Still under reduced motion.
 */
const DELAYS: Record<FactoryActivity['kind'] | 'think', number[]> = {
  write: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
  read: [0, 0.3, 0.6, 0, 0.3, 0.6, 0, 0.3, 0.6],
  run: [0.4, 0.2, 0.4, 0.2, 0, 0.2, 0.4, 0.2, 0.4],
  server: [0, 0, 0, 0.3, 0.3, 0.3, 0.6, 0.6, 0.6],
  look: [0.6, 0.3, 0, 0.6, 0.3, 0, 0.6, 0.3, 0],
  say: [0.9, 0.1, 0.5, 0.3, 1, 0.7, 0.2, 0.6, 0.4],
  think: [0.9, 0.1, 0.5, 0.3, 1, 0.7, 0.2, 0.6, 0.4],
};

export function PixelLoader({ kind = 'think' }: { kind?: FactoryActivity['kind'] | 'think' }) {
  return (
    <span className="fxg-px" data-kind={kind} aria-hidden>
      {DELAYS[kind].map((d, i) => (
        <i key={i} style={{ animationDelay: `${d}s` }} />
      ))}
    </span>
  );
}
