import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { findContacts, upsertContact } from '../assistant/application/contacts';
import type { ContactsRepository } from '../assistant/domain/contacts';
import { createPrismaContactsRepository } from '../assistant/infrastructure/prisma-contacts';
import { resolveTimezone } from './assistant-tasks';
import type { ToolContext, ToolModule } from './types';

/**
 * The user's contacts (native assistant, phase 2): `contact_find` resolves
 * «Marta» / «la jefa» / a phone to people in the address book; `contact_upsert`
 * saves or edits one. Single-model chats only (parallel models would each
 * write the same person). Every call acts for `ctx.userId` only; incognito
 * turns save without a link back to the conversation.
 */

export const CONTACT_TOOL_NAMES = ['contact_find', 'contact_upsert'] as const;

/** Start of the contacts capability line (the prompt contributor looks for it). */
export const CONTACTS_CAPABILITY = '- `contact_find`';

export interface ContactsToolDeps {
  contacts?: (ctx: ToolContext) => ContactsRepository;
  now?: () => Date;
}

const values = (what: string) =>
  z.array(z.string().max(200)).max(10).optional().describe(`${what} (replaces the list)`);
const added = (what: string) =>
  z.array(z.string().max(200)).max(10).optional().describe(`${what} to add to the list`);

function softFail(ctx: ToolContext, name: string, err: unknown) {
  ctx.logger.error({ tool: name, err: String(err) }, `${name}: execute failed`);
  return { status: 'error' as const, error: 'The contacts are temporarily unavailable.' };
}

export function createContactsModule(deps: ContactsToolDeps = {}): ToolModule {
  const contactsFor = deps.contacts ?? ((ctx) => createPrismaContactsRepository(ctx.prisma));
  const now = deps.now ?? (() => new Date());
  return {
    id: 'contacts',
    writes: true,
    toolNames: CONTACT_TOOL_NAMES,
    modes: ['single'],
    guidance: {
      capability: `${CONTACTS_CAPABILITY} / \`contact_upsert\`: los contactos del usuario (nombre, alias, teléfonos, correos, cumpleaños, notas). Úsalos para saber quién es una persona que nombra («Marta», «la jefa») y para guardar o corregir sus datos.`,
    },
    create(ctx): ToolSet {
      const repo = contactsFor(ctx);
      const base = async () => ({
        userId: ctx.userId,
        timezone: await resolveTimezone(ctx),
        now: now(),
        conversationId: ctx.conversationId ?? null,
      });
      return {
        contact_find: tool({
          description:
            "Find people in the user's contacts by name, alias, phone or email (accents and case ignored). Without a query, lists the contacts. When several match, ask the user which one with ask_user.",
          inputSchema: z.object({
            query: z.string().max(200).optional().describe('Name, alias, phone or email'),
            limit: z.number().int().min(1).max(50).optional(),
          }),
          execute: async (input) => {
            try {
              return await findContacts(input, await base(), repo);
            } catch (err) {
              return softFail(ctx, 'contact_find', err);
            }
          },
        }),
        contact_upsert: tool({
          description:
            'Save a new contact, or edit one by id (from contact_find). Only pass what the user said; lists replace, add* append. A name that already exists returns needs_clarification instead of a duplicate.',
          inputSchema: z.object({
            id: z.string().max(100).optional().describe('Edit this contact (from contact_find)'),
            name: z.string().max(200).optional(),
            aliases: values('Nicknames, e.g. «la jefa»'),
            addAliases: added('Nicknames'),
            phones: values('Phone numbers'),
            addPhones: added('Phone numbers'),
            emails: values('Email addresses'),
            addEmails: added('Email addresses'),
            birthday: z
              .string()
              .max(10)
              .nullable()
              .optional()
              .describe('YYYY-MM-DD, or MM-DD when the year is unknown; null clears it'),
            notes: z.string().max(4000).nullable().optional(),
            createNew: z
              .boolean()
              .optional()
              .describe(
                'true only when the user confirmed it is a different person with the same name'
              ),
          }),
          execute: async (input) => {
            try {
              return await upsertContact(input, await base(), repo);
            } catch (err) {
              return softFail(ctx, 'contact_upsert', err);
            }
          },
        }),
      };
    },
  };
}

export const contactsModule = createContactsModule();
