import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { PrismaClient } from '@chat/db';
import { extractDocumentText, readableExtension } from '../lib/document-reader';
import { extractPdfText } from '../lib/pdf-convert';
import type { ToolModule } from './types';

/**
 * `list_files` / `read_file`: the agent can find and read ANY of the user's
 * own files across mesas: files it generated (deliverables) and documents the
 * user attached to a message. Read-only; every query is scoped to the user
 * (another user's id is simply «not found»). Reading goes through the same
 * pipeline as uploads (lib/document-reader.ts, unpdf for PDFs), capped.
 *
 * Ids: a deliverable keeps its id; an uploaded attachment is
 * `upload:<messageId>:<index>`.
 */

export const LIST_PAGE_SIZE = 20;
export const READ_MAX_CHARS = 20_000;
const UPLOAD_SCAN = 300;

export interface FileEntry {
  id: string;
  source: 'generated' | 'uploaded';
  name: string;
  format: string;
  size: number | null;
  createdAt: string;
  conversationId: string | null;
  mesaTitle: string | null;
}

type FilesPrisma = Pick<PrismaClient, 'deliverable' | 'message'>;

const TEXT_FORMATS = new Set(['md', 'txt', 'csv', 'json', 'html', 'tex', 'tsv', 'xml']);

function extOf(name: string, fallback = ''): string {
  return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : fallback;
}

function asAttachments(value: unknown): Array<{
  type?: string;
  name?: string;
  mimeType?: string;
  extractedText?: string;
  pageCount?: number;
  base64?: string;
}> {
  return Array.isArray(value) ? (value as never[]) : [];
}

/** Every file of the user, newest first, filtered and paginated. */
export async function listUserFiles(
  prisma: FilesPrisma,
  userId: string,
  filter: {
    query?: string;
    format?: string;
    source?: 'generated' | 'uploaded' | 'any';
    conversationId?: string;
    since?: Date;
    page?: number;
  }
): Promise<{ items: FileEntry[]; total: number; page: number; hasMore: boolean }> {
  const q = filter.query?.trim().toLowerCase();
  const fmt = filter.format?.trim().toLowerCase().replace(/^\./, '');
  const out: FileEntry[] = [];
  if (filter.source !== 'uploaded') {
    const files = await prisma.deliverable.findMany({
      where: {
        userId,
        ...(filter.conversationId ? { conversationId: filter.conversationId } : {}),
        ...(filter.since ? { createdAt: { gte: filter.since } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: {
        id: true,
        filename: true,
        format: true,
        size: true,
        createdAt: true,
        conversationId: true,
        conversation: { select: { title: true } },
      },
    });
    for (const f of files) {
      out.push({
        id: f.id,
        source: 'generated',
        name: f.filename,
        format: f.format,
        size: f.size,
        createdAt: f.createdAt.toISOString(),
        conversationId: f.conversationId,
        mesaTitle: f.conversation?.title ?? null,
      });
    }
  }
  if (filter.source !== 'generated') {
    const messages = await prisma.message.findMany({
      where: {
        role: 'user',
        conversation: {
          userId,
          deletedAt: null,
          ...(filter.conversationId ? { id: filter.conversationId } : {}),
        },
        ...(filter.since ? { createdAt: { gte: filter.since } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: UPLOAD_SCAN,
      select: {
        id: true,
        attachments: true,
        createdAt: true,
        conversationId: true,
        conversation: { select: { title: true } },
      },
    });
    for (const m of messages) {
      asAttachments(m.attachments).forEach((a, i) => {
        if (!a.name || a.type === 'image') return;
        out.push({
          id: `upload:${m.id}:${i}`,
          source: 'uploaded',
          name: a.name,
          format: extOf(a.name, a.type === 'pdf' ? 'pdf' : ''),
          size: null,
          createdAt: m.createdAt.toISOString(),
          conversationId: m.conversationId,
          mesaTitle: m.conversation?.title ?? null,
        });
      });
    }
  }
  const filtered = out
    .filter((f) => !fmt || f.format === fmt)
    .filter(
      (f) => !q || f.name.toLowerCase().includes(q) || (f.mesaTitle ?? '').toLowerCase().includes(q)
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const page = Math.max(1, filter.page ?? 1);
  const start = (page - 1) * LIST_PAGE_SIZE;
  return {
    items: filtered.slice(start, start + LIST_PAGE_SIZE),
    total: filtered.length,
    page,
    hasMore: start + LIST_PAGE_SIZE < filtered.length,
  };
}

export type ReadResult =
  | {
      id: string;
      name: string;
      format: string;
      text: string;
      parts?: number;
      truncated: boolean;
    }
  | { error: string; status: 'not_found' | 'unreadable' };

function cap(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return {
    text: `${text.slice(0, max)}\n\n[... ${text.length - max} characters omitted; ask for a smaller part if needed ...]`,
    truncated: true,
  };
}

/** Reads one of the user's files as text (tables and slides included). */
export async function readUserFile(
  prisma: FilesPrisma,
  userId: string,
  id: string,
  maxChars = READ_MAX_CHARS
): Promise<ReadResult> {
  const max = Math.min(Math.max(maxChars, 1_000), READ_MAX_CHARS);
  const notFound = { error: `No file with id ${id} for this user.`, status: 'not_found' as const };
  const upload = /^upload:([^:]+):(\d+)$/.exec(id);
  if (upload) {
    const msg = await prisma.message.findFirst({
      where: { id: upload[1], conversation: { userId, deletedAt: null } },
      select: { attachments: true },
    });
    const a = msg ? asAttachments(msg.attachments)[Number(upload[2])] : undefined;
    if (!a || !a.name) return notFound;
    if (a.type === 'image' || !a.extractedText) {
      return { error: `${a.name} has no readable text.`, status: 'unreadable' };
    }
    return {
      id,
      name: a.name,
      format: extOf(a.name, a.type === 'pdf' ? 'pdf' : ''),
      ...cap(a.extractedText, max),
      ...(a.pageCount !== undefined ? { parts: a.pageCount } : {}),
    };
  }
  const file = await prisma.deliverable.findFirst({
    where: { id, userId },
    select: { id: true, filename: true, format: true, mimeType: true, data: true },
  });
  if (!file) return notFound;
  const data = Buffer.from(file.data);
  const format = file.format.toLowerCase();
  try {
    if (format === 'pdf') {
      const pdf = await extractPdfText(data);
      return { id, name: file.filename, format, parts: pdf.pageCount, ...cap(pdf.text, max) };
    }
    if (TEXT_FORMATS.has(format)) {
      return { id, name: file.filename, format, ...cap(data.toString('utf8'), max) };
    }
    const ext = readableExtension(file.filename, file.mimeType) ?? format;
    const doc = await extractDocumentText(data, ext);
    return {
      id,
      name: file.filename,
      format,
      ...(doc.parts !== undefined ? { parts: doc.parts } : {}),
      ...cap(doc.text, max),
    };
  } catch (err) {
    return {
      error: `${file.filename} could not be read: ${(err as Error).message}`,
      status: 'unreadable',
    };
  }
}

export const filesModule: ToolModule = {
  id: 'files',
  toolNames: ['list_files', 'read_file'],
  timeoutMs: 30_000,
  guidance: {
    capability:
      '- `list_files` / `read_file`: buscan y leen los archivos del usuario (los que generaste y los que adjuntó) en todas sus mesas.',
    rules: [
      '- Si el usuario menciona un archivo por su nombre (o "el PDF de ayer", "mi presentación"), búscalo con `list_files` y léelo con `read_file` ANTES de decir que no lo tienes. Solo si no aparece, dilo y pide que lo adjunte.',
      '- Si la petición trae una referencia «[archivo <id>]» (o «[file <id>]»), lee ese archivo directamente con `read_file` usando ese id.',
      '- NO busques archivos para crear algo nuevo (un ensayo, una presentación, un informe): solo usa `list_files` cuando el usuario se refiere a un archivo que ya existe. Una búsqueda basta; no la repitas con otras palabras.',
      '- Lee solo lo necesario: `read_file` devuelve texto, tablas y diapositivas con un límite de tamaño.',
    ],
  },
  create(ctx): ToolSet {
    return {
      list_files: tool({
        description:
          "Search the user's own files across all their mesas: files you generated and documents they attached. Filter by name, format, mesa or date. Returns ids for read_file.",
        inputSchema: z.object({
          query: z.string().max(200).optional().describe('Part of the file name or mesa title'),
          format: z.string().max(10).optional().describe('pdf, docx, xlsx, pptx, csv, md…'),
          source: z.enum(['generated', 'uploaded', 'any']).optional(),
          mesaId: z
            .string()
            .max(80)
            .optional()
            .describe('Only files of this mesa (conversation id)'),
          since: z.string().max(40).optional().describe('ISO date: only files from then on'),
          page: z.number().int().min(1).max(50).optional(),
        }),
        execute: async (input) => {
          const since = input.since ? new Date(input.since) : undefined;
          return listUserFiles(ctx.prisma, ctx.userId, {
            query: input.query,
            format: input.format,
            source: input.source ?? 'any',
            conversationId: input.mesaId,
            since: since && !Number.isNaN(since.getTime()) ? since : undefined,
            page: input.page,
          });
        },
      }),
      read_file: tool({
        description:
          "Read one of the user's files (from list_files, or an id given in the request) as text: document text, spreadsheet tables, slide text. Size-capped.",
        inputSchema: z.object({
          id: z.string().min(1).max(200),
          maxChars: z.number().int().min(1000).max(READ_MAX_CHARS).optional(),
        }),
        execute: async ({ id, maxChars }) => readUserFile(ctx.prisma, ctx.userId, id, maxChars),
      }),
    };
  },
};
