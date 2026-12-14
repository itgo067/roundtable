import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatElapsed } from '../../lib/tool-labels';

/** Minimum time between two screen-reader announcements of the activity. */
export const ANNOUNCE_EVERY_MS = 4_000;
/** The elapsed time shows once an activity lasts this long (no «0 s» flicker). */
export const SHOW_TIME_AFTER_S = 2;

/**
 * A value that changes at most once per `ms` (the latest one always lands):
 * the activity's polite live region never floods a screen reader when the
 * agent hops between tools. Exported for tests.
 */
export function useThrottledValue<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const lastAt = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const wait = Math.max(0, lastAt.current + ms - Date.now());
    const id = window.setTimeout(() => {
      lastAt.current = Date.now();
      setShown(value);
    }, wait);
    return () => window.clearTimeout(id);
  }, [value, shown, ms]);
  return shown;
}

/**
 * The live activity of a running exchange, as one quiet card at the end of
 * its flow: a subtle animated mark, what the agent is doing in plain words
 * («Pensando», «Buscando fuentes», «Redactando ensayo.pdf») and how long
 * this activity has been going («· 12 s»). The timer restarts when the
 * activity changes. Screen readers hear the activity (throttled), never the
 * ticking seconds. It is only rendered while the turn runs. `inline` is the
 * same line without its card (a plain line under the bubble of a thread).
 */
export function ActivityLine({ label, inline = false }: { label: string; inline?: boolean }) {
  const { t } = useTranslation();
  const [since, setSince] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [prevLabel, setPrevLabel] = useState(label);
  if (prevLabel !== label) {
    // A new activity: its timer starts over.
    setPrevLabel(label);
    const at = Date.now();
    setSince(at);
    setNow(at);
  }
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);
  const announced = useThrottledValue(label, ANNOUNCE_EVERY_MS);
  const secs = Math.floor((now - since) / 1_000);
  return (
    <div className={inline ? 'activity activity--inline' : 'activity'} data-testid="activity">
      <span className="activity__mark" aria-hidden>
        <span />
        <span />
        <span />
      </span>
      <span className="activity__label" aria-hidden>
        {label}
      </span>
      {secs >= SHOW_TIME_AFTER_S && (
        <span className="activity__time tnum" aria-hidden>
          · {formatElapsed(secs, t as never)}
        </span>
      )}
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announced}
      </span>
    </div>
  );
}
