import type { ReactNode } from 'react';
import { Icon, type IconName } from '../ui/Icon';

/**
 * A finished result, as on the landing's hero frame: white card, hairline,
 * small shadow, a quiet tag (cobalt icon + kind) and the content. Cards
 * arrive with the brand RESOLVE (fade, small rise, blur clearing); a card
 * still being produced shows the cobalt spinner in its tag.
 */
export function ResultCard({
  kind,
  icon,
  tag,
  running = false,
  failed = false,
  label,
  status,
  children,
}: {
  kind: string;
  icon: IconName;
  tag: ReactNode;
  running?: boolean;
  failed?: boolean;
  /** Accessible name of the card (defaults to the tag). */
  label?: string;
  /** Current state of what the card stands for (e.g. a cancelled reminder). */
  status?: string;
  children?: ReactNode;
}) {
  return (
    <article
      className={`res res--${kind} rt-resolve`}
      data-state={running ? 'running' : failed ? 'failed' : 'done'}
      aria-label={label}
      aria-busy={running || undefined}
      data-status={status}
    >
      <p className="tag">
        {running ? (
          <span className="rt-spinner res__spin" aria-hidden />
        ) : (
          <Icon name={failed ? 'alert' : icon} size={14} />
        )}
        <span>{tag}</span>
      </p>
      {children}
    </article>
  );
}
