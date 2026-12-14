/**
 * DEV-ONLY fixtures for the native assistant, phase 2 (see fixtures.ts):
 * Pendientes → Contactos, browser notifications (Ajustes → Preferencias) and
 * a mesa (`/c/demo-contacts`) with the «Contacto» card, a reminder about a
 * person and an edited note. Birthdays are relative to the real today so the
 * captures always look current. Return undefined to let the next responder
 * answer.
 */
import { addDays, localDayKey } from '../lib/agenda-format';

const today = localDayKey();

function contact(
  id: string,
  name: string,
  opts: {
    aliases?: string[];
    phones?: string[];
    emails?: string[];
    /** Days until the next birthday, and the year of birth when known. */
    birthdayIn?: number;
    born?: number;
    notes?: string;
  } = {}
) {
  const next = opts.birthdayIn === undefined ? null : addDays(today, opts.birthdayIn);
  const birthday = next ? `${opts.born ?? '-'}-${next.slice(5)}` : null;
  return {
    id,
    name,
    aliases: opts.aliases ?? [],
    phones: opts.phones ?? [],
    emails: opts.emails ?? [],
    birthday,
    nextBirthday: next,
    daysToBirthday: opts.birthdayIn ?? null,
    turns: next && opts.born ? Number(next.slice(0, 4)) - opts.born : null,
    notes: opts.notes ?? null,
  };
}

export const CONTACTS = [
  contact('c-marta', 'Marta Pérez', {
    aliases: ['la jefa'],
    phones: ['+593 99 123 4567'],
    emails: ['marta.perez@example.com'],
    birthdayIn: 3,
    born: 1990,
  }),
  contact('c-andres', 'Andrés Molina', {
    phones: ['+593 98 765 4321'],
    birthdayIn: 0,
    born: 1987,
    notes: 'Prefiere WhatsApp antes de las 18:00.',
  }),
  contact('c-lucia', 'Lucía Andrade', {
    emails: ['lucia@estudio-andrade.ec'],
    birthdayIn: 24,
  }),
  contact('c-marta-gil', 'Marta Gil', {
    phones: ['+34 600 123 456'],
    aliases: ['Marta de Madrid'],
  }),
  contact('c-pedro', 'Pedro Salazar', {
    phones: ['+593 2 245 6789'],
    emails: ['pedro.salazar@example.com'],
    birthdayIn: 140,
    born: 1979,
  }),
];

/** Birthdays of a day, for the agenda fixtures (Hoy, week, month). */
export function birthdaysOn(day: string) {
  return CONTACTS.filter((c) => c.nextBirthday === day).map((c) => ({
    contactId: c.id,
    name: c.name,
    day,
    turns: c.turns,
    phone: c.phones[0] ?? null,
  }));
}

function param(path: string, key: string): string | null {
  return new URLSearchParams(path.split('?')[1] ?? '').get(key);
}

const norm = (v: string) =>
  v
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();

export function respondContacts(path: string, scenario: string): unknown {
  const empty = scenario === 'empty';
  if (path.startsWith('/assistant/contacts')) {
    const q = norm(param(path, 'q') ?? '');
    const items = empty
      ? []
      : CONTACTS.filter(
          (c) =>
            !q ||
            norm(c.name).includes(q) ||
            c.aliases.some((a) => norm(a).includes(q)) ||
            c.phones.some((p) => p.replace(/\D/g, '').includes(q.replace(/\D/g, '') || '¬'))
        ).sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return { status: 'ok', contacts: items, total: items.length };
  }
  if (path.startsWith('/assistant/push'))
    return scenario === 'no-push'
      ? { configured: false, publicKey: null, subscriptions: 0 }
      : {
          configured: true,
          publicKey:
            'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
          subscriptions: 0,
        };
  if (/^\/conversations\/demo-contacts(\?|$)/.test(path)) return CONTACTS_CONVERSATION;
  return undefined;
}

const marta = CONTACTS[0]!;
const tomorrow = addDays(today, 1);

export const CONTACTS_CONVERSATION = {
  id: 'demo-contacts',
  title: 'Llamar a Marta',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    {
      id: 'k1',
      role: 'user',
      content:
        'Guarda a Marta Pérez, la jefa: 099 123 4567, marta.perez@example.com, cumple el ' +
        `${Number(marta.nextBirthday!.slice(8))} de este mes. Recuérdame llamarla mañana a las 10 ` +
        'y corrige mi nota del wifi: la clave nueva es R8e-2027.',
    },
    {
      id: 'k2',
      role: 'assistant',
      content:
        'Guardé a **Marta Pérez**, mañana a las 10:00 te aviso para llamarla y actualicé la nota del wifi.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: [
        {
          name: 'contact_find',
          args: { query: 'Marta Pérez' },
          result: { status: 'ok', contacts: [], total: 0 },
        },
        {
          name: 'contact_upsert',
          args: { name: 'Marta Pérez', phones: ['+593 99 123 4567'] },
          result: { status: 'created', contact: marta },
        },
        {
          name: 'create_reminder',
          args: { text: 'Llamar a Marta', when: `${tomorrow}T10:00`, contact: 'Marta Pérez' },
          result: {
            status: 'created',
            reminder: {
              id: 'r-marta',
              text: 'Llamar a Marta',
              dueAt: new Date(`${tomorrow}T15:00:00Z`).toISOString(),
              dueAtLocal: `${tomorrow} 10:00`,
              timezone: 'America/Guayaquil',
              status: 'pending',
              repeat: null,
              snoozedUntil: null,
              contact: {
                id: marta.id,
                name: marta.name,
                phone: marta.phones[0],
                email: marta.emails[0],
              },
            },
          },
        },
        {
          name: 'search_notes',
          args: { query: 'wifi' },
          result: {
            status: 'ok',
            items: [{ id: 'n-wifi', content: 'Clave del wifi de la oficina: R8e-2026' }],
          },
        },
        {
          name: 'update_note',
          args: { id: 'n-wifi', content: 'Clave del wifi de la oficina: R8e-2027' },
          result: {
            status: 'updated',
            note: {
              id: 'n-wifi',
              content: 'Clave del wifi de la oficina: R8e-2027',
              createdAt: new Date(Date.now() - 86_400_000 * 20).toISOString(),
              updatedAt: new Date().toISOString(),
              reminderId: null,
              tags: ['oficina', 'wifi'],
            },
            previous: 'Clave del wifi de la oficina: R8e-2026',
          },
        },
      ],
    },
  ],
};
