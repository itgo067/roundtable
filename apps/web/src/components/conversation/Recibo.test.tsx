import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Exchanges } from './Exchanges';
import type { ChatMessage } from '../../types/chat';

const props = { newMessageIds: new Set<string>(), auto: false, onRegenerate: () => {} };

const run = (extra: Partial<ChatMessage> = {}): ChatMessage[] => [
  { id: 'u1', role: 'user', content: 'Investiga y hazme un PDF' },
  {
    id: 'a1',
    role: 'assistant',
    content: 'Listo, te dejé el PDF.',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    toolCalls: [
      {
        name: 'web_search',
        args: { query: 'memes' },
        result: {
          results: [{ title: 'Wired', url: 'https://www.wired.com/memes', snippet: '' }],
        },
        ms: 2400,
      },
      {
        name: 'create_file',
        args: { filename: 'ensayo.pdf', format: 'pdf' },
        result: { id: 'f1', filename: 'ensayo.pdf', format: 'pdf', size: 1000 },
        ms: 900,
      },
    ],
    receipt: {
      models: [
        {
          provider: 'anthropic',
          modelId: 'claude-sonnet-4-5',
          inputTokens: 1500,
          outputTokens: 600,
          costUsd: 0.0135,
        },
      ],
      inputTokens: 1500,
      outputTokens: 600,
      costUsd: 0.0135,
      durationMs: 38_000,
    },
    ...extra,
  } as ChatMessage,
];

describe('Recibo in the Mesa', () => {
  it('the strip says the finished run in figures next to «Done in N steps»', () => {
    const { container } = render(<Exchanges messages={run()} streaming={false} {...props} />);
    const status = container.querySelector('.turnf__status')!;
    expect(status).toHaveTextContent(
      /Done in 2 steps\s*·\s*1 model\s*·\s*2\.1 k tokens\s*·\s*≈ \$0\.014\s*·\s*38 s/
    );
  });

  it('closes each exchange with one line that opens the table', async () => {
    const { container } = render(<Exchanges messages={run()} streaming={false} {...props} />);
    const recibo = within(screen.getByRole('region', { name: 'Task receipt' }));
    const line = recibo.getByRole('button', { name: /Done in 2 steps/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(recibo.queryByRole('table')).toBeNull();
    await userEvent.click(line);
    const table = recibo.getByRole('table');
    expect(within(table).getByRole('rowheader', { name: 'Claude Sonnet 4.5' })).toBeTruthy();
    expect(table).toHaveTextContent(/1\.5 k\s*600\s*≈ \$0\.014/);
    expect(recibo.getByText('I searched the web · I wrote ensayo.pdf')).toBeTruthy();
    // The receipt is the spine's, after the board.
    const section = container.querySelector('section.mx')!;
    expect(section.lastElementChild).toHaveClass('spine--receipt');
  });

  it('no receipt while the run is working', () => {
    const { container } = render(<Exchanges messages={run()} streaming {...props} />);
    expect(container.querySelector('.recibo')).toBeNull();
    expect(container.querySelector('.recibo-mini')).toBeNull();
  });

  it('a finished card turns to «How it was made» and back', async () => {
    const { container } = render(<Exchanges messages={run()} streaming={false} {...props} />);
    const cell = container.querySelector<HTMLElement>('.bcell[data-kind="result"]')!;
    const turn = within(cell).getByRole('button', { name: 'See how it was made' });
    expect(cell.querySelector('.flip__back')).toBeNull();
    await userEvent.click(turn);
    const back = await within(cell).findByRole('region', { name: 'How it was made' });
    await screen.findByRole('button', { name: 'Back to the card' });
    expect(cell).toHaveAttribute('data-flipped');
    expect(back).toHaveTextContent('Claude Sonnet 4.5');
    expect(back).toHaveTextContent('I searched the web');
    expect(back).toHaveTextContent('wired.com');
    expect(back).toHaveTextContent('2 s');
    expect(within(back).getByRole('link', { name: /See this tool's code/ })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/apps\/api\/src\/tools\/web-search\.ts$/)
    );
    // The face it hides is out of reach.
    expect(cell.querySelector('.flip__front')).toHaveAttribute('inert');
    await userEvent.click(within(cell).getByRole('button', { name: 'Back to the card' }));
    expect(cell).not.toHaveAttribute('data-flipped');
  });

  it('the document card cites what the run read and searched', async () => {
    const { container } = render(<Exchanges messages={run()} streaming={false} {...props} />);
    const cell = container.querySelector<HTMLElement>('.bcell[data-kind="deliverable"]')!;
    await userEvent.click(within(cell).getByRole('button', { name: 'See how it was made' }));
    const back = await within(cell).findByRole('region', { name: 'How it was made' });
    expect(back).toHaveTextContent('I wrote ensayo.pdf');
    expect(back).toHaveTextContent('wired.com');
  });

  it('a run that ends asking you never reads «Done»: the receipt says «Needs you»', () => {
    const asking = run({
      toolCalls: [
        {
          name: 'ask_user',
          args: {},
          result: {
            status: 'needs_clarification',
            message: '¿PDF o Word?',
            options: ['PDF', 'Word'],
          },
        },
      ],
    });
    render(<Exchanges messages={asking} streaming={false} {...props} />);
    const line = within(screen.getByRole('region', { name: 'Task receipt' })).getByRole('button');
    expect(line).toHaveTextContent(/^Needs you/);
    expect(line).not.toHaveTextContent(/Done/);
  });
});
