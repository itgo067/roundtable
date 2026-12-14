import type { Note, Reminder, TasksRepository } from '../domain/types';

/** In-memory `TasksRepository` for tests (honours the userId scoping). */
export function createMemoryTasksRepository(): TasksRepository & {
  reminders: Reminder[];
  notes: Note[];
} {
  const reminders: Reminder[] = [];
  const notes: Note[] = [];
  let seq = 0;
  const id = (p: string) => `${p}-${++seq}`;
  return {
    reminders,
    notes,
    async createReminder(input) {
      const row: Reminder = {
        id: id('rem'),
        userId: input.userId,
        text: input.text,
        dueAt: input.dueAt,
        status: 'pending',
        timezone: input.timezone,
        conversationId: input.conversationId,
        deliveredAt: null,
        createdAt: new Date(),
        rrule: input.rrule ?? null,
        exdates: [],
        snoozedUntil: null,
        contactId: input.contactId ?? null,
      };
      reminders.push(row);
      return row;
    },
    async getReminder(userId, rid) {
      return reminders.find((r) => r.id === rid && r.userId === userId) ?? null;
    },
    async updateReminder(userId, rid, patch) {
      const row = reminders.find((r) => r.id === rid && r.userId === userId);
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    async listReminders(userId, filter) {
      return reminders
        .filter(
          (r) => r.userId === userId && (filter.status === 'all' || r.status === filter.status)
        )
        .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
        .slice(0, filter.limit);
    },
    async cancelReminder(userId, rid) {
      const row = reminders.find((r) => r.id === rid && r.userId === userId);
      if (!row) return { outcome: 'not_found' };
      if (row.status !== 'pending') return { outcome: 'not_pending', status: row.status };
      row.status = 'cancelled';
      return { outcome: 'cancelled' };
    },
    async createNote(input) {
      const row: Note = {
        id: id('note'),
        userId: input.userId,
        content: input.content,
        reminderId: input.reminderId,
        tags: input.tags ?? [],
        createdAt: new Date(Date.now() + seq),
        updatedAt: new Date(Date.now() + seq),
      };
      notes.push(row);
      return row;
    },
    async getNote(userId, nid) {
      return notes.find((n) => n.id === nid && n.userId === userId) ?? null;
    },
    async updateNote(userId, nid, patch) {
      const row = notes.find((n) => n.id === nid && n.userId === userId);
      if (!row) return null;
      Object.assign(row, patch, { updatedAt: new Date() });
      return row;
    },
    async listNotes(userId, filter) {
      return notes
        .filter(
          (n) =>
            n.userId === userId &&
            (!filter.query || n.content.toLowerCase().includes(filter.query.toLowerCase())) &&
            (!filter.tag || (n.tags ?? []).includes(filter.tag))
        )
        .reverse()
        .slice(0, filter.limit);
    },
    async deleteNote(userId, nid) {
      const i = notes.findIndex((n) => n.id === nid && n.userId === userId);
      if (i < 0) return false;
      notes.splice(i, 1);
      return true;
    },
  };
}
