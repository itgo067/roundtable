import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * A short text clamped to `lines` lines with «Ver más» / «Ver menos» when it
 * overflows (measured; without layout, as in tests, it trusts `long`). Used
 * by the Council and Mixing frames so a long model answer never stretches
 * its column.
 */
export function Clamp({
  children,
  lines = 2,
  long,
  className = '',
}: {
  children: ReactNode;
  lines?: number;
  /** Fallback when it cannot be measured (jsdom): show the toggle. */
  long?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(Boolean(long));
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => {
      if (el.clientHeight === 0) return; // not laid out: keep the fallback
      setOverflows(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  return (
    <div className={`clamp ${className}`} data-open={open || undefined}>
      <div
        ref={ref}
        className="clamp__body"
        style={open ? undefined : { ['--lines' as string]: lines }}
      >
        {children}
      </div>
      {(overflows || open) && (
        <button
          type="button"
          className="clamp__more"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? t('app.card.showLess') : t('app.card.showMore')}
        </button>
      )}
    </div>
  );
}
