import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchImagineUsage, type ImagineUsage } from '../../lib/imagine';

/**
 * The honest line under the composer in Imagine (ImagineEntrada): where the
 * app runs, from the API (`GET /imagine/usage`).
 *
 * - Static apps (v1): built and served from storage, they use no compute:
 *   nothing to say, so no line at all (owner, 2026-11-13).
 * - Server code (v2, when the instance turns it on): it runs on the user's
 *   OWN computer with their plan's resources, and its awake hours count
 *   («N de M horas este mes» when the plan has a monthly cap).
 */
export function ImagineLimits({ refreshKey = 0 }: { refreshKey?: unknown }) {
  const { t, i18n } = useTranslation();
  const [usage, setUsage] = useState<ImagineUsage | null>(null);
  useEffect(() => {
    let off = false;
    fetchImagineUsage()
      .then((u) => !off && setUsage(u))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [refreshKey]);
  if (!usage) return null;
  const r = usage.runtime === 'computer' ? usage.resources : null;
  if (!r) return null;
  const hours = usage.runtime === 'computer' ? usage.hours : null;
  const num = (n: number) => n.toLocaleString(i18n.language, { maximumFractionDigits: 1 });
  return (
    <p className="im-limits meta tnum" data-testid="imagine-limits">
      {t('app.imagine.limits.computer', {
        vcpu: num(r.vcpu),
        ram: num(r.ramGb),
        disk: num(r.diskGb),
      })}
      {hours?.limitSeconds ? (
        <>
          {' · '}
          {t('app.imagine.limits.computerHours', {
            used: num(Math.floor(hours.usedSeconds / 360) / 10),
            limit: num(hours.limitSeconds / 3600),
          })}
        </>
      ) : null}
    </p>
  );
}
