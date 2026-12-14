import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Exchanges } from './Exchanges';
import type { ChatMessage, ToolCallRecord } from '../../types/chat';

type M = Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>;
const msg = (m: M): ChatMessage => ({ content: '', ...m }) as ChatMessage;
const said = (id: string, content: string) =>
  msg({ id, role: 'assistant', content, provider: 'deepseek', model: 'deepseek-v4.1-flash' });
const pdf: ToolCallRecord = {
  name: 'create_file',
  args: { filename: 'resumen.pdf' },
  result: { id: 'f1', filename: 'resumen.pdf', format: 'pdf', mimeType: '', size: 2048 },
};
const task = (id: string) =>
  msg({
    id,
    role: 'assistant',
    content: 'Listo, el PDF está abajo.',
    toolCalls: [
      { name: 'web_search', args: {}, result: { results: [{ url: 'https://a.org' }] } },
      pdf,
    ],
  });
const props = { newMessageIds: new Set<string>(), auto: false, onRegenerate: () => {} };
const mesa = (messages: ChatMessage[], streaming = false) =>
  render(<Exchanges messages={messages} streaming={streaming} {...props} />);
const kinds = (el: Element) =>
  [...el.querySelectorAll('.bcell')].map((c) => c.getAttribute('data-kind'));
/** The order of the parts of one exchange: spine, board, tail. */
const parts = (section: Element) =>
  [...section.children].map((c) =>
    c.classList.contains('board__grid')
      ? 'board'
      : c.classList.contains('spine--tail')
        ? 'tail'
        : c.classList.contains('spine')
          ? 'spine'
          : c.className
  );

describe('«Columna + tarjetas»: every exchange is the same spine', () => {
  it('a plain exchange is a bubble and plain prose, no cards', () => {
    const { container } = mesa([
      msg({ id: 'u1', role: 'user', content: 'Hola' }),
      said('a1', '¡Hola! ¿En qué te ayudo?'),
    ]);
    const section = container.querySelector('.mx')!;
    expect(parts(section)).toEqual(['spine']);
    expect(container.querySelector('.bcell, .bcard')).toBeNull();
    const bubble = container.querySelector('.spine__you .you--bubble')!;
    expect(bubble).toHaveTextContent('Hola');
    // «Tú» is only for screen readers in a bubble.
    expect(bubble.querySelector('.you__who')).toBeNull();
    const say = container.querySelector('.spine__say')!;
    expect(say).toHaveTextContent('¡Hola! ¿En qué te ayudo?');
    // Copy / regenerate / feedback stay under the answer.
    expect(say.querySelector('.msg-actions')).not.toBeNull();
  });

  it('a task: the same spine, its results as a board UNDER the prose', () => {
    const { container } = mesa([
      msg({ id: 'u1', role: 'user', content: 'Hola' }),
      said('a1', '¡Hola!'),
      msg({ id: 'u2', role: 'user', content: 'Investiga y hazme un PDF' }),
      task('a2'),
      msg({ id: 'u3', role: 'user', content: '¿Quién lo propuso?' }),
      said('a3', 'Un usuario llamado Roko.'),
    ]);
    const sections = [...container.querySelectorAll('.mx')];
    expect(sections.map(parts)).toEqual([['spine'], ['spine', 'board'], ['spine']]);
    // Prose is never a card; only the results are.
    expect(kinds(sections[1]!)).toEqual(['result', 'deliverable']);
    expect(sections[1]!.querySelector('.spine .spine__you')).toHaveTextContent(
      'Investiga y hazme un PDF'
    );
    expect(sections[1]!.querySelector('.spine .spine__say')).toHaveTextContent(
      'Listo, el PDF está abajo.'
    );
    expect(sections[1]!.querySelector('.bcell .msg-actions')).toBeNull();
    expect(sections[1]).toHaveAttribute('data-board');
    expect(sections[0]).not.toHaveAttribute('data-board');
  });

  it('a question and its answer are ONE compact line in the spine', () => {
    const { container } = mesa([
      msg({ id: 'u1', role: 'user', content: 'Escribe un informe' }),
      msg({
        id: 'a1',
        role: 'assistant',
        content: 'Antes de empezar:',
        toolCalls: [
          {
            name: 'ask_user',
            result: { status: 'needs_clarification', message: '¿Formato?', options: ['PDF'] },
          },
        ],
      }),
      msg({ id: 'u2', role: 'user', content: 'PDF' }),
      task('a2'),
    ]);
    const spine = container.querySelector('.spine')!;
    const ask = spine.querySelector('[data-kind="ask"]')!;
    expect(ask).toHaveTextContent(/Asked you:?\s*¿Formato\?\s*·\s*You answered:?\s*PDF/);
    // The answer is not a second bubble.
    expect(spine.querySelectorAll('.you--bubble')).toHaveLength(1);
    expect(kinds(container)).toEqual(['result', 'deliverable']);
    // The final prose comes after the question line, its actions under it.
    const says = [...spine.querySelectorAll('.spine__say')];
    expect(says.map((s) => s.textContent)).toEqual([
      expect.stringContaining('Antes de empezar:'),
      expect.stringContaining('Listo, el PDF está abajo.'),
    ]);
    expect(says[1]!.querySelector('.msg-actions')).not.toBeNull();
  });

  it('a form (several questions) answered in one message: «Asked you» + one row per answer', () => {
    const questions = [
      { id: 'from', label: 'Salida', question: '¿Desde dónde sales?', options: ['Quito'] },
      { id: 'back', label: 'Regreso', question: '¿Cuándo regresas?', options: ['18 nov'] },
    ];
    const ask = (id: string) =>
      msg({
        id,
        role: 'assistant',
        content: 'Con eso lo preparo.',
        toolCalls: [
          {
            name: 'ask_user',
            result: {
              status: 'needs_clarification',
              message: '¿Desde dónde sales? · ¿Cuándo regresas?',
              options: [],
              multi: false,
              questions,
            },
          },
        ],
      });
    const { container } = mesa([
      msg({ id: 'u1', role: 'user', content: 'Prepara el viaje' }),
      ask('a1'),
      msg({ id: 'u2', role: 'user', content: 'Salida: Quito · Regreso: sin preferencia' }),
      said('a2', 'Listo.'),
    ]);
    const form = container.querySelector('.asked-form')!;
    expect(form).toHaveTextContent(/Asked you:?\s*2 details\s*·\s*You answered:?/);
    const rows = [...form.querySelectorAll('.asked-form__row')].map((r) => [
      r.querySelector('dt')!.textContent,
      r.querySelector('dd')!.textContent,
    ]);
    expect(rows).toEqual([
      ['Salida', 'Quito'],
      ['Regreso', 'sin preferencia'],
    ]);
    expect(container.querySelectorAll('.you--bubble')).toHaveLength(1);

    // A free reply (not written by the form) stays one compact line.
    const { container: free } = mesa([
      msg({ id: 'u1', role: 'user', content: 'Prepara el viaje' }),
      ask('a1'),
      msg({ id: 'u2', role: 'user', content: 'Desde Quito, vuelvo el 18' }),
      said('a2', 'Listo.'),
    ]);
    expect(free.querySelector('.asked-form')).toBeNull();
    expect(free.querySelector('[data-kind="ask"]')).toHaveTextContent(
      /Asked you:?\s*Salida · Regreso\s*·\s*You answered:?\s*Desde Quito, vuelvo el 18/
    );
  });

  it('while it runs: the activity line in the spine, then the prose in place', () => {
    const u = msg({ id: 'u1', role: 'user', content: '¿Qué es Roko?' });
    const r = mesa([u], true);
    const line = r.container.querySelector('.spine--tail [data-testid="activity"]')!;
    expect(line).toHaveClass('activity--inline');
    expect(line).toHaveTextContent('Thinking');
    r.rerender(<Exchanges messages={[u, said('a1', 'Un experimento')]} streaming {...props} />);
    expect(r.container.querySelector('.spine__text')).toHaveAttribute('data-streaming', 'true');
  });

  it('a run that starts calling tools just grows its board under the prose, in place', () => {
    const first = [
      msg({ id: 'u0', role: 'user', content: 'Hola' }),
      said('a0', 'Hola.'),
      msg({ id: 'u1', role: 'user', content: 'Busca y resume' }),
    ];
    const r = mesa([...first, said('a1', 'Voy a buscar.')], true);
    const before = [...r.container.querySelectorAll('.mx')];
    const spineBefore = before[1]!.querySelector('.spine');
    const searching = msg({
      id: 'a1',
      role: 'assistant',
      content: 'Voy a buscar.',
      toolCalls: [{ name: 'web_search', args: { query: 'x' } }],
    });
    r.rerender(<Exchanges messages={[...first, searching]} streaming {...props} />);
    const after = [...r.container.querySelectorAll('.mx')];
    // Same sections and the same spine node (nothing remounts or moves above).
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[1]!.querySelector('.spine')).toBe(spineBefore);
    expect(parts(after[1]!)).toEqual(['spine', 'board', 'tail']);
  });

  it('an error turn shows its note in the spine', () => {
    const { container } = mesa([
      msg({ id: 'u1', role: 'user', content: 'Hola' }),
      msg({ id: 'a1', role: 'assistant', content: 'rate limit', isError: true }),
    ]);
    expect(container.querySelector('.spine .spine__say[data-kind="error"]')).not.toBeNull();
  });
});
