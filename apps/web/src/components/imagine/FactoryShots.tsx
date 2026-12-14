import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFactoryActions } from '../../lib/imagine-factory-actions';
import { captureSrc, type FactoryEvidence } from '../../lib/imagine-factory';

/*
 * A capture the factory took, as a thumbnail (the graph's panel). Captures in
 * the person's computer load through the factory's own route
 * (`loadShot`); data URLs show as they are.
 */

function useShot(e: FactoryEvidence): string | null {
  const { loadShot } = useFactoryActions();
  const direct = e.kind === 'screenshot' ? captureSrc(e) : null;
  const inComputer =
    e.kind === 'screenshot' && !direct && e.artifact?.startsWith('/') ? e.artifact : null;
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    if (!inComputer || !loadShot) return;
    let url: string | null = null;
    let off = false;
    loadShot(inComputer)
      .then((u) => {
        url = u;
        if (!off) setLoaded(u);
      })
      .catch(() => undefined);
    return () => {
      off = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [inComputer, loadShot]);
  return direct ?? loaded;
}

/** A capture as a thumbnail in the factory's thread (opens the full image). */
export function ShotThumb({ e }: { e: FactoryEvidence }) {
  const { t } = useTranslation();
  const src = useShot(e);
  if (!src) return <span className="fxt__shot" data-loading aria-hidden />;
  return (
    <a className="fxt__shot" href={src} target="_blank" rel="noreferrer noopener">
      <img src={src} alt={t('app.factory.thread.shotAlt')} loading="lazy" />
    </a>
  );
}
