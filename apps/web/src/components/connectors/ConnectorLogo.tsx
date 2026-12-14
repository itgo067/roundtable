import { useState } from 'react';
import { BRAND_MARKS } from './brand-marks';

/** Logo sent by the API for an entry (registry or aggregator apps). */
export type ConnectorLogoSource =
  | { kind: 'svg'; path: string; hex: string }
  | { kind: 'img'; url: string };

/**
 * Curated brands whose mark is not in Simple Icons: the API serves the
 * vendor's own icon (GET /mcp/directory/:id/icon, cached, raster only).
 */
const SERVED_ICONS = new Set(['monday', 'granola', 'canva']);

/** Near-black or near-white brand colors would vanish in one theme. */
function isNeutral(hex: string): boolean {
  const n = parseInt(hex, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum < 0.2 || lum > 0.92;
}

export function resolveLogo(id: string, logo?: ConnectorLogoSource | null) {
  if (logo) return logo;
  const mark = BRAND_MARKS[id];
  if (mark) return { kind: 'svg' as const, path: mark.path, hex: mark.hex };
  // Registry entries: the API serves their icon (404 → initials via onError).
  if (SERVED_ICONS.has(id) || id.startsWith('reg:'))
    return { kind: 'img' as const, url: `/api/mcp/directory/${encodeURIComponent(id)}/icon` };
  return null;
}

/**
 * The service's own logo on a quiet tile (brand color, dark marks follow the
 * text color so they read in both themes). Falls back to its initials when
 * there is no logo or the image fails to load.
 */
export function ConnectorLogo({
  id,
  mark,
  logo,
  size = 'md',
}: {
  id: string;
  /** One or two letters, the fallback. */
  mark: string;
  logo?: ConnectorLogoSource | null;
  size?: 'sm' | 'md';
}) {
  const [failed, setFailed] = useState(false);
  const source = resolveLogo(id, logo);
  const cls = `connector-logo connector-logo--${size}`;

  if (source?.kind === 'svg') {
    return (
      <span className={cls} aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          focusable="false"
          fill={isNeutral(source.hex) ? 'currentColor' : `#${source.hex}`}
        >
          <path d={source.path} />
        </svg>
      </span>
    );
  }
  if (source?.kind === 'img' && !failed) {
    return (
      <span className={`${cls} connector-logo--img`} aria-hidden="true">
        <img
          src={source.url}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  return (
    <span className={`${cls} connector-logo--text`} aria-hidden="true">
      {mark}
    </span>
  );
}
