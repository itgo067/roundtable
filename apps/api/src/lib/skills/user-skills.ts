import type { PrismaClient } from '@chat/db';

/**
 * User-defined skills (table `Skill`, one row per user + name).
 *
 * Every query here filters by `userId` — a user can never read, load or list
 * another user's skills.
 *
 * The model's skill catalog is assembled by a synchronous prompt seam, so the
 * per-user part of the catalog (name + description, no instructions) is kept in
 * a small in-process cache: it is refreshed by `GET /skills` (the web app calls
 * it on load), updated on every create/update/delete, and warmed in the
 * background the first time a turn needs it. On a cold cache the catalog lists
 * only the built-in skills; `load_skill` always reads the DB, so a user skill
 * forced with `/name` works regardless.
 */

export interface UserSkillSummary {
  name: string;
  description: string;
}

type SkillDelegate = Pick<PrismaClient['skill'], 'findMany' | 'findFirst'>;
type PrismaWithSkill = { skill: SkillDelegate };

const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX_USERS = 5_000;

interface CacheEntry {
  skills: UserSkillSummary[];
  expiresAt: number;
}

const catalogCache = new Map<string, CacheEntry>();
const warming = new Set<string>();

export function setCachedUserSkills(userId: string, skills: UserSkillSummary[]): void {
  catalogCache.delete(userId);
  if (catalogCache.size >= CACHE_MAX_USERS) {
    const oldest = catalogCache.keys().next().value;
    if (oldest !== undefined) catalogCache.delete(oldest);
  }
  catalogCache.set(userId, {
    skills: skills.map(({ name, description }) => ({ name, description })),
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

/** Cached catalog for the user, or undefined when cold/expired. */
export function getCachedUserSkills(userId: string): UserSkillSummary[] | undefined {
  const entry = catalogCache.get(userId);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    catalogCache.delete(userId);
    return undefined;
  }
  return entry.skills;
}

export function invalidateUserSkills(userId: string): void {
  catalogCache.delete(userId);
}

/** Test hook. */
export function clearUserSkillsCache(): void {
  catalogCache.clear();
  warming.clear();
}

export async function listUserSkillSummaries(
  prisma: PrismaWithSkill,
  userId: string
): Promise<UserSkillSummary[]> {
  const rows = await prisma.skill.findMany({
    where: { userId },
    orderBy: { name: 'asc' },
    select: { name: true, description: true },
  });
  return rows as UserSkillSummary[];
}

/**
 * Fire-and-forget refresh of the user's catalog cache (deduplicated per user).
 * Failures are logged and ignored: the catalog then just shows built-ins.
 */
export function warmUserSkills(
  prisma: PrismaWithSkill,
  userId: string,
  onError?: (err: unknown) => void
): Promise<void> {
  if (warming.has(userId)) return Promise.resolve();
  warming.add(userId);
  return listUserSkillSummaries(prisma, userId)
    .then((skills) => setCachedUserSkills(userId, skills))
    .catch((err) => onError?.(err))
    .finally(() => warming.delete(userId));
}

export async function findUserSkill(
  prisma: PrismaWithSkill,
  userId: string,
  name: string
): Promise<{ name: string; description: string; instructions: string } | null> {
  const row = await prisma.skill.findFirst({
    where: { userId, name },
    select: { name: true, description: true, instructions: true },
  });
  return (row as { name: string; description: string; instructions: string } | null) ?? null;
}
