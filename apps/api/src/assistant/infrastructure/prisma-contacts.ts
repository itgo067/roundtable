import type { PrismaClient } from '@chat/db';
import { NO_YEAR, parseBirthday, type Contact, type ContactsRepository } from '../domain/contacts';

/**
 * Prisma adapter for contacts. Every query filters by `userId`; mutations use
 * `updateMany` / `deleteMany` with `{ id, userId }` (a foreign id is a no-op)
 * and re-read the row scoped the same way. The birthday is a DATE column: an
 * unknown year is stored as `NO_YEAR` (1604) and read back as `--MM-DD`.
 */

type ContactsPrisma = Pick<PrismaClient, 'contact' | '$transaction'>;

type Row = Omit<Contact, 'birthday'> & { birthday: Date | null };

/** `YYYY-MM-DD` / `--MM-DD` → the DATE value (UTC midnight). */
export function birthdayToDate(birthday: string | null | undefined): Date | null {
  const canonical = parseBirthday(birthday);
  if (!canonical) return null;
  const iso = canonical.startsWith('--') ? `${NO_YEAR}${canonical.slice(1)}` : canonical;
  return new Date(`${iso}T00:00:00.000Z`);
}

/** DATE value → `YYYY-MM-DD` / `--MM-DD`. */
export function birthdayFromDate(date: Date | null): string | null {
  if (!date) return null;
  return parseBirthday(date.toISOString().slice(0, 10));
}

const fromRow = (row: Row): Contact => ({ ...row, birthday: birthdayFromDate(row.birthday) });

const SELECT = {
  id: true,
  userId: true,
  name: true,
  aliases: true,
  phones: true,
  emails: true,
  birthday: true,
  notes: true,
  conversationId: true,
  createdAt: true,
} as const;

export function createPrismaContactsRepository(prisma: ContactsPrisma): ContactsRepository {
  const read = async (userId: string, id: string) => {
    const row = await prisma.contact.findFirst({ where: { id, userId }, select: SELECT });
    return row ? fromRow(row) : null;
  };
  return {
    async create(input) {
      const row = await prisma.contact.create({
        data: { ...input, birthday: birthdayToDate(input.birthday) },
        select: SELECT,
      });
      return fromRow(row);
    },

    async createMany(inputs) {
      if (inputs.length === 0) return 0;
      const res = await prisma.contact.createMany({
        data: inputs.map((input) => ({ ...input, birthday: birthdayToDate(input.birthday) })),
      });
      return res.count;
    },

    get: read,

    async getMany(userId, ids) {
      if (ids.length === 0) return [];
      const rows = await prisma.contact.findMany({
        where: { userId, id: { in: [...ids] } },
        select: SELECT,
      });
      return rows.map(fromRow);
    },

    async list(userId, limit) {
      const rows = await prisma.contact.findMany({
        where: { userId },
        orderBy: { name: 'asc' },
        take: limit,
        select: SELECT,
      });
      return rows.map(fromRow);
    },

    async withBirthdays(userId) {
      const rows = await prisma.contact.findMany({
        where: { userId, birthday: { not: null } },
        select: SELECT,
      });
      return rows.map(fromRow);
    },

    async update(userId, id, patch) {
      const { birthday, ...rest } = patch;
      const res = await prisma.contact.updateMany({
        where: { id, userId },
        data: {
          ...rest,
          ...(birthday !== undefined ? { birthday: birthdayToDate(birthday) } : {}),
        },
      });
      if (res.count === 0) return null;
      return read(userId, id);
    },

    async delete(userId, id) {
      const res = await prisma.contact.deleteMany({ where: { id, userId } });
      return res.count > 0;
    },
  };
}
