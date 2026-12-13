/**
 * DEV-ONLY fixtures for the native assistant (see fixtures.ts): the agenda,
 * tasks and lists behind Pendientes (Hoy · Agenda · Tareas · Listas) and the
 * bell «Hoy», plus a mesa (`/c/demo-agenda`) with the agenda cards. Days are
 * relative to the real today so the captures always look current. Return
 * undefined to let the next responder answer.
 */
import { addDays, localDayKey } from '../lib/agenda-format';
import { birthdaysOn } from './fixtures-contacts';

const TZ = 'America/Guayaquil';
const today = localDayKey();
const weekdayOf = (day: string) => (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7; // 0 = Mon

interface Seed {
  id: string;
  title: string;
  /** Days from today (one-off), or weekdays (0 = Mon) for weekly events. */
  offset?: number;
  weekdays?: number[];
  time?: string;
  minutes?: number;
  location?: string;
  allDay?: boolean;
}

const EVENTS: Seed[] = [
  {
    id: 'ev-team',
    title: 'Reunión de equipo',
    weekdays: [0],
    time: '09:00',
    minutes: 60,
    location: 'Sala 2',
  },
  { id: 'ev-yoga', title: 'Clase de yoga', weekdays: [1, 3], time: '19:00', minutes: 60 },
  {
    id: 'ev-supplier',
    title: 'Llamada con el proveedor',
    offset: 0,
    time: '15:00',
    minutes: 45,
    location: 'Oficina',
  },
  {
    id: 'ev-dentist',
    title: 'Dentista',
    offset: 2,
    time: '10:30',
    minutes: 30,
    location: 'Clínica Norte',
  },
  { id: 'ev-lucia', title: 'Almuerzo con Lucía', offset: 1, time: '13:00', minutes: 90 },
  { id: 'ev-holiday', title: 'Feriado', offset: 5, allDay: true },
  { id: 'ev-review', title: 'Revisión trimestral', offset: 9, time: '11:00', minutes: 60 },
];

function iso(day: string, time: string, plusMin = 0): string {
  const d = new Date(`${day}T${time}:00-05:00`);
  return new Date(d.getTime() + plusMin * 60_000).toISOString();
}

function local(day: string, time: string, plusMin = 0): string {
  const [h, m] = time.split(':').map(Number);
  const total = h! * 60 + m! + plusMin;
  return `${day} ${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function occurrence(e: Seed, day: string) {
  const allDay = Boolean(e.allDay);
  const time = e.time ?? '00:00';
  return {
    id: e.id,
    title: e.title,
    start: iso(day, time),
    end: allDay ? null : iso(day, time, e.minutes ?? 60),
    startLocal: allDay ? day : local(day, time),
    endLocal: allDay ? null : local(day, time, e.minutes ?? 60),
    day,
    allDay,
    timezone: TZ,
    location: e.location ?? null,
    notes: null,
    repeat: e.weekdays
      ? {
          freq: 'weekly',
          interval: 1,
          byDay: e.weekdays.map((w) => ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'][w]),
        }
      : null,
    recurring: Boolean(e.weekdays),
    alertsMin: allDay ? [] : [10],
    occurrenceStart: iso(day, time),
    moved: false,
    source: 'native',
  };
}

const LISTS = [
  { id: 'list-compras', name: 'Compras' },
  { id: 'list-lecturas', name: 'Lecturas' },
  { id: 'list-trabajo', name: 'Trabajo' },
];

function task(
  id: string,
  title: string,
  opts: { offset?: number; list?: string; done?: boolean; time?: string } = {}
) {
  const list = LISTS.find((l) => l.id === opts.list) ?? null;
  const day = opts.offset === undefined ? null : addDays(today, opts.offset);
  return {
    id,
    title,
    notes: null,
    list,
    parentId: null,
    due: day ? iso(day, opts.time ?? '00:00') : null,
    dueLocal: day ? (opts.time ? local(day, opts.time) : day) : null,
    dueAllDay: Boolean(day && !opts.time),
    priority: 0,
    status: opts.done ? 'done' : 'pending',
    completedAt: opts.done ? new Date().toISOString() : null,
    overdue: opts.offset !== undefined && opts.offset < 0 && !opts.done,
  };
}

const TASKS = [
  task('t-invoice', 'Enviar la factura a Lucía', { offset: 0, list: 'list-trabajo' }),
  task('t-domain', 'Renovar el dominio', { offset: -2 }),
  task('t-gift', 'Comprar el regalo de Ana', { offset: 3 }),
  task('t-report', 'Preparar el informe mensual', { offset: 6, list: 'list-trabajo' }),
  task('t-bread', 'Pan', { list: 'list-compras' }),
  task('t-coffee', 'Café', { list: 'list-compras' }),
  task('t-milk', 'Leche', { list: 'list-compras', done: true }),
  task('t-dune', 'Dune', { list: 'list-lecturas' }),
  task('t-plants', 'Regar las plantas', {}),
];

function reminder(id: string, text: string, day: string, time: string, daily = false) {
  return {
    id,
    text,
    dueAt: iso(day, time),
    dueAtLocal: local(day, time),
    timezone: TZ,
    status: 'pending',
    repeat: daily ? { freq: 'daily', interval: 1 } : null,
    snoozedUntil: null,
  };
}

function agendaRange(from: string, to: string, empty: boolean) {
  const days = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    if (empty) continue;
    const offset = Math.round(
      (Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000
    );
    const events = EVENTS.filter((e) =>
      e.weekdays ? e.weekdays.includes(weekdayOf(day)) : e.offset === offset
    )
      .map((e) => occurrence(e, day))
      .sort(
        (a, b) => Number(b.allDay) - Number(a.allDay) || a.startLocal.localeCompare(b.startLocal)
      );
    const tasks = TASKS.filter(
      (t) => t.status === 'pending' && t.dueLocal?.slice(0, 10) === day && !t.overdue
    );
    const reminders = [
      ...(offset >= 0
        ? [reminder(`rem-pill-${day}`, 'Tomar la pastilla', day, '21:00', true)]
        : []),
      ...(offset === 0 ? [reminder('rem-internet', 'Pagar el Internet', day, '16:00')] : []),
    ].sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    const birthdays = birthdaysOn(day);
    if (events.length + tasks.length + reminders.length + birthdays.length)
      days.push({ day, events, tasks, reminders, birthdays });
  }
  return {
    status: 'ok',
    from,
    to,
    timezone: TZ,
    days,
    overdueTasks: !empty && from <= today && today <= to ? TASKS.filter((t) => t.overdue) : [],
  };
}

function param(path: string, key: string): string | null {
  return new URLSearchParams(path.split('?')[1] ?? '').get(key);
}

export function respondAgenda(path: string, scenario: string): unknown {
  const empty = scenario === 'empty';
  if (path.startsWith('/assistant/agenda')) {
    const from = param(path, 'from') ?? today;
    return agendaRange(from, param(path, 'to') ?? from, empty);
  }
  if (path.startsWith('/assistant/tasks')) {
    if (empty) return { items: [] };
    const status = param(path, 'status') ?? 'pending';
    const listId = param(path, 'listId');
    return {
      items: TASKS.filter(
        (t) => (status === 'all' || t.status === status) && (!listId || t.list?.id === listId)
      ),
    };
  }
  if (path.startsWith('/assistant/lists'))
    return {
      lists: empty
        ? []
        : LISTS.map((l) => ({
            ...l,
            pending: TASKS.filter((t) => t.list?.id === l.id && t.status === 'pending').length,
            done: TASKS.filter((t) => t.list?.id === l.id && t.status === 'done').length,
          })),
    };
  if (/^\/conversations\/demo-agenda(\?|$)/.test(path)) return AGENDA_CONVERSATION;
  return undefined;
}

const monday = addDays(today, (7 - weekdayOf(today)) % 7 || 7);
const team = occurrence(EVENTS[0]!, monday);
const yoga = EVENTS[1]!;

export const AGENDA_CONVERSATION = {
  id: 'demo-agenda',
  title: 'Mi semana',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    {
      id: 'g1',
      role: 'user',
      content:
        '¿Qué tengo hoy? Y agenda todos los lunes a las 9 la reunión de equipo, y agrega pan, leche y café a compras.',
    },
    {
      id: 'g2',
      role: 'assistant',
      content:
        'Hoy tienes la **llamada con el proveedor** a las 15:00, el recordatorio de pagar el Internet a las 16:00 y enviar la factura a Lucía. Agendé la reunión de equipo cada lunes a las 09:00 y agregué tres cosas a Compras.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: [
        {
          name: 'agenda_list',
          args: { from: today },
          result: agendaRange(today, today, false),
        },
        {
          name: 'agenda_create_event',
          args: {
            title: 'Reunión de equipo',
            start: `${monday}T09:00`,
            durationMinutes: 60,
            repeat: { freq: 'weekly', byDay: ['MO'] },
            timeFromUser: true,
          },
          result: { status: 'created', event: team },
        },
        {
          name: 'task_add',
          args: {
            items: [{ title: 'pan' }, { title: 'leche' }, { title: 'café' }],
            list: 'compras',
          },
          result: {
            status: 'created',
            list: { id: 'list-compras', name: 'Compras', created: true },
            tasks: [
              task('t-bread', 'Pan', { list: 'list-compras' }),
              task('t-milk', 'Leche', { list: 'list-compras', done: true }),
              task('t-coffee', 'Café', { list: 'list-compras' }),
            ],
          },
        },
      ],
    },
    { id: 'g3', role: 'user', content: 'Borra la clase de yoga, ya no voy.' },
    {
      id: 'g4',
      role: 'assistant',
      content: 'Necesito tu confirmación para borrar todas las clases de yoga.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: [
        {
          name: 'agenda_cancel_event',
          args: { id: yoga.id, scope: 'series' },
          events: [
            {
              name: 'approval.request',
              data: {
                toolName: 'agenda_cancel_event',
                callId: 'demo-approval-yoga',
                conversationId: 'demo-agenda',
                server: '',
                tool: 'agenda_cancel_event',
                destructive: true,
                argsSummary: '«Clase de yoga» (cada martes y jueves, 19:00)',
              },
            },
          ],
        },
      ],
    },
  ],
};
