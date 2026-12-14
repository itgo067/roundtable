import type { PrismaClient } from '@chat/db';
import {
  DeliverableInputError,
  DeliverableUnavailableError,
  MIME_TYPES,
  maxFileBytes,
  renderDeliverable,
  sanitizeFilename,
  userQuotaBytes,
  type DeliverableFormat,
  type RenderInfo,
  type RenderOptions,
} from './formats';
import type { DeliverableInput } from './spec';

/**
 * Persistence of deliverables (table `Deliverable`, bytes in Postgres bytea).
 * Every query filters by `userId`.
 */

/** Public metadata of a stored file (never includes the bytes). */
export interface DeliverableMeta {
  id: string;
  filename: string;
  format: string;
  mimeType: string;
  size: number;
  conversationId: string | null;
  createdAt: Date;
}

export const deliverableMetaSelect = {
  id: true,
  filename: true,
  format: true,
  mimeType: true,
  size: true,
  conversationId: true,
  createdAt: true,
} as const;

type DeliverablePrisma = Pick<PrismaClient, 'deliverable'>;

export class DeliverableLimitError extends Error {}

export interface CreateDeliverableInput {
  userId: string;
  conversationId?: string;
  filename: string;
  format: DeliverableFormat;
  input: DeliverableInput;
  options?: RenderOptions;
}

export async function createDeliverable(
  prisma: DeliverablePrisma,
  input: CreateDeliverableInput
): Promise<{ meta: DeliverableMeta; info: RenderInfo }> {
  const { data, info } = await renderDeliverable(input.format, input.input, input.options);
  const maxBytes = maxFileBytes();
  if (data.length > maxBytes) {
    throw new DeliverableLimitError(
      `File is ${data.length} bytes; the limit is ${maxBytes} bytes. Make it shorter or split it.`
    );
  }
  const used = await prisma.deliverable.aggregate({
    where: { userId: input.userId },
    _sum: { size: true },
  });
  const quota = userQuotaBytes();
  if ((used._sum.size ?? 0) + data.length > quota) {
    throw new DeliverableLimitError(
      'The user has reached their file storage quota. They can delete old files to free space.'
    );
  }
  const meta = await prisma.deliverable.create({
    data: {
      userId: input.userId,
      conversationId: input.conversationId ?? null,
      filename: sanitizeFilename(input.filename, input.format),
      format: input.format,
      mimeType: MIME_TYPES[input.format],
      size: data.length,
      data,
    },
    select: deliverableMetaSelect,
  });
  return { meta, info };
}

export { DeliverableInputError, DeliverableUnavailableError };
