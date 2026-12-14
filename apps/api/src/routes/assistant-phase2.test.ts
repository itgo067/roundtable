import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long';

const tokenFor = (userId: string) => ({
  Authorization: `Bearer ${jwt.sign({ userId }, process.env.JWT_SECRET!)}`,
});
const A = tokenFor('user-a');
const B = tokenFor('user-b');

const stores = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn().mockResolvedValue({ timezone: 'America/Guayaquil' }) },
}));
vi.mock('../lib/db', () => ({ prisma: mockPrisma }));
vi.mock('../assistant/infrastructure/prisma-agenda', () => ({
  createPrismaAgendaRepository: () => stores.current!.agenda,
  createPrismaTodoRepository: () => stores.current!.todo,
}));
vi.mock('../assistant/infrastructure/prisma-repositories', () => ({
  createPrismaTasksRepository: () => stores.current!.reminders,
  createPrismaNotificationsRepository: () => ({}),
}));
vi.mock('../assistant/infrastructure/prisma-contacts', () => ({
  createPrismaContactsRepository: () => stores.current!.contacts,
}));
vi.mock('../assistant/infrastructure/prisma-push', () => ({
  createPrismaPushRepository: () => stores.current!.push,
}));

const { createMemoryAgendaRepository, createMemoryTodoRepository } =
  await import('../assistant/testing/memory-agenda');
const { createMemoryTasksRepository } = await import('../assistant/testing/memory-repository');
const { createMemoryContactsRepository } = await import('../assistant/testing/memory-contacts');
const { createMemoryPushRepository } = await import('../assistant/testing/memory-push');
const { default: assistantRoutes } = await import('./assistant');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use('/assistant', assistantRoutes);

const TZ = '?tz=America/Guayaquil';
const VAPID = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'] as const;

beforeEach(() => {
  stores.current = {
    agenda: createMemoryAgendaRepository(),
    todo: createMemoryTodoRepository(),
    reminders: createMemoryTasksRepository(),
    contacts: createMemoryContactsRepository(),
    push: createMemoryPushRepository(),
  };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-09T15:00:00Z'));
});
afterEach(() => {
  for (const k of VAPID) delete process.env[k];
});

describe('contacts REST', () => {
  it('requires authentication', async () => {
    expect((await request(app).get('/assistant/contacts')).status).toBe(401);
  });

  it('creates, finds, edits and deletes; another user gets 404 and sees nothing', async () => {
    const made = await request(app)
      .post(`/assistant/contacts${TZ}`)
      .set(A)
      .send({ name: 'Marta Pérez', phones: ['+593 99 123 4567'], birthday: '1990-11-12' });
    expect(made.status).toBe(201);
    expect(made.body.contact).toMatchObject({ name: 'Marta Pérez', nextBirthday: '2026-11-12' });
    const id = made.body.contact.id;

    const found = await request(app).get(`/assistant/contacts${TZ}&q=marta`).set(A);
    expect(found.body.contacts.map((c: { name: string }) => c.name)).toEqual(['Marta Pérez']);
    expect((await request(app).get('/assistant/contacts').set(B)).body.contacts).toEqual([]);
    expect(
      (await request(app).patch(`/assistant/contacts/${id}`).set(B).send({ name: 'x' })).status
    ).toBe(404);
    expect((await request(app).delete(`/assistant/contacts/${id}`).set(B)).status).toBe(404);

    const edited = await request(app)
      .patch(`/assistant/contacts/${id}`)
      .set(A)
      .send({ emails: ['marta@example.com'] });
    expect(edited.status).toBe(200);
    expect(edited.body.contact.emails).toEqual(['marta@example.com']);
    // A duplicate name asks (422) instead of creating.
    expect(
      (await request(app).post('/assistant/contacts').set(A).send({ name: 'marta pérez' })).status
    ).toBe(422);
    expect((await request(app).delete(`/assistant/contacts/${id}`).set(A)).status).toBe(204);
  });

  it('validates input', async () => {
    expect((await request(app).post('/assistant/contacts').set(A).send({})).status).toBe(400);
    expect(
      (await request(app).post('/assistant/contacts').set(A).send({ name: 'A', birthday: 'x' }))
        .status
    ).toBe(422);
  });

  it('the agenda lists birthdays', async () => {
    await request(app)
      .post(`/assistant/contacts${TZ}`)
      .set(A)
      .send({ name: 'Marta Pérez', birthday: '1990-11-12' });
    const res = await request(app)
      .get(`/assistant/agenda${TZ}&from=2026-11-09&to=2026-11-15`)
      .set(A);
    expect(res.body.days).toEqual([
      expect.objectContaining({
        day: '2026-11-12',
        birthdays: [expect.objectContaining({ name: 'Marta Pérez', turns: 36 })],
      }),
    ]);
  });
});

describe('notes REST (edit, search, tags)', () => {
  it('edits own notes only and searches by words or tag', async () => {
    const repo = stores.current!.reminders as ReturnType<typeof createMemoryTasksRepository>;
    const note = await repo.createNote({
      userId: 'user-a',
      content: 'Contraseña del wifi de la oficina',
      reminderId: null,
      tags: [],
    });
    const edited = await request(app)
      .patch(`/assistant/notes/${note.id}`)
      .set(A)
      .send({ content: 'Clave del wifi de la oficina', tags: ['#Oficina'] });
    expect(edited.status).toBe(200);
    expect(edited.body.note).toMatchObject({ tags: ['oficina'] });
    expect(
      (await request(app).patch(`/assistant/notes/${note.id}`).set(B).send({ content: 'x' })).status
    ).toBe(404);
    expect((await request(app).patch(`/assistant/notes/${note.id}`).set(A).send({})).status).toBe(
      400
    );
    const search = await request(app).get('/assistant/notes?q=WIFI').set(A);
    expect(search.body.items).toHaveLength(1);
    const byTag = await request(app).get('/assistant/notes?tag=oficina').set(A);
    expect(byTag.body.items).toHaveLength(1);
    expect((await request(app).get('/assistant/notes?q=wifi').set(B)).body.items).toEqual([]);
  });
});

describe('browser notifications REST', () => {
  const sub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    keys: { p256dh: 'BKey', auth: 'auth' },
  };

  it('without VAPID keys: not configured, subscribing is refused', async () => {
    const res = await request(app).get('/assistant/push').set(A);
    expect(res.body).toEqual({ configured: false, publicKey: null, subscriptions: 0 });
    expect((await request(app).post('/assistant/push/subscription').set(A).send(sub)).status).toBe(
      409
    );
  });

  it('with VAPID keys: exposes the public key, saves and removes own subscriptions', async () => {
    process.env.VAPID_PUBLIC_KEY = 'BPublicKey';
    process.env.VAPID_PRIVATE_KEY = 'private';
    process.env.VAPID_SUBJECT = 'mailto:ops@example.com';
    expect((await request(app).get('/assistant/push').set(A)).body).toEqual({
      configured: true,
      publicKey: 'BPublicKey',
      subscriptions: 0,
    });
    expect((await request(app).post('/assistant/push/subscription').set(A).send(sub)).status).toBe(
      201
    );
    expect((await request(app).get('/assistant/push').set(A)).body.subscriptions).toBe(1);
    expect((await request(app).get('/assistant/push').set(B)).body.subscriptions).toBe(0);
    expect(
      (
        await request(app)
          .delete('/assistant/push/subscription')
          .set(B)
          .send({ endpoint: sub.endpoint })
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete('/assistant/push/subscription')
          .set(A)
          .send({ endpoint: sub.endpoint })
      ).status
    ).toBe(204);
  });

  it('only accepts https endpoints of known push services (the worker posts there)', async () => {
    process.env.VAPID_PUBLIC_KEY = 'BPublicKey';
    process.env.VAPID_PRIVATE_KEY = 'private';
    process.env.VAPID_SUBJECT = 'mailto:ops@example.com';
    for (const endpoint of [
      'http://fcm.googleapis.com/x',
      'https://169.254.169.254/latest',
      'https://localhost/x',
      'https://evil.example.com/push',
    ])
      expect(
        (
          await request(app)
            .post('/assistant/push/subscription')
            .set(A)
            .send({ ...sub, endpoint })
        ).status
      ).toBe(400);
    for (const endpoint of [
      'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://web.push.apple.com/QK',
      'https://wns2-par02p.notify.windows.com/w/?token=x',
    ])
      expect(
        (
          await request(app)
            .post('/assistant/push/subscription')
            .set(A)
            .send({ ...sub, endpoint })
        ).status
      ).toBe(201);
  });
});

describe('data export / import REST', () => {
  it('exports own data as a download and imports a file', async () => {
    await request(app)
      .post(`/assistant/contacts${TZ}`)
      .set(A)
      .send({ name: 'Marta Pérez', phones: ['+593 99 123 4567'] });
    const vcf = await request(app).get('/assistant/export/contacts').set(A);
    expect(vcf.status).toBe(200);
    expect(vcf.headers['content-type']).toContain('text/vcard');
    expect(vcf.headers['content-disposition']).toContain('attachment; filename="contactos.vcf"');
    expect(vcf.text).toContain('FN:Marta Pérez');
    expect((await request(app).get('/assistant/export/contacts').set(B)).text).not.toContain(
      'Marta'
    );

    const imported = await request(app)
      .post('/assistant/import/contacts')
      .set(B)
      .send({ content: vcf.text });
    expect(imported.status).toBe(200);
    expect(imported.body).toMatchObject({ status: 'imported', imported: 1 });

    const csv = await request(app).get('/assistant/export/tasks?format=csv&lang=en').set(A);
    expect(csv.headers['content-disposition']).toContain('tasks.csv');
    expect((await request(app).get('/assistant/export/agenda').set(A)).text).toContain(
      'BEGIN:VCALENDAR'
    );
  });

  it('validates the kind and the body', async () => {
    expect((await request(app).get('/assistant/export/photos').set(A)).status).toBe(404);
    expect((await request(app).post('/assistant/import/tasks').set(A).send({})).status).toBe(400);
    expect(
      (await request(app).post('/assistant/import/agenda').set(A).send({ content: 'nada' })).status
    ).toBe(422);
  });
});
