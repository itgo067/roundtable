import type { ReactNode } from 'react';

/**
 * Heading of one Settings section (the visible title of a tab panel). The
 * description is one or two short sentences; actions sit on the right.
 */
export function SectionHead({
  id,
  title,
  description,
  actions,
  level = 2,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  level?: 2 | 3;
}) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <div className="section__head">
      <div className="min-w-0">
        <Heading id={id} className={level === 2 ? 'settings__title' : 'section__title'}>
          {title}
        </Heading>
        {description && <p className="section__desc">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
