import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@chat/db';
import type { ContactsRepository, NewContact } from '../domain/contacts';
import type { PushSubscriptionsRepository } from '../domain/push';
import type { TasksRepository } from '../domain/types';
import { createMemoryContactsRepository } from '../testing/memory-contacts';
import { createMemoryPushRepository } from '../testing/memory-push';
import { createMemoryTasksRepository } from '../testing/memory-repository';
import { createPrismaContactsRepository } from './prisma-contacts';
import { createPrismaPushRepository } from './prisma-push';
import { createPrismaTasksRepository } from './prisma-repositories';

/**
 * Phase 2 repositories (contacts, note tags / edits, push subscriptions): one
 * contract, two adapters. The Prisma run needs NATIVE_ASSISTANT_TEST_DATABASE_URL
 * pointing at a migrated, disposable database (never the dev data). Every case
 * checks that a second user can neither see nor change the first user's rows.
 */

const A = 'phase2-user-a';
const B = 'phase2-user-b';

const contact = (over: Partial<NewContact> = {}): NewContact => ({
  userId: A,
  name: 'Marta Pérez',
  aliases: ['la jefa'],
  phones: ['+593 99 123 4567'],
  emails: [],
  birthday: '1990-11-12',
  notes: null,
  conversationId: null,
  ...over,
});

function contract(
  name: string,
  make: () => {
    contacts: ContactsRepository;
    tasks: TasksRepository;
    push: PushSubscriptionsRepository;
  },
  reset?: () => Promise<void>
) {
  describe(`phase 2 repositories: ${name}`, () => {
    if (reset) beforeEach(reset);

    it('contacts: create, list, birthdays, update, delete — scoped by user', async () => {
      const { contacts } = make();
      const marta = await contacts.create(contact());
      const ana = await contacts.create(contact({ name: 'Ana', birthday: '--03-15', aliases: [] }));
      await contacts.create(contact({ userId: B, name: 'Ajena' }));
      expect(marta).toMatchObject({ name: 'Marta Pérez', birthday: '1990-11-12' });
      expect(ana.birthday).toBe('--03-15');
      expect((await contacts.list(A, 50)).map((c) => c.name)).toEqual(['Ana', 'Marta Pérez']);
      expect((await contacts.withBirthdays(A)).map((c) => c.name).sort()).toEqual([
        'Ana',
        'Marta Pérez',
      ]);
      expect(await contacts.get(B, marta.id)).toBeNull();
      expect(await contacts.getMany(B, [marta.id])).toEqual([]);
      expect(await contacts.update(B, marta.id, { name: 'x' })).toBeNull();
      expect(await contacts.delete(B, marta.id)).toBe(false);
      const updated = await contacts.update(A, marta.id, {
        phones: ['1', '2'],
        birthday: null,
      });
      expect(updated).toMatchObject({ phones: ['1', '2'], birthday: null });
      expect(await contacts.createMany([contact({ name: 'Luis' }), contact({ name: 'Eva' })])).toBe(
        2
      );
      expect(await contacts.delete(A, ana.id)).toBe(true);
      expect((await contacts.list(A, 50)).map((c) => c.name)).toEqual([
        'Eva',
        'Luis',
        'Marta Pérez',
      ]);
    });

    it('notes: tags, edit and tag filter — scoped by user', async () => {
      const { tasks } = make();
      const note = await tasks.createNote({
        userId: A,
        content: 'Wifi oficina',
        reminderId: null,
        tags: ['oficina'],
      });
      await tasks.createNote({ userId: B, content: 'Ajena', reminderId: null, tags: ['oficina'] });
      expect(note.tags).toEqual(['oficina']);
      expect(await tasks.getNote(B, note.id)).toBeNull();
      expect(await tasks.updateNote(B, note.id, { content: 'x' })).toBeNull();
      const edited = await tasks.updateNote(A, note.id, { content: 'Wifi', tags: ['casa'] });
      expect(edited).toMatchObject({ content: 'Wifi', tags: ['casa'] });
      expect((await tasks.listNotes(A, { limit: 10, tag: 'casa' })).map((n) => n.id)).toEqual([
        note.id,
      ]);
      expect(await tasks.listNotes(A, { limit: 10, tag: 'oficina' })).toEqual([]);
    });

    it('reminders: link a contact', async () => {
      const { tasks, contacts } = make();
      const marta = await contacts.create(contact());
      const rem = await tasks.createReminder({
        userId: A,
        text: 'Llamar a Marta',
        dueAt: new Date('2026-11-10T15:00:00Z'),
        timezone: 'America/Guayaquil',
        conversationId: null,
        contactId: marta.id,
      });
      expect(rem.contactId).toBe(marta.id);
    });

    it('push subscriptions: one row per endpoint, scoped by user', async () => {
      const { push } = make();
      const sub = { endpoint: 'https://push.example/abc', p256dh: 'k', auth: 'a', userAgent: null };
      await push.upsert({ userId: A, ...sub });
      await push.upsert({ userId: A, ...sub, p256dh: 'k2' });
      expect(await push.listForUser(A)).toEqual([
        expect.objectContaining({ endpoint: sub.endpoint, p256dh: 'k2', userId: A }),
      ]);
      expect(await push.listForUser(B)).toEqual([]);
      expect(await push.remove(B, sub.endpoint)).toBe(false);
      // The same browser signs in as B: the endpoint moves to B.
      await push.upsert({ userId: B, ...sub });
      expect(await push.listForUser(A)).toEqual([]);
      expect(await push.remove(B, sub.endpoint)).toBe(true);
      expect(await push.listForUser(B)).toEqual([]);
    });
  });
}

contract('memory', () => ({
  contacts: createMemoryContactsRepository(),
  tasks: createMemoryTasksRepository(),
  push: createMemoryPushRepository(),
}));

const DB_URL = process.env.NATIVE_ASSISTANT_TEST_DATABASE_URL;
if (DB_URL) {
  const prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
  const reset = async () => {
    await prisma.user.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.user.createMany({
      data: [
        { id: A, email: `${A}@test.local` },
        { id: B, email: `${B}@test.local` },
      ],
    });
  };
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.$disconnect();
  });
  contract(
    'prisma',
    () => ({
      contacts: createPrismaContactsRepository(prisma),
      tasks: createPrismaTasksRepository(prisma),
      push: createPrismaPushRepository(prisma),
    }),
    reset
  );
}
