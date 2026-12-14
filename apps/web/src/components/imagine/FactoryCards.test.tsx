import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { ChatMessage } from '../../types/chat';
import { parseFactoryState, type FactoryView } from '../../lib/imagine-factory';
import { FactoryActionsContext, type FactoryActions } from '../../lib/imagine-factory-actions';
import { rawState, rawTask } from '../../test/factory-state';
import { FactoryApprovalCard, FactoryBudgetCard, FactoryPreviewCard } from './FactoryCards';
import { FactoryGraph } from './FactoryGraph';
import { FactoryThread } from './FactoryThread';

const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiBlob: vi.fn(),
  apiStream: vi.fn(),
}));
vi.mock('../../lib/api-client', async (orig) => ({
  ...(await orig<typeof import('../../lib/api-client')>()),
  ...api,
}));

const { Exchanges } = await import('../conversation/Exchanges');

const view = (over: Record<string, unknown> = {}): FactoryView =>
  parseFactoryState(rawState(over))!;

function withActions(node: ReactNode, actions: Partial<FactoryActions> = {}) {
  const value: FactoryActions = {
    livePreview: vi.fn(async () => ({
      path: '/imagine/live/tok/',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    })),
    ...actions,
  };
  return render(
    <MemoryRouter>
      <FactoryActionsContext.Provider value={value}>{node}</FactoryActionsContext.Provider>
    </MemoryRouter>
  );
}

describe('factory thread (the run told as a conversation)', () => {
  it('says the team in one line and who is fixing what (no dashboard)', () => {
    withActions(<FactoryThread state={view()} live />);
    expect(
      screen.getByText(/I put together a team of 7: Product, Architecture/)
    ).toBeInTheDocument();
    expect(screen.getByText(/Frontend is fixing its part./)).toBeInTheDocument();
    expect(screen.queryByRole('meter')).toBeNull();
  });

  it('what a reviewer found, as a short list, and who is fixing it', () => {
    const s = view({
      tasks: {
        fe: rawTask('fe', 'frontend', [], 'done'),
        'fe.fix1': rawTask('fe.fix1', 'frontend', ['fe'], 'running', {
          round: 1,
          correctionOf: 'fe',
        }),
        rev: rawTask('rev', 'reviewer', ['fe'], 'failed', {
          supersededBy: 'rev.r1',
          evidence: [
            {
              criterionId: 'c1',
              ok: false,
              kind: 'review',
              detail:
                '[veredicto de reviewer] No aprobada.\n- [major] api/db.ts:25: La lista vacía se vuelve a llenar; reproducción confirmada: 0 -> 5. → Sembrar una vez.\n- [minor] web/App.tsx:3: Un texto sin traducir → Traducirlo.',
              at: 1,
            },
          ],
        }),
        'rev.r1': rawTask('rev.r1', 'reviewer', ['fe.fix1'], 'pending', {
          round: 1,
          correctionOf: 'rev',
        }),
      },
      order: ['fe', 'rev', 'fe.fix1', 'rev.r1'],
    });
    withActions(<FactoryThread state={s} live />);
    expect(screen.getByText('Review found 2 problems:')).toBeInTheDocument();
    expect(screen.getByText('La lista vacía se vuelve a llenar')).toBeInTheDocument();
    expect(screen.getByText('Frontend is already fixing it.')).toBeInTheDocument();
  });

  it('a pending approval reads «Action required» with its buttons, inline', () => {
    withActions(<FactoryThread state={view({ status: 'awaiting_approval' })} live />, {
      decide: vi.fn(async () => ({ ok: true })),
    });
    expect(screen.getByText('Action required')).toBeInTheDocument();
    const card = screen.getByRole('group', { name: 'Publish the app?' });
    expect(within(card).getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });

  it('why something is being fixed, in plain words (no «[contrato]», code as code)', () => {
    const s = view({
      tasks: {
        fe: rawTask('fe', 'frontend', [], 'failed', {
          supersededBy: 'fe.fix1',
          evidence: [
            {
              criterionId: 'c1',
              ok: false,
              kind: 'file',
              detail: '[contrato] `web/src/tokens.css` lacks the primary color',
              at: 1,
            },
          ],
        }),
        'fe.fix1': rawTask('fe.fix1', 'frontend', ['fe'], 'running', {
          round: 1,
          correctionOf: 'fe',
        }),
      },
      order: ['fe', 'fe.fix1'],
    });
    withActions(<FactoryThread state={s} live />);
    const line = screen.getByText(/Frontend is fixing:/);
    expect(line.textContent).toBe('Frontend is fixing: web/src/tokens.css lacks the primary color');
    expect(line.querySelector('code')?.textContent).toBe('web/src/tokens.css');
  });

  it('pauses a working run from the «In progress» pill', async () => {
    const control = vi.fn(async () => ({ ok: true }));
    withActions(<FactoryThread state={view()} live />, { control });
    expect(screen.getByText(/In progress · 4 of 7/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(control).toHaveBeenCalledWith('pause');
  });

  it('a finished run says so in one sentence', () => {
    withActions(<FactoryThread state={view({ status: 'done' })} live={false} />);
    expect(screen.getByText(/Done: your app is built and tested/)).toBeInTheDocument();
  });
});

describe('factory graph (the team at work)', () => {
  it('one column per stage after the request; nodes say their state in words', () => {
    withActions(<FactoryGraph state={view()} live />);
    const cols = [...document.querySelectorAll('.fxg-col__name')].map((c) => c.textContent);
    expect(cols).toEqual(['Request', 'Discovery', 'Design', 'Build', 'Verification', 'Delivery']);
    const node = (id: string) => document.querySelector(`[data-node="${id}"]`)!;
    expect(node('req').getAttribute('data-state')).toBe('done');
    expect(node('fe').getAttribute('data-state')).toBe('live');
    expect(within(node('fe') as HTMLElement).getByText('Thinking')).toBeInTheDocument();
  });

  it('a working node says what its agent is doing right now', () => {
    const s = {
      ...view(),
      activity: { 'fe.fix1': { kind: 'write' as const, target: 'hooks/useTasks.ts' } },
    };
    withActions(<FactoryGraph state={s} live />);
    const fe = document.querySelector('[data-node="fe"]') as HTMLElement;
    expect(fe.textContent).toContain('Writing');
    expect(within(fe).getByText('hooks/useTasks.ts').tagName).toBe('CODE');
  });

  it('picking a node shows its criteria in plain words; closing shows the app again', async () => {
    const s = view({
      tasks: {
        fe: rawTask('fe', 'frontend', [], 'done', {
          contract: {
            id: 'fe',
            role: 'frontend',
            title: 'La interfaz',
            dependsOn: [],
            inputs: [],
            outputs: [],
            acceptance: [
              { id: 'c1', text: '`cd web && npm run build` sale con 0', evidence: 'command' },
              { id: 'c2', text: '`GET :5173/` responde 200', evidence: 'http' },
            ],
            budget: { maxSteps: 1, maxTokens: 1, maxMinutes: 1 },
          },
          evidence: [{ criterionId: 'c1', ok: true, kind: 'command', detail: 'ok', at: 1 }],
        }),
      },
      order: ['fe'],
    });
    withActions(<FactoryGraph state={s} live />);
    // A plain click: d3-zoom's mousedown needs a real window view (jsdom has none).
    fireEvent.click(
      (document.querySelector('[data-node="fe"]') as HTMLElement).closest(
        '.react-flow__node'
      ) as HTMLElement
    );
    expect(screen.getByText('Builds without errors')).toBeInTheDocument();
    expect(screen.getByText('The app opens')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close and show the app' }));
    expect(screen.queryByText('Builds without errors')).toBeNull();
  });
});

describe('factory approvals and budget', () => {
  it('approves or declines what waits for the person', async () => {
    const decide = vi.fn(async () => ({ ok: true }));
    const s = view();
    withActions(<FactoryApprovalCard state={s} approval={s.approvals[0]!} />, { decide });
    const card = screen.getByRole('group', { name: 'Publish the app?' });
    expect(within(card).getByText('Publicar la app en turnos-lola.r8e.org')).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(decide).toHaveBeenCalledWith('ship:publish:abc', true);
    expect(within(card).getByText('Approved · the team continues')).toBeInTheDocument();
  });

  it('declines, and says so when sending fails', async () => {
    const decide = vi
      .fn()
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce({ ok: true });
    const s = view();
    withActions(<FactoryApprovalCard state={s} approval={s.approvals[0]!} />, { decide });
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Could not send it');
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(decide).toHaveBeenLastCalledWith('ship:publish:abc', false);
    expect(screen.getByText('Declined · that step is skipped')).toBeInTheDocument();
  });

  it('«presupuesto agotado» raises the limits', async () => {
    const raiseLimits = vi.fn(async () => ({ ok: true }));
    withActions(<FactoryBudgetCard state={view({ status: 'budget_exhausted' })} />, {
      raiseLimits,
    });
    await userEvent.click(screen.getByRole('button', { name: /Raise to 1.5M · 150 min/ }));
    expect(raiseLimits).toHaveBeenCalledWith({ tokens: 1_500_000, minutes: 150 });
    expect(screen.getByText('Limit raised · the team continues')).toBeInTheDocument();
  });
});

describe('factory live preview', () => {
  it('loads the app in a sandboxed frame from the live URL, with a mobile size', async () => {
    const livePreview = vi.fn(async () => ({
      path: '/imagine/live/tok/',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    }));
    withActions(<FactoryPreviewCard state={view()} live />, { livePreview });
    expect(livePreview).toHaveBeenCalledWith('turnos-lola', 5173);
    const frame = await waitFor(() => {
      const f = document.querySelector('iframe');
      expect(f).not.toBeNull();
      return f!;
    });
    expect(frame.getAttribute('src')).toBe('/api/imagine/live/tok/');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(screen.getByRole('link', { name: 'Open in a new tab' })).toHaveAttribute(
      'href',
      '/api/imagine/live/tok/'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Mobile' }));
    expect(screen.getByRole('button', { name: 'Mobile' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('[data-device="mobile"]')).not.toBeNull();
  });

  it('asks for a fresh URL before the current one expires', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let n = 0;
      const livePreview = vi.fn(async () => ({
        path: `/imagine/live/t${++n}/`,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      }));
      withActions(<FactoryPreviewCard state={view()} live />, { livePreview });
      await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
      await vi.advanceTimersByTimeAsync(3 * 60_000 + 1000);
      await waitFor(() => expect(livePreview).toHaveBeenCalledTimes(2));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('factory on the board', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const mesa = (s: FactoryView): ChatMessage[] => [
    { id: 'u1', role: 'user', content: 'Hazme una app de turnos' },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Esperando tu aprobación para seguir.',
      provider: 'imagine',
      model: 'imagine',
      imagineFactory: s,
    },
  ];

  it('tells the run in the thread; the board holds the living graph with the app', async () => {
    api.apiPost.mockResolvedValue({ path: '/imagine/live/tok/', expiresAt: '' });
    render(
      <MemoryRouter>
        <Exchanges
          newMessageIds={new Set()}
          auto={false}
          onRegenerate={() => {}}
          messages={mesa(view({ status: 'awaiting_approval' }))}
          streaming={false}
        />
      </MemoryRouter>
    );
    const kinds = [...document.querySelectorAll('[data-kind]')]
      .map((el) => el.getAttribute('data-kind'))
      .filter((k) => k === 'approval' || k?.startsWith('fx-'));
    expect(kinds).toEqual(['fx-graph']);
    expect(document.querySelector('.im-team')).toBeNull();
    expect(document.querySelector('.fx-team')).toBeNull();
    // The approval waits in the thread, under «Action required».
    expect(screen.getByText('Action required')).toBeInTheDocument();
    // The mode is named once (the strip), never repeated in the thread.
    expect(screen.getAllByText('Imagine · team of 7')).toHaveLength(1);
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
  });
});
