import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Exchanges, collapseFileVersions, groupExchanges } from './Exchanges';
import { EMPTY_MESA, mergeMesa, mesaFromMessages } from '../../lib/mesa';
import type { ChatMessage, ToolCallRecord } from '../../types/chat';

const msg = (m: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>): ChatMessage =>
  ({ content: '', ...m }) as ChatMessage;

describe('groupExchanges', () => {
  const asks = msg({
    id: 'a1',
    role: 'assistant',
    content: '',
    toolCalls: [
      {
        name: 'ask_user',
        result: { status: 'needs_clarification', message: '¿Formato?', options: ['PDF'] },
      },
    ],
  } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>);

  it('keeps the answer to a question and the continuation in the same frame', () => {
    const ex = groupExchanges([
      msg({ id: 'u1', role: 'user', content: 'Hazme un informe' }),
      asks,
      msg({ id: 'u2', role: 'user', content: 'PDF' }),
      msg({ id: 'a2', role: 'assistant', content: 'Listo.' }),
    ]);
    expect(ex).toHaveLength(1);
    expect(ex[0]!.request?.id).toBe('u1');
    expect(ex[0]!.replies.map((r) => r.msg.id)).toEqual(['a1', 'u2', 'a2']);
  });

  it('a genuinely new request starts a new frame', () => {
    const ex = groupExchanges([
      msg({ id: 'u1', role: 'user', content: 'Hola' }),
      msg({ id: 'a1', role: 'assistant', content: 'Hola, ¿en qué te ayudo?' }),
      msg({ id: 'u2', role: 'user', content: 'Otra cosa' }),
    ]);
    expect(ex.map((e) => e.request?.id)).toEqual(['u1', 'u2']);
  });
});

const file = (id: string, filename: string): ToolCallRecord => ({
  name: 'create_file',
  args: { filename },
  result: { id, filename, format: 'docx', mimeType: '', size: 2048 },
});

describe('collapseFileVersions', () => {
  it('shows a file once, in the latest exchange that wrote it, with its earlier versions', () => {
    const search: ToolCallRecord = { name: 'web_search', args: {}, result: { results: [] } };
    const out = collapseFileVersions([
      [file('d1', 'Propuesta.docx'), search],
      [file('d2', 'Otro.docx')],
      [file('d3', 'Propuesta.docx')],
    ]);
    expect(out[0]!.map((c) => c.name)).toEqual(['web_search']);
    expect(out[1]!.map((c) => (c.result as { id: string }).id)).toEqual(['d2']);
    expect(out[2]!.map((c) => (c.result as { id: string }).id)).toEqual(['d1', 'd3']);
  });
});

const thread: ChatMessage[] = [
  msg({ id: 'u1', role: 'user', content: 'Prepara la propuesta' }),
  msg({
    id: 'a1',
    role: 'assistant',
    content: 'Te dejé la propuesta.',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    reasoning: 'pensamiento interno',
    toolCalls: [
      file('d1', 'Propuesta.docx'),
      {
        name: 'create_reminder',
        result: { status: 'created', reminder: { id: 'r1', text: 'Llamar', dueAtLocal: 'Jue' } },
      },
    ],
  } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
  msg({ id: 'u2', role: 'user', content: 'Ajusta el precio' }),
  msg({
    id: 'a2',
    role: 'assistant',
    content: 'Actualizada.',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    toolCalls: [
      file('d2', 'Propuesta.docx'),
      { name: 'read_file', args: { id: 'd1' }, result: { id: 'd1', name: 'Propuesta.docx' } },
    ],
  } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
];

function renderMesa(props: Partial<Parameters<typeof Exchanges>[0]> = {}) {
  return render(
    <Exchanges
      messages={thread}
      streaming={false}
      newMessageIds={new Set()}
      auto={false}
      onRegenerate={() => {}}
      {...props}
    />
  );
}

describe('the Mesa frame', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws ONE frame for the whole conversation, requests separated inside it', () => {
    const { container } = renderMesa();
    expect(container.querySelectorAll('.frame')).toHaveLength(1);
    expect(container.querySelectorAll('.mesaf__bar')).toHaveLength(1);
    expect(container.querySelectorAll('.mx')).toHaveLength(2);
    // The bar says it once: the model and the latest run's status. The brand
    // is the app's top bar, never repeated here.
    const bar = container.querySelector('.mesaf__bar')!;
    expect(bar).not.toHaveTextContent('Roundtable');
    expect(bar.querySelector('svg.brand-mark, .mesaf__name')).toBeNull();
    expect(bar).toHaveTextContent(/Claude Sonnet 4.5/);
    expect(bar).toHaveTextContent('Done in 2 steps');
    // Only the latest exchange is live; older ones render settled.
    expect(container.querySelectorAll('.mx[data-settled]')).toHaveLength(1);
  });

  it('never shows the model reasoning nor raw tool ids', () => {
    renderMesa();
    expect(screen.queryByText('pensamiento interno')).toBeNull();
    expect(screen.queryByRole('button', { name: /reasoning/i })).toBeNull();
    expect(screen.getByText('I read Propuesta.docx')).toBeInTheDocument();
    expect(screen.queryByText(/read_file/)).toBeNull();
  });

  it('every part is a card on ONE board, grouped per request, in the order it happened', () => {
    const { container } = renderMesa();
    expect(container.querySelectorAll('.mesaf__board')).toHaveLength(1);
    expect(container.querySelector('.mesaf__results, .mesaf__convo')).toBeNull();
    const [first, second] = [...container.querySelectorAll('.mx')] as HTMLElement[];
    // The reminder stays with the first request; the file moved to its latest version.
    expect(within(first!).getByText('Llamar')).toBeInTheDocument();
    expect(within(first!).queryByText('Propuesta.docx')).toBeNull();
    expect(within(second!).getByText('Propuesta.docx')).toBeInTheDocument();
    expect(within(second!).getByText(/2 versions/)).toBeInTheDocument();
    const kinds = (el: HTMLElement) =>
      [...el.querySelectorAll('.bcell')].map((c) => c.getAttribute('data-kind'));
    // Only the results are cards: the work, then the deliverables.
    expect(kinds(first!)).toEqual(['result']);
    expect(kinds(second!)).toEqual(['lines', 'deliverable']);
    // The answer is prose in the spine, its actions under it.
    const answer = second!.querySelector('.spine [data-kind="answer"]')!;
    expect(within(answer as HTMLElement).getByText('Actualizada.')).toBeInTheDocument();
    expect(answer.querySelector('.msg-actions')).not.toBeNull();
  });

  it('tells ONE story per request: question + answer together, plan, work, documents, answer last', () => {
    const story: ChatMessage[] = [
      msg({ id: 'u1', role: 'user', content: 'Escribe un informe' }),
      msg({
        id: 'a1',
        role: 'assistant',
        content: 'Espero tu respuesta.',
        toolCalls: [
          {
            name: 'ask_user',
            result: { status: 'needs_clarification', message: '¿Formato?', options: ['PDF'] },
          },
        ],
      } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
      msg({ id: 'u2', role: 'user', content: 'PDF' }),
      msg({
        id: 'a2',
        role: 'assistant',
        content: 'Aquí está tu informe.',
        toolCalls: [
          {
            name: 'todo_write',
            result: {
              todos: [
                { id: '1', content: 'Contar las palabras', status: 'in_progress' },
                { id: '2', content: 'Escribir el informe', status: 'pending' },
              ],
            },
          },
          file('d1', 'informe.pdf'),
          { name: 'run_python', args: { code: 'print(len(w))' }, result: { stdout: '2483' } },
          { name: 'web_search', args: {}, result: { results: [{ url: 'https://a.org' }] } },
        ],
      } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
    ];
    const { container } = renderMesa({ messages: story });
    const kinds = [...container.querySelectorAll('.bcell')].map((c) => c.getAttribute('data-kind'));
    // The document was made before the analysis, yet deliverables come after the work.
    expect(kinds).toEqual(['plan', 'result', 'result', 'deliverable']);
    const spine = container.querySelector('.spine')!;
    expect(spine).toHaveTextContent('Espero tu respuesta.');
    expect(spine).toHaveTextContent('Aquí está tu informe.');
    const qa = spine.querySelector('[data-kind="ask"]')!;
    expect(qa).toHaveTextContent('¿Formato?');
    expect(qa).toHaveTextContent(/You answered:?\s*PDF/);
    // A bare number reads under the plan step it served.
    const py = container.querySelector('.res--python')!;
    expect(py).toHaveTextContent('Contar las palabras');
    expect(py).toHaveTextContent('2483');
    // Unmeasured (jsdom) the board is one column: every span clamps to it.
    expect(
      container.querySelector<HTMLElement>('[data-kind="plan"]')!.style.getPropertyValue('--s')
    ).toBe('1');
  });

  it('a running exchange ends with the activity card and the resolved model in the bar', () => {
    const live: ChatMessage[] = [
      msg({ id: 'u1', role: 'user', content: 'Escribe un ensayo en PDF' }),
      msg({
        id: 'a1',
        role: 'assistant',
        content: '',
        provider: 'deepseek',
        model: 'deepseek-reasoner',
        toolCalls: [
          { name: 'create_file', id: 'c1', args: { filename: 'ensayo.pdf' }, preparing: true },
        ],
      } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
    ];
    const { container } = renderMesa({ messages: live, streaming: true, auto: true });
    // Auto shows who answers as soon as the server said so (model.selected).
    expect(container.querySelector('.turnf__who')).toHaveTextContent(/Auto · Deepseek Reasoner/);
    // The activity line ends the exchange, in the spine.
    expect(container.querySelector('.mx')!.lastElementChild).toHaveClass('spine--tail');
    expect(screen.getByTestId('activity')).toHaveTextContent('Drafting ensayo.pdf');
    // The pending Document card shows before the arguments finish.
    expect(screen.getByText('Drafting ensayo.pdf…')).toBeInTheDocument();
    expect(container.querySelector('.res--doc-pending')).not.toBeNull();
  });

  it('a finished exchange drops calls that were only being prepared and has no activity', () => {
    const done: ChatMessage[] = [
      msg({ id: 'u1', role: 'user', content: 'Hola' }),
      msg({
        id: 'a1',
        role: 'assistant',
        content: 'Hola.',
        toolCalls: [{ name: 'create_file', id: 'c1', args: {}, preparing: true }],
      } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
    ];
    const { container } = renderMesa({ messages: done });
    expect(container.querySelector('.activity, .res--doc-pending, .res--failed')).toBeNull();
  });
  it('a reminder cancelled later reads as cancelled (the Mesa state wins)', () => {
    const mesa = mergeMesa(
      {
        ...EMPTY_MESA,
        reminders: [{ id: 'r1', text: 'Llamar', dueAtLocal: 'Jue', status: 'cancelled' }],
      },
      mesaFromMessages(thread)
    );
    const { container } = renderMesa({ mesa });
    expect(container.querySelector('.res--rem')).toHaveAttribute('data-status', 'cancelled');
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
  });

  it('says «Needs you» when the latest run waits for an answer', () => {
    const { container } = render(
      <Exchanges
        messages={[
          msg({ id: 'u1', role: 'user', content: 'Agenda con Ana' }),
          msg({
            id: 'a1',
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                name: 'ask_user',
                result: { status: 'needs_clarification', message: '¿Cuándo?', options: [] },
              },
            ],
          } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
        ]}
        streaming={false}
        newMessageIds={new Set()}
        auto={false}
        onRegenerate={() => {}}
      />
    );
    expect(container.querySelector('.turnf__status')).toHaveAttribute('data-state', 'needs');
    expect(container.querySelector('.turnf__status')).toHaveTextContent('Needs you');
  });

  it('a LIVE run paused on an approval says «Needs you» and waits for permission', () => {
    const { container } = renderMesa({
      streaming: true,
      messages: [
        msg({ id: 'u1', role: 'user', content: 'Borra la clase de yoga' }),
        msg({
          id: 'a1',
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              name: 'agenda_cancel_event',
              args: { id: 'y', scope: 'series' },
              events: [{ name: 'approval.request', data: { callId: 'c1' } }],
            },
          ],
        } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
      ],
    });
    expect(container.querySelector('.turnf__status')).toHaveAttribute('data-state', 'needs');
    expect(screen.getByTestId('activity')).toHaveTextContent('Waiting for your permission');
  });

  it('contacts and edited notes are cards in the order of the story (phase 2)', () => {
    const contact = {
      id: 'c1',
      name: 'Marta Pérez',
      aliases: [],
      phones: ['099'],
      emails: [],
      birthday: null,
      nextBirthday: null,
      daysToBirthday: null,
      turns: null,
      notes: null,
    };
    const { container } = render(
      <MemoryRouter>
        <Exchanges
          streaming={false}
          newMessageIds={new Set()}
          auto={false}
          onRegenerate={() => {}}
          messages={[
            msg({ id: 'u1', role: 'user', content: 'Guarda a Marta y recuérdame llamarla mañana' }),
            msg({
              id: 'a1',
              role: 'assistant',
              content: 'Listo: guardé a Marta y te aviso mañana a las 10.',
              toolCalls: [
                {
                  name: 'contact_find',
                  args: { query: 'Marta' },
                  result: { status: 'ok', contacts: [], total: 0 },
                },
                {
                  name: 'contact_upsert',
                  args: { name: 'Marta Pérez' },
                  result: { status: 'created', contact },
                },
                {
                  name: 'update_note',
                  args: { id: 'n1' },
                  result: {
                    status: 'updated',
                    note: {
                      id: 'n1',
                      content: 'Marta: llamar mañana',
                      tags: [],
                      createdAt: '',
                      reminderId: null,
                    },
                    previous: 'Marta',
                  },
                },
              ],
            } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
          ]}
        />
      </MemoryRouter>
    );
    const cells = [...container.querySelectorAll('.bcell')];
    expect(cells.map((c) => c.getAttribute('data-kind'))).toEqual(['lines', 'result', 'result']);
    expect(cells[1]).toHaveTextContent('Contact');
    expect(cells[2]).toHaveTextContent('Note edited');
    expect(container).not.toHaveTextContent(/contact_upsert|update_note|contact_find/);
  });

  it('a native series delete waiting for Permitir / Denegar also «Needs you», in story order', () => {
    const { container } = renderMesa({
      streaming: true,
      messages: [
        msg({ id: 'u1', role: 'user', content: 'Borra la clase de yoga' }),
        msg({
          id: 'a1',
          role: 'assistant',
          content: 'Necesito tu confirmación.',
          toolCalls: [
            {
              name: 'agenda_create_event',
              args: {},
              result: { status: 'created', event: { id: 'e1', title: 'Café', startsAt: '' } },
            },
            {
              name: 'agenda_cancel_event',
              args: { id: 'y', scope: 'series' },
              events: [
                {
                  name: 'approval.request',
                  data: { callId: 'c1', tool: 'agenda_cancel_event', destructive: true },
                },
              ],
            },
          ],
        } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
      ],
    });
    expect(container.querySelector('.turnf__status')).toHaveAttribute('data-state', 'needs');
    const kinds = [...container.querySelectorAll('.bcell')].map((c) => c.getAttribute('data-kind'));
    expect(kinds).toEqual(['result', 'approval']);
  });

  it('once the run ended, an unanswered approval expired: the Mesa does not say «Needs you»', () => {
    const { container } = renderMesa({
      messages: [
        msg({ id: 'u1', role: 'user', content: 'Borra la clase de yoga' }),
        msg({
          id: 'a1',
          role: 'assistant',
          content: 'Necesito tu confirmación.',
          toolCalls: [
            {
              name: 'agenda_cancel_event',
              args: { id: 'y', scope: 'series' },
              events: [
                {
                  name: 'approval.request',
                  data: { callId: 'c1', tool: 'agenda_cancel_event', destructive: true },
                },
              ],
            },
          ],
        } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
      ],
    });
    expect(container.querySelector('.turnf__status')).toHaveAttribute('data-state', 'done');
  });

  it('a request left with no reply is a failed run with ONE «Reintentar» that sends it again', () => {
    const onRegenerate = vi.fn();
    const { container } = renderMesa({
      onRegenerate,
      messages: [
        msg({ id: 'u1', role: 'user', content: 'Hola' }),
        msg({ id: 'a1', role: 'assistant', content: 'Hola, ¿en qué te ayudo?' }),
        msg({ id: 'u2', role: 'user', content: 'Resume el informe' }),
      ],
    });
    expect(container.querySelector('.turnf__status')).toHaveAttribute('data-state', 'failed');
    expect(screen.getByText('This request got no answer.')).toBeInTheDocument();
    // The latest turn: announced once as an alert.
    expect(screen.queryByRole('alert')).toHaveTextContent('This request got no answer.');
    expect(container.querySelector('.recibo')).toBeNull();
    const retry = screen.getAllByRole('button', { name: /Retry/ });
    expect(retry).toHaveLength(1);
    fireEvent.click(retry[0]!);
    expect(onRegenerate).toHaveBeenCalledWith(3);
  });

  it('an empty saved reply (the run died before its first word) reads the same', () => {
    const { container } = renderMesa({
      messages: [
        msg({ id: 'u1', role: 'user', content: 'Resume el informe' }),
        msg({ id: 'a1', role: 'assistant', content: '' }),
      ],
    });
    expect(container.querySelector('.turnf__status')).toHaveAttribute('data-state', 'failed');
    expect(screen.getByText('This request got no answer.')).toBeInTheDocument();
  });

  it('a finished run whose document failed for good says «Done with 1 failure», not «Done»', () => {
    const { container } = renderMesa({
      messages: [
        msg({ id: 'u1', role: 'user', content: 'Hazme el PDF' }),
        msg({
          id: 'a1',
          role: 'assistant',
          content: 'No pude guardar el PDF.',
          toolCalls: [
            {
              name: 'create_file',
              args: { filename: 'x.pdf' },
              result: { error: 'AI_InvalidToolInputError: JSON parsing failed' },
            },
          ],
        } as Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>),
      ],
    });
    const status = container.querySelector('.turnf__status');
    expect(status).toHaveAttribute('data-state', 'partial');
    expect(status).toHaveTextContent('Done with 1 failure');
  });
});
