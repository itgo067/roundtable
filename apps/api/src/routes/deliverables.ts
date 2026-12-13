import { Router } from 'express';
import { prisma } from '../lib/db';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import { deliverableMetaSelect } from '../lib/deliverables/store';
import { userQuotaBytes } from '../lib/deliverables/formats';

/**
 * Deliverables API (docs/deliverables.md). Files are created by the
 * `create_file` tool; this router lists, downloads and deletes them.
 *
 *   GET    /deliverables?conversationId=…   metadata of the caller's files
 *   GET    /deliverables/:id/download       the bytes (attachment)
 *   DELETE /deliverables/:id                remove one file
 *
 * Every query filters by the authenticated userId: another user's id returns
 * 404, never the file.
 */
const router = Router();

/** RFC 6266 / 5987 Content-Disposition with an ASCII fallback. */
export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

router.get('/', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const conversationId =
    typeof req.query.conversationId === 'string' && req.query.conversationId
      ? req.query.conversationId
      : undefined;
  try {
    const [files, usage] = await Promise.all([
      prisma.deliverable.findMany({
        where: { userId, ...(conversationId ? { conversationId } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 200,
        select: deliverableMetaSelect,
      }),
      prisma.deliverable.aggregate({ where: { userId }, _sum: { size: true } }),
    ]);
    res.json({ files, usedBytes: usage._sum.size ?? 0, quotaBytes: userQuotaBytes() });
  } catch (err) {
    req.log.error({ err }, 'failed to list deliverables');
    res.status(500).json({ error: 'Failed to list files' });
  }
});

router.get('/:id/download', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const file = await prisma.deliverable.findFirst({
      where: { id: req.params.id, userId: req.userId! },
      select: { filename: true, mimeType: true, size: true, data: true },
    });
    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Length', String(file.data.length));
    res.setHeader('Content-Disposition', contentDisposition(file.filename));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Never render a generated file (HTML/SVG…) as a page on the API origin.
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(Buffer.from(file.data));
  } catch (err) {
    req.log.error({ err }, 'failed to download deliverable');
    res.status(500).json({ error: 'Failed to download file' });
  }
});

router.delete('/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const result = await prisma.deliverable.deleteMany({
      where: { id: req.params.id, userId: req.userId! },
    });
    if (result.count === 0) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    res.status(204).end();
  } catch (err) {
    req.log.error({ err }, 'failed to delete deliverable');
    res.status(500).json({ error: 'Failed to delete file' });
  }
});

export default router;
