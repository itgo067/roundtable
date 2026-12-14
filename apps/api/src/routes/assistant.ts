import { Router, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import {
  cancelReminder,
  clampLimit,
  deleteNote,
  listNotes,
  listReminders,
  searchNotes,
  updateNote,
} from '../assistant/application/tasks';
import { deleteContact, findContacts, upsertContact } from '../assistant/application/contacts';
import {
  exportData,
  importData,
  isDataKind,
  MAX_IMPORT_CHARS,
} from '../assistant/application/data-transfer';
import { isAllowedPushEndpoint } from '../assistant/domain/push';
import { createPrismaContactsRepository } from '../assistant/infrastructure/prisma-contacts';
import { createPrismaPushRepository } from '../assistant/infrastructure/prisma-push';
import { vapidConfig } from '../assistant/infrastructure/push';
import { isValidTimezone, parseClock, pickTimezone } from '../assistant/domain/time';
import { isDeliveryEnabled } from '../assistant/infrastructure/config';
import { createPrismaTasksRepository } from '../assistant/infrastructure/prisma-repositories';
import {
  createPrismaAgendaRepository,
  createPrismaTodoRepository,
} from '../assistant/infrastructure/prisma-agenda';
import { cancelEvent, createEvent, listAgenda, updateEvent } from '../assistant/application/agenda';
import { addTasks, toTaskView, updateTask } from '../assistant/application/todo';
import { markReminderDone, snoozeReminder } from '../assistant/application/tasks';
import { WEEKDAYS } from '../assistant/domain/recurrence';

/**
 * Assistant REST API (Pendientes view, notification inbox, daily briefing
 * settings, and the native agenda / tasks / lists). Every handler is
 * authenticated and every query is scoped by `req.userId`; another user's id
 * answers 404. Reminders and notes are created through chat tools; events,
 * tasks and lists can also be created here (same use cases as the tools).
 * Status mapping for the shared use-case results: `needs_clarification` ->
 * 422 (with `message` / `options`), `conflict` -> 409, `not_found` -> 404.
 * Phase 2: contacts, note edit / search, browser push subscriptions and the
 * data export / import of Ajustes → Datos.
 */
const router = Router();
router.use(authMiddleware);

const tasks = () => createPrismaTasksRepository(prisma);
const agendaRepo = () => createPrismaAgendaRepository(prisma);
const todoRepo = () => createPrismaTodoRepository(prisma);
const contactsRepo = () => createPrismaContactsRepository(prisma);
const pushRepo = () => createPrismaPushRepository(prisma);

function fail(req: AuthenticatedRequest, res: Response, err: unknown, msg: string): void {
  req.log?.error({ err }, msg);
  res.status(500).json({ error: msg });
}

/** Timezone for display: `?tz=` (browser) when valid, else the profile zone. */
async function viewerTimezone(req: AuthenticatedRequest): Promise<string> {
  const tz = typeof req.query.tz === 'string' ? req.query.tz : undefined;
  if (isValidTimezone(tz)) return tz;
  const user = await prisma.user.findUnique({
    where: { id: req.userId! },
    select: { timezone: true },
  });
  return pickTimezone(user?.timezone);
}

router.get('/status', (_req, res) => {
  const deliveryEnabled = isDeliveryEnabled();
  res.json({
    deliveryEnabled,
    ...(deliveryEnabled
      ? {}
      : {
          message:
            'Reminder delivery is not configured on this server (REDIS_URL unset, no worker). Reminders are saved but no notification will fire.',
        }),
  });
});

// ── Reminders ──────────────────────────────────────────────────────────────

router.get('/reminders', async (req: AuthenticatedRequest, res) => {
  try {
    const timezone = await viewerTimezone(req);
    const result = await listReminders(
      { status: req.query.status, limit: clampLimit(req.query.limit, 50, 100) },
      { userId: req.userId!, timezone },
      tasks(),
      contactsRepo()
    );
    res.json(result);
  } catch (err) {
    fail(req, res, err, 'Failed to list reminders');
  }
});

router.post('/reminders/:id/cancel', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await cancelReminder({ id: req.params.id! }, { userId: req.userId! }, tasks());
    if (result.status === 'not_found') {
      res.status(404).json({ error: 'Reminder not found' });
      return;
    }
    if (result.status === 'not_pending') {
      res.status(409).json({ error: result.message, status: result.currentStatus });
      return;
    }
    res.json(result);
  } catch (err) {
    fail(req, res, err, 'Failed to cancel reminder');
  }
});

// ── Notes ──────────────────────────────────────────────────────────────────

router.get('/notes', async (req: AuthenticatedRequest, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const tag = typeof req.query.tag === 'string' ? req.query.tag.trim() : '';
    const limit = clampLimit(req.query.limit, 50, 100);
    // Words or a tag: the accent-insensitive search; otherwise the newest notes.
    const result =
      q || tag
        ? await searchNotes({ query: q, tag, limit }, { userId: req.userId! }, tasks())
        : await listNotes({ limit }, { userId: req.userId! }, tasks());
    res.json({ items: result.items });
  } catch (err) {
    fail(req, res, err, 'Failed to list notes');
  }
});

const NotePatchSchema = z
  .object({
    content: z.string().max(4000).optional(),
    tags: z.array(z.string().max(40)).max(10).optional(),
  })
  .strict()
  .refine((v) => v.content !== undefined || v.tags !== undefined, 'Nothing to change');

router.patch(
  '/notes/:id',
  validateBody(NotePatchSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body as z.infer<typeof NotePatchSchema>;
      sendResult(
        res,
        await updateNote({ ...body, id: req.params.id! }, { userId: req.userId! }, tasks())
      );
    } catch (err) {
      fail(req, res, err, 'Failed to update the note');
    }
  }
);

router.delete('/notes/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await deleteNote({ id: req.params.id! }, { userId: req.userId! }, tasks());
    if (result.status === 'not_found') {
      res.status(404).json({ error: 'Note not found' });
      return;
    }
    res.status(204).end();
  } catch (err) {
    fail(req, res, err, 'Failed to delete note');
  }
});

// ── Notifications ──────────────────────────────────────────────────────────

router.get('/notifications', async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.userId!;
    const unreadOnly = req.query.unread === '1' || req.query.unread === 'true';
    const [rows, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: unreadOnly ? { userId, readAt: null } : { userId },
        orderBy: { createdAt: 'desc' },
        take: clampLimit(req.query.limit, 30, 100),
        select: {
          id: true,
          kind: true,
          title: true,
          body: true,
          reminderId: true,
          conversationId: true,
          readAt: true,
          createdAt: true,
        },
      }),
      prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    res.json({ items: rows, unreadCount });
  } catch (err) {
    fail(req, res, err, 'Failed to list notifications');
  }
});

router.get('/notifications/unread-count', async (req: AuthenticatedRequest, res) => {
  try {
    const count = await prisma.notification.count({
      where: { userId: req.userId!, readAt: null },
    });
    res.json({ count });
  } catch (err) {
    fail(req, res, err, 'Failed to count notifications');
  }
});

router.post('/notifications/read-all', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await prisma.notification.updateMany({
      where: { userId: req.userId!, readAt: null },
      data: { readAt: new Date() },
    });
    res.json({ updated: result.count });
  } catch (err) {
    fail(req, res, err, 'Failed to mark notifications read');
  }
});

router.post('/notifications/:id/read', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await prisma.notification.updateMany({
      where: { id: req.params.id!, userId: req.userId!, readAt: null },
      data: { readAt: new Date() },
    });
    if (result.count === 0) {
      const exists = await prisma.notification.findFirst({
        where: { id: req.params.id!, userId: req.userId! },
        select: { id: true },
      });
      if (!exists) {
        res.status(404).json({ error: 'Notification not found' });
        return;
      }
    }
    res.json({ ok: true });
  } catch (err) {
    fail(req, res, err, 'Failed to mark notification read');
  }
});

// ── Daily briefing settings ────────────────────────────────────────────────

const BriefingSchema = z
  .object({
    enabled: z.boolean(),
    time: z.string().refine((v) => parseClock(v) !== null, 'Expected HH:mm (24h)'),
    timezone: z.string().refine((v) => isValidTimezone(v), 'Unknown IANA timezone'),
    providerId: z.string().trim().min(1).max(100).nullable().optional(),
    modelId: z.string().trim().min(1).max(200).nullable().optional(),
  })
  .strict()
  .refine((v) => Boolean(v.providerId) === Boolean(v.modelId), {
    message: 'providerId and modelId go together',
    path: ['modelId'],
  });

const briefingSelect = {
  enabled: true,
  time: true,
  timezone: true,
  providerId: true,
  modelId: true,
  lastSentDay: true,
  lastError: true,
} as const;

router.get('/briefing', async (req: AuthenticatedRequest, res) => {
  try {
    const row = await prisma.briefingSettings.findUnique({
      where: { userId: req.userId! },
      select: briefingSelect,
    });
    if (row) {
      res.json({ ...row, deliveryEnabled: isDeliveryEnabled() });
      return;
    }
    const timezone = await viewerTimezone(req);
    res.json({
      enabled: false,
      time: '08:00',
      timezone,
      providerId: null,
      modelId: null,
      lastSentDay: null,
      lastError: null,
      deliveryEnabled: isDeliveryEnabled(),
    });
  } catch (err) {
    fail(req, res, err, 'Failed to load briefing settings');
  }
});

router.put('/briefing', validateBody(BriefingSchema), async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.userId!;
    const body = req.body as z.infer<typeof BriefingSchema>;
    const providerId = body.providerId ?? null;
    const modelId = body.modelId ?? null;
    if (providerId) {
      const configured = await prisma.providerConfig.findUnique({
        where: { userId_providerId: { userId, providerId } },
        select: { id: true, enabled: true },
      });
      if (!configured) {
        res.status(400).json({ error: 'No API key configured for that provider' });
        return;
      }
      if (configured.enabled === false) {
        res.status(400).json({ error: 'That provider is inactive' });
        return;
      }
    }
    const data = {
      enabled: body.enabled,
      time: body.time,
      timezone: body.timezone,
      providerId,
      modelId,
    };
    const row = await prisma.briefingSettings.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
      select: briefingSelect,
    });
    res.json({ ...row, deliveryEnabled: isDeliveryEnabled() });
  } catch (err) {
    fail(req, res, err, 'Failed to save briefing settings');
  }
});

// ── Native agenda, tasks and lists ─────────────────────────────────────────

/** Sends a use-case result with the status its outcome maps to. */
function sendResult(res: Response, result: { status: string }, okStatus = 200): void {
  const code =
    result.status === 'not_found'
      ? 404
      : result.status === 'conflict'
        ? 409
        : result.status === 'needs_clarification'
          ? 422
          : okStatus;
  res.status(code).json(result);
}

async function agendaCtx(req: AuthenticatedRequest) {
  return {
    userId: req.userId!,
    timezone: await viewerTimezone(req),
    now: new Date(),
    // Created from Pendientes, not from a mesa.
    conversationId: null,
  };
}

const RepeatSchema = z
  .object({
    freq: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
    interval: z.number().int().min(1).max(365).optional(),
    byDay: z.array(z.enum(WEEKDAYS)).optional(),
    byMonthDay: z.array(z.number().int().min(-31).max(31)).optional(),
    until: z.string().max(10).optional(),
    count: z.number().int().min(1).max(1000).optional(),
  })
  .strict();

const EventCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    start: z.string().trim().min(1).max(40),
    end: z.string().max(40).optional(),
    durationMinutes: z.number().int().min(1).max(20160).optional(),
    allDay: z.boolean().optional(),
    location: z.string().max(300).optional(),
    notes: z.string().max(4000).optional(),
    repeat: RepeatSchema.optional(),
    alertsMin: z.array(z.number().int().min(0).max(10080)).max(5).optional(),
    allowConflict: z.boolean().optional(),
  })
  .strict();

const EventUpdateSchema = z
  .object({
    scope: z.enum(['one', 'series']).default('one'),
    occurrence: z.string().max(40).optional(),
    title: z.string().trim().min(1).max(300).optional(),
    start: z.string().max(40).optional(),
    end: z.string().max(40).optional(),
    durationMinutes: z.number().int().min(1).max(20160).optional(),
    location: z.string().max(300).nullable().optional(),
    notes: z.string().max(4000).nullable().optional(),
    repeat: RepeatSchema.nullable().optional(),
    alertsMin: z.array(z.number().int().min(0).max(10080)).max(5).optional(),
    allowConflict: z.boolean().optional(),
  })
  .strict();

const EventCancelSchema = z
  .object({
    scope: z.enum(['one', 'series']).default('one'),
    occurrence: z.string().max(40).optional(),
  })
  .strict();

const queryText = (req: AuthenticatedRequest, key: string) =>
  typeof req.query[key] === 'string' ? (req.query[key] as string) : undefined;

router.get('/agenda', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await listAgenda(
      { from: queryText(req, 'from'), to: queryText(req, 'to') },
      await agendaCtx(req),
      { agenda: agendaRepo(), todo: todoRepo(), reminders: tasks(), contacts: contactsRepo() }
    );
    sendResult(res, result);
  } catch (err) {
    fail(req, res, err, 'Failed to load the agenda');
  }
});

router.post('/events', validateBody(EventCreateSchema), async (req: AuthenticatedRequest, res) => {
  try {
    sendResult(res, await createEvent(req.body, await agendaCtx(req), agendaRepo()), 201);
  } catch (err) {
    fail(req, res, err, 'Failed to create the event');
  }
});

router.patch(
  '/events/:id',
  validateBody(EventUpdateSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const input = { ...req.body, id: req.params.id! };
      sendResult(res, await updateEvent(input, await agendaCtx(req), agendaRepo()));
    } catch (err) {
      fail(req, res, err, 'Failed to update the event');
    }
  }
);

// The user deletes a series here themselves (the web asks to confirm first);
// the agent's tool asks for approval instead.
router.post(
  '/events/:id/cancel',
  validateBody(EventCancelSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const input = { ...req.body, id: req.params.id! };
      sendResult(res, await cancelEvent(input, await agendaCtx(req), agendaRepo()));
    } catch (err) {
      fail(req, res, err, 'Failed to cancel the event');
    }
  }
);

const TaskAddSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            title: z.string().trim().min(1).max(300),
            notes: z.string().max(4000).optional(),
            due: z.string().max(40).optional(),
            priority: z.number().int().min(0).max(3).optional(),
          })
          .strict()
      )
      .min(1)
      .max(50),
    list: z.string().trim().max(80).optional(),
    parentId: z.string().max(100).optional(),
  })
  .strict();

const TaskPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(300).optional(),
    notes: z.string().max(4000).nullable().optional(),
    due: z.string().max(40).nullable().optional(),
    priority: z.number().int().min(0).max(3).optional(),
    list: z.string().trim().max(80).optional(),
    done: z.boolean().optional(),
  })
  .strict();

router.get('/tasks', async (req: AuthenticatedRequest, res) => {
  try {
    const ctx = await agendaCtx(req);
    const raw = queryText(req, 'status');
    const status = raw === 'done' || raw === 'all' ? raw : 'pending';
    const repo = todoRepo();
    const [rows, lists] = await Promise.all([
      repo.listTasks(ctx.userId, {
        status,
        listId: queryText(req, 'listId'),
        limit: clampLimit(req.query.limit, 200, 500),
      }),
      repo.listLists(ctx.userId),
    ]);
    const names = new Map(lists.map((l) => [l.id, l]));
    res.json({ items: rows.map((t) => toTaskView(t, ctx, names)) });
  } catch (err) {
    fail(req, res, err, 'Failed to list tasks');
  }
});

router.post('/tasks', validateBody(TaskAddSchema), async (req: AuthenticatedRequest, res) => {
  try {
    sendResult(res, await addTasks(req.body, await agendaCtx(req), todoRepo()), 201);
  } catch (err) {
    fail(req, res, err, 'Failed to add tasks');
  }
});

router.patch(
  '/tasks/:id',
  validateBody(TaskPatchSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const ctx = await agendaCtx(req);
      const repo = todoRepo();
      const { done, ...edit } = req.body as z.infer<typeof TaskPatchSchema>;
      const id = req.params.id!;
      if (done !== undefined) {
        const row = await repo.updateTask(ctx.userId, id, {
          status: done ? 'done' : 'pending',
          completedAt: done ? ctx.now : null,
        });
        if (!row) {
          res.status(404).json({ status: 'not_found', message: 'Task not found' });
          return;
        }
      }
      sendResult(res, await updateTask({ ...edit, id }, ctx, repo));
    } catch (err) {
      fail(req, res, err, 'Failed to update the task');
    }
  }
);

router.delete('/tasks/:id', async (req: AuthenticatedRequest, res) => {
  try {
    if (!(await todoRepo().deleteTask(req.userId!, req.params.id!))) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    res.status(204).end();
  } catch (err) {
    fail(req, res, err, 'Failed to delete the task');
  }
});

const ListCreateSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();

router.get('/lists', async (req: AuthenticatedRequest, res) => {
  try {
    const rows = await todoRepo().listLists(req.userId!);
    res.json({ lists: rows.map(({ id, name, pending, done }) => ({ id, name, pending, done })) });
  } catch (err) {
    fail(req, res, err, 'Failed to list lists');
  }
});

router.post('/lists', validateBody(ListCreateSchema), async (req: AuthenticatedRequest, res) => {
  try {
    const { list, created } = await todoRepo().createList(req.userId!, req.body.name);
    res.status(created ? 201 : 200).json({ list: { id: list.id, name: list.name }, created });
  } catch (err) {
    fail(req, res, err, 'Failed to create the list');
  }
});

router.delete('/lists/:id', async (req: AuthenticatedRequest, res) => {
  try {
    if (!(await todoRepo().deleteList(req.userId!, req.params.id!))) {
      res.status(404).json({ error: 'List not found' });
      return;
    }
    res.status(204).end();
  } catch (err) {
    fail(req, res, err, 'Failed to delete the list');
  }
});

const SnoozeSchema = z.object({ minutes: z.number().int().min(1).max(10080) }).strict();

router.post(
  '/reminders/:id/snooze',
  validateBody(SnoozeSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const input = { id: req.params.id!, minutes: req.body.minutes as number };
      sendResult(res, await snoozeReminder(input, await agendaCtx(req), tasks()));
    } catch (err) {
      fail(req, res, err, 'Failed to snooze the reminder');
    }
  }
);

router.post('/reminders/:id/done', async (req: AuthenticatedRequest, res) => {
  try {
    sendResult(
      res,
      await markReminderDone({ id: req.params.id! }, { userId: req.userId! }, tasks())
    );
  } catch (err) {
    fail(req, res, err, 'Failed to mark the reminder done');
  }
});

// ── Contacts (phase 2) ─────────────────────────────────────────────────────

const ContactValues = z.array(z.string().max(200)).max(10);
const ContactCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    aliases: ContactValues.optional(),
    phones: ContactValues.optional(),
    emails: ContactValues.optional(),
    birthday: z.string().max(10).nullable().optional(),
    notes: z.string().max(4000).nullable().optional(),
    createNew: z.boolean().optional(),
  })
  .strict();
const ContactPatchSchema = ContactCreateSchema.omit({ createNew: true }).partial().strict();

router.get('/contacts', async (req: AuthenticatedRequest, res) => {
  try {
    sendResult(
      res,
      await findContacts(
        { query: queryText(req, 'q'), limit: clampLimit(req.query.limit, 200, 200) },
        await agendaCtx(req),
        contactsRepo()
      )
    );
  } catch (err) {
    fail(req, res, err, 'Failed to list contacts');
  }
});

router.post(
  '/contacts',
  validateBody(ContactCreateSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      sendResult(res, await upsertContact(req.body, await agendaCtx(req), contactsRepo()), 201);
    } catch (err) {
      fail(req, res, err, 'Failed to save the contact');
    }
  }
);

router.patch(
  '/contacts/:id',
  validateBody(ContactPatchSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const input = { ...req.body, id: req.params.id! };
      sendResult(res, await upsertContact(input, await agendaCtx(req), contactsRepo()));
    } catch (err) {
      fail(req, res, err, 'Failed to update the contact');
    }
  }
);

router.delete('/contacts/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const result = await deleteContact(
      { id: req.params.id! },
      { userId: req.userId! },
      contactsRepo()
    );
    if (result.status === 'not_found') {
      res.status(404).json(result);
      return;
    }
    res.status(204).end();
  } catch (err) {
    fail(req, res, err, 'Failed to delete the contact');
  }
});

// ── Browser notifications (Web Push, phase 2) ──────────────────────────────

router.get('/push', async (req: AuthenticatedRequest, res) => {
  try {
    const config = vapidConfig();
    const subs = config ? await pushRepo().listForUser(req.userId!) : [];
    res.json({
      configured: Boolean(config),
      publicKey: config?.publicKey ?? null,
      subscriptions: subs.length,
    });
  } catch (err) {
    fail(req, res, err, 'Failed to read the notification settings');
  }
});

const PushSubscriptionSchema = z
  .object({
    endpoint: z
      .string()
      .max(1000)
      .refine(isAllowedPushEndpoint, 'Not a known browser push service endpoint'),
    keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
    expirationTime: z.number().nullable().optional(),
  })
  .strict();

router.post(
  '/push/subscription',
  validateBody(PushSubscriptionSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      if (!vapidConfig()) {
        res.status(409).json({ error: 'Browser notifications are not configured on this server' });
        return;
      }
      const body = req.body as z.infer<typeof PushSubscriptionSchema>;
      const ua = req.headers['user-agent'];
      await pushRepo().upsert({
        userId: req.userId!,
        endpoint: body.endpoint,
        p256dh: body.keys.p256dh,
        auth: body.keys.auth,
        userAgent: typeof ua === 'string' ? ua : null,
      });
      res.status(201).json({ ok: true });
    } catch (err) {
      fail(req, res, err, 'Failed to save the subscription');
    }
  }
);

const PushRemoveSchema = z.object({ endpoint: z.string().min(1).max(1000) }).strict();

router.delete(
  '/push/subscription',
  validateBody(PushRemoveSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      if (!(await pushRepo().remove(req.userId!, req.body.endpoint))) {
        res.status(404).json({ error: 'Subscription not found' });
        return;
      }
      res.status(204).end();
    } catch (err) {
      fail(req, res, err, 'Failed to remove the subscription');
    }
  }
);

// ── Data: export / import (Ajustes → Datos, phase 2) ───────────────────────

async function dataCtx(req: AuthenticatedRequest) {
  const lang = queryText(req, 'lang');
  return {
    userId: req.userId!,
    timezone: await viewerTimezone(req),
    now: new Date(),
    locale: lang === 'en' ? 'en' : 'es',
  };
}

const dataDeps = () => ({
  agenda: agendaRepo(),
  todo: todoRepo(),
  notes: tasks(),
  contacts: contactsRepo(),
});

router.get('/export/:kind', async (req: AuthenticatedRequest, res) => {
  const kind = req.params.kind;
  if (!isDataKind(kind)) {
    res.status(404).json({ error: 'Unknown export' });
    return;
  }
  try {
    const file = await exportData(kind, req.query.format, await dataCtx(req), dataDeps());
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.body);
  } catch (err) {
    fail(req, res, err, 'Failed to export');
  }
});

const ImportSchema = z
  .object({
    content: z.string().min(1).max(MAX_IMPORT_CHARS),
    format: z.enum(['ics', 'vcf', 'md', 'csv']).optional(),
  })
  .strict();

router.post('/import/:kind', validateBody(ImportSchema), async (req: AuthenticatedRequest, res) => {
  const kind = req.params.kind;
  if (!isDataKind(kind)) {
    res.status(404).json({ error: 'Unknown import' });
    return;
  }
  try {
    const body = req.body as z.infer<typeof ImportSchema>;
    const result = await importData(
      kind,
      body.content,
      await dataCtx(req),
      dataDeps(),
      body.format
    );
    res.status(result.status === 'empty' ? 422 : 200).json(result);
  } catch (err) {
    fail(req, res, err, 'Failed to import');
  }
});

export default router;
