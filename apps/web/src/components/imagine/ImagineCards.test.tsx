import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatMessage } from '../../types/chat';
import type { ImagineRunState } from '../../lib/imagine';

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

const PID = 'p1';
const MID = '0b7c2e7a-1d7e-4a51-9a3f-6a3b1c0d9e01';

function state(over: Partial<ImagineRunState> = {}): ImagineRunState {
  const roles = ['plan', 'design', 'build', 'review', 'publish'] as const;
  return {
    projectId: PID,
    title: 'Turnos Lola',
    slug: 'turnos-lola',
    phase: 'done',
    team: roles.map((role) => ({ role, status: 'done', line: `${role} line` })),
    plan: [
      { text: 'Calendario', status: 'done' },
      { text: 'Reserva', status: 'done' },
    ],
    reviewRounds: 0,
    returned: 0,
    version: 3,
    change: { role: 'build', text: 'Cambió el calendario', at: 1 },
    files: [{ path: 'index.html', size: 10 }],
    followUps: [],
    question: null,
    answers: [],
    kind: null,
    selfRepaired: false,
    decideForMe: false,
    decisions: [],
    assumptions: [],
    checks: [],
    good: null,
    unverified: [],
    awaiting: null,
    notWorkingStreak: 0,
    startedAt: 0,
    durationMs: 6 * 60_000,
    publish: { status: 'pending', version: 3 },
    ...over,
  };
}

const project = (published: number | null) => ({
  id: PID,
  title: 'Turnos Lola',
  slug: 'turnos-lola',
  published:
    published === null
      ? null
      : {
          version: published,
          at: null,
          url: null,
          path: '/s/turnos-lola/',
          label: '/s/turnos-lola/',
        },
  versions: [
    { n: 3, change: 'Calendario por semana', size: 1, files: 1, createdAt: '' },
    { n: 2, change: 'Confirmación', size: 1, files: 1, createdAt: '' },
  ],
  latest: 3,
  domain: null,
  preview: { n: 3, path: `/imagine/p/${PID}/v/3/123.tok/` },
});

const mesa = (s: ImagineRunState, extra: Partial<ChatMessage> = {}): ChatMessage[] => [
  { id: 'u1', role: 'user', content: 'Hazme una página de turnos' },
  {
    id: MID,
    role: 'assistant',
    content: 'Lista. Para publicarla necesito tu permiso.',
    provider: 'imagine',
    model: 'imagine',
    imagine: s,
    ...extra,
  },
];

const props = { newMessageIds: new Set<string>(), auto: false, onRegenerate: () => {} };

describe('Imagine on the board', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.apiGet.mockImplementation(async (path: string) =>
      path.startsWith('/imagine/projects') ? project(null) : {}
    );
  });

  it('while it works: the team in the ring, the live preview in a sandboxed frame, the plan', async () => {
    const running = state({
      phase: 'build',
      publish: null,
      team: state().team.map((s) =>
        s.role === 'build'
          ? { ...s, status: 'run' }
          : s.role === 'review' || s.role === 'publish'
            ? { ...s, status: 'wait' }
            : s
      ),
      followUps: [{ text: 'Sin domingos', at: 1, takenBy: null }],
    });
    render(<Exchanges {...props} messages={mesa(running)} streaming />);
    const team = screen.getByRole('region', { name: 'Agent team' });
    for (const name of ['Planifica', 'Diseña', 'Construye', 'Revisa', 'Publica'])
      expect(within(team).getByText(name)).toBeInTheDocument();
    expect(within(team).getByText('Working')).toBeInTheDocument();
    expect(within(team).getAllByText('Building').length).toBeGreaterThan(0);
    expect(team.querySelector('.im-halo')).not.toBeNull();
    // The strip names the mode and the team; the activity line says the verb.
    expect(screen.getAllByText('Imagine · agent team').length).toBeGreaterThan(0);
    const frame = await waitFor(() => {
      const f = document.querySelector('iframe');
      expect(f).not.toBeNull();
      return f!;
    });
    expect(frame.getAttribute('src')).toBe(`/api/imagine/p/${PID}/v/3/123.tok/`);
    const sandbox = frame.getAttribute('sandbox')!;
    expect(sandbox).toContain('allow-scripts');
    expect(sandbox).not.toContain('allow-same-origin');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(screen.getByText('Live · v3')).toBeInTheDocument();
    expect(screen.getByText(/Construye cambió el calendario/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open in a new tab' })).toHaveAttribute(
      'target',
      '_blank'
    );
    // A follow-up written while it works shows as a bubble with its fate.
    expect(screen.getByText('Sin domingos')).toBeInTheDocument();
    expect(screen.getByText('The team takes it in its next step')).toBeInTheDocument();
    // No publish or GitHub while it works.
    expect(screen.queryByText('The team wants to publish your app')).toBeNull();
  });

  it('a question pauses the team: «Te necesita» in the ring and the strip, the question in the spine', () => {
    const asking = state({
      phase: 'plan',
      publish: null,
      version: null,
      plan: [],
      team: state().team.map((s) =>
        s.role === 'plan'
          ? { ...s, status: 'run', line: 'Te hace una pregunta' }
          : { ...s, status: 'wait' }
      ),
      question: { role: 'plan', text: '¿Cómo se llama?', options: ['Lola'], multi: false, at: 1 },
    });
    render(<Exchanges {...props} messages={mesa(asking)} streaming />);
    const team = screen.getByRole('region', { name: 'Agent team' });
    expect(within(team).getAllByText('Needs you').length).toBeGreaterThan(0);
    expect(within(team).getByText('Question from Planifica')).toBeInTheDocument();
    expect(within(team).getByText('Asks you')).toBeInTheDocument();
    expect(team.querySelector('.im-halo')).not.toBeNull();
    // The strip says it too, and the spine carries the question line.
    expect(document.querySelector('.turnf__status')?.getAttribute('data-state')).toBe('needs');
    expect(screen.getByText('¿Cómo se llama?')).toBeInTheDocument();
    expect(screen.getAllByText('Waiting for your answer').length).toBeGreaterThan(0);
  });

  it('answered questions stay as «Te preguntó · Respondiste» lines (a default says so)', () => {
    const done = state({
      answers: [
        { role: 'plan', question: '¿Cómo se llama?', answer: 'Peluquería Lola' },
        { role: 'build', question: '¿Idioma?', answer: 'x', defaulted: true },
      ],
    });
    render(<Exchanges {...props} messages={mesa(done)} streaming={false} />);
    expect(screen.getByText('Peluquería Lola')).toBeInTheDocument();
    expect(
      screen.getByText('No answer: the team chose the most sensible option')
    ).toBeInTheDocument();
  });

  it('Revisa sending changes back draws the dotted chord and says how many', () => {
    const review = state({
      phase: 'build',
      reviewRounds: 1,
      returned: 2,
      publish: null,
      team: state().team.map((s) => (s.role === 'build' ? { ...s, status: 'run' } : s)),
    });
    render(<Exchanges {...props} messages={mesa(review)} streaming />);
    expect(document.querySelector('.im-loop')).not.toBeNull();
    expect(screen.getByText('↺ Revisa sent 2 changes back to Construye')).toBeInTheDocument();
  });

  it('publishing asks first; «Publicar» publishes that version for this reply', async () => {
    api.apiPost.mockResolvedValue(project(3));
    render(<Exchanges {...props} messages={mesa(state())} streaming={false} />);
    expect(screen.getByText('Needs you')).toBeInTheDocument();
    const ask = await screen.findByRole('group', { name: 'The team wants to publish your app' });
    // Plain words only: the call's code is never shown to the user.
    expect(within(ask).queryByText(/publish\(\{/)).toBeNull();
    await userEvent.click(within(ask).getByRole('button', { name: 'Publish' }));
    expect(api.apiPost).toHaveBeenCalledWith(`/imagine/projects/${PID}/publish`, {
      version: 3,
      slug: 'turnos-lola',
      messageId: MID,
    });
  });

  it('publishing off: no approval, a hint, and «Guardar en mi directorio» saves to the computer', async () => {
    api.apiGet.mockResolvedValue({ ...project(null), publishing: false });
    api.apiPost.mockResolvedValue({ path: '/home/dev/imagine/turnos-lola', files: 1 });
    render(<Exchanges {...props} messages={mesa(state())} streaming={false} />);
    const card = await screen.findByRole('region', { name: 'Published' });
    expect(await within(card).findByText(/Publishing is not available/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'The team wants to publish your app' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Publish' })).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: 'Save to my directory' }));
    expect(api.apiPost).toHaveBeenCalledWith(`/imagine/projects/${PID}/save`, { version: 3 });
    expect(
      await within(card).findByText('Saved to /home/dev/imagine/turnos-lola.')
    ).toBeInTheDocument();
  });

  it('without a computer, saving downloads the .zip instead and says so', async () => {
    api.apiGet.mockResolvedValue({ ...project(null), publishing: false });
    api.apiPost.mockRejectedValue(Object.assign(new Error('no'), { code: 'no_computer' }));
    api.apiBlob.mockResolvedValue(new Blob(['zip']));
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    render(<Exchanges {...props} messages={mesa(state())} streaming={false} />);
    const card = await screen.findByRole('region', { name: 'Published' });
    await userEvent.click(within(card).getByRole('button', { name: 'Save to my directory' }));
    expect(await within(card).findByText(/downloaded as a .zip/)).toBeInTheDocument();
    expect(api.apiBlob).toHaveBeenCalledWith(`/imagine/projects/${PID}/export?version=3`);
  });

  it('«Denegar» declines without publishing', async () => {
    api.apiPost.mockResolvedValue({ declined: true });
    render(<Exchanges {...props} messages={mesa(state())} streaming={false} />);
    const ask = await screen.findByRole('group', { name: 'The team wants to publish your app' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Deny' }));
    expect(api.apiPost).toHaveBeenCalledWith(`/imagine/projects/${PID}/decline`, {
      messageId: MID,
    });
  });

  it('published: the address, versions with «Restaurar», unpublish, GitHub export, the receipt', async () => {
    api.apiGet.mockResolvedValue(project(3));
    api.apiPost.mockResolvedValue(project(null));
    const done = state({ publish: { status: 'published', version: 3, url: '/s/turnos-lola/' } });
    render(<Exchanges {...props} messages={mesa(done)} streaming={false} />);
    const pub = await screen.findByRole('region', { name: 'Published' });
    expect(await within(pub).findByText(/\/api\/s\/turnos-lola\//)).toBeInTheDocument();
    expect(within(pub).getByText('current')).toBeInTheDocument();
    expect(within(pub).getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    await userEvent.click(within(pub).getByRole('button', { name: 'Unpublish' }));
    expect(api.apiPost).toHaveBeenCalledWith(`/imagine/projects/${PID}/unpublish`, {});
    const gh = screen.getByRole('region', { name: 'GitHub' });
    expect(within(gh).getByRole('button', { name: 'Export' })).toBeEnabled();
    expect(within(gh).getByText(/coming soon/)).toBeInTheDocument();
    // The run's summary line: steps, agents, reviews, files, time.
    expect(document.querySelector('.im-receipt')?.textContent).toContain('2 steps');
    expect(screen.getByRole('region', { name: 'Agent team' })).toHaveTextContent('Done');
  });

  it('never a plain «Done» with a failing claim or an unverified self-test', async () => {
    api.apiGet.mockResolvedValue(project(3));
    const published = { status: 'published' as const, version: 3, url: '/s/turnos-lola/' };
    const check = (over: Record<string, unknown>) => ({
      id: 'static',
      passed: true,
      claims: [],
      unknowns: [],
      note: '',
      ...over,
    });
    const pending = state({
      publish: published,
      good: false,
      checks: [
        check({
          claims: [{ id: 'numeric-input', title: 'Has numeric inputs', passed: false, detail: '' }],
        }),
      ],
    });
    const { unmount } = render(<Exchanges {...props} messages={mesa(pending)} streaming={false} />);
    const status = () => [...document.querySelectorAll('.turnf__status')].map((e) => e.textContent);
    expect(status().join(' ')).toContain('Done with 1 thing pending');
    expect(status().join(' ')).not.toContain('Done in');
    unmount();
    const unverified = state({
      publish: published,
      good: false,
      checks: [check({ id: 'selftest', unknowns: ['Could not verify the self-test: …'] })],
      unverified: ['Could not verify the self-test: …'],
    });
    render(<Exchanges {...props} messages={mesa(unverified)} streaming={false} />);
    expect(status().join(' ')).toContain('Could not verify the self-test');
    expect(status().join(' ')).not.toContain('Done in');
  });

  it('a failure: the seat in danger and the failure card with one «Reintentar»', () => {
    const failed = state({
      phase: 'failed',
      version: 2,
      publish: null,
      error: 'Los archivos no cumplen los límites del proyecto (a.js).',
      team: state().team.map((s) =>
        s.role === 'build'
          ? { ...s, status: 'fail' }
          : s.role === 'plan' || s.role === 'design'
            ? s
            : { ...s, status: 'wait' }
      ),
    });
    render(
      <Exchanges {...props} messages={mesa(failed)} streaming={false} onRegenerate={() => {}} />
    );
    expect(screen.getByText('Construye failed')).toBeInTheDocument();
    expect(document.querySelector('.im-seat--fail')).not.toBeNull();
    const card = document.querySelector('.im-fail') as HTMLElement;
    expect(within(card).getByText(/version 2 is still in the preview/)).toBeInTheDocument();
    expect(within(card).getAllByRole('button', { name: /Retry/ })).toHaveLength(1);
    expect(screen.queryByText('The team wants to publish your app')).toBeNull();
  });
});
