import type { Contact, ContactsRepository } from '../domain/contacts';

/** In-memory `ContactsRepository` for tests (honours the userId scoping). */
export function createMemoryContactsRepository(): ContactsRepository & { contacts: Contact[] } {
  const contacts: Contact[] = [];
  let seq = 0;
  const byName = (a: Contact, b: Contact) => a.name.localeCompare(b.name, 'es');
  return {
    contacts,
    async create(input) {
      const row: Contact = { ...input, id: `contact-${++seq}`, createdAt: new Date() };
      contacts.push(row);
      return { ...row };
    },
    async createMany(inputs) {
      for (const input of inputs) await this.create(input);
      return inputs.length;
    },
    async get(userId, id) {
      const row = contacts.find((c) => c.id === id && c.userId === userId);
      return row ? { ...row } : null;
    },
    async getMany(userId, ids) {
      return contacts
        .filter((c) => c.userId === userId && ids.includes(c.id))
        .map((c) => ({ ...c }));
    },
    async list(userId, limit) {
      return contacts
        .filter((c) => c.userId === userId)
        .sort(byName)
        .slice(0, limit)
        .map((c) => ({ ...c }));
    },
    async withBirthdays(userId) {
      return contacts.filter((c) => c.userId === userId && c.birthday).map((c) => ({ ...c }));
    },
    async update(userId, id, patch) {
      const row = contacts.find((c) => c.id === id && c.userId === userId);
      if (!row) return null;
      Object.assign(row, patch);
      return { ...row };
    },
    async delete(userId, id) {
      const i = contacts.findIndex((c) => c.id === id && c.userId === userId);
      if (i < 0) return false;
      contacts.splice(i, 1);
      return true;
    },
  };
}
