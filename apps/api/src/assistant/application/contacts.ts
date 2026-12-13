import {
  birthdayInYear,
  birthdayParts,
  birthdaysBetween,
  cleanValues,
  findMatches,
  MAX_CONTACT_NAME,
  MAX_CONTACT_NOTES,
  normalizeName,
  parseBirthday,
  type Contact,
  type ContactPatch,
  type ContactsRepository,
} from '../domain/contacts';
import { dayKey } from '../domain/time';

/**
 * Contacts use cases (phase 2 of openspec/changes/native-assistant): find,
 * resolve «Marta» to one person (or ask which one), create / edit and
 * delete. Shared by the agent tools and the REST routes; results are plain
 * JSON for the model and the cards.
 */

/** The whole address book is read at once; this caps a pathological one. */
export const MAX_CONTACTS_SCAN = 5000;

export interface ContactsCtx {
  userId: string;
  timezone: string;
  now: Date;
  /** Mesa of the turn; null in incognito and from Pendientes (never linked). */
  conversationId?: string | null;
}

export interface ContactView {
  id: string;
  name: string;
  aliases: string[];
  phones: string[];
  emails: string[];
  /** `YYYY-MM-DD` or `--MM-DD` (year unknown). */
  birthday: string | null;
  /** Local day of the next birthday (today counts), or null. */
  nextBirthday: string | null;
  /** Days until it (0 = today). */
  daysToBirthday: number | null;
  /** Age turned on the next birthday when the year is known. */
  turns: number | null;
  notes: string | null;
}

const dayNumber = (day: string) =>
  Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));

export function toContactView(c: Contact, ctx: Pick<ContactsCtx, 'timezone' | 'now'>): ContactView {
  const today = dayKey(ctx.now, ctx.timezone);
  const parts = birthdayParts(c.birthday);
  let nextBirthday: string | null = null;
  let turns: number | null = null;
  if (parts) {
    const year = Number(today.slice(0, 4));
    const thisYear = birthdayInYear(c.birthday, year)!;
    const y = thisYear >= today ? year : year + 1;
    nextBirthday = thisYear >= today ? thisYear : birthdayInYear(c.birthday, year + 1);
    turns = parts.year !== null && y > parts.year ? y - parts.year : null;
  }
  return {
    id: c.id,
    name: c.name,
    aliases: c.aliases,
    phones: c.phones,
    emails: c.emails,
    birthday: parseBirthday(c.birthday),
    nextBirthday,
    daysToBirthday: nextBirthday
      ? Math.round((dayNumber(nextBirthday) - dayNumber(today)) / 86_400_000)
      : null,
    turns,
    notes: c.notes,
  };
}

type Clarify = {
  status: 'needs_clarification';
  message: string;
  options?: string[];
  contacts?: ContactView[];
};
type NotFound = { status: 'not_found'; message: string };

export async function findContacts(
  input: { query?: string; limit?: number },
  ctx: ContactsCtx,
  repo: ContactsRepository
): Promise<{ status: 'ok'; contacts: ContactView[]; total: number }> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 20), 1), 200);
  const all = await repo.list(ctx.userId, MAX_CONTACTS_SCAN);
  const query = input.query?.trim() ?? '';
  const hits = query ? findMatches(all, query).map((h) => h.contact) : all;
  return {
    status: 'ok',
    contacts: hits.slice(0, limit).map((c) => toContactView(c, ctx)),
    total: hits.length,
  };
}

export type ResolveContactResult =
  | { status: 'found'; contact: Contact }
  | {
      status: 'ambiguous';
      message: string;
      options: string[];
      contacts: ContactView[];
    }
  | NotFound;

/**
 * «Marta» → one of the user's contacts. Several matches → `ambiguous` with
 * the names as `options` (the agent asks with ask_user); none → `not_found`.
 */
export async function resolveContact(
  query: string,
  ctx: ContactsCtx,
  repo: ContactsRepository
): Promise<ResolveContactResult> {
  const all = await repo.list(ctx.userId, MAX_CONTACTS_SCAN);
  const hits = findMatches(all, query);
  if (hits.length === 1) return { status: 'found', contact: hits[0]!.contact };
  if (hits.length === 0)
    return {
      status: 'not_found',
      message: `No contact matches «${query.trim()}». Ask the user whether to save this person as a contact (contact_upsert) or go on without linking one.`,
    };
  const views = hits.slice(0, 8).map((h) => toContactView(h.contact, ctx));
  return {
    status: 'ambiguous',
    message: `Several contacts match «${query.trim()}». Ask the user which one with ask_user (use these names as options), then call again with the full name or contactId.`,
    options: views.map((v) => v.name),
    contacts: views,
  };
}

export interface UpsertContactInput {
  id?: string;
  name?: string;
  aliases?: string[];
  addAliases?: string[];
  phones?: string[];
  addPhones?: string[];
  emails?: string[];
  addEmails?: string[];
  /** `YYYY-MM-DD`, `--MM-DD` / `MM-DD` (no year), or null to clear. */
  birthday?: string | null;
  notes?: string | null;
  /** Create even when a contact with the same name exists (a different person). */
  createNew?: boolean;
}

const cleanNotes = (v: string | null | undefined) => {
  const t = v?.trim();
  return t ? t.slice(0, MAX_CONTACT_NOTES) : null;
};

export async function upsertContact(
  input: UpsertContactInput,
  ctx: ContactsCtx,
  repo: ContactsRepository
): Promise<{ status: 'created' | 'updated'; contact: ContactView } | Clarify | NotFound> {
  const name = input.name?.trim().replace(/\s+/g, ' ');
  if (input.name !== undefined && (!name || name.length > MAX_CONTACT_NAME))
    return { status: 'needs_clarification', message: 'What is the person called?' };
  let birthday: string | null | undefined;
  if (input.birthday === null) birthday = null;
  else if (input.birthday !== undefined) {
    birthday = parseBirthday(input.birthday);
    if (!birthday)
      return {
        status: 'needs_clarification',
        message:
          'The birthday must be a real date: YYYY-MM-DD, or MM-DD when the year is unknown. Ask the user.',
      };
  }

  if (input.id) {
    const current = await repo.get(ctx.userId, input.id.trim());
    if (!current) return { status: 'not_found', message: 'No contact with that id for this user.' };
    const merge = (list: string[], replace?: string[], add?: string[]) =>
      cleanValues([...(replace ?? list), ...(add ?? [])]);
    const patch: ContactPatch = {
      ...(name ? { name } : {}),
      aliases: merge(current.aliases, input.aliases, input.addAliases),
      phones: merge(current.phones, input.phones, input.addPhones),
      emails: merge(current.emails, input.emails, input.addEmails),
      ...(birthday !== undefined ? { birthday } : {}),
      ...(input.notes !== undefined ? { notes: cleanNotes(input.notes) } : {}),
    };
    const saved = await repo.update(ctx.userId, current.id, patch);
    if (!saved) return { status: 'not_found', message: 'No contact with that id for this user.' };
    return { status: 'updated', contact: toContactView(saved, ctx) };
  }

  if (!name) return { status: 'needs_clarification', message: 'What is the person called?' };
  if (!input.createNew) {
    const all = await repo.list(ctx.userId, MAX_CONTACTS_SCAN);
    const same = all.filter((c) => normalizeName(c.name) === normalizeName(name));
    if (same.length > 0) {
      const views = same.map((c) => toContactView(c, ctx));
      return {
        status: 'needs_clarification',
        message: `A contact named «${name}» already exists. To change it, call again with its id; if it is a different person, ask the user and call again with createNew true.`,
        options: views.map((v) => v.name),
        contacts: views,
      };
    }
  }
  const saved = await repo.create({
    userId: ctx.userId,
    name,
    aliases: cleanValues([...(input.aliases ?? []), ...(input.addAliases ?? [])]),
    phones: cleanValues([...(input.phones ?? []), ...(input.addPhones ?? [])]),
    emails: cleanValues([...(input.emails ?? []), ...(input.addEmails ?? [])]),
    birthday: birthday ?? null,
    notes: cleanNotes(input.notes),
    conversationId: ctx.conversationId ?? null,
  });
  return { status: 'created', contact: toContactView(saved, ctx) };
}

export async function deleteContact(
  input: { id: string },
  ctx: Pick<ContactsCtx, 'userId'>,
  repo: ContactsRepository
): Promise<{ status: 'deleted'; id: string } | NotFound> {
  const id = (input.id ?? '').trim();
  return id && (await repo.delete(ctx.userId, id))
    ? { status: 'deleted', id }
    : { status: 'not_found', message: 'No contact with that id for this user.' };
}

/** Birthdays per local day between `from` and `to` (inclusive), for the agenda. */
export interface BirthdayView {
  contactId: string;
  name: string;
  day: string;
  /** Age turned that day when the year is known. */
  turns: number | null;
  phone: string | null;
}

export async function birthdaysInRange(
  from: string,
  to: string,
  ctx: Pick<ContactsCtx, 'userId'>,
  repo: ContactsRepository
): Promise<BirthdayView[]> {
  const people = await repo.withBirthdays(ctx.userId);
  return birthdaysBetween(people, from, to)
    .map(({ contact, day, age }) => ({
      contactId: contact.id,
      name: contact.name,
      day,
      turns: age,
      phone: contact.phones[0] ?? null,
    }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name, 'es'));
}
