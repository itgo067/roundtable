import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import {
  findBuiltinSkill,
  getBuiltinSkills,
  MAX_SKILL_DESCRIPTION,
  MAX_SKILL_INSTRUCTIONS,
  MAX_USER_SKILLS,
  SKILL_NAME_RE,
} from '../lib/skills/catalog';
import { invalidateUserSkills, setCachedUserSkills } from '../lib/skills/user-skills';

/**
 * Skills API (docs/skills.md).
 *
 *   GET    /skills        built-in catalog + the caller's own skills
 *   POST   /skills        create a user skill
 *   PATCH  /skills/:id    update one of the caller's skills
 *   DELETE /skills/:id    delete one of the caller's skills
 *
 * Every query filters by the authenticated userId.
 */
const router = Router();

const NameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(SKILL_NAME_RE, 'Use 2-48 lowercase letters, digits or hyphens')
  .refine((name) => !findBuiltinSkill(name), 'That name is used by a built-in skill');

const DescriptionSchema = z.string().trim().min(1).max(MAX_SKILL_DESCRIPTION);
const InstructionsSchema = z.string().trim().min(1).max(MAX_SKILL_INSTRUCTIONS);

const CreateSkillSchema = z
  .object({
    name: NameSchema,
    description: DescriptionSchema,
    instructions: InstructionsSchema,
  })
  .strict();

const UpdateSkillSchema = z
  .object({
    name: NameSchema.optional(),
    description: DescriptionSchema.optional(),
    instructions: InstructionsSchema.optional(),
  })
  .strict()
  .refine((input) => Object.values(input).some((v) => v !== undefined), {
    message: 'At least one field is required',
  });

const userSkillSelect = {
  id: true,
  name: true,
  description: true,
  instructions: true,
  createdAt: true,
  updatedAt: true,
} as const;

async function refreshCatalogCache(userId: string): Promise<void> {
  const rows = await prisma.skill.findMany({
    where: { userId },
    orderBy: { name: 'asc' },
    select: { name: true, description: true },
  });
  setCachedUserSkills(userId, rows);
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002';
}

router.get('/', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.userId!;
    const user = await prisma.skill.findMany({
      where: { userId },
      orderBy: { name: 'asc' },
      select: userSkillSelect,
    });
    setCachedUserSkills(userId, user);
    res.json({
      builtin: getBuiltinSkills().map((s) => ({
        name: s.name,
        title: s.title,
        description: s.description,
        instructions: s.instructions,
      })),
      user,
    });
  } catch (err) {
    req.log.error({ err }, 'failed to list skills');
    res.status(500).json({ error: 'Failed to list skills' });
  }
});

router.post(
  '/',
  authMiddleware,
  validateBody(CreateSkillSchema),
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    try {
      const count = await prisma.skill.count({ where: { userId } });
      if (count >= MAX_USER_SKILLS) {
        res.status(409).json({ error: `Skill limit reached (${MAX_USER_SKILLS})` });
        return;
      }
      const created = await prisma.skill.create({
        data: { ...req.body, userId },
        select: userSkillSelect,
      });
      await refreshCatalogCache(userId).catch(() => invalidateUserSkills(userId));
      res.status(201).json(created);
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({ error: 'A skill with that name already exists' });
        return;
      }
      req.log.error({ err }, 'failed to create skill');
      res.status(500).json({ error: 'Failed to create skill' });
    }
  }
);

router.patch(
  '/:id',
  authMiddleware,
  validateBody(UpdateSkillSchema),
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    try {
      const existing = await prisma.skill.findFirst({
        where: { id: req.params.id, userId },
        select: { id: true },
      });
      if (!existing) {
        res.status(404).json({ error: 'Skill not found' });
        return;
      }
      const updated = await prisma.skill.update({
        where: { id: existing.id },
        data: req.body,
        select: userSkillSelect,
      });
      await refreshCatalogCache(userId).catch(() => invalidateUserSkills(userId));
      res.json(updated);
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({ error: 'A skill with that name already exists' });
        return;
      }
      req.log.error({ err }, 'failed to update skill');
      res.status(500).json({ error: 'Failed to update skill' });
    }
  }
);

router.delete('/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  try {
    const result = await prisma.skill.deleteMany({ where: { id: req.params.id, userId } });
    if (result.count === 0) {
      res.status(404).json({ error: 'Skill not found' });
      return;
    }
    await refreshCatalogCache(userId).catch(() => invalidateUserSkills(userId));
    res.status(204).end();
  } catch (err) {
    req.log.error({ err }, 'failed to delete skill');
    res.status(500).json({ error: 'Failed to delete skill' });
  }
});

export default router;
