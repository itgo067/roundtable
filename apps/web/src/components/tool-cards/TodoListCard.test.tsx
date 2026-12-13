import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TodoListCard, latestTodos, planRingState } from './TodoListCard';
import { getToolCard } from './registry';
import { TurnFailedContext, TurnRunningContext } from '../../lib/turn-running';

const todos = [
  { id: '1', content: 'Search prices', status: 'done' },
  { id: '2', content: 'Compare plans', status: 'in_progress' },
  { id: '3', content: 'Recommend one', status: 'pending' },
];

describe('TodoListCard', () => {
  it('is registered for todo_write', () => {
    expect(getToolCard('todo_write')).toBe(TodoListCard);
  });

  it('renders the latest list with progress and accessible statuses', () => {
    render(
      <TodoListCard
        toolName="todo_write"
        calls={[
          {
            name: 'todo_write',
            args: { todos: todos.map((t) => ({ ...t, status: 'pending' })) },
            result: { todos: todos.map((t) => ({ ...t, status: 'pending' })) },
          },
          { name: 'todo_write', args: { todos }, result: { todos } },
        ]}
      />
    );
    expect(screen.getByRole('region', { name: /Plan \(1\/3 done\)/ })).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Task checklist' });
    const steps = list.querySelectorAll('li');
    expect(steps).toHaveLength(3);
    // The landing's plan grammar: done / running / waiting marks.
    expect([...steps].map((li) => li.getAttribute('data-s'))).toEqual(['done', 'run', 'wait']);
    expect(screen.getByText('(In progress)')).toBeInTheDocument();
    expect(screen.getByText('1 of 3')).toBeInTheDocument();
  });

  it('shows the in-flight list while the call runs', () => {
    render(
      <TodoListCard toolName="todo_write" calls={[{ name: 'todo_write', args: { todos } }]} />
    );
    expect(screen.getByText(/Updating plan/)).toBeInTheDocument();
  });
});

describe('the Plan card carries the Anillo at 28px, by its real steps', () => {
  const card = (running: boolean, failed = false, list = todos) =>
    render(
      <TurnRunningContext.Provider value={running}>
        <TurnFailedContext.Provider value={failed}>
          <TodoListCard
            toolName="todo_write"
            calls={[{ name: 'todo_write', args: { todos: list }, result: { todos: list } }]}
          />
        </TurnFailedContext.Provider>
      </TurnRunningContext.Provider>
    );

  it('fills done steps in ink and the current one in cobalt while the turn runs', () => {
    const { container } = card(true);
    const ring = container.querySelector('.plan__tag .anillo')!;
    expect(ring).toHaveAttribute('data-state', 'running');
    expect(ring.querySelector('svg')).toHaveAttribute('width', '28');
    expect(
      [...ring.querySelectorAll('.anillo__seg')].map((c) => c.getAttribute('data-kind'))
    ).toEqual(['done', 'cur', 'todo']);
    // The words («1 of 3») carry it; the ring is decoration.
    expect(ring.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelectorAll('.plan__tag svg')).toHaveLength(1);
  });

  it('is still when the turn waits, closes on «Listo», breaks when it failed', () => {
    expect(card(false).container.querySelector('.anillo')).toHaveAttribute('data-state', 'paused');
    const done = todos.map((x) => ({ ...x, status: 'done' }));
    expect(card(false, false, done).container.querySelector('.anillo')).toHaveAttribute(
      'data-state',
      'done'
    );
    const failed = card(false, true).container.querySelector('.anillo')!;
    expect(failed).toHaveAttribute('data-state', 'failed');
    expect(failed.querySelector('[data-kind="fail"]')).not.toBeNull();
  });

  it('planRingState: done wins, then failed, then running / paused', () => {
    const v = (status: 'done' | 'pending') => [{ id: '1', content: 'a', status }];
    expect(planRingState(v('done'), true, true)).toBe('done');
    expect(planRingState(v('pending'), true, true)).toBe('failed');
    expect(planRingState(v('pending'), true, false)).toBe('running');
    expect(planRingState(v('pending'), false, false)).toBe('paused');
  });
});

describe('latestTodos', () => {
  it('skips rejected writes and keeps the previous valid list', () => {
    const res = latestTodos([
      { name: 'todo_write', args: { todos }, result: { todos } },
      { name: 'todo_write', args: { todos: [] }, result: { error: 'invalid' } },
    ]);
    expect(res.todos).toHaveLength(3);
    expect(res.updating).toBe(false);
  });

  it('maps "completed" to done and returns empty for garbage', () => {
    expect(
      latestTodos([
        {
          name: 'todo_write',
          result: { todos: [{ id: 1, content: 'a', status: 'completed' }, null, { id: 2 }] },
        },
      ]).todos
    ).toEqual([{ id: '1', content: 'a', status: 'done' }]);
    expect(latestTodos([{ name: 'todo_write', result: 'nope' }]).todos).toEqual([]);
  });
});
