import { Fragment, type ReactNode } from 'react';

/** Text with `backticks` as inline code (criteria and agent lines are written that way). */
export function InlineCode({ text }: { text: string }): ReactNode {
  const parts = text.split(/`([^`]+)`/g);
  return parts.map((p, i) =>
    i % 2 === 1 ? (
      <code key={i} className="fx-code">
        {p}
      </code>
    ) : (
      <Fragment key={i}>{p}</Fragment>
    )
  );
}
