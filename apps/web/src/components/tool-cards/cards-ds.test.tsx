import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AssistantToolCard } from './AssistantToolCard';
import { CreateFileCard } from './CreateFileCard';
import { MesaStateContext } from '../../lib/mesa';
import { madeSomething } from '../../lib/receipt';
import { Exchanges } from '../conversation/Exchanges';
import type { ChatMessage } from '../../types/chat';

const api = vi.hoisted(() => ({
  snoozeReminder: vi.fn(),
  reminderDone: vi.fn(),
}));
vi.mock('../../lib/assistant-api', () => ({ assistantApi: api }));

beforeEach(() => {
  api.snoozeReminder.mockReset();
  api.reminderDone.mockReset();
});

const reminder = (dueAt: string) => ({
  name: 'create_reminder',
  args: { text: 'Llamar a Marta' },
  result: { status: 'scheduled', reminder: { id: 'r1', text: 'Llamar a Marta', dueAt } },
});

const card = (status: string, dueAt: string) =>
  render(
    <MemoryRouter>
      <MesaStateContext.Provider value={new Map([['r1', status]])}>
        <AssistantToolCard toolName="create_reminder" calls={[reminder(dueAt)]} />
      </MesaStateContext.Provider>
    </MemoryRouter>
  );

describe('TarjetasDelAsistente: the reminder card', () => {
  it('a reminder still to come is calm: no actions', () => {
    card('pending', new Date(Date.now() + 86_400_000).toISOString());
    expect(screen.queryByRole('button', { name: /Snooze|Posponer/ })).toBeNull();
  });

  it('once it rang: «Snooze 10 min» and «Done», as in the bell', async () => {
    api.snoozeReminder.mockResolvedValue({
      status: 'snoozed',
      until: new Date(Date.now() + 600_000).toISOString(),
    });
    card('delivered', new Date(Date.now() - 60_000).toISOString());
    await userEvent.click(screen.getByRole('button', { name: /Snooze 10 minutes/ }));
    expect(api.snoozeReminder).toHaveBeenCalledWith('r1', 10);
    expect(await screen.findByText('Snoozed 10 min')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Snooze/ })).toBeNull();
  });

  it('«Done» marks it and says so; a failure says it in one line', async () => {
    api.reminderDone.mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce({});
    card('pending', new Date(Date.now() - 60_000).toISOString());
    await userEvent.click(screen.getByRole('button', { name: /Mark as done/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not work. Try again.');
    await userEvent.click(screen.getByRole('button', { name: /Mark as done/ }));
    expect(await screen.findByText('Marked as done')).toBeTruthy();
  });
});

describe('TarjetaDocumento: drafting', () => {
  it('the pending document sweeps a hairline while the model writes it', () => {
    const { container } = render(
      <CreateFileCard
        toolName="create_file"
        calls={[{ name: 'create_file', args: { filename: 'ensayo.pdf' }, preparing: true }]}
      />
    );
    const pending = container.querySelector('.res--doc-pending')!;
    expect(pending).toHaveAttribute('data-state', 'running');
    expect(pending.querySelector('.rt-sweep-line')).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('«Cómo se hizo» only on what was made', () => {
  it('failures, questions, «connect Google» and denied calls do not turn', () => {
    expect(madeSomething([{ name: 'x', result: { error: 'boom' } }])).toBe(false);
    expect(madeSomething([{ name: 'x', result: { status: 'needs_google' } }])).toBe(false);
    expect(madeSomething([{ name: 'x', result: { status: 'incomplete' } }])).toBe(false);
    expect(madeSomething([{ name: 'x' }])).toBe(false);
    expect(madeSomething([{ name: 'x', result: { status: 'scheduled' } }])).toBe(true);
    expect(madeSomething([{ name: 'x', result: 'text' }])).toBe(true);
  });
});

describe('«Auto · model» belongs to each reply', () => {
  const thread = (routed: boolean | undefined): ChatMessage[] => [
    { id: 'u', role: 'user', content: 'Hola' },
    {
      id: 'a',
      role: 'assistant',
      content: 'Hola.',
      provider: 'deepseek',
      model: 'deepseek-v4.1-flash',
      routed,
    } as ChatMessage,
  ];
  const chip = (routed: boolean | undefined, auto: boolean) =>
    render(
      <Exchanges
        messages={thread(routed)}
        streaming={false}
        newMessageIds={new Set()}
        auto={auto}
        onRegenerate={() => {}}
      />
    ).container.querySelector('.turnf__who')!.textContent;

  it('a reply Auto picked reads «Auto · model» whatever the composer says now', () => {
    expect(chip(true, false)).toMatch(/Auto · Deepseek V4\.1 Flash/i);
    expect(chip(false, true)).not.toMatch(/Auto/);
    // Unknown (older replies): the composer decides, as before.
    expect(chip(undefined, true)).toMatch(/Auto/);
  });
});
