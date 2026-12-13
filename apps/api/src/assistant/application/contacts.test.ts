import { describe, expect, it } from 'vitest';
import { createMemoryContactsRepository } from '../testing/memory-contacts';
import {
  deleteContact,
  findContacts,
  resolveContact,
  toContactView,
  upsertContact,
} from './contacts';

const NOW = new Date('2026-11-09T15:00:00Z'); // Mon 10:00 in Guayaquil
const ctx = { userId: 'user-a', timezone: 'America/Guayaquil', now: NOW, conversationId: 'm-1' };
const other = { ...ctx, userId: 'user-b' };

async function book() {
  const repo = createMemoryContactsRepository();
  await upsertContact(
    { name: 'Marta Pérez', phones: ['+593 99 123 4567'], birthday: '1990-11-12' },
    ctx,
    repo
  );
  await upsertContact({ name: 'Marta Gil', aliases: ['la jefa'] }, ctx, repo);
  await upsertContact({ name: 'Luis Andrade', emails: ['luis@example.com'] }, ctx, repo);
  await upsertContact({ name: 'Marta Ajena' }, other, repo);
  return repo;
}

describe('contacts use cases', () => {
  it('creates a contact with cleaned values and its next birthday', async () => {
    const repo = createMemoryContactsRepository();
    const res = await upsertContact(
      {
        name: '  Marta  Pérez ',
        phones: ['+593 99 123 4567', ' ', '+593 99 123 4567'],
        emails: ['MARTA@example.com'],
        birthday: '1990-11-12',
      },
      ctx,
      repo
    );
    expect(res).toMatchObject({
      status: 'created',
      contact: {
        name: 'Marta Pérez',
        phones: ['+593 99 123 4567'],
        emails: ['MARTA@example.com'],
        birthday: '1990-11-12',
        nextBirthday: '2026-11-12',
        turns: 36,
      },
    });
    expect(repo.contacts[0]).toMatchObject({ userId: 'user-a', conversationId: 'm-1' });
  });

  it('incognito: the contact is created without a mesa link', async () => {
    const repo = createMemoryContactsRepository();
    await upsertContact({ name: 'Ana' }, { ...ctx, conversationId: null }, repo);
    expect(repo.contacts[0]!.conversationId).toBeNull();
  });

  it('asks instead of duplicating a person with the same name', async () => {
    const repo = await book();
    const dup = await upsertContact({ name: 'marta pérez', phones: ['1'] }, ctx, repo);
    expect(dup).toMatchObject({ status: 'needs_clarification', options: ['Marta Pérez'] });
    const forced = await upsertContact({ name: 'Marta Pérez', createNew: true }, ctx, repo);
    expect(forced).toMatchObject({ status: 'created' });
  });

  it('rejects an invalid birthday or an empty name', async () => {
    const repo = createMemoryContactsRepository();
    expect(await upsertContact({ name: 'Ana', birthday: '31/02' }, ctx, repo)).toMatchObject({
      status: 'needs_clarification',
    });
    expect(await upsertContact({ name: ' ' }, ctx, repo)).toMatchObject({
      status: 'needs_clarification',
    });
  });

  it('updates by id (replace or add values), own contacts only', async () => {
    const repo = await book();
    const marta = repo.contacts.find((c) => c.name === 'Marta Gil')!;
    const res = await upsertContact(
      { id: marta.id, addPhones: ['+34 600 000 000'], birthday: '--03-15', notes: 'Jefa' },
      ctx,
      repo
    );
    expect(res).toMatchObject({
      status: 'updated',
      contact: {
        phones: ['+34 600 000 000'],
        birthday: '--03-15',
        nextBirthday: '2027-03-15',
        turns: null,
        notes: 'Jefa',
      },
    });
    expect(await upsertContact({ id: marta.id, name: 'Hackeada' }, other, repo)).toMatchObject({
      status: 'not_found',
    });
    const cleared = await upsertContact({ id: marta.id, birthday: null }, ctx, repo);
    expect(cleared).toMatchObject({ contact: { birthday: null, nextBirthday: null } });
  });

  it('finds by name, alias, phone or email; lists everything without a query', async () => {
    const repo = await book();
    const martas = await findContacts({ query: 'Marta' }, ctx, repo);
    expect(martas.contacts.map((c) => c.name)).toEqual(['Marta Gil', 'Marta Pérez']);
    expect((await findContacts({ query: 'la jefa' }, ctx, repo)).contacts[0]!.name).toBe(
      'Marta Gil'
    );
    expect((await findContacts({ query: '991234567' }, ctx, repo)).contacts[0]!.name).toBe(
      'Marta Pérez'
    );
    expect((await findContacts({}, ctx, repo)).contacts).toHaveLength(3);
    expect((await findContacts({ query: 'Ajena' }, ctx, repo)).contacts).toEqual([]);
  });

  it('resolves a person: one match, several (ask) or none', async () => {
    const repo = await book();
    expect(await resolveContact('Marta Pérez', ctx, repo)).toMatchObject({
      status: 'found',
      contact: { name: 'Marta Pérez' },
    });
    expect(await resolveContact('Marta', ctx, repo)).toMatchObject({
      status: 'ambiguous',
      options: ['Marta Gil', 'Marta Pérez'],
    });
    expect(await resolveContact('Zoe', ctx, repo)).toMatchObject({ status: 'not_found' });
    // Another user's contact is never found.
    expect(await resolveContact('Marta Ajena', ctx, repo)).toMatchObject({
      status: 'not_found',
    });
  });

  it('deletes only own contacts', async () => {
    const repo = await book();
    const id = repo.contacts.find((c) => c.name === 'Luis Andrade')!.id;
    expect(await deleteContact({ id }, other, repo)).toMatchObject({ status: 'not_found' });
    expect(await deleteContact({ id }, ctx, repo)).toMatchObject({ status: 'deleted' });
  });

  it('a birthday today reads as today', () => {
    const view = toContactView(
      {
        id: 'x',
        userId: 'user-a',
        name: 'Hoy',
        aliases: [],
        phones: [],
        emails: [],
        birthday: '2000-11-09',
        notes: null,
        conversationId: null,
        createdAt: NOW,
      },
      ctx
    );
    expect(view).toMatchObject({ nextBirthday: '2026-11-09', turns: 26, daysToBirthday: 0 });
  });
});
