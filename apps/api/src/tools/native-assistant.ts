import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import {
  cancelEvent,
  createEvent,
  findFreeSlots,
  listAgenda,
  updateEvent,
} from '../assistant/application/agenda';
import {
  addTasks,
  completeTasks,
  listLists,
  listTasks,
  updateTask,
} from '../assistant/application/todo';
import type { AgendaRepository, TodoRepository } from '../assistant/domain/agenda-types';
import { WEEKDAYS } from '../assistant/domain/recurrence';
import type { TasksRepository } from '../assistant/domain/types';
import type { ContactsRepository } from '../assistant/domain/contacts';
import { createPrismaContactsRepository } from '../assistant/infrastructure/prisma-contacts';
import { CONTACTS_CAPABILITY } from './contacts';
import {
  createPrismaAgendaRepository,
  createPrismaTodoRepository,
} from '../assistant/infrastructure/prisma-agenda';
import { createPrismaTasksRepository } from '../assistant/infrastructure/prisma-repositories';
import { APPROVAL_TIMEOUT_MS, openApproval, type ApprovalOutcome } from '../lib/mcp/approvals';
import { resolveTimezone } from './assistant-tasks';
import type { PromptContributor } from './prompt';
import type { ToolContext, ToolModule } from './types';

/**
 * The native assistant: the user's own agenda, tasks and lists, stored in
 * Roundtable and always available (no Google or other account needed). See
 * openspec/changes/native-assistant and docs/agent-tools.md.
 *
 * Two modules, single-model chats only (Council voices / Mixin candidates run
 * in parallel and would each write the same event): `agenda` (list, create,
 * update, cancel, free slots) and `tasks` (add, list, complete, update; lists
 * by name). Every call acts for `ctx.userId` only. Deleting a whole recurring
 * series waits for the user's Permitir / Denegar (same per-call approval as
 * MCP tools, lib/mcp/approvals.ts).
 */

export interface NativeAssistantDeps {
  agenda?: (ctx: ToolContext) => AgendaRepository;
  todo?: (ctx: ToolContext) => TodoRepository;
  reminders?: (ctx: ToolContext) => TasksRepository;
  /** Contacts (birthdays in `agenda_list`). */
  contacts?: (ctx: ToolContext) => ContactsRepository;
  now?: () => Date;
}

export const AGENDA_CAPABILITY = '- `agenda_list`';

export const NATIVE_TOOL_NAMES = [
  'agenda_list',
  'agenda_create_event',
  'agenda_update_event',
  'agenda_cancel_event',
  'agenda_free_slots',
  'task_add',
  'task_list',
  'task_complete',
  'task_update',
] as const;

const repeatSchema = z
  .object({
    freq: z.enum(['daily', 'weekly', 'monthly', 'yearly']),
    interval: z.number().int().min(1).max(365).optional().describe('Every N periods (default 1)'),
    byDay: z
      .array(z.enum(WEEKDAYS))
      .optional()
      .describe('Weekly: weekdays, e.g. ["MO","WE"]; omit to repeat on the start weekday'),
    byMonthDay: z
      .array(z.number().int().min(-31).max(31))
      .optional()
      .describe('Monthly: days of the month (-1 = last day); omit for the start day'),
    until: z.string().max(10).optional().describe('Last day YYYY-MM-DD (inclusive)'),
    count: z.number().int().min(1).max(1000).optional().describe('Number of occurrences'),
  })
  .describe('Repetition. Omit for a one-time item. Use either until or count, not both.');

const TIME_FROM_USER =
  'true ONLY if the user stated (or confirmed) the day and the exact start time in this conversation (for all-day events: the day). If you would have to assume any part, set false and ask the user with ask_user instead.';

const ASK_FOR_TIME = {
  status: 'needs_clarification' as const,
  message:
    'Not saved: the user did not state the day and exact time. Do not assume one. Ask the user with ask_user (offer a few time options), then call again.',
};

const LOCAL_TIME =
  "Local date-time in the user's timezone, YYYY-MM-DDTHH:mm, resolved from the current date in the system context.";

const OCCURRENCE =
  'For scope "one" on a recurring event: the local day YYYY-MM-DD of that occurrence, or its occurrenceStart from agenda_list.';

function softFail(ctx: ToolContext, name: string, err: unknown, what: string) {
  ctx.logger.error({ tool: name, err: String(err) }, `${name}: execute failed`);
  return { status: 'error' as const, error: `${what} is temporarily unavailable.` };
}

const DENIED: Record<Exclude<ApprovalOutcome, 'allowed'>, string> = {
  denied: 'The user denied deleting this recurring series. Nothing was deleted.',
  expired: 'No answer before the approval request expired. Nothing was deleted.',
};

/**
 * Asks the user to approve deleting a whole series (Permitir / Denegar card).
 * Without a live stream there is nobody to ask, so it is never approved.
 */
async function approveSeriesDeletion(
  ctx: ToolContext,
  summary: string,
  signal: AbortSignal
): Promise<ApprovalOutcome | 'unavailable' | 'busy'> {
  if (!ctx.interactive) return 'unavailable';
  const request = openApproval({ userId: ctx.userId, conversationId: ctx.conversationId, signal });
  if (!request) return 'busy';
  const base = { toolName: 'agenda_cancel_event', callId: request.callId };
  ctx.emit({
    name: 'approval.request',
    data: {
      ...base,
      conversationId: ctx.conversationId ?? null,
      server: '',
      tool: 'agenda_cancel_event',
      destructive: true,
      argsSummary: summary,
    },
  });
  const outcome = await request.outcome;
  ctx.emit({ name: 'approval.resolved', data: { ...base, outcome } });
  return signal.aborted && outcome === 'allowed' ? 'denied' : outcome;
}

export function createAgendaModule(deps: NativeAssistantDeps = {}): ToolModule {
  const agendaFor = deps.agenda ?? ((ctx) => createPrismaAgendaRepository(ctx.prisma));
  const todoFor = deps.todo ?? ((ctx) => createPrismaTodoRepository(ctx.prisma));
  const remindersFor = deps.reminders ?? ((ctx) => createPrismaTasksRepository(ctx.prisma));
  const contactsFor = deps.contacts ?? ((ctx) => createPrismaContactsRepository(ctx.prisma));
  const now = deps.now ?? (() => new Date());
  return {
    id: 'agenda',
    writes: true,
    toolNames: NATIVE_TOOL_NAMES.filter((n) => n.startsWith('agenda_')),
    modes: ['single'],
    // Deleting a series waits for the user's decision (approval card).
    timeoutMs: APPROVAL_TIMEOUT_MS + 30_000,
    guidance: {
      capability: `${AGENDA_CAPABILITY} / \`agenda_create_event\` / \`agenda_update_event\` / \`agenda_cancel_event\` / \`agenda_free_slots\`: la agenda propia del usuario en Roundtable (eventos con hora o de todo el día, repetición, avisos, huecos libres). \`agenda_list\` devuelve en una sola llamada eventos, tareas que vencen, recordatorios y cumpleaños por día.`,
    },
    create(ctx): ToolSet {
      const agenda = agendaFor(ctx);
      const base = async () => ({
        userId: ctx.userId,
        timezone: await resolveTimezone(ctx),
        now: now(),
        conversationId: ctx.conversationId ?? null,
      });
      return {
        agenda_list: tool({
          description:
            "Everything on the user's own agenda between two local days (inclusive): event occurrences, tasks due, reminders and contacts' birthdays, grouped by day, plus overdue tasks when the range includes today. One call answers «what do I have …?». Max 62 days.",
          inputSchema: z.object({
            from: z
              .string()
              .max(10)
              .optional()
              .describe('First local day YYYY-MM-DD (default today)'),
            to: z
              .string()
              .max(10)
              .optional()
              .describe('Last local day YYYY-MM-DD (default = from)'),
          }),
          execute: async (input) => {
            try {
              return await listAgenda(input, await base(), {
                agenda,
                todo: todoFor(ctx),
                reminders: remindersFor(ctx),
                contacts: contactsFor(ctx),
              });
            } catch (err) {
              return softFail(ctx, 'agenda_list', err, 'The agenda');
            }
          },
        }),
        agenda_create_event: tool({
          description:
            "Create an event in the user's own agenda. Never assume the day or time: ask with ask_user when missing. Returns status conflict (nothing saved) when it overlaps other events; then ask the user and retry with allowConflict if they keep both.",
          inputSchema: z.object({
            title: z.string().min(1).max(300),
            start: z.string().min(1).max(40).describe(`${LOCAL_TIME} For allDay: YYYY-MM-DD.`),
            end: z.string().max(40).optional().describe('Local end date-time (allDay: last day)'),
            durationMinutes: z.number().int().min(1).max(20160).optional(),
            allDay: z.boolean().optional(),
            location: z.string().max(300).optional(),
            notes: z.string().max(4000).optional(),
            repeat: repeatSchema.optional(),
            alertsMin: z
              .array(z.number().int().min(0).max(10080))
              .max(5)
              .optional()
              .describe('Minutes before to alert (default [10] for timed events; [] for none)'),
            allowConflict: z.boolean().optional(),
            timeFromUser: z.boolean().describe(TIME_FROM_USER),
          }),
          execute: async ({ timeFromUser, ...input }) => {
            if (!timeFromUser) return ASK_FOR_TIME;
            try {
              return await createEvent(input, await base(), agenda);
            } catch (err) {
              return softFail(ctx, 'agenda_create_event', err, 'The agenda');
            }
          },
        }),
        agenda_update_event: tool({
          description:
            'Move or edit an event (id from agenda_list). scope "one" changes a single occurrence of a recurring event (pass occurrence); "series" changes every occurrence. Only pass the fields that change.',
          inputSchema: z.object({
            id: z.string().min(1).max(100),
            scope: z.enum(['one', 'series']).default('one'),
            occurrence: z.string().max(40).optional().describe(OCCURRENCE),
            title: z.string().max(300).optional(),
            start: z.string().max(40).optional().describe(`New start. ${LOCAL_TIME}`),
            end: z.string().max(40).optional(),
            durationMinutes: z.number().int().min(1).max(20160).optional(),
            location: z.string().max(300).nullable().optional(),
            notes: z.string().max(4000).nullable().optional(),
            repeat: repeatSchema
              .nullable()
              .optional()
              .describe('Series only; null stops repeating'),
            alertsMin: z.array(z.number().int().min(0).max(10080)).max(5).optional(),
            allowConflict: z.boolean().optional(),
          }),
          execute: async (input) => {
            try {
              return await updateEvent(input, await base(), agenda);
            } catch (err) {
              return softFail(ctx, 'agenda_update_event', err, 'The agenda');
            }
          },
        }),
        agenda_cancel_event: tool({
          description:
            'Cancel an event (id from agenda_list). scope "one" skips a single occurrence of a recurring event (pass occurrence); "series" deletes every occurrence and asks the user for approval first.',
          inputSchema: z.object({
            id: z.string().min(1).max(100),
            scope: z.enum(['one', 'series']).default('one'),
            occurrence: z.string().max(40).optional().describe(OCCURRENCE),
          }),
          execute: async (input, options) => {
            try {
              const c = await base();
              const event = await agenda.getEvent(c.userId, input.id);
              if (
                event &&
                event.status !== 'cancelled' &&
                event.rrule &&
                input.scope === 'series'
              ) {
                const signal = options?.abortSignal
                  ? AbortSignal.any([ctx.abortSignal, options.abortSignal])
                  : ctx.abortSignal;
                const outcome = await approveSeriesDeletion(
                  ctx,
                  `«${event.title}» (${event.rrule})`,
                  signal
                );
                if (outcome === 'unavailable' || outcome === 'busy')
                  return {
                    status: 'denied',
                    denied: true,
                    message:
                      'Deleting a whole recurring series needs the user’s approval, which cannot be asked here. Nothing was deleted; offer to cancel a single occurrence instead.',
                  };
                if (outcome !== 'allowed')
                  return { status: 'denied', denied: true, message: DENIED[outcome] };
              }
              return await cancelEvent(input, c, agenda);
            } catch (err) {
              return softFail(ctx, 'agenda_cancel_event', err, 'The agenda');
            }
          },
        }),
        agenda_free_slots: tool({
          description:
            "Free time in the user's own agenda for a day (or up to 7 days), within working hours (default 08:00-18:00). All-day events do not block time.",
          inputSchema: z.object({
            day: z.string().max(10).describe('Local day YYYY-MM-DD'),
            to: z.string().max(10).optional().describe('Last day YYYY-MM-DD (max 7 days)'),
            minMinutes: z
              .number()
              .int()
              .min(5)
              .max(720)
              .optional()
              .describe('Shortest useful slot'),
            workStart: z.string().max(5).optional().describe('HH:mm, only if the user said so'),
            workEnd: z.string().max(5).optional().describe('HH:mm, only if the user said so'),
          }),
          execute: async (input) => {
            try {
              return await findFreeSlots(input, await base(), agenda);
            } catch (err) {
              return softFail(ctx, 'agenda_free_slots', err, 'The agenda');
            }
          },
        }),
      };
    },
  };
}

export function createTasksModule(deps: NativeAssistantDeps = {}): ToolModule {
  const todoFor = deps.todo ?? ((ctx) => createPrismaTodoRepository(ctx.prisma));
  const now = deps.now ?? (() => new Date());
  return {
    id: 'tasks',
    writes: true,
    toolNames: NATIVE_TOOL_NAMES.filter((n) => n.startsWith('task_')),
    modes: ['single'],
    guidance: {
      capability:
        '- `task_add` / `task_list` / `task_complete` / `task_update`: las tareas y listas propias del usuario («Compras», «Lecturas»…), con fecha límite opcional. Una lista se nombra por su nombre y se crea si no existe.',
    },
    create(ctx): ToolSet {
      const todo = todoFor(ctx);
      const base = async () => ({
        userId: ctx.userId,
        timezone: await resolveTimezone(ctx),
        now: now(),
        conversationId: ctx.conversationId ?? null,
      });
      return {
        task_add: tool({
          description:
            'Add one or more tasks (several in one call), optionally to a list by name (created when the user has no such list; ambiguous names return options to ask about) and with a due day (YYYY-MM-DD) or day and time.',
          inputSchema: z.object({
            items: z
              .array(
                z.object({
                  title: z.string().min(1).max(300),
                  notes: z.string().max(4000).optional(),
                  due: z
                    .string()
                    .max(40)
                    .optional()
                    .describe('YYYY-MM-DD, or YYYY-MM-DDTHH:mm local'),
                  priority: z.number().int().min(0).max(3).optional().describe('0 none … 3 high'),
                })
              )
              .min(1)
              .max(50),
            list: z.string().max(80).optional().describe('List name, e.g. «Compras»'),
            parentId: z.string().max(100).optional().describe('Make them subtasks of this task'),
          }),
          execute: async (input) => {
            try {
              return await addTasks(input, await base(), todo);
            } catch (err) {
              return softFail(ctx, 'task_add', err, 'The task list');
            }
          },
        }),
        task_list: tool({
          description:
            "The user's tasks (default: pending), optionally of one list or due today / this week / overdue, plus a summary of their lists.",
          inputSchema: z.object({
            list: z.string().max(80).optional(),
            status: z.enum(['pending', 'done', 'all']).optional(),
            due: z.enum(['today', 'week', 'overdue']).optional(),
            limit: z.number().int().min(1).max(200).optional(),
          }),
          execute: async (input) => {
            try {
              const c = await base();
              const [tasks, lists] = await Promise.all([
                listTasks(input, c, todo),
                listLists(c, todo),
              ]);
              return { ...tasks, lists: lists.lists };
            } catch (err) {
              return softFail(ctx, 'task_list', err, 'The task list');
            }
          },
        }),
        task_complete: tool({
          description: 'Mark tasks done by id (done false reopens them).',
          inputSchema: z.object({
            ids: z.array(z.string().min(1).max(100)).min(1).max(50),
            done: z.boolean().optional(),
          }),
          execute: async (input) => {
            try {
              return await completeTasks(input, await base(), todo);
            } catch (err) {
              return softFail(ctx, 'task_complete', err, 'The task list');
            }
          },
        }),
        task_update: tool({
          description:
            'Edit a task by id: title, notes, due (null clears it), priority, or move it to another list by name.',
          inputSchema: z.object({
            id: z.string().min(1).max(100),
            title: z.string().max(300).optional(),
            notes: z.string().max(4000).nullable().optional(),
            due: z.string().max(40).nullable().optional(),
            priority: z.number().int().min(0).max(3).optional(),
            list: z.string().max(80).optional(),
          }),
          execute: async (input) => {
            try {
              return await updateTask(input, await base(), todo);
            } catch (err) {
              return softFail(ctx, 'task_update', err, 'The task list');
            }
          },
        }),
      };
    },
  };
}

export const agendaModule = createAgendaModule();
export const tasksModule = createTasksModule();

/**
 * Behaviour of the native assistant (only when the agenda tools are active):
 * it IS the user's agenda; one call answers «¿qué tengo…?»; Google is never
 * brought up unless the user asks; missing details are asked with ask_user;
 * deleting a series asks for approval; confirmations are one line.
 */
export const nativeAssistantContributor: PromptContributor = {
  id: 'native-assistant',
  modes: ['single'],
  contribute: (ctx) => {
    if (!ctx.toolGuidance.some((g) => g.capability.startsWith(AGENDA_CAPABILITY))) return null;
    const contacts = ctx.toolGuidance.some((g) => g.capability.startsWith(CONTACTS_CAPABILITY));
    const notes = ctx.toolGuidance.some((g) => g.capability.includes('`search_notes`'));
    return [
      'Asistente personal (agenda, tareas, listas, recordatorios, notas y contactos propios del usuario, guardados en Roundtable):',
      '- Esta es tu agenda y la del usuario: funciona siempre, sin conectar nada. Nunca digas que no tienes agenda ni que no hay agenda local, y no menciones Google ni otros calendarios salvo que el usuario los nombre.',
      '- Para «¿qué tengo hoy / mañana / esta semana?» o «¿qué tengo pendiente?», haz UNA sola llamada a `agenda_list` con el rango de días y responde agrupando por día. No llames a otras herramientas de calendario para eso.',
      '- Para agendar usa `agenda_create_event`; para «recuérdame» usa `create_reminder`; para «agrega … a mi lista» usa `task_add` con todos los elementos en una sola llamada.',
      '- Si falta un dato (el día, la hora, cuál lista, cuál ocurrencia), pregúntalo con `ask_user` con opciones concretas; nunca lo supongas. Si una herramienta devuelve `options`, úsalas en `ask_user`.',
      '- Si `agenda_create_event` devuelve `conflict`, dilo en una línea y pregunta con `ask_user` si mantener ambos, mover o cancelar.',
      '- Para cancelar o mover una sola vez un evento que se repite usa `scope: "one"` con la fecha; borrar toda la serie (`scope: "series"`) pide la aprobación del usuario (Permitir / Denegar): no lo hagas si no lo pidió.',
      ...(contacts
        ? [
            '- Cuando nombre a una persona («llama a Marta», «el cumple de Luis»), búscala con `contact_find`; si hay varias que coinciden, pregunta cuál con `ask_user` usando sus nombres como opciones; si no existe, pregunta si guardarla con `contact_upsert`. Para un recordatorio sobre ella pasa `contact` en `create_reminder`. No inventes teléfonos ni fechas.',
          ]
        : []),
      ...(notes
        ? [
            '- Para «¿qué anoté de…?» usa `search_notes` con las palabras clave; para corregir una nota usa `update_note` con su id.',
          ]
        : []),
      '- Confirma en una sola línea lo que hiciste (qué, día y hora); la tarjeta ya muestra el detalle.',
    ].join('\n');
  },
};
