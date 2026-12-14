import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import {
  cancelReminder,
  createNote,
  createReminder,
  deleteNote,
  listNotes,
  listReminders,
  searchNotes,
  snoozeReminder,
  updateNote,
  updateReminder,
} from '../assistant/application/tasks';
import { resolveContact } from '../assistant/application/contacts';
import type { Contact, ContactsRepository } from '../assistant/domain/contacts';
import { createPrismaContactsRepository } from '../assistant/infrastructure/prisma-contacts';
import { WEEKDAYS } from '../assistant/domain/recurrence';
import { pickTimezone } from '../assistant/domain/time';
import type { TasksRepository } from '../assistant/domain/types';
import { isDeliveryEnabled } from '../assistant/infrastructure/config';
import { createPrismaTasksRepository } from '../assistant/infrastructure/prisma-repositories';
import type { ToolContext, ToolModule } from './types';

/**
 * Notes and reminders tools (`notes` and `reminders` modules).
 *
 * Offered in single-model chats only: Council voices and Mixin candidates run
 * several models on the same turn, and each would create its own copy of the
 * same reminder. Every call acts for `ctx.userId` only (the repository scopes
 * every query by it). Natural-language times are resolved in the user's
 * timezone (browser zone, else profile zone, else UTC) and stored in UTC.
 */

export interface AssistantToolDeps {
  repository?: (ctx: ToolContext) => TasksRepository;
  /** Contacts, to link a reminder to a person («llamar a Marta»). */
  contacts?: (ctx: ToolContext) => ContactsRepository;
  deliveryEnabled?: () => boolean;
  now?: () => Date;
}

/** The user's timezone: the browser's, else the profile's, else UTC. */
export async function resolveTimezone(ctx: ToolContext): Promise<string> {
  if (ctx.timezone) return pickTimezone(ctx.timezone);
  try {
    const user = await ctx.prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { timezone: true },
    });
    return pickTimezone(user?.timezone);
  } catch {
    return pickTimezone();
  }
}

function softFail(ctx: ToolContext, toolName: string, err: unknown) {
  ctx.logger.error({ tool: toolName, err: String(err) }, `${toolName}: execute failed`);
  return { status: 'error' as const, error: 'The task store is temporarily unavailable.' };
}

const TIME_FROM_USER_DESCRIPTION =
  'true ONLY if the user explicitly stated (or confirmed) both the day and the exact time in this conversation. If you would have to assume or pick any part of it, set false and ask the user instead.';

/** Returned when the model tries to act on a date/time the user never gave. */
const ASK_FOR_TIME = {
  status: 'needs_clarification' as const,
  message:
    'Not created: the user did not state the exact day and time. Do not assume one. Ask the user when they want to be reminded, then call this tool again.',
};

const REPEAT_SCHEMA = z
  .object({
    freq: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
    interval: z.number().int().min(1).max(365).optional(),
    byDay: z.array(z.enum(WEEKDAYS)).optional().describe('Weekly: e.g. ["MO","TH"]'),
    byMonthDay: z.array(z.number().int().min(-31).max(31)).optional(),
    until: z.string().max(10).optional().describe('Last day YYYY-MM-DD'),
    count: z.number().int().min(1).max(1000).optional(),
  })
  .describe('Repeat the reminder (omit for once). Use either until or count.');

const WHEN_DESCRIPTION =
  "When to fire, in the user's timezone. Prefer local ISO without offset (YYYY-MM-DDTHH:mm), resolved from the current date/time in the system context. Also accepted: ISO with offset, 'in 10 minutes', 'tomorrow 9am', 'mañana a las 8'.";

/**
 * The contact a reminder is about: an id from contact_find, else a name or
 * alias resolved against the user's contacts. Several matches or none come
 * back as `needs_clarification` (with `options` for ask_user) and nothing is
 * created.
 */
async function contactFor(
  query: string,
  ctx: ToolContext,
  timezone: string,
  now: Date,
  repo: ContactsRepository
): Promise<
  | { ok: true; contact: Contact }
  | { ok: false; result: { status: 'needs_clarification'; message: string; options?: string[] } }
> {
  const byId = await repo.get(ctx.userId, query.trim());
  if (byId) return { ok: true, contact: byId };
  const res = await resolveContact(query, { userId: ctx.userId, timezone, now }, repo);
  if (res.status === 'found') return { ok: true, contact: res.contact };
  const message = `Not created. ${res.message}`;
  return {
    ok: false,
    result:
      res.status === 'ambiguous'
        ? { status: 'needs_clarification', message, options: res.options }
        : { status: 'needs_clarification', message },
  };
}

export function createRemindersModule(deps: AssistantToolDeps = {}): ToolModule {
  const repoFor = deps.repository ?? ((ctx) => createPrismaTasksRepository(ctx.prisma));
  const contactsFor = deps.contacts ?? ((ctx) => createPrismaContactsRepository(ctx.prisma));
  const deliveryEnabled = deps.deliveryEnabled ?? (() => isDeliveryEnabled());
  const now = deps.now ?? (() => new Date());
  return {
    id: 'reminders',
    writes: true,
    toolNames: [
      'create_reminder',
      'list_reminders',
      'cancel_reminder',
      'update_reminder',
      'snooze_reminder',
    ],
    modes: ['single'],
    guidance: {
      capability:
        '- `create_reminder` / `list_reminders` / `cancel_reminder` / `update_reminder` / `snooze_reminder`: recordatorios reales (una vez o repetidos) que llegan como notificación en la app (campana) a la hora indicada; se pueden editar y posponer.',
      rules: [
        '- Nunca asumas datos que el usuario no dio. Si falta el día o la hora exacta (por ejemplo, solo dijo «mañana»), o algo es ambiguo, pregúntale antes de crear el recordatorio; no uses horas por defecto.',
        '- Cuando el usuario haya indicado el día y la hora, llama a `create_reminder` con la hora local resuelta; no prometas recordar algo sin crear el recordatorio.',
        '- Para cancelar sin un id conocido, llama primero a `list_reminders`.',
        '- Si el recordatorio es sobre una persona («llamar a Marta»), pásala en `contact` (nombre, alias o id): la tarjeta mostrará su teléfono.',
      ],
    },
    create(ctx): ToolSet {
      const repo = repoFor(ctx);
      return {
        create_reminder: tool({
          description:
            'Schedule a reminder for the user, delivered as an in-app notification at the given time. Only call it when the user has stated the exact day and time; if anything is missing or ambiguous, ask the user first and never assume a default.',
          inputSchema: z.object({
            text: z.string().min(1).max(500).describe('What to remind the user about'),
            when: z.string().min(1).max(100).describe(WHEN_DESCRIPTION),
            repeat: REPEAT_SCHEMA.optional(),
            contact: z
              .string()
              .max(200)
              .optional()
              .describe(
                'The person it is about: their name or alias as the user said it, or a contact id from contact_find. Several matches return options to ask about.'
              ),
            timeFromUser: z.boolean().describe(TIME_FROM_USER_DESCRIPTION),
          }),
          execute: async ({ text, when, repeat, contact: who, timeFromUser }) => {
            if (!timeFromUser) return ASK_FOR_TIME;
            try {
              const timezone = await resolveTimezone(ctx);
              let contact: Contact | null = null;
              if (who?.trim()) {
                const found = await contactFor(who, ctx, timezone, now(), contactsFor(ctx));
                if (!found.ok) return found.result;
                contact = found.contact;
              }
              return await createReminder(
                { text, when, repeat, contact },
                {
                  userId: ctx.userId,
                  timezone,
                  now: now(),
                  conversationId: ctx.conversationId ?? null,
                  deliveryEnabled: deliveryEnabled(),
                },
                repo
              );
            } catch (err) {
              return softFail(ctx, 'create_reminder', err);
            }
          },
        }),
        list_reminders: tool({
          description: "List the user's reminders (default: pending, soonest first).",
          inputSchema: z.object({
            status: z
              .enum(['pending', 'delivered', 'cancelled', 'failed', 'all'])
              .optional()
              .describe('Filter by status; default pending'),
            limit: z.number().int().min(1).max(50).optional(),
          }),
          execute: async ({ status, limit }) => {
            try {
              const timezone = await resolveTimezone(ctx);
              return await listReminders({ status, limit }, { userId: ctx.userId, timezone }, repo);
            } catch (err) {
              return softFail(ctx, 'list_reminders', err);
            }
          },
        }),
        cancel_reminder: tool({
          description: 'Cancel one of the user’s pending reminders by id.',
          inputSchema: z.object({
            id: z.string().min(1).max(100).describe('Reminder id (from list_reminders)'),
          }),
          execute: async ({ id }) => {
            try {
              return await cancelReminder({ id }, { userId: ctx.userId }, repo);
            } catch (err) {
              return softFail(ctx, 'cancel_reminder', err);
            }
          },
        }),
        update_reminder: tool({
          description:
            "Edit one of the user's reminders by id: its text, its time and/or its repetition (repeat null stops it repeating). Only pass what changes.",
          inputSchema: z.object({
            id: z.string().min(1).max(100).describe('Reminder id (from list_reminders)'),
            text: z.string().max(500).optional(),
            when: z.string().max(100).optional().describe(`New time. ${WHEN_DESCRIPTION}`),
            repeat: REPEAT_SCHEMA.nullable().optional(),
            timeFromUser: z
              .boolean()
              .optional()
              .describe(`Required when when is set. ${TIME_FROM_USER_DESCRIPTION}`),
          }),
          execute: async ({ id, text, when, repeat, timeFromUser }) => {
            if (when && !timeFromUser) return ASK_FOR_TIME;
            try {
              const timezone = await resolveTimezone(ctx);
              return await updateReminder(
                { id, text, when, repeat },
                { userId: ctx.userId, timezone, now: now() },
                repo
              );
            } catch (err) {
              return softFail(ctx, 'update_reminder', err);
            }
          },
        }),
        snooze_reminder: tool({
          description: 'Postpone a reminder by N minutes: it is delivered again once, then.',
          inputSchema: z.object({
            id: z.string().min(1).max(100),
            minutes: z.number().int().min(1).max(10080),
          }),
          execute: async ({ id, minutes }) => {
            try {
              const timezone = await resolveTimezone(ctx);
              return await snoozeReminder(
                { id, minutes },
                { userId: ctx.userId, timezone, now: now() },
                repo
              );
            } catch (err) {
              return softFail(ctx, 'snooze_reminder', err);
            }
          },
        }),
      };
    },
  };
}

export function createNotesModule(deps: AssistantToolDeps = {}): ToolModule {
  const repoFor = deps.repository ?? ((ctx) => createPrismaTasksRepository(ctx.prisma));
  const deliveryEnabled = deps.deliveryEnabled ?? (() => isDeliveryEnabled());
  const now = deps.now ?? (() => new Date());
  return {
    id: 'notes',
    writes: true,
    toolNames: ['create_note', 'list_notes', 'delete_note', 'update_note', 'search_notes'],
    modes: ['single'],
    guidance: {
      capability:
        '- `create_note` / `list_notes` / `search_notes` / `update_note` / `delete_note`: notas personales del usuario, con etiquetas (las ve en Pendientes). Úsalas cuando pida anotar, guardar, buscar («¿qué anoté de…?») o corregir algo suyo. Si quiere que además se le recuerde, pregúntale el día y la hora exactos si no los dio.',
    },
    create(ctx): ToolSet {
      const repo = repoFor(ctx);
      return {
        create_note: tool({
          description:
            'Save a personal note for the user. Optionally also schedule a reminder for it with remindAt.',
          inputSchema: z.object({
            content: z.string().min(1).max(4000).describe('Note text'),
            tags: z
              .array(z.string().max(40))
              .max(10)
              .optional()
              .describe('Short tags, e.g. ["oficina"], only when the user gave or implied them'),
            remindAt: z
              .string()
              .max(100)
              .optional()
              .describe(`Optional reminder time. ${WHEN_DESCRIPTION}`),
            timeFromUser: z
              .boolean()
              .optional()
              .describe(`Required when remindAt is set. ${TIME_FROM_USER_DESCRIPTION}`),
          }),
          execute: async ({ content, tags, remindAt, timeFromUser }) => {
            if (remindAt && !timeFromUser) return ASK_FOR_TIME;
            try {
              const timezone = await resolveTimezone(ctx);
              return await createNote(
                { content, tags, remindAt },
                {
                  userId: ctx.userId,
                  timezone,
                  now: now(),
                  conversationId: ctx.conversationId ?? null,
                  deliveryEnabled: deliveryEnabled(),
                },
                repo
              );
            } catch (err) {
              return softFail(ctx, 'create_note', err);
            }
          },
        }),
        list_notes: tool({
          description: "List the user's notes, newest first. Optional text filter.",
          inputSchema: z.object({
            query: z.string().max(200).optional().describe('Only notes containing this text'),
            limit: z.number().int().min(1).max(50).optional(),
          }),
          execute: async ({ query, limit }) => {
            try {
              return await listNotes({ query, limit }, { userId: ctx.userId }, repo);
            } catch (err) {
              return softFail(ctx, 'list_notes', err);
            }
          },
        }),
        search_notes: tool({
          description:
            "Search the user's notes: notes containing EVERY word of query (in the text or as a tag; case and accents ignored), and/or with a tag. Use it for «¿qué anoté de…?».",
          inputSchema: z.object({
            query: z.string().max(200).optional().describe('Key words, e.g. «wifi oficina»'),
            tag: z.string().max(40).optional(),
            limit: z.number().int().min(1).max(50).optional(),
          }),
          execute: async (input) => {
            try {
              return await searchNotes(input, { userId: ctx.userId }, repo);
            } catch (err) {
              return softFail(ctx, 'search_notes', err);
            }
          },
        }),
        update_note: tool({
          description:
            "Edit one of the user's notes by id (from list_notes / search_notes): new content and/or tags (tags replaces them; addTags / removeTags adjust).",
          inputSchema: z.object({
            id: z.string().min(1).max(100),
            content: z.string().max(4000).optional().describe('The whole new text'),
            tags: z.array(z.string().max(40)).max(10).optional(),
            addTags: z.array(z.string().max(40)).max(10).optional(),
            removeTags: z.array(z.string().max(40)).max(10).optional(),
          }),
          execute: async (input) => {
            try {
              return await updateNote(input, { userId: ctx.userId }, repo);
            } catch (err) {
              return softFail(ctx, 'update_note', err);
            }
          },
        }),
        delete_note: tool({
          description: 'Delete one of the user’s notes by id.',
          inputSchema: z.object({
            id: z.string().min(1).max(100).describe('Note id (from list_notes)'),
          }),
          execute: async ({ id }) => {
            try {
              return await deleteNote({ id }, { userId: ctx.userId }, repo);
            } catch (err) {
              return softFail(ctx, 'delete_note', err);
            }
          },
        }),
      };
    },
  };
}

export const remindersModule = createRemindersModule();
export const notesModule = createNotesModule();
