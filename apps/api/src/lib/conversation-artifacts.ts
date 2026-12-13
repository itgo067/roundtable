import type { PrismaClient } from '@chat/db';
import { formatLocal } from '../assistant/domain/time';

/**
 * Everything a «Mesa» (a conversation as a workspace) holds besides its
 * messages: generated files, the reminders and notes created in it, and the
 * web sources its research consulted. Built from existing data, no schema
 * change: deliverables and reminders carry `conversationId`; notes and sources
 * are found through the conversation's persisted tool calls (notes are then
 * re-read so a deleted note disappears). Always scoped to the owner.
 */

export interface MesaFile {
  id: string;
  filename: string;
  format: string;
  size: number;
  createdAt: string;
}
export interface MesaReminder {
  id: string;
  text: string;
  dueAt: string;
  dueAtLocal: string;
  status: string;
}
export interface MesaNote {
  id: string;
  content: string;
  createdAt: string;
}
export interface MesaSource {
  title: string;
  url: string;
  host: string;
}
export interface MesaArtifacts {
  files: MesaFile[];
  reminders: MesaReminder[];
  notes: MesaNote[];
  sources: MesaSource[];
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Note ids and web sources referenced by the conversation's tool calls, in order. */
export function scanToolCalls(messages: ReadonlyArray<{ toolCalls: unknown }>): {
  noteIds: string[];
  sources: MesaSource[];
} {
  const noteIds: string[] = [];
  const sources: MesaSource[] = [];
  const seenUrls = new Set<string>();
  for (const m of messages) {
    if (!Array.isArray(m.toolCalls)) continue;
    for (const call of m.toolCalls) {
      if (!isObj(call) || !isObj(call.result)) continue;
      if ((call.name === 'create_note' || call.name === 'update_note') && isObj(call.result.note)) {
        const id = call.result.note.id;
        if (typeof id === 'string' && !noteIds.includes(id)) noteIds.push(id);
      }
      if (call.name === 'web_search' && Array.isArray(call.result.results)) {
        for (const r of call.result.results) {
          if (!isObj(r) || typeof r.url !== 'string' || seenUrls.has(r.url)) continue;
          seenUrls.add(r.url);
          const title = typeof r.title === 'string' && r.title ? r.title : r.url;
          sources.push({ title, url: r.url, host: hostOf(r.url) });
        }
      }
    }
  }
  return { noteIds, sources };
}

type ArtifactsPrisma = Pick<PrismaClient, 'conversation' | 'deliverable' | 'reminder' | 'note'>;

/** Null when the conversation does not exist for this user (or was deleted). */
export async function loadConversationArtifacts(
  prisma: ArtifactsPrisma,
  userId: string,
  conversationId: string,
  timezone = 'UTC'
): Promise<MesaArtifacts | null> {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, userId, deletedAt: null },
    select: { id: true, messages: { orderBy: { createdAt: 'asc' }, select: { toolCalls: true } } },
  });
  if (!conversation) return null;
  const { noteIds, sources } = scanToolCalls(conversation.messages);
  const [files, reminders, notes] = await Promise.all([
    prisma.deliverable.findMany({
      where: { userId, conversationId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, filename: true, format: true, size: true, createdAt: true },
    }),
    prisma.reminder.findMany({
      where: { userId, conversationId },
      orderBy: { dueAt: 'asc' },
      select: { id: true, text: true, dueAt: true, status: true, timezone: true },
    }),
    noteIds.length
      ? prisma.note.findMany({
          where: { userId, id: { in: noteIds } },
          orderBy: { createdAt: 'asc' },
          select: { id: true, content: true, createdAt: true },
        })
      : Promise.resolve([]),
  ]);
  return {
    files: files.map((f) => ({ ...f, createdAt: f.createdAt.toISOString() })),
    reminders: reminders.map((r) => ({
      id: r.id,
      text: r.text,
      dueAt: r.dueAt.toISOString(),
      dueAtLocal: formatLocal(r.dueAt, r.timezone ?? timezone),
      status: r.status,
    })),
    notes: notes.map((n) => ({ ...n, createdAt: n.createdAt.toISOString() })),
    sources,
  };
}
