import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Exchanges } from './Exchanges';
import { applyMixinEvent } from '../../hooks/useChatStreamHandlers';
import type { ChatMessage, CouncilInfo } from '../../types/chat';

type M = Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>;
const msg = (m: M): ChatMessage => ({ content: '', ...m }) as ChatMessage;
const props = { newMessageIds: new Set<string>(), auto: false, onRegenerate: () => {} };
const mesa = (messages: ChatMessage[], streaming = false) =>
  render(<Exchanges messages={messages} streaming={streaming} {...props} />);
const kinds = (c: HTMLElement) =>
  [...c.querySelectorAll('.bcell')].map((x) => x.getAttribute('data-kind'));

const MEMO =
  'Empieza con un chatbot y una salida a una persona.\n\n## Por qué\n\n| a | b |\n|---|---|\n| 1 | 2 |';

const council = (answer: string): CouncilInfo => ({
  members: [
    {
      modelId: 'claude-haiku-5-5',
      provider: 'anthropic',
      displayName: 'claude-haiku-5-5',
      color: '',
    },
    { modelId: 'deepseek-flash', provider: 'deepseek', displayName: 'deepseek-flash', color: '' },
  ],
  winnerModelId: 'claude-haiku-5-5',
  tally: { for: 2, total: 2 },
  consensus: true,
  votes: [
    {
      modelId: 'claude-haiku-5-5',
      provider: 'anthropic',
      displayName: 'claude-haiku-5-5',
      approachLabel: 'Un chatbot primero. Luego medir.',
      vote: 'for',
      isWinner: true,
    },
    {
      modelId: 'deepseek-flash',
      provider: 'deepseek',
      displayName: 'deepseek-flash',
      approachLabel: 'Contratar ya.',
      vote: 'changed',
      isWinner: false,
    },
  ],
  answer,
  status: 'done',
});

const councilTurn = (answer: string) => [
  msg({ id: 'u1', role: 'user', content: '¿Chatbot o contratar?' }),
  msg({
    id: 'a1',
    role: 'assistant',
    content: answer,
    provider: 'council',
    councilInfo: council(answer),
  }),
];

describe('the Council turn: spine + cards (no special frame)', () => {
  it('the question is the bubble, the synthesis the prose, La Ronda + the vote', () => {
    const { container } = mesa(councilTurn('Sí, un chatbot primero.'));
    const spine = container.querySelector('.spine')!;
    expect(spine.querySelector('.you--bubble')).toHaveTextContent('¿Chatbot o contratar?');
    expect(spine.querySelector('[data-kind="mode"]')).toHaveTextContent('Council · 2 models');
    const say = spine.querySelector('[data-kind="answer"]')!;
    expect(say).toHaveTextContent('Sí, un chatbot primero.');
    // Feedback actions under the prose, never inside a card.
    expect(say.querySelector('.msg-actions')).not.toBeNull();
    expect(container.querySelector('.bcell .msg-actions')).toBeNull();
    expect(kinds(container)).toEqual(['ronda', 'tally', 'deliberation']);
    // La Ronda: one seat per model, its proposal in one sentence, the chosen one.
    const ronda = container.querySelector('[data-kind="ronda"]')!;
    expect(ronda.querySelectorAll('.ronda__seat')).toHaveLength(2);
    const props = ronda.querySelectorAll('.ronda__prop');
    expect(props[0]).toHaveTextContent('Claude Haiku');
    expect(props[0]).toHaveTextContent('Un chatbot primero.');
    expect(props[0]).not.toHaveTextContent('Luego medir');
    expect(props[0]).toHaveAttribute('data-chosen');
    // Pretty names only.
    expect(container.querySelector('.board__grid')).not.toHaveTextContent('claude-haiku-5-5');
    expect(container.querySelector('[data-kind="tally"]')).toHaveTextContent('2 votes');
    // The deliberation is its own collapsed card.
    expect(container.querySelector('[data-kind="deliberation"] .cx__toggle')).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it('a long consensus answer stays whole in the spine (readable measure), never in a card', () => {
    const { container } = mesa(councilTurn(MEMO));
    const say = container.querySelector('.spine [data-kind="answer"]')!;
    expect(say).toHaveTextContent('Empieza con un chatbot');
    expect(say).toHaveTextContent('Por qué');
    expect(container.querySelector('.board__grid')).not.toHaveTextContent('Por qué');
  });

  it('attachments ride in the bubble', () => {
    const [u, a] = councilTurn('Sí.');
    const withFile = { ...u!, attachments: [{ type: 'pdf', name: 'datos.pdf' }] } as ChatMessage;
    const { container } = mesa([withFile, a!]);
    expect(container.querySelector('.you--bubble')).toHaveTextContent('datos.pdf');
    expect(kinds(container)[0]).toBe('ronda');
  });
});

const mixTurn = (content: string, extra: Partial<ChatMessage> = {}) => [
  msg({ id: 'u1', role: 'user', content: 'Un eslogan para una panadería' }),
  msg({
    id: 'a1',
    role: 'assistant',
    content,
    provider: 'mixin',
    model: 'gpt-5.6-luna',
    mixinMembers: [
      { modelId: 'gpt-5.6-luna', provider: 'openai', answer: 'Pan fresco cada mañana.' },
      {
        modelId: 'claude-haiku-5-5',
        provider: 'anthropic',
        answer: 'Tu barrio, horneado a diario.',
      },
      { modelId: 'gemini-3-flash', provider: 'google', failed: true },
    ],
    ...extra,
  }),
];

describe('the Mixing turn: spine + cards (no special frame)', () => {
  it('the combined answer is the prose, «N models in parallel» a quiet line, one card per model', () => {
    const { container } = mesa(mixTurn('Tu barrio, horneado fresco cada mañana.'));
    const spine = container.querySelector('.spine')!;
    expect(spine.querySelector('.you--bubble')).toHaveTextContent('Un eslogan para una panadería');
    const mode = spine.querySelector('[data-kind="mode"]')!;
    expect(mode).toHaveTextContent('3 models in parallel');
    expect(mode).toHaveTextContent(/GPT-5\.6 Luna/i);
    expect(spine.querySelector('[data-kind="answer"]')).toHaveTextContent(
      'Tu barrio, horneado fresco cada mañana.'
    );
    expect(kinds(container)).toEqual(['member', 'member', 'member']);
    const cards = container.querySelectorAll('[data-kind="member"]');
    expect(cards[1]).toHaveTextContent('Claude Haiku');
    expect(cards[1]).toHaveTextContent('Tu barrio, horneado a diario.');
    expect(cards[2]).toHaveTextContent('Did not answer');
    // The panel chip names the mode and the count.
    expect(container.querySelector('.turnf__who')).toHaveTextContent('Mixing · 3 models');
  });

  it('each model card carries its FIXED voice as the top border, never the seat order', () => {
    const { container } = mesa(mixTurn('Tu barrio.'));
    const cards = [...container.querySelectorAll<HTMLElement>('.mx-card')];
    const voice = (c: HTMLElement) => c.style.getPropertyValue('--voice');
    // GPT voice 2, Claude voice 1, Gemini voice 3 (lib/voices), whatever the order.
    expect(voice(cards[0]!)).toBe('var(--voice-2)');
    expect(voice(cards[1]!)).toBe('var(--voice-1)');
    expect(voice(cards[2]!)).toBe('var(--voice-3)');
    expect(cards[1]!.querySelector('.dot')).toHaveStyle({ background: 'var(--voice-1)' });
  });

  it('a long combined answer stays whole in the spine', () => {
    const { container } = mesa(mixTurn(MEMO));
    expect(container.querySelector('.spine [data-kind="answer"]')).toHaveTextContent('Por qué');
    expect(kinds(container)).toEqual(['member', 'member', 'member']);
  });

  it('old Mixing replies without rows still render their combined answer', () => {
    const { container } = mesa(mixTurn('Tu barrio.', { mixinMembers: undefined }));
    expect(container.querySelector('.board__grid')).toBeNull();
    expect(container.querySelector('.spine [data-kind="answer"]')).toHaveTextContent('Tu barrio.');
  });

  it('while it runs, models that have not answered yet wait in their cards', () => {
    const live = mixTurn('', { mixinCount: 4 });
    const { container } = mesa(live, true);
    expect(container.querySelectorAll('.mx-card[data-thinking]')).toHaveLength(1);
    expect(container.querySelector('.spine--tail [data-testid="activity"]')).not.toBeNull();
  });
});

describe('applyMixinEvent (live Mixing)', () => {
  const empty = msg({ id: 's', role: 'assistant' });
  it('sets the count, then adds or replaces each model row by id', () => {
    const started = { ...empty, ...applyMixinEvent(empty, { type: 'mixin.start', modelCount: 3 }) };
    expect(started.mixinCount).toBe(3);
    const one = {
      ...started,
      ...applyMixinEvent(started, {
        type: 'mixin.member',
        modelId: 'a',
        provider: 'openai',
        answer: 'Hola',
      }),
    };
    expect(one.mixinMembers).toEqual([{ modelId: 'a', provider: 'openai', answer: 'Hola' }]);
    const failed = {
      ...one,
      ...applyMixinEvent(one, { type: 'mixin.member.error', modelId: 'b', provider: 'google' }),
    };
    expect(failed.mixinMembers?.[1]).toEqual({ modelId: 'b', provider: 'google', failed: true });
    expect(failed.mixinCount).toBe(3);
  });
});
