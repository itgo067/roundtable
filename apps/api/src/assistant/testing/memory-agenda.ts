import type {
  AgendaEvent,
  AgendaRepository,
  EventOverride,
  Task,
  TaskList,
  TodoRepository,
} from '../domain/agenda-types';
import { eventDurationMs } from '../domain/occurrences';

/**
 * In-memory agenda and to-do repositories for tests. They honour the same
 * contracts as the Prisma adapters, including the userId scoping: another
 * user's id is "not found".
 */

export function createMemoryAgendaRepository(): AgendaRepository & {
  events: AgendaEvent[];
  overrides: EventOverride[];
} {
  const events: AgendaEvent[] = [];
  const overrides: EventOverride[] = [];
  let seq = 0;
  const own = (userId: string, id: string) =>
    events.find((e) => e.id === id && e.userId === userId) ?? null;
  return {
    events,
    overrides,
    async createEvent(input) {
      const row: AgendaEvent = {
        id: `ev-${++seq}`,
        exdates: [],
        source: 'native',
        status: 'confirmed',
        createdAt: new Date(),
        ...input,
      };
      events.push(row);
      return row;
    },
    async getEvent(userId, id) {
      return own(userId, id);
    },
    async findEventsInRange(userId, from, to) {
      return events.filter(
        (e) =>
          e.userId === userId &&
          e.status === 'confirmed' &&
          e.start.getTime() < to.getTime() &&
          (e.rrule !== null || e.start.getTime() + eventDurationMs(e) > from.getTime())
      );
    },
    async updateEvent(userId, id, patch) {
      const row = own(userId, id);
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    async listOverrides(userId, ids) {
      const mine = new Set(events.filter((e) => e.userId === userId).map((e) => e.id));
      return overrides.filter((o) => ids.includes(o.eventId) && mine.has(o.eventId));
    },
    async upsertOverride(userId, override) {
      if (!own(userId, override.eventId)) return false;
      const i = overrides.findIndex(
        (o) =>
          o.eventId === override.eventId &&
          o.originalStart.getTime() === override.originalStart.getTime()
      );
      if (i >= 0) overrides[i] = override;
      else overrides.push(override);
      return true;
    },
    async allEvents(userId, limit) {
      return events
        .filter((e) => e.userId === userId && e.status === 'confirmed')
        .sort((a, b) => a.start.getTime() - b.start.getTime())
        .slice(0, limit);
    },
    async existingExternalIds(userId, ids) {
      return events
        .filter((e) => e.userId === userId && e.externalId && ids.includes(e.externalId))
        .map((e) => e.externalId!);
    },
  };
}

export function createMemoryTodoRepository(): TodoRepository & {
  lists: TaskList[];
  tasks: Task[];
} {
  const lists: TaskList[] = [];
  const tasks: Task[] = [];
  let seq = 0;
  return {
    lists,
    tasks,
    async listLists(userId) {
      return lists
        .filter((l) => l.userId === userId)
        .map((l) => ({
          ...l,
          pending: tasks.filter((t) => t.listId === l.id && t.status === 'pending').length,
          done: tasks.filter((t) => t.listId === l.id && t.status === 'done').length,
        }));
    },
    async getList(userId, id) {
      return lists.find((l) => l.id === id && l.userId === userId) ?? null;
    },
    async createList(userId, name) {
      const existing = lists.find((l) => l.userId === userId && l.name === name);
      if (existing) return { list: existing, created: false };
      const list: TaskList = { id: `list-${++seq}`, userId, name, createdAt: new Date() };
      lists.push(list);
      return { list, created: true };
    },
    async deleteList(userId, id) {
      const i = lists.findIndex((l) => l.id === id && l.userId === userId);
      if (i < 0) return false;
      lists.splice(i, 1);
      for (let j = tasks.length - 1; j >= 0; j--) if (tasks[j]!.listId === id) tasks.splice(j, 1);
      return true;
    },
    async createTasks(inputs) {
      const rows = inputs.map(
        (input): Task => ({
          id: `task-${++seq}`,
          status: 'pending',
          completedAt: null,
          createdAt: new Date(Date.now() + seq),
          ...input,
        })
      );
      tasks.push(...rows);
      return rows;
    },
    async listTasks(userId, f) {
      return tasks
        .filter(
          (t) =>
            t.userId === userId &&
            (f.status === 'all' || t.status === f.status) &&
            (f.listId === undefined || t.listId === f.listId) &&
            (f.dueBefore === undefined || (t.dueAt !== null && t.dueAt < f.dueBefore)) &&
            (f.dueFrom === undefined || (t.dueAt !== null && t.dueAt >= f.dueFrom))
        )
        .sort(
          (a, b) =>
            (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity) ||
            a.createdAt.getTime() - b.createdAt.getTime()
        )
        .slice(0, f.limit);
    },
    async getTasks(userId, ids) {
      return tasks.filter((t) => t.userId === userId && ids.includes(t.id));
    },
    async updateTask(userId, id, patch) {
      const row = tasks.find((t) => t.id === id && t.userId === userId);
      if (!row) return null;
      Object.assign(row, patch);
      return row;
    },
    async deleteTask(userId, id) {
      const i = tasks.findIndex((t) => t.id === id && t.userId === userId);
      if (i < 0) return false;
      tasks.splice(i, 1);
      return true;
    },
  };
}
