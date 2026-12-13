import { Router } from 'express';
import { prisma } from '../lib/db';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import { streamHub } from '../lib/stream-hub';
import { pendingApprovalConversationIds } from '../lib/mcp/approvals';
import { z } from 'zod';
import {
  buildHomeSuggestions,
  SUGGESTION_KINDS,
  type HomeSuggestion,
} from '../lib/home-suggestions';
import { pickTimezone } from '../assistant/domain/time';
import { calendarListEvents } from '../integrations/google/apis';
import { CALENDAR_SCOPE, getGoogleIntegrationConfig } from '../integrations/google/config';
import { resolveGoogleAccessToken } from '../integrations/google/token';
import { listCalendarEvents } from '../integrations/google/use-cases';

const router = Router();

/** Brief per-user cache: the home asks on every visit, the data barely moves. */
const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; tz: string; items: HomeSuggestion[] }>();

/** Keys look like «followup:file:<id>»; kinds come from SUGGESTION_KINDS. */
const KeySchema = z.object({ key: z.string().regex(/^[a-z_]+:[\w:.-]{1,200}$/) });
const KindSchema = z.object({ kind: z.enum(SUGGESTION_KINDS) });
const EnabledSchema = z.object({ enabled: z.boolean() });

async function setKey(userId: string, key: string): Promise<void> {
  await prisma.suggestionDismissal.upsert({
    where: { userId_key: { userId, key } },
    update: {},
    create: { userId, key },
  });
  cache.delete(userId);
}
async function clearKeys(userId: string, keys: string[]): Promise<void> {
  await prisma.suggestionDismissal.deleteMany({ where: { userId, key: { in: keys } } });
  cache.delete(userId);
}

/** Test hook. */
export function clearHomeCache(): void {
  cache.clear();
}

// GET /home/suggestions?tz=… — typed, ranked suggestions for the home.
router.get('/suggestions', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true },
    });
    const tz = pickTimezone(
      typeof req.query.tz === 'string' ? req.query.tz : undefined,
      user?.timezone,
      'UTC'
    );
    const hit = cache.get(userId);
    if (hit && hit.tz === tz && Date.now() - hit.at < CACHE_MS) {
      res.json({ items: hit.items });
      return;
    }
    const now = new Date();
    const items = await buildHomeSuggestions(prisma, userId, {
      now,
      timezone: tz,
      isRunning: (id) => streamHub.isActive(id),
      pendingApprovals: pendingApprovalConversationIds(userId),
      todayEvents: getGoogleIntegrationConfig()
        ? async () => {
            const end = new Date(now.getTime() + 24 * 60 * 60_000);
            const r = await listCalendarEvents(
              { timeMin: now.toISOString(), timeMax: end.toISOString(), maxResults: 3 },
              {
                getToken: () => resolveGoogleAccessToken(prisma, userId, CALENDAR_SCOPE),
                userTimeZone: tz,
                listEvents: (args) => calendarListEvents(args),
              }
            );
            return r.status === 'ok'
              ? r.events.map((e) => ({ id: e.id, summary: e.summary, start: e.start }))
              : [];
          }
        : undefined,
    });
    cache.set(userId, { at: Date.now(), tz, items });
    res.json({ items });
  } catch (err) {
    req.log?.error({ err }, 'failed to build home suggestions');
    res.status(500).json({ error: 'Failed to load suggestions' });
  }
});

// Dismiss one suggestion for good (its stable key), and undo it.
router.post('/suggestions/dismiss', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = KeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid key' });
    return;
  }
  await setKey(req.userId!, parsed.data.key);
  res.json({ ok: true });
});
router.post('/suggestions/undismiss', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = KeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid key' });
    return;
  }
  await clearKeys(req.userId!, [parsed.data.key]);
  res.json({ ok: true });
});

// Mute / unmute a whole kind («No mostrar sugerencias de este tipo»).
router.post('/suggestions/mute', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = KindSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid kind' });
    return;
  }
  await setKey(req.userId!, `kind:${parsed.data.kind}`);
  res.json({ ok: true });
});
router.post('/suggestions/unmute', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = KindSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid kind' });
    return;
  }
  await clearKeys(req.userId!, [`kind:${parsed.data.kind}`]);
  res.json({ ok: true });
});

// Ajustes → Preferencias: «Sugerencias en el inicio» and reset dismissed.
router.get('/preferences', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const rows = await prisma.suggestionDismissal.findMany({
    where: { userId: req.userId! },
    select: { key: true },
  });
  const keys = rows.map((r) => r.key);
  res.json({
    enabled: !keys.includes('all'),
    mutedKinds: keys.filter((k) => k.startsWith('kind:')).map((k) => k.slice(5)),
    dismissedCount: keys.filter((k) => k !== 'all' && !k.startsWith('kind:')).length,
  });
});
router.put('/preferences', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = EnabledSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid preferences' });
    return;
  }
  if (parsed.data.enabled) await clearKeys(req.userId!, ['all']);
  else await setKey(req.userId!, 'all');
  res.json({ ok: true });
});
router.post('/preferences/reset', authMiddleware, async (req: AuthenticatedRequest, res) => {
  // Brings back every dismissed suggestion and muted kind (the switch stays).
  await prisma.suggestionDismissal.deleteMany({
    where: { userId: req.userId!, NOT: { key: 'all' } },
  });
  cache.delete(req.userId!);
  res.json({ ok: true });
});

export default router;
