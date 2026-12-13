/* Small inline icons shared by the tool cards (and the reasoning block).
 * Brand icon grammar: stroke SVG, 24 viewBox, 1.75 stroke, round caps and
 * joins, decorative (aria-hidden): the text next to them carries meaning. */

import type { ReactNode } from 'react';

function Stroke({
  className = 'w-3.5 h-3.5',
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

export function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className="w-3 h-3 shrink-0"
      style={{
        transform: open ? 'rotate(90deg)' : 'none',
        transition: 'transform var(--rt-dur-base) var(--rt-ease-out)',
      }}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

/** Magnifying-glass icon used in the "searched the web" line. */
export function SearchIcon() {
  return (
    <Stroke>
      <circle cx="11" cy="11" r="7" />
      <line x1="21" y1="21" x2="16.5" y2="16.5" />
    </Stroke>
  );
}

export function TerminalIcon() {
  return (
    <Stroke>
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </Stroke>
  );
}

/** Wrench icon for the generic (unregistered tool) card. */
export function ToolIcon() {
  return (
    <Stroke>
      <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" />
    </Stroke>
  );
}

/** Checklist icon for the live plan. */
export function PlanIcon() {
  return (
    <Stroke>
      <path d="M10 6h10M10 12h10M10 18h10" />
      <polyline points="3.5 6 5 7.5 7.5 5" />
      <polyline points="3.5 12 5 13.5 7.5 11" />
      <polyline points="3.5 18 5 19.5 7.5 17" />
    </Stroke>
  );
}

export function CheckIcon({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <Stroke className={className}>
      <polyline points="5 12.5 10 17.5 19 7.5" />
    </Stroke>
  );
}

/** Alert circle: failures and warnings (paired with text, never alone). */
export function AlertIcon({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <Stroke className={className}>
      <circle cx="12" cy="12" r="9" />
      <line x1="12" y1="7.5" x2="12" y2="12.5" />
      <line x1="12" y1="16.25" x2="12" y2="16.3" />
    </Stroke>
  );
}

/** Shield: a tool call that waits for the user's approval. */
export function ShieldIcon({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <Stroke className={className}>
      <path d="M12 3l7.5 3v5.5c0 4.5-3.2 8.2-7.5 9.5-4.3-1.3-7.5-5-7.5-9.5V6z" />
    </Stroke>
  );
}

/** Small running ring (the brand spinner, sized for a 12-14px text line). */
export function RunningMark({ size = 12 }: { size?: number }) {
  return (
    <span
      className="rt-spinner shrink-0"
      style={{ width: size, height: size, borderWidth: 1.5 }}
      aria-hidden
    />
  );
}
