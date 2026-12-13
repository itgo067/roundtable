import { beforeEach, describe, expect, it } from 'vitest';
import { addTasks, completeTasks, listLists, listTasks, updateTask } from './todo';
import { createMemoryTodoRepository } from '../testing/memory-agenda';

const tz = 'America/Guayaquil';
const NOW = new Date('2026-11-08T15:00:00Z'); // Sunday 10:00 local
const A = { userId: 'user-a', timezone: tz, now: NOW, conversationId: 'conv-1' };
const B = { ...A, userId: 'user-b' };

let todo: ReturnType<typeof createMemoryTodoRepository>;
beforeEach(() => {
  todo = createMemoryTodoRepository();
});

describe('addTasks', () => {
  it('«agrega pan y leche a compras»: creates «Compras» and two capitalized tasks', async () => {
    const res = await addTasks(
      { items: [{ title: 'pan' }, { title: 'leche' }], list: 'compras' },
      A,
      todo
    );
    expect(res).toMatchObject({
      status: 'created',
      list: { name: 'Compras', created: true },
      tasks: [
        expect.objectContaining({ title: 'Pan', status: 'pending' }),
        expect.objectContaining({ title: 'Leche' }),
      ],
    });
    expect(todo.lists).toHaveLength(1);
    expect(todo.tasks.every((t) => t.conversationId === 'conv-1')).toBe(true);
    // Same list again, matched without case or accents.
    const again = await addTasks({ items: [{ title: 'Café' }], list: 'COMPRAS' }, A, todo);
    expect(again).toMatchObject({ status: 'created', list: { name: 'Compras', created: false } });
    expect(todo.lists).toHaveLength(1);
  });

  it('asks which list when the name is ambiguous («Compras casa» / «Compras oficina»)', async () => {
    await todo.createList('user-a', 'Compras casa');
    await todo.createList('user-a', 'Compras oficina');
    const res = await addTasks({ items: [{ title: 'Café' }], list: 'compras' }, A, todo);
    expect(res).toMatchObject({
      status: 'needs_clarification',
      options: ['Compras casa', 'Compras oficina'],
    });
    expect(todo.tasks).toHaveLength(0);
  });

  it('uses the single list that contains the name', async () => {
    await todo.createList('user-a', 'Lecturas pendientes');
    const res = await addTasks({ items: [{ title: 'Dune' }], list: 'lecturas' }, A, todo);
    expect(res).toMatchObject({
      status: 'created',
      list: { name: 'Lecturas pendientes', created: false },
    });
  });

  it("never matches another user's lists", async () => {
    await todo.createList('user-b', 'Compras');
    const res = await addTasks({ items: [{ title: 'Pan' }], list: 'compras' }, A, todo);
    expect(res).toMatchObject({ status: 'created', list: { created: true } });
    expect(todo.lists.filter((l) => l.userId === 'user-a')).toHaveLength(1);
  });

  it('parses due days and times; a day alone is all-day', async () => {
    const res = await addTasks(
      {
        items: [
          { title: 'Pagar luz', due: '2026-11-10' },
          { title: 'Llamar', due: '2026-11-10T16:30', priority: 3 },
        ],
      },
      A,
      todo
    );
    expect(res).toMatchObject({
      status: 'created',
      list: null,
      tasks: [
        { title: 'Pagar luz', dueAllDay: true, dueLocal: '2026-11-10', priority: 0 },
        { title: 'Llamar', dueAllDay: false, dueLocal: '2026-11-10 16:30', priority: 3 },
      ],
    });
    const bad = await addTasks({ items: [{ title: 'x', due: 'algún día' }] }, A, todo);
    expect(bad.status).toBe('needs_clarification');
  });

  it('adds subtasks only under an own parent', async () => {
    const parent = await addTasks({ items: [{ title: 'Mudanza' }] }, A, todo);
    if (parent.status !== 'created') throw new Error();
    const id = parent.tasks[0]!.id;
    const sub = await addTasks({ items: [{ title: 'Cajas' }], parentId: id }, A, todo);
    expect(sub).toMatchObject({ status: 'created', tasks: [{ parentId: id }] });
    expect((await addTasks({ items: [{ title: 'x' }], parentId: id }, B, todo)).status).toBe(
      'not_found'
    );
  });

  it('validates the batch', async () => {
    expect((await addTasks({ items: [] }, A, todo)).status).toBe('needs_clarification');
    expect((await addTasks({ items: [{ title: '  ' }] }, A, todo)).status).toBe(
      'needs_clarification'
    );
  });
});

describe('listTasks / completeTasks / updateTask / listLists', () => {
  beforeEach(async () => {
    await addTasks({ items: [{ title: 'Pan' }, { title: 'Leche' }], list: 'Compras' }, A, todo);
    await addTasks(
      {
        items: [
          { title: 'Hoy', due: '2026-11-08' },
          { title: 'Vencida', due: '2026-11-01' },
          { title: 'Lejana', due: '2026-12-20' },
        ],
      },
      A,
      todo
    );
    await addTasks({ items: [{ title: 'Ajena', due: '2026-11-08' }] }, B, todo);
  });

  it('lists pending by list and by due window', async () => {
    expect((await listTasks({ list: 'compras' }, A, todo)).items.map((t) => t.title)).toEqual([
      'Pan',
      'Leche',
    ]);
    expect((await listTasks({ due: 'today' }, A, todo)).items.map((t) => t.title)).toEqual([
      'Vencida',
      'Hoy',
    ]);
    expect((await listTasks({ due: 'week' }, A, todo)).items.map((t) => t.title)).toEqual([
      'Vencida',
      'Hoy',
    ]);
    expect((await listTasks({ due: 'overdue' }, A, todo)).items.map((t) => t.title)).toEqual([
      'Vencida',
    ]);
    const all = (await listTasks({}, A, todo)).items.map((t) => t.title);
    expect(all).not.toContain('Ajena');
    expect(all).toHaveLength(5);
    expect((await listTasks({ list: 'nope' }, A, todo)).status).toBe('not_found');
  });

  it('completes and reopens, only own tasks', async () => {
    const [pan] = (await listTasks({ list: 'compras' }, A, todo)).items;
    const ajena = todo.tasks.find((t) => t.title === 'Ajena')!;
    const res = await completeTasks({ ids: [pan!.id, ajena.id] }, A, todo);
    expect(res).toMatchObject({
      status: 'updated',
      tasks: [{ title: 'Pan', status: 'done' }],
      notFound: [ajena.id],
    });
    expect(todo.tasks.find((t) => t.id === pan!.id)?.completedAt).toEqual(NOW);
    expect(ajena.status).toBe('pending');
    const reopened = await completeTasks({ ids: [pan!.id], done: false }, A, todo);
    expect(reopened).toMatchObject({ tasks: [{ status: 'pending', completedAt: null }] });
  });

  it('updates title, due, list and clears the due date', async () => {
    const [pan] = (await listTasks({ list: 'compras' }, A, todo)).items;
    const res = await updateTask(
      { id: pan!.id, title: 'Pan integral', due: '2026-11-09', list: 'Despensa' },
      A,
      todo
    );
    expect(res).toMatchObject({
      status: 'updated',
      task: { title: 'Pan integral', dueLocal: '2026-11-09', list: { name: 'Despensa' } },
    });
    const cleared = await updateTask({ id: pan!.id, due: null }, A, todo);
    expect(cleared).toMatchObject({ task: { due: null, dueLocal: null } });
    expect((await updateTask({ id: pan!.id, title: 'x' }, B, todo)).status).toBe('not_found');
  });

  it('summarizes lists with counts', async () => {
    const res = await listLists(A, todo);
    expect(res.lists).toEqual([expect.objectContaining({ name: 'Compras', pending: 2, done: 0 })]);
  });
});
