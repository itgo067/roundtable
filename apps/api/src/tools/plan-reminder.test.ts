import { describe, it, expect } from 'vitest';
import { guardToolSet, planReminder } from './guards';
import type { ToolSet } from 'ai';

const plan = (statuses: string[]) => ({
  role: 'assistant',
  content: [
    {
      type: 'tool-call',
      toolName: 'todo_write',
      input: { todos: statuses.map((status, i) => ({ id: String(i), content: 's', status })) },
    },
  ],
});

describe('live plan reminder', () => {
  it('reminds while steps are pending, not when all are done or there is no plan', () => {
    expect(planReminder([plan(['in_progress', 'pending'])])).toMatch(/todo_write/);
    expect(planReminder([plan(['done', 'done'])])).toBeNull();
    expect(planReminder([])).toBeNull();
  });

  it('a work tool result carries the reminder; todo_write itself does not', async () => {
    const tools = guardToolSet(
      {
        web_search: { execute: async () => ({ results: [] }) },
        todo_write: { execute: async () => ({ todos: [] }) },
      } as unknown as ToolSet,
      { timeoutMs: () => 1000 }
    );
    const opts = { messages: [plan(['in_progress', 'pending'])] };
    const exec = (n: string) =>
      (tools[n] as unknown as { execute: (i: unknown, o: unknown) => Promise<unknown> }).execute(
        {},
        opts
      );
    expect(await exec('web_search')).toMatchObject({ plan_reminder: expect.any(String) });
    expect(await exec('todo_write')).not.toHaveProperty('plan_reminder');
  });
});
