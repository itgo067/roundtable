import { describe, it, expect, vi } from 'vitest';
import {
  buildHomeSuggestions,
  finalizeSuggestions,
  rankSuggestions,
  HOME_MAX,
  suggestionKey,
} from './home-suggestions';
import type { ActivityItem } from './conversation-activity';

const NOW = new Date('2026-11-09T14:00:00Z');

function item(over: Partial<ActivityItem>): ActivityItem {
  return {
    id: 'c',
    title: 'Mesa',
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
    counts: { files: 0, reminders: 0 },
    seats: [],
    ...over,
  };
}

describe('home suggestions ranking', () => {
  it('ranks approvals, overdue reminders, questions, failures, today, calendar, unfinished, files', () => {
    const ranked = rankSuggestions(
      {
        activity: [
          item({ id: 'q', status: 'needs_you', needs: { kind: 'question', text: '¿Cuándo?' } }),
          item({ id: 'ok', status: 'needs_you', needs: { kind: 'approval', text: null } }),
          item({ id: 'f', status: 'failed', needs: { kind: 'failed', text: null } }),
          item({
            id: 'half',
            plan: {
              items: [
                { id: '1', content: 'a', status: 'done' },
                { id: '2', content: 'b', status: 'pending' },
              ],
            },
          }),
        ],
        reminders: [
          {
            id: 'late',
            text: 'Pagar',
            dueAt: new Date('2026-11-09T10:00:00Z'),
            timezone: 'UTC',
            conversationId: null,
          },
          {
            id: 'later',
            text: 'Llamar',
            dueAt: new Date('2026-11-09T16:00:00Z'),
            timezone: 'UTC',
            conversationId: null,
          },
        ],
        events: [{ id: 'e', summary: 'Proveedor', start: '2026-11-09T15:00:00Z' }],
        files: [{ id: 'd', filename: 'ensayo.pdf', format: 'pdf', conversationId: 'c' }],
      },
      NOW,
      'UTC'
    );
    const out = finalizeSuggestions(ranked, { dismissed: new Set() });
    expect(out).toHaveLength(HOME_MAX);
    expect(out.map((s) => s.id)).toEqual(['needs:ok', 'reminder:late', 'needs:q']);
    expect(out[0]!.key).toBe('needs_you:conversation:ok');
  });

  it('skips reminders that are not due today and stays empty when there is nothing', () => {
    const ranked = rankSuggestions(
      {
        activity: [item({ id: 'hola' })],
        reminders: [
          {
            id: 'next',
            text: 'x',
            dueAt: new Date('2026-11-12T10:00:00Z'),
            timezone: 'UTC',
            conversationId: null,
          },
        ],
        events: [],
        files: [],
      },
      NOW,
      'UTC'
    );
    const out = finalizeSuggestions(ranked, { dismissed: new Set() });
    // Nothing worth suggesting: the home stays clean (no filler examples).
    expect(out).toEqual([]);
  });

  it('only ever queries the signed-in user (privacy)', async () => {
    const prisma = {
      conversation: { findMany: vi.fn(async () => []) },
      reminder: { findMany: vi.fn(async () => []) },
      deliverable: { findMany: vi.fn(async () => []) },
      suggestionDismissal: { findMany: vi.fn(async () => []) },
    };
    await buildHomeSuggestions(prisma as never, 'user-a', {
      now: NOW,
      timezone: 'UTC',
      isRunning: () => false,
      pendingApprovals: new Set(),
    });
    expect(prisma.conversation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'user-a', deletedAt: null }),
      })
    );
    expect(prisma.reminder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'user-a', status: 'pending' }),
      })
    );
    expect(prisma.deliverable.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: 'user-a' }) })
    );
    expect(prisma.suggestionDismissal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a' } })
    );
  });

  it('a failing calendar never breaks the home', async () => {
    const prisma = {
      conversation: { findMany: vi.fn(async () => []) },
      reminder: { findMany: vi.fn(async () => []) },
      deliverable: { findMany: vi.fn(async () => []) },
      suggestionDismissal: { findMany: vi.fn(async () => []) },
    };
    const out = await buildHomeSuggestions(prisma as never, 'u', {
      now: NOW,
      timezone: 'UTC',
      isRunning: () => false,
      pendingApprovals: new Set(),
      todayEvents: async () => {
        throw new Error('google down');
      },
    });
    expect(out).toEqual([]);
  });

  describe('dismissals, mutes and dedupe', () => {
    const ranked = () =>
      rankSuggestions(
        {
          activity: [
            item({ id: 'memes', status: 'needs_you', needs: { kind: 'question', text: '¿PDF?' } }),
          ],
          reminders: [],
          events: [],
          files: [
            { id: 'f1', filename: 'ensayo_memes.pdf', format: 'pdf', conversationId: 'memes' },
            { id: 'f2', filename: 'ventas.xlsx', format: 'xlsx', conversationId: 'ventas' },
          ],
        },
        NOW,
        'UTC'
      );

    it('never shows two suggestions about the same mesa', () => {
      const out = finalizeSuggestions(ranked(), { dismissed: new Set() });
      expect(out.map((s) => s.key)).toEqual(['needs_you:conversation:memes', 'followup:file:f2']);
    });

    it('a dismissed key never comes back and the next one takes its place', () => {
      const out = finalizeSuggestions(ranked(), {
        dismissed: new Set(['needs_you:conversation:memes']),
      });
      expect(out.map((s) => s.key)).toEqual(['followup:file:f1', 'followup:file:f2']);
    });

    it('a muted kind is gone until re-enabled; «all» turns the home suggestions off', () => {
      expect(
        finalizeSuggestions(ranked(), { dismissed: new Set(['kind:followup']) }).map((s) => s.key)
      ).toEqual(['needs_you:conversation:memes']);
      expect(finalizeSuggestions(ranked(), { dismissed: new Set(['all']) })).toEqual([]);
      // Starters can be muted too.
      expect(finalizeSuggestions([], { dismissed: new Set(['kind:starter']) })).toEqual([]);
    });
  });

  it('never refills with examples after the user dismisses everything', () => {
    const ranked = [
      {
        id: 'f:1',
        kind: 'file',
        score: 50,
        fileId: 'x',
        filename: 'a.pdf',
        format: 'pdf',
        conversationId: 'c',
      },
    ] as unknown as Parameters<typeof finalizeSuggestions>[0];
    const out = finalizeSuggestions(ranked, {
      dismissed: new Set(ranked.map((s) => suggestionKey(s))),
    });
    expect(out).toEqual([]);
  });
});
