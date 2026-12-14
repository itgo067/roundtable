import { describe, expect, it, vi } from 'vitest';
import { computerSessionDays, deletedConversationDays, runDataRetention } from './data-retention';

const NOW = new Date('2026-12-13T00:00:00.000Z');
const DAY = 86_400_000;

function fakeDb() {
  return {
    conversation: { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
    computerSession: { deleteMany: vi.fn().mockResolvedValue({ count: 5 }) },
  };
}

describe('data retention', () => {
  it('erases mesas deleted over 30 days ago and computer sessions over 400 days old', async () => {
    const db = fakeDb();
    const r = await runDataRetention(db as never, NOW, {});
    expect(r).toEqual({ conversationsErased: 2, computerSessionsErased: 5 });
    expect(db.conversation.deleteMany).toHaveBeenCalledWith({
      where: { deletedAt: { lt: new Date(NOW.getTime() - 30 * DAY) } },
    });
    expect(db.computerSession.deleteMany).toHaveBeenCalledWith({
      where: { endedAt: { lt: new Date(NOW.getTime() - 400 * DAY) } },
    });
  });

  it('never touches a live mesa or an open session (the filters need a date)', async () => {
    const db = fakeDb();
    await runDataRetention(db as never, NOW, {});
    const conv = db.conversation.deleteMany.mock.calls[0]![0].where;
    const sess = db.computerSession.deleteMany.mock.calls[0]![0].where;
    expect(conv.deletedAt.lt).toBeInstanceOf(Date);
    expect(sess.endedAt.lt).toBeInstanceOf(Date);
  });

  it('reads the windows from the env, clamped', () => {
    expect(deletedConversationDays({})).toBe(30);
    expect(deletedConversationDays({ DELETED_CONVERSATION_DAYS: '7' })).toBe(7);
    expect(deletedConversationDays({ DELETED_CONVERSATION_DAYS: '0' })).toBe(1);
    expect(deletedConversationDays({ DELETED_CONVERSATION_DAYS: 'x' })).toBe(30);
    expect(computerSessionDays({})).toBe(400);
    expect(computerSessionDays({ COMPUTER_SESSION_DAYS: '10' })).toBe(35);
  });
});
