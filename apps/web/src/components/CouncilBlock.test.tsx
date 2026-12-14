import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  CouncilDeliberation,
  CouncilRonda,
  CouncilTallyCard,
  memberName,
  seatLabeler,
} from './CouncilBlock';
import i18n from '../i18n';
import type { CouncilInfo } from '../types/chat';

const mockCouncil: CouncilInfo = {
  members: [
    { modelId: 'gpt-5', provider: 'openai', displayName: 'GPT-5', color: '#5cb08b' },
    {
      modelId: 'claude-sonnet-4',
      provider: 'anthropic',
      displayName: 'Claude Sonnet 4',
      color: '#cf9a5e',
    },
    { modelId: 'deepseek-v4', provider: 'deepseek', displayName: 'DeepSeek V4', color: '#5b91d6' },
    { modelId: 'gemini-2.5', provider: 'google', displayName: 'Gemini 2.5', color: '#9079ec' },
  ],
  winnerModelId: 'gpt-5',
  tally: { for: 3, total: 4 },
  consensus: true,
  votes: [
    {
      modelId: 'gpt-5',
      provider: 'openai',
      displayName: 'GPT-5',
      approachLabel: 'Propone índices con cobertura parcial.',
      vote: 'for',
      isWinner: true,
      proposalText: '# Tesis\nÍndices parciales.',
    },
    {
      modelId: 'claude-sonnet-4',
      provider: 'anthropic',
      displayName: 'Claude Sonnet 4',
      approachLabel: 'Coincide; refuerza con particionado.',
      vote: 'for',
      isWinner: false,
      debateText: 'Claude evalúa las propuestas.',
    },
    {
      modelId: 'deepseek-v4',
      provider: 'deepseek',
      displayName: 'DeepSeek V4',
      approachLabel: 'Defendió un esquema sin índices.',
      vote: 'changed',
      isWinner: false,
      voteReason: 'La propuesta de GPT-5 es más sólida.',
      voteImprovement: 'Agregar un caso límite de borrado.',
    },
    {
      modelId: 'gemini-2.5',
      provider: 'google',
      displayName: 'Gemini 2.5',
      approachLabel: 'Aporta consideraciones de coste.',
      vote: 'for',
      isWinner: false,
    },
  ],
  answer: 'El consejo recomienda una tabla **messages** particionada por mes.',
  plannedRounds: 3,
  currentRound: 3,
  currentRoundKind: 'synthesis',
  status: 'done',
};

/** The mock with the real target of each vote (as `vote.cast` sends it). */
const targeted: CouncilInfo = {
  ...mockCouncil,
  votes: mockCouncil.votes.map((v) => ({
    ...v,
    targetModelId: v.modelId === 'claude-sonnet-4' ? 'deepseek-v4' : 'gpt-5',
  })),
};

/** The Council's cards as the board lays them out: La Ronda, then the vote. */
function renderCards(council: CouncilInfo = targeted) {
  return render(
    <div>
      <CouncilRonda council={council} exchangeKey="x1" />
      <CouncilTallyCard council={council} />
    </div>
  );
}

function renderCouncil(council: CouncilInfo = mockCouncil) {
  return render(<CouncilDeliberation council={council} />);
}

const explorerToggle = () =>
  screen.getByRole('button', { name: /see how the council deliberated · step by step/i });

describe('La Ronda (design system Ronda): seats, votes as arcs, the chosen proposal', () => {
  it('seats every model in its FIXED voice with a short name; the proposals beside it', () => {
    const { container } = renderCards();
    const seats = [...container.querySelectorAll<SVGCircleElement>('.ronda__seat')];
    expect(seats).toHaveLength(4);
    // GPT voice 2, Claude 1, DeepSeek 5, Gemini 3: by family, never by seat.
    expect(seats.map((s) => s.style.fill)).toEqual([
      'var(--voice-2)',
      'var(--voice-1)',
      'var(--voice-5)',
      'var(--voice-3)',
    ]);
    expect([...container.querySelectorAll('.ronda__lbl')].map((x) => x.textContent)).toEqual([
      'GPT',
      'Claude',
      'DeepSeek',
      'Gemini',
    ]);
    const rows = container.querySelectorAll('.ronda__prop');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('Propone índices con cobertura parcial.');
    expect(rows[0]).toHaveTextContent(/GPT-5\s*·\s*3 votes\s*·\s*Chosen/);
    expect(rows[2]).toHaveTextContent(/DeepSeek V4\s*·\s*1 vote/);
    expect(rows[1]).toHaveTextContent(/Claude Sonnet 4\s*·\s*0 votes/);
    // Only the chosen proposal is marked; the winner's seat too.
    expect(container.querySelectorAll('.ronda__prop[data-chosen]')).toHaveLength(1);
    expect(container.querySelector('.ronda__seat[data-win]')).toBe(seats[0]);
    expect(container.querySelector('.ronda')).toHaveTextContent('Vote closed · 3 of 4');
  });

  it('draws each vote as an arc from the voter, in the voter’s voice, and says it in words', () => {
    const { container } = renderCards();
    const arcs = [...container.querySelectorAll<SVGPathElement>('.ronda__vote')];
    expect(arcs).toHaveLength(4);
    expect(arcs.map((a) => a.style.stroke)).toEqual([
      'var(--voice-2)',
      'var(--voice-1)',
      'var(--voice-5)',
      'var(--voice-3)',
    ]);
    // The scene is decorative; the votes are text for screen readers.
    expect(container.querySelector('.ronda__scene')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText("Claude Sonnet 4 voted for DeepSeek V4's proposal")).toBeTruthy();
  });

  it('«Votación» has one bar per proposal that got votes, the winner first', () => {
    const { container } = renderCards();
    const rows = container.querySelectorAll('.tally__row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveClass('is-win');
    expect(rows[0]).toHaveTextContent(/GPT-5\s*3 votes/);
    expect(rows[1]).toHaveTextContent(/DeepSeek V4\s*1 vote/);
  });

  it('older turns that only know the votes for the winner never invent an arc', () => {
    const legacy: CouncilInfo = {
      ...mockCouncil,
      votes: mockCouncil.votes.map((v) => ({
        ...v,
        targetModelId: v.vote === 'for' ? 'gpt-5' : undefined,
      })),
    };
    const { container } = renderCards(legacy);
    expect(container.querySelectorAll('.ronda__vote')).toHaveLength(3);
    // Counts only where they are known: the winner's.
    const rows = container.querySelectorAll('.ronda__prop');
    expect(rows[0]).toHaveTextContent(/3 votes/);
    expect(rows[2]).not.toHaveTextContent(/vote/);
    expect(container.querySelector('.tally__row:not(.is-win)')).toHaveTextContent(
      'Other proposals'
    );
  });

  it('never prints raw ids: an id-only display name is prettified', () => {
    const { container } = renderCards({
      ...mockCouncil,
      members: [
        {
          modelId: 'claude-haiku-5-5',
          provider: 'anthropic',
          displayName: 'claude-haiku-5-5',
          color: '',
        },
        { modelId: 'gpt-5', provider: 'openai', displayName: 'gpt-5', color: '' },
      ],
      votes: [],
      tally: { for: 0, total: 0 },
      status: 'running',
      currentRoundKind: 'proposals',
    });
    expect(container.querySelector('.ronda__props')).toHaveTextContent(/Claude Haiku/);
    expect(container.querySelector('.ronda')).not.toHaveTextContent('claude-haiku-5-5');
    // Nobody voted yet: no vote card.
    expect(container.querySelector('.tally')).toBeNull();
  });

  it('live: they deliberate (the cobalt arc turns), sit as proposals arrive, vote, then one wins', () => {
    const base: CouncilInfo = {
      ...targeted,
      status: 'running',
      winnerModelId: '',
      tally: { for: 0, total: 0 },
      answer: '',
    };
    const proposing: CouncilInfo = {
      ...base,
      currentRoundKind: 'proposals',
      votes: [
        { ...targeted.votes[0]!, vote: 'pending', isWinner: false, targetModelId: undefined },
      ],
    };
    const { container, rerender } = render(<CouncilRonda council={proposing} />);
    const ronda = () => container.querySelector('.ronda')!;
    expect(ronda()).toHaveAttribute('data-phase', 'deliberate');
    expect(container.querySelector('.ronda__think')).not.toBeNull();
    expect(container.querySelectorAll('.ronda__seat[data-in]')).toHaveLength(1);
    expect(container.querySelectorAll('.ronda__prop[data-waiting]')).toHaveLength(3);
    expect(ronda()).toHaveTextContent('Preparing its proposal…');

    const voting: CouncilInfo = {
      ...base,
      currentRoundKind: 'vote',
      votes: targeted.votes.map((v, i) => ({
        ...v,
        isWinner: false,
        targetModelId: i < 2 ? v.targetModelId : undefined,
        vote: i < 2 ? 'for' : 'pending',
      })),
    };
    rerender(<CouncilRonda council={voting} />);
    expect(ronda()).toHaveAttribute('data-phase', 'vote');
    expect(container.querySelector('.ronda__think')).toBeNull();
    expect(container.querySelectorAll('.ronda__seat[data-in]')).toHaveLength(4);
    expect(container.querySelectorAll('.ronda__vote')).toHaveLength(2);
    expect(container.querySelector('.ronda__prop[data-chosen]')).toBeNull();

    rerender(
      <CouncilRonda council={{ ...targeted, status: 'running', currentRoundKind: 'synthesis' }} />
    );
    expect(ronda()).toHaveAttribute('data-phase', 'won');
    expect(container.querySelector('.ronda__seat[data-win]')).not.toBeNull();
    expect(container.querySelector('.ronda__prop[data-chosen]')).toHaveTextContent('Chosen');

    rerender(<CouncilRonda council={targeted} />);
    expect(ronda()).toHaveAttribute('data-phase', 'done');
    expect(ronda()).not.toHaveAttribute('aria-busy');
  });

  it('«See how the council deliberated» opens its exchange’s deliberation card', async () => {
    render(
      <div>
        <CouncilRonda council={targeted} exchangeKey="x1" />
        <CouncilDeliberation council={targeted} exchangeKey="x1" />
      </div>
    );
    expect(screen.queryByRole('tab', { name: /Vote/i })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'See how the council deliberated' }));
    expect(await screen.findByRole('tab', { name: /Vote/i })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    // Each vote names the proposal it backed.
    const rows = document.querySelectorAll('.cx__row');
    expect(rows[1]).toHaveTextContent('Voted for DeepSeek V4');
  });
});

describe('CouncilDeliberation: step by step, its own card', () => {
  it('stays collapsed by default', () => {
    renderCouncil();
    expect(screen.queryByRole('tab', { name: /Proposals/i })).not.toBeInTheDocument();
  });

  it('opens on the vote step: one quiet row per model, the chosen one marked, no fills', async () => {
    const { container } = renderCouncil();
    await userEvent.click(explorerToggle());
    expect(screen.getByRole('tab', { name: /Vote/i })).toHaveAttribute('aria-selected', 'true');
    const rows = container.querySelectorAll('.cx__row');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveAttribute('data-winner');
    expect(rows[0]).toHaveTextContent('Chosen');
    expect(container.querySelectorAll('[data-winner] .cx__chosen')).toHaveLength(1);
    // Reason and requested improvement as neutral labels.
    expect(screen.getByText(/La propuesta de GPT-5 es más sólida/i)).toBeInTheDocument();
    expect(rows[2]!.querySelector('.cx__k')).toBeInTheDocument();
    expect(screen.getByText(/Agregar un caso límite de borrado/i)).toBeInTheDocument();
    // No old pills.
    expect(screen.queryByText('Winning proposal')).toBeNull();
    expect(screen.queryByText('Votes in favor')).toBeNull();
  });

  it('switches to the proposals step and expands a proposal', async () => {
    renderCouncil();
    await userEvent.click(explorerToggle());
    await userEvent.click(screen.getByRole('tab', { name: /Proposals/i }));
    const panel = within(screen.getByRole('tabpanel'));
    expect(panel.getByText(/Aporta consideraciones de coste/i)).toBeInTheDocument();
    await userEvent.click(panel.getByRole('button', { name: /see proposal/i }));
    expect(panel.getByText(/Índices parciales/i)).toBeInTheDocument();
  });

  it("locks steps that haven't started while the council is running", async () => {
    renderCouncil({
      ...mockCouncil,
      status: 'running',
      currentRoundKind: 'proposals',
      currentRound: 1,
      answer: '',
      votes: [],
      tally: { for: 0, total: 0 },
    });
    await userEvent.click(explorerToggle());
    expect(screen.getByRole('tab', { name: /Proposals/i })).not.toBeDisabled();
    expect(screen.getByRole('tab', { name: /Debate/i })).toBeDisabled();
    expect(screen.getByRole('tab', { name: /Vote/i })).toBeDisabled();
  });

  it('collapses again on toggle', async () => {
    renderCouncil();
    await userEvent.click(explorerToggle());
    expect(screen.getByRole('tab', { name: /Vote/i })).toBeInTheDocument();
    await userEvent.click(explorerToggle());
    expect(screen.queryByRole('tab', { name: /Vote/i })).not.toBeInTheDocument();
  });
});

describe('Council seats (the same model seated twice)', () => {
  const es = i18n.getFixedT('es') as never;
  const council = {
    members: [
      {
        modelId: 'claude-haiku',
        provider: 'anthropic',
        displayName: 'claude-haiku',
        color: '',
        angle: 'pragmatic',
      },
      {
        modelId: 'claude-haiku#2',
        model: 'claude-haiku',
        provider: 'anthropic',
        displayName: 'claude-haiku',
        color: '',
        angle: 'secure',
      },
      { modelId: 'gpt-5', provider: 'openai', displayName: 'gpt-5', color: '', angle: 'robust' },
    ],
    votes: [],
  } as unknown as CouncilInfo;
  const names: Record<string, string> = { 'claude-haiku': 'Claude Haiku', 'gpt-5': 'GPT-5' };
  const nameOf = (id: string) => names[id];

  it('a repeated model reads with each seat’s angle; a single seat is its model', () => {
    const label = seatLabeler(council, es, nameOf);
    expect(label('claude-haiku')).toBe('Claude Haiku · ángulo Pragmático');
    expect(label('claude-haiku#2')).toBe('Claude Haiku · ángulo Seguro');
    expect(label('gpt-5')).toBe('GPT-5');
  });

  it('a seat id names its model, numbered from its second seat', () => {
    expect(memberName('claude-haiku#2', undefined, nameOf)).toBe('Claude Haiku 2');
    expect(memberName('claude-haiku', undefined, nameOf)).toBe('Claude Haiku');
  });
});
