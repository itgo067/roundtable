import { useId } from 'react';

/**
 * The Roundtable mark (packages/brand/logo/mark.svg): a round table seen from
 * above, crossed by a cobalt ribbon. The ring follows the current ink so it
 * holds in both themes. Pass `title` to expose it to assistive tech.
 */
export function BrandMark({ size = 24, title }: { size?: number; title?: string }) {
  const mask = `rt-mark-${useId().replace(/:/g, '')}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="32" height="32">
          <rect width="32" height="32" fill="#fff" />
          <path
            d="M18 1.5h4.5v29l-2.25-2.25L18 30.5z"
            fill="#000"
            stroke="#000"
            strokeWidth="3"
            strokeLinejoin="round"
          />
        </mask>
      </defs>
      <circle
        cx="15.5"
        cy="16"
        r="10.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.25"
        mask={`url(#${mask})`}
      />
      <path d="M18 1.5h4.5v29l-2.25-2.25L18 30.5z" fill="var(--accent)" />
    </svg>
  );
}

/** Mark + wordmark, for the rail header. */
export function BrandLockup({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2" style={{ color: 'var(--text-1)' }}>
      <BrandMark size={24} />
      {!collapsed && (
        <span style={{ fontSize: 16, fontWeight: 600, letterSpacing: '-0.02em' }}>Roundtable</span>
      )}
    </span>
  );
}
