import type { CSSProperties, ReactNode } from 'react';
import type { ToolCallRecord } from '../../types/chat';
import type { CardCarry } from '../../lib/carry';
import type { Provenance } from '../../lib/receipt';
import { BoardCell } from '../mesa/BoardCell';
import { collectWebSources } from '../tool-cards/WebSearchCard';
import { asTable } from '../tool-cards/PythonRunCard';

/*
 * An exchange's RESULTS board («Columna + tarjetas»): the conversation (your
 * bubble, the agent's prose, the question lines, the activity) reads in the
 * spine column; only what the agent PRODUCED is a card, on this board at the
 * full width of the panel, directly under the prose that explains it. It is
 * a ROW-MAJOR grid: cards read left → right, top → bottom in the order of
 * the story (the plan, the work as it happened, the deliverables; for the
 * Council La Ronda, the vote, the deliberation; for Mixing one card per
 * model). There is no packing: a card never lands above one that
 * came before it; a short card next to a tall one leaves a small gap
 * (acceptable), never a wrong order. Each card's width depends on WHAT it is
 * (`spanOf`, the one mapping, documented in docs/web-app.md); heights are
 * natural (`align-items: start`). Appended cards only extend the flow, so
 * nothing already on the board moves.
 */

/** Columns a card wants on the widest board; `full` is the whole row. The
 *  board clamps it to its own column count (`spanCols`). */
export type BlockSpan = 1 | 2 | 3 | 'full';

export interface BoardBlock {
  key: string;
  span: BlockSpan;
  /** Kind tag for styling / tests (`data-kind`). */
  kind: string;
  node: ReactNode;
  /** What the card becomes in another mesa («Mover a…», drag to a tab). */
  carry?: CardCarry | null;
  /** Its «Cómo se hizo» (the card turns to show it); none for the process cards. */
  provenance?: Provenance | null;
}

/** Columns a span takes on a board of `cols` columns. */
export function spanCols(span: BlockSpan, cols: number): number {
  return span === 'full' ? cols : Math.max(1, Math.min(span, cols));
}

/** Board columns for a width: 1 on phones, 2 ≥768, 3 ≥1280, 4 ≥1800, never
 *  narrower than `minCol` per column. `width` is the board's outer width. */
export function boardColumns(width: number, inner = width, gap = 16, minCol = 300): number {
  const target = width >= 1800 ? 4 : width >= 1280 ? 3 : width >= 768 ? 2 : 1;
  const fit = Math.max(1, Math.floor((inner + gap) / (minCol + gap)));
  return Math.max(1, Math.min(target, fit));
}

/** Research with this many sources (or more) takes two columns. */
const WIDE_RESEARCH = 4;

/**
 * THE size mapping: how wide each result card is. Everything the board
 * shows goes through here (prose, the request and the activity are never
 * cards: they live in the spine).
 *
 * | element                                          | span                  |
 * |--------------------------------------------------|-----------------------|
 * | plan                                             | 1                     |
 * | lines, connector, approval (incl. the native series delete) | 1          |
 * | research                                         | 1, 2 with ≥ 4 sources |
 * | Python                                           | 1, 2 when its output is a table |
 * | document, reminder, note, event (Google or native Evento), task / list,  |
 * | contact, edited note, calendar, mail             | 1                     |
 * | La Ronda (the Council's seats and votes)        | 2                     |
 * | Council vote, Mixing model                       | 1                     |
 * | Council deliberation («Ver cómo deliberó»)       | 2                     |
 * | Imagine: Equipo, Plan, Publicar / Publicado, GitHub | 1                  |
 * | Imagine: Revisa (checks), Decidí, Solo preguntar | 1                     |
 * | Imagine: Vista previa, its failure card          | 2                     |
 * | Imagine factory: Equipo, Plan (the graph)        | full                  |
 * | Imagine factory: App en vivo                     | 2                     |
 * | Imagine factory: approval, Presupuesto agotado   | 1                     |
 * | Navegador: 2 while it works, 1 once it ended     | 2 / 1                 |
 * | Navegador result: 1, 2 with a table              | 1 / 2                 |
 */
export function spanOf(
  kind: string,
  hint: { tool?: string; calls?: readonly ToolCallRecord[]; wide?: boolean } = {}
): BlockSpan {
  switch (kind) {
    case 'browser':
    case 'browser-result':
      return hint.wide ? 2 : 1;
    case 'ronda':
    case 'deliberation':
    case 'im-preview':
    case 'im-fail':
      return 2;
    case 'fx-graph':
      return 'full';
    case 'result':
    case 'deliverable': {
      const calls = hint.calls ?? [];
      if (hint.tool === 'web_search')
        return collectWebSources([...calls]).length >= WIDE_RESEARCH ? 2 : 1;
      if (hint.tool === 'run_python') {
        const last = calls[calls.length - 1]?.result as
          | { stdout?: string; result?: string }
          | undefined;
        const out = (last?.stdout ?? '').trim() || (last?.result ?? '').trim();
        return out && asTable(out) ? 2 : 1;
      }
      return 1;
    }
    default:
      return 1;
  }
}

/**
 * Lays out an exchange's result cards on `cols` columns: a CSS grid in DOM
 * order (the reading order), each cell spanning its columns. One column is
 * the same grid with one track.
 */
export function Board({
  blocks,
  cols,
  gap = 16,
}: {
  blocks: BoardBlock[];
  cols: number;
  gap?: number;
}) {
  return (
    <div
      className="board__grid"
      data-cols={cols}
      style={{ ['--cols' as string]: cols, ['--gap' as string]: `${gap}px` } as CSSProperties}
    >
      {blocks.map((b) => (
        <BoardCell
          key={b.key}
          kind={b.kind}
          carry={b.carry ?? null}
          provenance={b.provenance ?? null}
          style={{ ['--s' as string]: spanCols(b.span, cols) } as CSSProperties}
        >
          {b.node}
        </BoardCell>
      ))}
    </div>
  );
}
