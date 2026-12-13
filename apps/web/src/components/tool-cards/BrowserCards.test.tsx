import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ToolCallRecord } from '../../types/chat';
import { TurnRunningContext } from '../../lib/turn-running';
import { activityLabel, waitsForApproval } from '../../lib/tool-labels';
import { spanOf } from '../conversation/Board';
import { getToolCard, RESULT_TOOLS, splitToolCalls } from './registry';
import {
  BrowserApprovalCard,
  BrowserCard,
  BrowserResultCard,
  browserBlocksOf,
  browserViewOf,
} from './BrowserCards';

const post = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api-client', () => ({ apiPost: post }));

const ev = (name: string, data: Record<string, unknown>) => ({
  name,
  data: { toolName: 'browse', ...data },
});
const PLAN = ['Buscar', 'Abrir', 'Leer', 'Comparar', 'Elegir', 'Carrito', 'Pagar'];

const navigate: ToolCallRecord = {
  name: 'browse',
  args: {
    action: 'navigate',
    url: 'https://tienda.example/',
    intent: 'Abriendo',
    plan: PLAN,
    step: 1,
  },
  events: [
    ev('browser.step', { step: 1, total: 7, label: 'Abriendo', host: 'tienda.example' }),
    ev('browser.frame', {
      step: 1,
      total: 7,
      label: 'Abriendo',
      url: 'https://tienda.example/',
      host: 'tienda.example',
      shot: 'SHOT1',
    }),
  ],
  result: {
    status: 'ok',
    step: 1,
    total: 7,
    url: 'https://tienda.example/',
    title: 'Tienda',
    actions: 1,
  },
};
const comparing: ToolCallRecord = {
  name: 'browse',
  args: { action: 'extract', intent: 'Comparando precios en 3 tiendas', step: 4 },
  events: [
    ev('browser.step', {
      step: 4,
      total: 7,
      label: 'Comparando precios en 3 tiendas',
      url: 'https://tienda.example/carrito',
      host: 'tienda.example',
    }),
  ],
};
const paying: ToolCallRecord = {
  name: 'browse',
  args: { action: 'click', ref: 'e2', intent: 'Pagando', step: 7 },
  events: [
    ev('approval.request', {
      callId: 'ap-1',
      conversationId: 'conv-1',
      argsSummary: 'action: "click", site: "tienda.example", cost: "89,90 USD"',
      browser: {
        kind: 'payment',
        what: 'Comprar «Zapatillas Trail 42» por 89,90 USD',
        cost: '89,90 USD',
        host: 'tienda.example',
        element: 'Pagar',
      },
    }),
  ],
};
const finish: ToolCallRecord = {
  name: 'browse',
  args: { action: 'finish', intent: 'Listo' },
  result: {
    status: 'done',
    title: 'Zapatillas en 3 tiendas',
    summary: 'El mejor precio es 89,90 USD.',
    table: { columns: ['Tienda', 'Total'], rows: [['tienda.example', '89,90 USD']] },
    url: 'https://tienda.example/carrito',
    host: 'tienda.example',
    steps: 4,
    durationMs: 74_000,
    screenshot: 'FINAL',
  },
};

const t = (key: string, o?: Record<string, unknown>) => (o ? `${key}:${JSON.stringify(o)}` : key);

describe('browser run state', () => {
  it('reads working, needs, done and failed from the calls', () => {
    const working = browserViewOf([navigate, comparing], true);
    expect(working).toMatchObject({
      phase: 'working',
      step: 4,
      total: 7,
      label: 'Comparando precios en 3 tiendas',
      host: 'tienda.example',
      shot: 'SHOT1',
    });
    const needs = browserViewOf([navigate, paying], true);
    expect(needs.phase).toBe('needs');
    expect(needs.approvals[0]).toMatchObject({ kind: 'payment', cost: '89,90 USD' });
    const done = browserViewOf([navigate, finish], false);
    expect(done).toMatchObject({ phase: 'done', shot: 'FINAL', actions: 4, durationMs: 74_000 });
    expect(done.result?.table?.rows).toEqual([['tienda.example', '89,90 USD']]);
    const failed = browserViewOf(
      [{ ...navigate, result: { status: 'blocked', error: 'CAPTCHA', url: 'https://x.example/' } }],
      false
    );
    expect(failed).toMatchObject({ phase: 'failed', errorStatus: 'blocked', host: 'x.example' });
    // A denied action is not a failure: the run went on (or the agent explains).
    const denied = browserViewOf([{ ...paying, result: { status: 'denied' } }], false);
    expect(denied.phase).toBe('closed');
  });

  it('is wide (2 columns) while it works and collapses to 1 when it ends', () => {
    expect(browserBlocksOf([navigate, comparing], true).wide).toBe(true);
    expect(browserBlocksOf([navigate, finish], false)).toMatchObject({ wide: false });
    expect(spanOf('browser', { wide: true })).toBe(2);
    expect(spanOf('browser', { wide: false })).toBe(1);
    expect(spanOf('browser-result', { wide: true })).toBe(2);
    expect(browserBlocksOf([navigate, paying], true).approval?.callId).toBe('ap-1');
  });

  it('is registered as a result card, with human activity labels', () => {
    expect(getToolCard('browse')).toBe(BrowserCard);
    expect(RESULT_TOOLS.has('browse')).toBe(true);
    expect(splitToolCalls([navigate]).results).toHaveLength(1);
    expect(
      activityLabel(
        [{ name: 'browse', args: { action: 'navigate', url: 'https://www.tienda.example/x' } }],
        false,
        t
      )
    ).toBe('app.activity.browseTo:{"site":"tienda.example"}');
    expect(activityLabel([{ name: 'browse', args: { action: 'read' } }], false, t)).toBe(
      'app.activity.browseRead'
    );
    expect(activityLabel([comparing], false, t)).toBe('app.activity.browseRead');
    expect(
      activityLabel(
        [{ name: 'browse', args: { action: 'click', intent: 'Abriendo el carrito' } }],
        false,
        t
      )
    ).toBe('Abriendo el carrito');
    expect(waitsForApproval(paying)).toBe(true);
    expect(activityLabel([paying], false, t)).toBe('app.activity.approval');
  });
});

describe('Navegador card', () => {
  it('shows the site live with the step while it works', () => {
    render(<BrowserCard toolName="browse" calls={[navigate, comparing]} />);
    expect(screen.getByRole('img', { name: /tienda\.example/ })).toHaveAttribute(
      'src',
      'data:image/jpeg;base64,SHOT1'
    );
    expect(screen.getByText('Comparando precios en 3 tiendas')).toBeInTheDocument();
    expect(screen.getByText('Step 4 of 7 · on the cloud computer')).toBeInTheDocument();
    expect(screen.getByText('tienda.example/carrito')).toBeInTheDocument();
    expect(screen.getByText('Live')).toBeInTheDocument();
  });

  it('says it needs you while an action waits for approval', () => {
    const { container } = render(<BrowserCard toolName="browse" calls={[navigate, paying]} />);
    expect(container.querySelector('[data-state="needs"]')).not.toBeNull();
    expect(screen.getByText('Needs you')).toBeInTheDocument();
  });

  it('collapses to the last capture and «Done in N steps» when it ends', () => {
    const { container } = render(
      <TurnRunningContext.Provider value={false}>
        <BrowserCard toolName="browse" calls={[navigate, finish]} />
      </TurnRunningContext.Provider>
    );
    expect(screen.getByText('Done in 4 steps')).toBeInTheDocument();
    expect(screen.getByText(/tienda\.example · 1 min · session closed/)).toBeInTheDocument();
    expect(container.querySelector('.nav-frame[data-compact] img')).toHaveAttribute(
      'src',
      'data:image/jpeg;base64,FINAL'
    );
  });

  it('a blocked site is a human failure with the capture folded', () => {
    render(
      <TurnRunningContext.Provider value={false}>
        <BrowserCard
          toolName="browse"
          calls={[
            {
              ...navigate,
              result: { status: 'blocked', url: 'https://x.example/', screenshot: 'S' },
            },
          ]}
        />
      </TurnRunningContext.Provider>
    );
    expect(screen.getByText('The site blocked the browser')).toBeInTheDocument();
    expect(screen.getByText('See the last screenshot')).toBeInTheDocument();
  });

  it('the result is a normal card with its table', () => {
    const { view } = browserBlocksOf([navigate, finish], false);
    render(<BrowserResultCard result={view.result!} host={view.host} />);
    expect(screen.getByText('Zapatillas en 3 tiendas')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Tienda' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '89,90 USD' })).toBeInTheDocument();
  });
});

describe('browser approval card', () => {
  it('says what it will do and what it costs, and sends the decision', async () => {
    post.mockResolvedValue({ ok: true });
    const approval = browserBlocksOf([navigate, paying], true).approval!;
    render(<BrowserApprovalCard approval={approval} />);
    expect(screen.getByText('The agent wants to pay')).toBeInTheDocument();
    expect(screen.getByText(/Comprar «Zapatillas Trail 42» por 89,90 USD/)).toBeInTheDocument();
    expect(screen.getByText('It is a payment: it cannot be undone from here.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pay 89,90 USD' }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/mcp/approvals/ap-1', {
        approved: true,
        conversationId: 'conv-1',
      })
    );
  });

  it('shows the outcome once decided', () => {
    const decided = browserBlocksOf(
      [
        navigate,
        {
          ...paying,
          events: [
            ...(paying.events ?? []),
            ev('approval.resolved', { callId: 'ap-1', outcome: 'denied' }),
          ],
          result: { status: 'denied' },
        },
      ],
      false
    ).approval!;
    render(<BrowserApprovalCard approval={decided} />);
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });
});
