import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Keeps a long card body at a fixed height with a soft fade and «Ver más»,
 * so a card never makes the conversation jump or grow the page.
 */
export function Capped({ children, max = 288 }: { children: ReactNode; max?: number }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setOverflows(el.scrollHeight > max + 8);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [max]);

  return (
    <div className="capped" data-open={open || undefined} data-overflows={overflows || undefined}>
      <div ref={ref} className="capped__body" style={open ? undefined : { maxHeight: max }}>
        {children}
      </div>
      {overflows && (
        <button
          type="button"
          className="link-btn capped__more"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? t('app.card.showLess') : t('app.card.showMore')}
        </button>
      )}
    </div>
  );
}
