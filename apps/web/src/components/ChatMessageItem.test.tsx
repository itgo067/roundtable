import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatMessageItem } from './ChatMessageItem';
import type { ChatMessage } from '../types/chat';

const base = { userName: 'elias', streaming: false, isLast: false };

const mockCouncil = {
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
      approachLabel:
        'Propone índices con cobertura parcial y desnormalizar los contadores de "no leídos". Su solución gana la votación.',
      vote: 'for' as const,
      isWinner: true,
    },
    {
      modelId: 'claude-sonnet-4',
      provider: 'anthropic',
      displayName: 'Claude Sonnet 4',
      approachLabel:
        'Coincide; refuerza con particionado por fecha y un caso límite de borrado en cascada.',
      vote: 'for' as const,
      isWinner: false,
    },
    {
      modelId: 'deepseek-v4',
      provider: 'deepseek',
      displayName: 'DeepSeek V4',
      approachLabel:
        'Defendió un esquema sin índices compuestos; cambió su voto en la ronda 2 tras los benchmarks.',
      vote: 'changed' as const,
      isWinner: false,
    },
    {
      modelId: 'gemini-2.5',
      provider: 'google',
      displayName: 'Gemini 2.5',
      approachLabel:
        'Aporta consideraciones de coste de almacenamiento; vota a favor de la solución de GPT-5.',
      vote: 'for' as const,
      isWinner: false,
    },
  ],
  answer:
    'El consejo recomienda una tabla **messages** particionada por mes, con un índice parcial sobre los no leídos y un contador desnormalizado por conversación.',
  plannedRounds: 3,
  currentRound: 3,
  currentRoundKind: 'synthesis' as const,
  status: 'done' as const,
};

function renderItem(msg: ChatMessage, overrides = {}) {
  return render(<ChatMessageItem msg={msg} {...base} {...overrides} />);
}

describe('ChatMessageItem', () => {
  it('renders a user message as a right-aligned bubble', () => {
    renderItem({ id: '1', role: 'user', content: 'hello there' });
    expect(screen.getByText('hello there')).toBeInTheDocument();
    // ChatGPT-style: no per-message avatar/initial anymore
    expect(screen.queryByText('E')).not.toBeInTheDocument();
  });

  it('renders an assistant message as markdown HTML without a model chip', () => {
    const { container } = renderItem({
      id: '2',
      role: 'assistant',
      content: '**bold**',
      provider: 'openai',
      model: 'gpt-4o',
    });
    expect(container.querySelector('strong')).not.toBeNull();
    // Pure-ChatGPT layout: the per-message model chip is gone (model lives in the topbar)
    expect(screen.queryByText(/openai-gpt-4o/i)).not.toBeInTheDocument();
  });

  it('shows an error message', () => {
    renderItem({ id: '3', role: 'assistant', content: 'Error: boom', isError: true });
    expect(screen.getByText('Error: boom')).toBeInTheDocument();
  });

  it('shows the thinking indicator on the streaming placeholder', () => {
    const { container } = renderItem(
      { id: '4', role: 'assistant', content: '' },
      { streaming: true, isLast: true }
    );
    // A plain verb in the activity card, never step counters; the bar only
    // says it is working.
    expect(screen.getByTestId('activity')).toHaveTextContent('Thinking');
    expect(container.querySelector('.turnf__status')).toHaveTextContent('Working');
    expect(screen.queryByText(/step/i)).toBeNull();
  });

  it('shows ONE activity indicator and never the model reasoning', () => {
    const { container } = renderItem(
      { id: '4b', role: 'assistant', content: '', reasoning: 'analizando…' },
      { streaming: true, isLast: true }
    );
    expect(container.querySelectorAll('.activity')).toHaveLength(1);
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /reasoning/i })).toBeNull();
    expect(screen.queryByText('analizando…')).toBeNull();
  });

  it('renders a multi-provider answer as a clean assistant message', () => {
    renderItem({
      id: '5',
      role: 'assistant',
      content: 'synthesis',
      provider: 'multi',
      model: 'multi',
    });
    expect(screen.getByText('synthesis')).toBeInTheDocument();
  });

  /* ── Attachments & reasoning ── */

  it('renders an image attachment on a user message', () => {
    const { container } = renderItem({
      id: 'img1',
      role: 'user',
      content: 'Analyze this:',
      attachments: [{ type: 'image', base64: 'data:image/png;base64,iVBOR', name: 'shot.png' }],
    });
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toContain('data:image/png;base64');
    // The "Analyze this:" placeholder is hidden when only an image is sent
    expect(screen.queryByText('Analyze this:')).not.toBeInTheDocument();
  });

  it('keeps the reasoning out of the Mesa even when the message has it', () => {
    renderItem({
      id: 'r1',
      role: 'assistant',
      content: 'final answer',
      reasoning: 'step one then step two',
      provider: 'openai',
      model: 'gpt-4',
    });
    expect(screen.getByText('final answer')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reasoning/i })).toBeNull();
    expect(screen.queryByText(/step one then step two/)).toBeNull();
  });

  /* ── Action toolbar ── */

  it('shows Copy and Feedback buttons on assistant messages', () => {
    renderItem({
      id: '6',
      role: 'assistant',
      content: 'assistant reply',
      provider: 'openai',
      model: 'gpt-4',
    });
    expect(screen.getByRole('button', { name: /copy message/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /mark as helpful/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /mark as not helpful/i })).toBeInTheDocument();
  });

  it('does not show action buttons on user messages', () => {
    renderItem({ id: '7', role: 'user', content: 'user msg' });
    expect(screen.queryByRole('button', { name: /copy message/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark as helpful/i })).not.toBeInTheDocument();
  });

  it('does not show action buttons on error messages', () => {
    renderItem({ id: '8', role: 'assistant', content: 'Error: fail', isError: true });
    expect(screen.queryByRole('button', { name: /copy message/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark as helpful/i })).not.toBeInTheDocument();
  });

  it('shows Regenerate button when not streaming', () => {
    renderItem({ id: '9', role: 'assistant', content: 'done', provider: 'openai', model: 'gpt-4' });
    expect(screen.getByRole('button', { name: /regenerate response/i })).toBeInTheDocument();
  });

  it('hides Regenerate button while streaming the last message', () => {
    renderItem(
      { id: '10', role: 'assistant', content: 'partial', provider: 'openai', model: 'gpt-4' },
      { streaming: true, isLast: true }
    );
    expect(screen.queryByRole('button', { name: /regenerate response/i })).not.toBeInTheDocument();
  });

  it('toggles feedback buttons mutually exclusively', async () => {
    renderItem({
      id: '11',
      role: 'assistant',
      content: 'reply',
      provider: 'openai',
      model: 'gpt-4',
    });
    const helpful = screen.getByRole('button', { name: /mark as helpful/i });
    const unhelpful = screen.getByRole('button', { name: /mark as not helpful/i });

    await userEvent.click(helpful);
    // Feedback active states are now applied via inline styles, not Tailwind classes
    expect(helpful).toHaveStyle({ color: 'var(--success)' });
    expect(unhelpful).not.toHaveStyle({ color: 'var(--danger)' });

    await userEvent.click(unhelpful);
    expect(helpful).not.toHaveStyle({ color: 'var(--success)' });
    expect(unhelpful).toHaveStyle({ color: 'var(--danger)' });

    await userEvent.click(unhelpful);
    expect(unhelpful).not.toHaveStyle({ color: 'var(--danger)' });
  });

  /* ── Council mode ── */

  it("renders the Council cards when provider is 'council'", () => {
    renderItem({
      id: '12',
      role: 'assistant',
      content: 'council answer',
      provider: 'council',
      councilInfo: mockCouncil,
    });
    expect(
      screen.getByText('Council · 4 models', { selector: '.spine__mode' })
    ).toBeInTheDocument();
    // La Ronda carries the seats and the votes.
    expect(document.querySelectorAll('.ronda__seat')).toHaveLength(4);
    expect(screen.getByText(/El consejo recomienda una tabla/)).toBeInTheDocument();
  });

  it("renders the Council cards when provider is 'consensus'", () => {
    renderItem({
      id: '13',
      role: 'assistant',
      content: 'consensus answer',
      provider: 'consensus',
      councilInfo: mockCouncil,
    });
    expect(
      screen.getByText('Council · 4 models', { selector: '.spine__mode' })
    ).toBeInTheDocument();
    // La Ronda carries the seats and the votes.
    expect(document.querySelectorAll('.ronda__seat')).toHaveLength(4);
  });

  it('opens and closes the council deliberation explorer', async () => {
    renderItem({
      id: '14',
      role: 'assistant',
      content: 'council',
      provider: 'council',
      councilInfo: mockCouncil,
    });
    const toggle = screen.getByRole('button', {
      name: /see how the council deliberated · step by step/i,
    });
    const card = () => document.querySelector('.bcard.cx')!;

    // Collapsed by default: answer-first
    expect(screen.queryByRole('tab', { name: /Vote/i })).not.toBeInTheDocument();

    // Open → the vote step, the chosen proposal marked quietly
    await userEvent.click(toggle);
    expect(screen.getByRole('tab', { name: /Vote/i })).toHaveAttribute('aria-selected', 'true');
    expect(card()).toHaveTextContent('Chosen');

    // Close again
    await userEvent.click(toggle);
    expect(card()).not.toHaveTextContent('Chosen');
  });

  it('shows a real loading placeholder instead of mock council data', () => {
    renderItem(
      { id: '15', role: 'assistant', content: '', provider: 'council' },
      { streaming: true, isLast: true }
    );
    expect(screen.getByTestId('activity')).toHaveTextContent(/Council is deliberating/i);
    expect(screen.queryByText(/El consejo recomienda una tabla/i)).not.toBeInTheDocument();
  });

  it('renders the research as the landing card: query title and source chips, no raw snippets', () => {
    renderItem({
      id: '16',
      role: 'assistant',
      content: 'Hoy en Ecuador…',
      toolCalls: [
        {
          name: 'web_search',
          args: { query: 'noticias ecuador' },
          result: {
            results: [
              {
                title: 'El Universo',
                url: 'https://www.eluniverso.com/x',
                snippet: 'Lo más leído hoy. Más texto.',
              },
              {
                title: 'Primicias',
                url: 'https://primicias.ec/y',
                snippet: 'Política y economía.',
              },
              { title: 'Expreso', url: 'https://expreso.ec/z', snippet: '' },
              { title: 'GK', url: 'https://gk.city/a', snippet: '' },
            ],
          },
        },
      ],
    });
    const card = screen.getByRole('article', { name: /research: noticias ecuador/i });
    // End users never see raw scraped snippets: only the title and the sources.
    expect(card.querySelectorAll('sup.cite')).toHaveLength(0);
    expect(card.textContent).not.toMatch(/Lo más leído|Política y economía/);
    // Three source chips visible, the rest behind «see N more».
    expect(within(card).getAllByRole('link')).toHaveLength(3);
    fireEvent.click(within(card).getByRole('button', { name: /see 1 more/i }));
    expect(within(card).getAllByRole('link')).toHaveLength(4);
  });

  it('renders Python as the landing card: dark code, result table, sandbox note', () => {
    renderItem({
      id: '17',
      role: 'assistant',
      content: 'Creció un 12 %.',
      toolCalls: [
        {
          name: 'run_python',
          args: { code: 'print(df)' },
          result: { stdout: 'Mes  Ventas  Cambio\nJul  8420  +4%\nAgo  9105  +8%\n' },
        },
      ],
    });
    expect(screen.getByText('print(df)')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(screen.getByText('Calculated with code in the sandbox')).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: /research/i })).toBeNull();
  });

  it('a failed tool says WHY and offers Retry (once, never a bare failure)', () => {
    const onRegenerate = vi.fn();
    renderItem(
      {
        id: '19',
        role: 'assistant',
        content: 'No pude terminar el análisis.',
        toolCalls: [
          {
            name: 'run_python',
            args: { code: "raise ValueError('boom')" },
            result: { stdout: '', error: 'Execution timed out after 30s' },
          },
        ],
      },
      { isLast: true, onRegenerate }
    );
    const card = screen.getByRole('group', { name: /^analysis/i });
    expect(card).toHaveTextContent('The tool took too long and was cut off.');
    fireEvent.click(within(card).getByRole('button', { name: /retry/i }));
    expect(onRegenerate).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('group', { name: /could not be completed/i })).toHaveLength(1);
  });

  it('collapses repeated create_file failures into one card; a later success wins', () => {
    const fail = {
      name: 'create_file',
      args: { filename: 'r.pdf' },
      result: { error: 'renderer crashed' },
    };
    const { unmount } = renderItem({
      id: '21',
      role: 'assistant',
      content: '',
      toolCalls: [fail, fail, fail],
    });
    expect(screen.getAllByRole('group', { name: /document/i })).toHaveLength(1);
    expect(screen.getByText('Tried 3 times')).toBeInTheDocument();
    unmount();
    renderItem({
      id: '22',
      role: 'assistant',
      content: '',
      toolCalls: [
        fail,
        {
          name: 'create_file',
          args: { filename: 'r.pdf' },
          result: { id: 'd1', filename: 'r.pdf', format: 'pdf', mimeType: '', size: 10 },
        },
      ],
    });
    expect(screen.queryByRole('group', { name: /document/i })).toBeNull();
    expect(screen.getByText('Done after 1 failed attempt')).toBeInTheDocument();
  });

  it('a reloaded, finished turn never shows a call in flight (no spinner)', () => {
    // Persisted after the session dropped: two searches, one never paired.
    const msg: ChatMessage = {
      id: '20',
      role: 'assistant',
      content: 'Listo, te dejé el PDF.',
      toolCalls: [
        { name: 'web_search', args: { query: 'a' } },
        {
          name: 'web_search',
          args: { query: 'b' },
          result: { results: [{ title: 'X', url: 'https://x.org/1', snippet: '' }] },
        },
      ],
    };
    const { container, unmount } = renderItem(msg);
    expect(container.querySelector('.rt-spinner')).toBeNull();
    expect(container.querySelector('[data-state="running"]')).toBeNull();
    unmount();
    // The same turn while it is live does show the work in progress.
    const live = render(<ChatMessageItem msg={msg} {...base} streaming isLast />);
    expect(live.container.querySelector('.res[data-state="running"]')).not.toBeNull();
  });

  it('a finished turn has no running affordance: no pulse, spinner or Stop; no reasoning shown', () => {
    const { container } = renderItem(
      {
        id: '30',
        role: 'assistant',
        content: 'Listo.',
        reasoning: 'pensé',
        model: 'deepseek-v4.1-flash-1017',
        provider: 'deepseek',
      },
      { streaming: false, isLast: true, onStop: vi.fn() }
    );
    expect(container.querySelector('.rt-pulse-dot, .rt-spinner, .stop-mini')).toBeNull();
    expect(screen.getByText('Done')).toBeInTheDocument();
    // Build suffixes never reach the model chip.
    expect(container.querySelector('.turnf__who')).toHaveTextContent('Deepseek V4.1 Flash');
    expect(container.querySelector('.turnf__who')).not.toHaveTextContent('1017');
  });

  describe('living turns', () => {
    const plan = (statuses: string[]) => ({
      name: 'todo_write',
      args: {},
      result: {
        todos: statuses.map((status, i) => ({ id: String(i), content: `Paso ${i}`, status })),
      },
    });

    it('while running: «Working», the activity in plain words, the pending card, no raw ids', () => {
      const { container } = renderItem(
        {
          id: 'l1',
          role: 'assistant',
          content: '',
          toolCalls: [
            plan(['done', 'in_progress', 'pending']),
            { name: 'create_file', args: { filename: 'deck.pptx' } },
          ],
        },
        { streaming: true, isLast: true }
      );
      expect(screen.getByTestId('activity')).toHaveTextContent('Drafting deck.pptx');
      expect(screen.getByText('Drafting deck.pptx…')).toBeInTheDocument();
      expect(screen.queryByText(/create_file/)).toBeNull();
      // No blurred placeholders: the activity card says what is coming.
      expect(container.querySelector('.res--ghost')).toBeNull();
      expect(container.querySelector('.turnf__status[data-state="running"]')).not.toBeNull();
      // The running step spins only because the turn runs.
      expect(container.querySelector('.step[data-s="run"] .step__run')).not.toBeNull();
    });

    it('a turn paused for the user never animates its plan: the step reads «paused»', () => {
      const { container } = renderItem(
        {
          id: 'l1b',
          role: 'assistant',
          content: '',
          toolCalls: [
            plan(['in_progress', 'pending', 'pending']),
            {
              name: 'ask_user',
              result: { status: 'needs_clarification', message: '¿Formato?', options: ['PDF'] },
            },
          ],
        },
        { streaming: false, isLast: true }
      );
      expect(container.querySelector('.step__run, .rt-spinner, .activity')).toBeNull();
      expect(container.querySelector('.step[data-s="paused"]')).toHaveTextContent('paused');
    });

    it('when done: «Done in N steps» (plan steps or tool calls) and no placeholders', () => {
      const { container } = renderItem(
        {
          id: 'l2',
          role: 'assistant',
          content: 'Listo.',
          toolCalls: [
            { name: 'web_search', args: { query: 'q' }, result: { results: [] } },
            { name: 'run_python', args: { code: 'x' }, result: { stdout: '1' } },
          ],
        },
        { isLast: true }
      );
      expect(screen.getByText('Done in 2 steps')).toBeInTheDocument();
      expect(container.querySelector('.res--ghost, .tool')).toBeNull();
    });

    it('older turns render settled (no entrance replay); the model row shows only the chosen model', () => {
      const { container } = renderItem(
        { id: 'l3', role: 'assistant', content: 'ok', model: 'gpt-5', provider: 'openai' },
        { isLast: false, auto: true }
      );
      expect(container.querySelector('.mx')).toHaveAttribute('data-settled');
      expect(container.querySelector('.turnf__who')).toHaveTextContent('Auto · GPT-5');
      expect(container.querySelector('.sg__pick')).toBeNull();
    });
  });
});
