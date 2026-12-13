import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Board, boardColumns, spanCols, spanOf } from './Board';

describe('board columns', () => {
  it('1 on phones, 2 from 768, 3 from 1280, 4 from 1800, never under 300px each', () => {
    expect(boardColumns(390, 358)).toBe(1);
    expect(boardColumns(768, 720)).toBe(2);
    expect(boardColumns(1440, 1392)).toBe(3);
    expect(boardColumns(1920, 1872)).toBe(4);
    // A wide window whose board is narrow (padding) still keeps 300px cards.
    expect(boardColumns(1300, 900)).toBe(2);
  });

  it('a span never exceeds the board; «full» is the whole row', () => {
    expect(spanCols(2, 1)).toBe(1);
    expect(spanCols(2, 3)).toBe(2);
    expect(spanCols('full', 4)).toBe(4);
    expect(spanCols(1, 4)).toBe(1);
  });
});

describe('spanOf: each card as wide as its element', () => {
  const search = (n: number) => [
    {
      name: 'web_search',
      result: { results: Array.from({ length: n }, (_, i) => ({ url: `https://s${i}.org` })) },
    },
  ];
  const py = (stdout: string) => [{ name: 'run_python', result: { stdout } }];

  it('Council / Mixing model cards and the vote are one column; the deliberation two', () => {
    for (const k of ['member', 'tally']) expect(spanOf(k)).toBe(1);
    expect(spanOf('deliberation')).toBe(2);
  });

  it('plan, lines and small results are one column', () => {
    for (const k of ['plan', 'lines', 'connector', 'approval']) expect(spanOf(k)).toBe(1);
    expect(spanOf('result', { tool: 'create_reminder', calls: [] })).toBe(1);
    expect(spanOf('deliverable', { tool: 'create_file', calls: [] })).toBe(1);
    // Phase 2: the «Contacto» and «Nota editada» cards are small results too.
    expect(spanOf('result', { tool: 'contact_upsert', calls: [] })).toBe(1);
    expect(spanOf('result', { tool: 'update_note', calls: [] })).toBe(1);
  });

  it('research widens with its sources; Python with a table', () => {
    expect(spanOf('result', { tool: 'web_search', calls: search(3) })).toBe(1);
    expect(spanOf('result', { tool: 'web_search', calls: search(5) })).toBe(2);
    expect(spanOf('result', { tool: 'run_python', calls: py('2483') })).toBe(1);
    expect(
      spanOf('result', { tool: 'run_python', calls: py('Mes  Ventas\nEne  10\nFeb  12') })
    ).toBe(2);
  });
});

describe('Board', () => {
  it('is a row-major grid: DOM order = reading order, spans clamped to the board', () => {
    const { container } = render(
      <Board
        cols={2}
        blocks={[
          { key: 'x', kind: 'request', span: 'full', node: <p>uno</p> },
          { key: 'y', kind: 'result', span: 2, node: <p>dos</p> },
          { key: 'z', kind: 'plan', span: 1, node: <p>tres</p> },
        ]}
      />
    );
    const grid = container.querySelector<HTMLElement>('.board__grid')!;
    expect(grid.style.getPropertyValue('--cols')).toBe('2');
    const cells = [...grid.querySelectorAll<HTMLElement>(':scope > .bcell')];
    expect(cells.map((c) => c.textContent)).toEqual(['uno', 'dos', 'tres']);
    expect(cells.map((c) => c.style.getPropertyValue('--s'))).toEqual(['2', '2', '1']);
  });
});
