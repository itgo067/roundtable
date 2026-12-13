/**
 * Native assistant, phase 2: the user's contacts (openspec/changes/native-assistant).
 *
 * A contact is a person the user talks about («llama a Marta»): name, aliases,
 * phones, emails, an optional birthday and free notes. Birthdays are plain
 * calendar dates: `YYYY-MM-DD` when the year is known, `--MM-DD` when it is
 * not (the vCard 4 form). The database keeps a DATE; an unknown year is stored
 * as year 1604 (the convention Apple Contacts uses in vCards, `NO_YEAR`).
 *
 * Multi-tenant rule (same as ./types.ts): every port method takes the
 * `userId` and the adapters MUST filter by it; a foreign id behaves exactly
 * like a missing one.
 */

/** Year stored for a birthday whose year is unknown (Apple's vCard convention). */
export const NO_YEAR = 1604;
export const MAX_CONTACT_NAME = 200;
export const MAX_CONTACT_NOTES = 4000;
export const MAX_CONTACT_VALUES = 10;
export const MAX_CONTACT_VALUE = 200;

export interface Contact {
  id: string;
  userId: string;
  name: string;
  aliases: string[];
  phones: string[];
  emails: string[];
  /** `YYYY-MM-DD`, `--MM-DD` (year unknown) or null. */
  birthday: string | null;
  notes: string | null;
  /** Mesa it was created from (never set for incognito). */
  conversationId: string | null;
  createdAt: Date;
}

export type NewContact = Pick<
  Contact,
  'userId' | 'name' | 'aliases' | 'phones' | 'emails' | 'birthday' | 'notes' | 'conversationId'
>;

export type ContactPatch = Partial<
  Pick<Contact, 'name' | 'aliases' | 'phones' | 'emails' | 'birthday' | 'notes'>
>;

export interface ContactsRepository {
  create(input: NewContact): Promise<Contact>;
  /** Several at once (import), all or nothing. */
  createMany(inputs: readonly NewContact[]): Promise<number>;
  get(userId: string, id: string): Promise<Contact | null>;
  getMany(userId: string, ids: readonly string[]): Promise<Contact[]>;
  /** Every contact of the user, by name (the lists are small: a person's address book). */
  list(userId: string, limit: number): Promise<Contact[]>;
  /** Contacts with a birthday. */
  withBirthdays(userId: string): Promise<Contact[]>;
  /** Null when the contact is not the user's. */
  update(userId: string, id: string, patch: ContactPatch): Promise<Contact | null>;
  /** False when the contact is not the user's. */
  delete(userId: string, id: string): Promise<boolean>;
}

/** Lower case, no accents, single spaces: «  Martá  PÉREZ » → «marta perez». */
export function normalizeName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}@.+]+/gu, ' ')
    .trim();
}

const digits = (v: string) => v.replace(/\D+/g, '');

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Parses a birthday as the user or a file gives it: `YYYY-MM-DD`,
 * `YYYYMMDD`, `--MM-DD`, `--MMDD`, `MM-DD`, or a stored 1604 date. Returns
 * the canonical form (`YYYY-MM-DD` / `--MM-DD`) or null when it is not a date.
 */
export function parseBirthday(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  let y: number | null = null;
  let m: number;
  let d: number;
  let match = /^(\d{4})-?(\d{2})-?(\d{2})(?:T.*)?$/.exec(v);
  if (match) {
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
  } else if ((match = /^(?:--)?(\d{2})-?(\d{2})$/.exec(v))) {
    m = Number(match[1]);
    d = Number(match[2]);
  } else return null;
  if (y === NO_YEAR) y = null;
  if (m < 1 || m > 12 || d < 1 || d > DAYS_IN_MONTH[m - 1]!) return null;
  if (y !== null && (y < 1800 || y > 2200)) return null;
  if (y !== null && m === 2 && d === 29 && !isLeap(y)) return null;
  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return y === null ? `--${mm}-${dd}` : `${y}-${mm}-${dd}`;
}

/** Month, day and (when known) year of a canonical birthday. */
export function birthdayParts(
  birthday: string | null
): { year: number | null; month: number; day: number } | null {
  const canonical = parseBirthday(birthday);
  if (!canonical) return null;
  if (canonical.startsWith('--'))
    return { year: null, month: Number(canonical.slice(2, 4)), day: Number(canonical.slice(5, 7)) };
  return {
    year: Number(canonical.slice(0, 4)),
    month: Number(canonical.slice(5, 7)),
    day: Number(canonical.slice(8, 10)),
  };
}

/**
 * The local day (`YYYY-MM-DD`) of the birthday in `year`. A 29 February
 * birthday falls on 28 February in common years.
 */
export function birthdayInYear(birthday: string | null, year: number): string | null {
  const p = birthdayParts(birthday);
  if (!p) return null;
  const day = p.month === 2 && p.day === 29 && !isLeap(year) ? 28 : p.day;
  return `${year}-${String(p.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Birthdays falling between two local days (inclusive), with the age turned when known. */
export function birthdaysBetween<C extends Pick<Contact, 'birthday'>>(
  contacts: readonly C[],
  from: string,
  to: string
): Array<{ contact: C; day: string; age: number | null }> {
  const out: Array<{ contact: C; day: string; age: number | null }> = [];
  const first = Number(from.slice(0, 4));
  const last = Number(to.slice(0, 4));
  for (const contact of contacts) {
    const p = birthdayParts(contact.birthday);
    if (!p) continue;
    for (let year = first; year <= last; year++) {
      const day = birthdayInYear(contact.birthday, year);
      if (!day || day < from || day > to) continue;
      const age = p.year !== null && year > p.year ? year - p.year : null;
      out.push({ contact, day, age });
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

export type MatchKind = 'exact' | 'alias' | 'first' | 'partial' | 'contact';

/**
 * How well a contact answers «Marta» / «la jefa» / «0991234567» / an email:
 * exact name, alias, first name (or any whole word of the name), a prefix or
 * substring of the name, or a phone / email. Null when it does not match.
 * Accents and case never matter.
 */
export function matchContact(
  contact: Pick<Contact, 'name' | 'aliases' | 'phones' | 'emails'>,
  query: string
): MatchKind | null {
  const q = normalizeName(query);
  if (!q) return null;
  const name = normalizeName(contact.name);
  if (name === q) return 'exact';
  if (contact.aliases.some((a) => normalizeName(a) === q)) return 'alias';
  const words = name.split(' ');
  const qWords = q.split(' ');
  if (qWords.every((w) => words.includes(w))) return 'first';
  if (
    name.startsWith(q) ||
    words.some((w) => w.startsWith(q)) ||
    contact.aliases.some((a) => normalizeName(a).startsWith(q))
  )
    return 'partial';
  const qDigits = digits(query);
  if (qDigits.length >= 6 && contact.phones.some((p) => digits(p).endsWith(qDigits)))
    return 'contact';
  if (q.includes('@') && contact.emails.some((e) => e.toLowerCase() === query.trim().toLowerCase()))
    return 'contact';
  return null;
}

const RANK: Record<MatchKind, number> = { exact: 0, alias: 1, contact: 1, first: 2, partial: 3 };

/**
 * Contacts matching `query`, best first. When some match exactly (name or
 * alias, or a phone / email), only those are returned: «Marta Pérez» never
 * also brings «Marta Gil».
 */
export function findMatches<C extends Pick<Contact, 'name' | 'aliases' | 'phones' | 'emails'>>(
  contacts: readonly C[],
  query: string
): Array<{ contact: C; match: MatchKind }> {
  const hits = contacts
    .map((contact) => ({ contact, match: matchContact(contact, query) }))
    .filter((h): h is { contact: C; match: MatchKind } => h.match !== null)
    .sort(
      (a, b) => RANK[a.match] - RANK[b.match] || a.contact.name.localeCompare(b.contact.name, 'es')
    );
  const best = hits[0] ? RANK[hits[0].match] : Infinity;
  return best <= 1 ? hits.filter((h) => RANK[h.match] <= 1) : hits;
}

/** Trims, drops empties and duplicates (case-insensitive), caps count and length. */
export function cleanValues(values: readonly string[] | undefined | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values ?? []) {
    const v = String(raw ?? '')
      .trim()
      .slice(0, MAX_CONTACT_VALUE);
    const key = v.toLowerCase();
    if (!v || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
    if (out.length >= MAX_CONTACT_VALUES) break;
  }
  return out;
}
