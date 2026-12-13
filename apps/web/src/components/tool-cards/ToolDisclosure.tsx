import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronIcon, RunningMark } from './icons';

/**
 * Shared shell for the tool cards: a quiet provenance line (cobalt icon,
 * label, meta, chevron) that expands into one calm hairline panel. Running
 * calls swap the icon for the brand spinner; failed ones tint it danger.
 * Inside the panel, content is flat (wells and dividers, never nested cards).
 */

export type ToolState = 'running' | 'done' | 'error';

const TRIGGER =
  'inline-flex max-w-full items-center gap-1.5 -ml-1.5 px-1.5 py-1 rounded-[var(--r-sm)] text-xs font-medium text-left ' +
  'text-[color:var(--text-2)] transition-colors duration-[var(--rt-dur-fast)] ease-[var(--rt-ease-out)]';

export function ToolDisclosure({
  icon,
  label,
  meta,
  state = 'done',
  ariaLabel,
  defaultOpen = false,
  expandable = true,
  children,
}: {
  icon: ReactNode;
  label: ReactNode;
  /** Secondary text after the label (counts, "running…"). */
  meta?: ReactNode;
  state?: ToolState;
  ariaLabel?: string;
  defaultOpen?: boolean;
  /** False renders a static line (nothing to expand). */
  expandable?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const isOpen = expandable && open;

  const lead = (
    <span
      className="inline-flex shrink-0"
      style={{ color: state === 'error' ? 'var(--danger)' : 'var(--accent)' }}
    >
      {state === 'running' ? <RunningMark /> : icon}
    </span>
  );
  const body = (
    <>
      {lead}
      <span className="min-w-0 truncate">{label}</span>
      {meta ? (
        <span className="shrink-0 font-normal" style={{ color: 'var(--text-3)' }}>
          {meta}
        </span>
      ) : null}
    </>
  );

  return (
    <div className="mb-2 min-w-0" aria-busy={state === 'running' || undefined}>
      {expandable ? (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className={`${TRIGGER} cursor-pointer hover:bg-[var(--hover)] hover:text-[color:var(--text-1)]`}
          aria-expanded={isOpen}
          aria-controls={panelId}
          aria-label={ariaLabel}
        >
          {body}
          <span className="shrink-0" style={{ color: 'var(--text-3)' }}>
            <ChevronIcon open={isOpen} />
          </span>
        </button>
      ) : (
        <div className={TRIGGER}>{body}</div>
      )}

      {isOpen && (
        <div id={panelId} className="mt-1.5 rt-resolve" style={PANEL}>
          {children}
        </div>
      )}
    </div>
  );
}

const PANEL: CSSProperties = {
  display: 'grid',
  gap: 10,
  minWidth: 0,
  padding: '10px 12px',
  border: '1px solid var(--border)',
  borderRadius: 'var(--r-md)',
  backgroundColor: 'var(--bg-elevated)',
  boxShadow: 'var(--shadow-sm)',
};

/** Recessed well for real code / data (tool input, output, sandbox runs). */
export const CODE_WELL: CSSProperties = {
  margin: 0,
  padding: '8px 10px',
  borderRadius: 'var(--r-sm)',
  backgroundColor: 'var(--bg-surface)',
  color: 'var(--text-1)',
  fontFamily: 'var(--font-mono)',
  fontSize: 12,
  lineHeight: 1.55,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  overflowX: 'auto',
};

/** Small caption above a well or group ("Input", "Result"). */
export function FieldLabel({ children, tone }: { children: ReactNode; tone?: 'danger' }) {
  return (
    <span
      className="text-xs font-medium"
      style={{ color: tone === 'danger' ? 'var(--danger)' : 'var(--text-3)' }}
    >
      {children}
    </span>
  );
}

/** One entry inside a panel; entries after the first get a hairline divider. */
export function PanelItem({ index, children }: { index: number; children: ReactNode }) {
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5"
      style={index > 0 ? { borderTop: '1px solid var(--border)', paddingTop: 10 } : undefined}
    >
      {children}
    </div>
  );
}
