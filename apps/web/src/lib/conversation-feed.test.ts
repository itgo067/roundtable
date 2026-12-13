import { describe, it, expect } from 'vitest';
import { groupByDay, pendingForYou, needsYou, type ActivityItem } from './conversation-feed';

const NOW = new Date('2026-11-08T15:00:00');
function item(over: Partial<ActivityItem>): ActivityItem {
  return {
    id: 'x',
    title: 't',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    mode: 'single',
    running: false,
    status: 'done',
    needs: null,
    request: null,
    answer: null,
    model: { provider: null, id: null },
    results: [],
    plan: null,
    council: null,
    suggestion: null,
    ...over,
  };
}

describe('pendingForYou (the bell «Te necesita» section)', () => {
  it('keeps only real pending items, approvals first, then questions, then failures', () => {
    const list = pendingForYou([
      item({ id: 'done' }),
      item({ id: 'fail', status: 'failed', needs: { kind: 'failed', text: null } }),
      item({ id: 'q', status: 'needs_you', needs: { kind: 'question', text: '¿Cuándo?' } }),
      item({ id: 'ok', status: 'needs_you', needs: { kind: 'approval', text: null } }),
    ]);
    expect(list.map((i) => i.id)).toEqual(['ok', 'q', 'fail']);
  });

  it('a plain conversational answer is never pending', () => {
    const hola = item({ id: 'hola', title: 'Hola', answer: 'Hola, ¿qué necesitas?' });
    expect(needsYou(hola)).toBe(false);
    expect(pendingForYou([hola])).toEqual([]);
  });

  it('dedupes entries that appear twice across pages', () => {
    const q = item({ id: 'q', status: 'needs_you', needs: { kind: 'question', text: null } });
    expect(pendingForYou([q, q])).toHaveLength(1);
  });
});

describe('groupByDay («Historial»)', () => {
  it('groups every conversation by local day, newest first', () => {
    const days = groupByDay(
      [
        item({ id: 'old', updatedAt: new Date('2026-11-01T10:00:00').toISOString() }),
        item({ id: 'today', updatedAt: new Date('2026-11-08T09:00:00').toISOString() }),
        item({ id: 'yest', updatedAt: new Date('2026-11-07T22:00:00').toISOString() }),
        item({ id: 'running', running: true, status: 'running' }),
        item({ id: 'q', status: 'needs_you', needs: { kind: 'question', text: null } }),
      ],
      NOW
    );
    expect(days.map((d) => d.kind)).toEqual(['today', 'yesterday', 'earlier']);
    expect(days[0]!.items.map((i) => i.id)).toEqual(['running', 'q', 'today']);
  });

  it('dedupes entries that appear twice across pages', () => {
    const days = groupByDay([item({ id: 'a' }), item({ id: 'a' })], NOW);
    expect(days[0]!.items).toHaveLength(1);
  });
});
