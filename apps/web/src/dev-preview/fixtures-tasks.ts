/**
 * DEV-ONLY fixtures for the tasks screens (see fixtures.ts): Pendientes
 * (reminders, notes, daily briefing) and the notifications inbox. Return
 * undefined to let the next responder answer.
 */
const now = Date.now();
const at = (min: number) => new Date(now + min * 60_000).toISOString();

/** The API's own format: `YYYY-MM-DD HH:mm` in the reminder's zone (here the browser's). */
function local(min: number): string {
  const d = new Date(now + min * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function reminder(id: string, text: string, inMin: number, status = 'pending') {
  return {
    id,
    text,
    dueAt: at(inMin),
    dueAtLocal: local(inMin),
    timezone: 'America/Guayaquil',
    status,
  };
}

const REMINDERS = [
  reminder('r1', 'Enviar la propuesta a Lucía', -95),
  reminder('r2', 'Pagar el Internet', 60 * 26),
  reminder('r3', 'Llamar al contador por la declaración', 60 * 50),
  reminder('r4', 'Revisar el plan de lanzamiento con el equipo', 60 * 24 * 4),
  reminder('r5', 'Renovar el dominio', -60 * 30, 'delivered'),
  reminder('r6', 'Reunión con Andrés', -60 * 72, 'cancelled'),
];

const NOTES = [
  {
    id: 'n1',
    content: 'El endpoint de facturación necesita el token del sandbox, no el de producción.',
    createdAt: at(-40),
    reminderId: null,
    tags: ['trabajo', 'api'],
  },
  {
    id: 'n-wifi',
    content: 'Clave del wifi de la oficina: R8e-2027',
    createdAt: at(-60 * 24 * 20),
    updatedAt: at(-30),
    reminderId: null,
    tags: ['oficina', 'wifi'],
  },
  {
    id: 'n2',
    content:
      'Ideas para el nombre del podcast: «Mesa redonda», «Entre modelos», «Lo decidimos juntos».',
    createdAt: at(-60 * 26),
    reminderId: null,
    tags: ['ideas'],
  },
  {
    id: 'n3',
    content: 'Lucía prefiere recibir la propuesta en PDF y con precios en dólares.',
    createdAt: at(-60 * 50),
    reminderId: 'r1',
  },
];

const NOTIFICATIONS = [
  {
    id: 'm1',
    kind: 'reminder',
    title: 'Recordatorio',
    body: 'Enviar la propuesta a Lucía',
    reminderId: 'r1',
    conversationId: null,
    readAt: null,
    createdAt: at(-95),
  },
  {
    id: 'm2',
    kind: 'briefing',
    title: 'Tu resumen del día',
    body: '3 recordatorios hoy y 2 notas nuevas.',
    reminderId: null,
    conversationId: 'demo-research',
    readAt: null,
    createdAt: at(-60 * 7),
  },
  {
    id: 'm3',
    kind: 'reminder',
    title: 'Recordatorio',
    body: 'Renovar el dominio',
    reminderId: 'r5',
    conversationId: null,
    readAt: at(-60 * 29),
    createdAt: at(-60 * 30),
  },
];

export function respondTasks(path: string, scenario: string): unknown {
  const empty = scenario === 'empty';
  if (path.startsWith('/assistant/status')) return { deliveryEnabled: true };
  if (path.startsWith('/assistant/reminders')) return { items: empty ? [] : REMINDERS };
  if (path.startsWith('/assistant/notes')) return { items: empty ? [] : NOTES };
  if (path.startsWith('/assistant/briefing'))
    return {
      enabled: !empty,
      time: '07:30',
      timezone: 'America/Guayaquil',
      providerId: null,
      modelId: null,
      lastSentDay: empty ? null : new Date(now - 86_400_000).toISOString().slice(0, 10),
      lastError: null,
      deliveryEnabled: true,
    };
  if (path.startsWith('/assistant/notifications/unread-count')) return { count: empty ? 0 : 2 };
  if (path.startsWith('/assistant/notifications'))
    return empty ? { items: [], unreadCount: 0 } : { items: NOTIFICATIONS, unreadCount: 2 };
  return undefined;
}
