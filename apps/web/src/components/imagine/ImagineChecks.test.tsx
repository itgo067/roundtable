import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ImagineRunState } from '../../lib/imagine';

const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiPut: vi.fn(),
  apiBlob: vi.fn(),
  apiStream: vi.fn(),
}));
vi.mock('../../lib/api-client', async (orig) => ({
  ...(await orig<typeof import('../../lib/api-client')>()),
  ...api,
}));

const { ImagineChecksCard, ImagineDecidedCard, ImagineAskCard } = await import('./ImagineChecks');
const { ImaginePlanCard, ImaginePreviewCard, ImagineTeamCard } = await import('./ImagineCards');
const { ImagineActionsContext } = await import('../../lib/imagine-actions');
const { parseImagineState } = await import('../../lib/imagine');

const PID = 'p1';

function state(over: Partial<ImagineRunState> = {}): ImagineRunState {
  const roles = ['plan', 'design', 'build', 'review', 'publish'] as const;
  return {
    projectId: PID,
    runId: 'r1',
    title: 'Turnos',
    slug: 'turnos',
    kind: null,
    phase: 'done',
    team: roles.map((role) => ({ role, status: 'done', line: `${role} line` })),
    plan: [{ text: 'Calendario', status: 'done' }],
    reviewRounds: 0,
    returned: 0,
    selfRepaired: false,
    version: 2,
    change: null,
    files: [],
    followUps: [],
    question: null,
    answers: [],
    decideForMe: false,
    decisions: [],
    assumptions: [],
    checks: [],
    good: null,
    unverified: [],
    awaiting: null,
    notWorkingStreak: 0,
    startedAt: 0,
    durationMs: 60_000,
    publish: null,
    ...over,
  };
}

const project = {
  id: PID,
  title: 'Turnos',
  slug: 'turnos',
  published: null,
  versions: [],
  latest: 2,
  domain: null,
  preview: { n: 2, path: `/imagine/p/${PID}/v/2/123.tok/` },
  decideForMe: false,
  asks: [{ q: '¿Dónde está el calendario?', a: 'En app.js.', at: '' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.apiGet.mockResolvedValue(project);
});

describe('Revisa’s checklist', () => {
  it('failing claims and unknowns first, passing ones folded; an unknown is never a pass', () => {
    render(
      <ImagineChecksCard
        state={state({
          good: false,
          selfRepaired: true,
          checks: [
            {
              id: 'static',
              passed: false,
              claims: [
                { id: 'js-syntax', title: 'JavaScript parses cleanly', passed: true, detail: '' },
                {
                  id: 'viewport',
                  title: 'Fits phones',
                  passed: false,
                  detail: 'Add a meta viewport',
                },
              ],
              unknowns: [],
              note: '',
            },
            { id: 'tokens', passed: true, claims: [], unknowns: [], note: '', score: 0.57 },
            {
              id: 'runtime',
              passed: false,
              claims: [],
              unknowns: ['Could not be observed while running'],
              note: '',
            },
          ],
        })}
      />
    );
    const card = screen.getByRole('region', { name: 'Revisa · what it checked' });
    expect(within(card).getByText('1 thing to fix')).toBeInTheDocument();
    expect(
      within(card).getByText('· fixed defects before review', { exact: false })
    ).toBeInTheDocument();
    const rows = [...card.querySelectorAll('.im-claim')].map((r) => [
      r.getAttribute('data-s'),
      r.querySelector('.im-claim__title')!.textContent,
    ]);
    expect(rows).toEqual([
      ['fail', 'Fits phones'],
      ['unknown', 'Could not be observed while running'],
      ['pass', 'JavaScript parses cleanly'],
    ]);
    expect(within(card).getByText('1 check passed')).toBeInTheDocument();
    expect(within(card).getByText('Design tokens in the CSS: 57%')).toBeInTheDocument();
    expect(within(card).getByText('Add a meta viewport')).toBeInTheDocument();
  });

  it('says «Everything verified» only when the engine said good', () => {
    render(
      <ImagineChecksCard
        state={state({
          good: true,
          checks: [
            {
              id: 'review',
              passed: true,
              claims: [{ id: 'a', title: 'Does what was asked', passed: true, detail: '' }],
              unknowns: [],
              note: '',
            },
          ],
        })}
      />
    );
    expect(screen.getByText('Everything verified')).toBeInTheDocument();
  });

  it('draws nothing before a review', () => {
    const { container } = render(<ImagineChecksCard state={state()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the plan: supuestos and «detenido»', () => {
  it('shows «N assumptions» and steps that never happened as stopped', async () => {
    render(
      <ImaginePlanCard
        state={state({
          plan: [
            { text: 'Calendario', status: 'done' },
            { text: 'Pagos', status: 'stopped' },
          ],
          assumptions: [
            { role: 'plan', text: 'Currency: USD', severity: 'high' },
            { role: 'build', text: 'Sample data', severity: 'low' },
          ],
        })}
      />
    );
    expect(document.querySelector('.step[data-s="stopped"]')).not.toBeNull();
    expect(screen.getByText('· stopped', { exact: false })).toBeInTheDocument();
    await userEvent.click(screen.getByText('2 assumptions'));
    expect(screen.getByText('Currency: USD')).toBeVisible();
    expect(screen.getByText('Planifica · worth a look')).toBeInTheDocument();
  });
});

describe('Decidí (Decídelo tú)', () => {
  it('says what it decided and why; one tap tells the team', async () => {
    const tellTeam = vi.fn(async () => true);
    render(
      <ImagineActionsContext.Provider value={{ tellTeam }}>
        <ImagineDecidedCard
          state={state({
            decisions: [
              {
                role: 'plan',
                question: 'Name to show?',
                choice: 'Lola Salon',
                why: 'It is in the request',
                options: ['Lola Salon', 'Studio Lola'],
                at: 1,
              },
            ],
          })}
        />
      </ImagineActionsContext.Provider>
    );
    expect(screen.getByText('I decided: Lola Salon')).toBeInTheDocument();
    expect(screen.getByText('It is in the request')).toBeInTheDocument();
    // The current choice is not offered again.
    expect(screen.queryByRole('button', { name: 'Lola Salon' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Studio Lola' }));
    expect(tellTeam).toHaveBeenCalledWith(
      'Change the decision «Name to show?»: use «Studio Lola».'
    );
    expect(await screen.findByText('I told the team.')).toBeInTheDocument();
  });
});

describe('Solo preguntar', () => {
  it('asks without a run, shows the answer, and toggles «Decide for me» for the project', async () => {
    api.apiPost.mockResolvedValue({ q: '¿Hay modo oscuro?', a: 'No, solo claro.', at: 'x' });
    api.apiPatch.mockResolvedValue({ decideForMe: true });
    render(<ImagineAskCard state={state()} />);
    expect(await screen.findByText('En app.js.')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'Just ask' }), '¿Hay modo oscuro?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(api.apiPost).toHaveBeenCalledWith(`/imagine/projects/${PID}/ask`, {
      question: '¿Hay modo oscuro?',
      locale: 'en',
    });
    expect(await screen.findByText('No, solo claro.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: /Decide for me/ }));
    expect(api.apiPatch).toHaveBeenCalledWith(`/imagine/projects/${PID}`, { decideForMe: true });
    expect(localStorage.getItem('imagineDecide')).toBe('true');
  });
});

describe('the preview relays its runtime reports', () => {
  it('posts the probe from our frame for the awaited version; mounts the hidden self-test frame', async () => {
    api.apiPost.mockResolvedValue({ accepted: true });
    const live = state({
      phase: 'review',
      awaiting: { version: 2, selftest: true },
      team: state().team.map((s) => (s.role === 'review' ? { ...s, status: 'run' } : s)),
    });
    render(<ImaginePreviewCard state={live} live />);
    const frames = await waitFor(() => {
      const f = document.querySelectorAll('iframe');
      expect(f).toHaveLength(2);
      return f;
    });
    const [preview, selftest] = [...frames];
    expect(preview!.getAttribute('loading')).toBe('eager');
    expect(selftest!.getAttribute('src')).toBe(`/api/imagine/p/${PID}/v/2/123.tok/#selftest`);
    expect(selftest!.getAttribute('aria-hidden')).toBe('true');
    expect(selftest!.getAttribute('sandbox')).not.toContain('allow-same-origin');
    const probe = {
      type: 'r8e-probe',
      errors: [],
      failed: [],
      overflow: false,
      width: 390,
      unnamed: [],
    };
    // From anything but our frame: ignored.
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: probe, source: window }));
    });
    expect(api.apiPost).not.toHaveBeenCalled();
    // A self-test report from the visible preview is not taken either.
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'r8e-selftest', steps: [] },
          source: preview!.contentWindow,
        })
      );
    });
    expect(api.apiPost).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { data: probe, source: preview!.contentWindow })
      );
      // Sent once per version.
      window.dispatchEvent(
        new MessageEvent('message', { data: probe, source: preview!.contentWindow })
      );
    });
    expect(api.apiPost).toHaveBeenCalledTimes(1);
    expect(api.apiPost).toHaveBeenCalledWith('/imagine/runs/r1/probe', {
      version: 2,
      kind: 'probe',
      report: probe,
    });
    const steps = { type: 'r8e-selftest', steps: [{ name: 'Fill', passed: true }] };
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { data: steps, source: selftest!.contentWindow })
      );
    });
    expect(api.apiPost).toHaveBeenLastCalledWith('/imagine/runs/r1/probe', {
      version: 2,
      kind: 'selftest',
      report: steps,
    });
  });

  it('while the frames still show the previous version, nothing is relayed for the new one', async () => {
    api.apiPost.mockResolvedValue({ accepted: true });
    const live = state({
      phase: 'review',
      version: 3,
      awaiting: { version: 3, selftest: true },
      team: state().team.map((s) => (s.role === 'review' ? { ...s, status: 'run' } : s)),
    });
    // The project fetch still answers with version 2 in the preview.
    render(<ImaginePreviewCard state={live} live />);
    await waitFor(() => expect(document.querySelectorAll('iframe')).toHaveLength(1));
    const frame = document.querySelector('iframe')!;
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'r8e-probe',
            errors: [],
            failed: [],
            overflow: false,
            width: 1,
            unnamed: [],
          },
          source: frame.contentWindow,
        })
      );
    });
    expect(api.apiPost).not.toHaveBeenCalled();
  });

  it('a finished run relays nothing and has no hidden frame', async () => {
    render(<ImaginePreviewCard state={state({ awaiting: null })} live={false} />);
    await waitFor(() => expect(document.querySelectorAll('iframe')).toHaveLength(1));
    const frame = document.querySelector('iframe')!;
    fireEvent(
      window,
      new MessageEvent('message', { data: { type: 'r8e-probe' }, source: frame.contentWindow })
    );
    expect(api.apiPost).not.toHaveBeenCalled();
  });
});

describe('per-seat activity', () => {
  it('the running seat says what it does and for how long', () => {
    const s = state({
      phase: 'build',
      durationMs: 60_000,
      team: state().team.map((x) =>
        x.role === 'build' ? { ...x, status: 'run', line: 'Writing the app', since: 18_000 } : x
      ),
    });
    render(<ImagineTeamCard state={s} live={false} />);
    // Not live: still reads the seat line (no ticking).
    expect(screen.getByText('Writing the app')).toBeInTheDocument();
    render(<ImagineTeamCard state={s} live />);
    expect(screen.getByText('Working · 42 s')).toBeInTheDocument();
    expect(screen.getByTitle('Writing the app · 42 s')).toBeInTheDocument();
  });

  it('parses the v1.1 fields from the server snapshot', () => {
    const parsed = parseImagineState({
      projectId: 'p',
      phase: 'stopped',
      team: [{ role: 'build', status: 'run', line: 'x', since: 5 }],
      plan: [{ text: 'a', status: 'stopped' }],
      halt: 'stalled',
      checks: [
        {
          id: 'static',
          passed: false,
          claims: [{ id: 'a', title: 'A', passed: false }],
          unknowns: ['?'],
        },
        { bad: 1 },
      ],
      assumptions: [
        { role: 'plan', text: 'USD', severity: 'high' },
        { role: 'nope', text: 'x' },
      ],
      decisions: [{ role: 'design', question: 'q', choice: 'c', options: ['c', 'd'] }],
      awaiting: { version: 3, selftest: true },
    })!;
    expect(parsed.halt).toBe('stalled');
    expect(parsed.plan[0]!.status).toBe('stopped');
    expect(parsed.team.find((s) => s.role === 'build')!.since).toBe(5);
    expect(parsed.checks).toHaveLength(1);
    expect(parsed.checks[0]!.claims[0]).toEqual({ id: 'a', title: 'A', passed: false, detail: '' });
    expect(parsed.assumptions).toEqual([{ role: 'plan', text: 'USD', severity: 'high' }]);
    expect(parsed.decisions[0]).toMatchObject({ role: 'design', choice: 'c', why: '' });
    expect(parsed.awaiting).toEqual({ version: 3, selftest: true });
    // An old snapshot (v1) still parses with safe defaults.
    const old = parseImagineState({ projectId: 'p', phase: 'done', team: [] })!;
    expect(old).toMatchObject({
      checks: [],
      good: null,
      decisions: [],
      awaiting: null,
      kind: null,
    });
  });
});
