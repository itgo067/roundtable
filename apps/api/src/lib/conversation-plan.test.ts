import { describe, it, expect, vi } from 'vitest';
import {
  hasOpenTodos,
  loadPlan,
  MAX_TODO_ITEMS,
  normalizeTodos,
  parseStoredTodos,
  planProgress,
} from './conversation-plan';

describe('normalizeTodos', () => {
  it('trims content, accepts "completed" as done and numeric ids', () => {
    const res = normalizeTodos([
      { id: 1, content: '  Paso uno ', status: 'completed' },
      { id: '2', content: 'Paso dos', status: 'pending' },
    ]);
    expect(res).toEqual({
      ok: true,
      items: [
        { id: '1', content: 'Paso uno', status: 'done' },
        { id: '2', content: 'Paso dos', status: 'pending' },
      ],
    });
  });

  it('rejects empty content, bad status, duplicates and oversize lists', () => {
    expect(normalizeTodos([{ id: '1', content: ' ', status: 'pending' }]).ok).toBe(false);
    expect(normalizeTodos([{ id: '1', content: 'a', status: 'doing' }]).ok).toBe(false);
    expect(
      normalizeTodos([
        { id: '1', content: 'a', status: 'pending' },
        { id: '1', content: 'b', status: 'pending' },
      ]).ok
    ).toBe(false);
    expect(
      normalizeTodos([
        { id: '1', content: 'a', status: 'pending' },
        { id: '2', content: 'A', status: 'pending' },
      ]).ok
    ).toBe(false);
    const many = Array.from({ length: MAX_TODO_ITEMS + 1 }, (_, i) => ({
      id: String(i),
      content: `p${i}`,
      status: 'pending',
    }));
    expect(normalizeTodos(many).ok).toBe(false);
    expect(normalizeTodos('nope').ok).toBe(false);
  });

  it('parseStoredTodos reads corrupted rows as empty', () => {
    expect(parseStoredTodos({ bad: true })).toEqual([]);
  });

  it('progress helpers', () => {
    const items = normalizeTodos([
      { id: '1', content: 'a', status: 'done' },
      { id: '2', content: 'b', status: 'pending' },
    ]);
    if (!items.ok) throw new Error('invalid');
    expect(planProgress(items.items)).toEqual({ done: 1, total: 2 });
    expect(hasOpenTodos(items.items)).toBe(true);
  });
});

describe('loadPlan', () => {
  it('filters by userId and returns [] without a conversation', async () => {
    const findFirst = vi.fn(async () => ({
      items: [{ id: '1', content: 'a', status: 'pending' }],
    }));
    const prisma = { conversationPlan: { findFirst }, conversation: {} } as never;
    expect(await loadPlan(prisma, 'u1', undefined)).toEqual([]);
    expect(await loadPlan(prisma, 'u1', 'c1')).toHaveLength(1);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { conversationId: 'c1', userId: 'u1' } })
    );
  });
});
