import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import { buildChatTools, createToolContext, type ToolContext } from './index';
import { skillsModule, skillsGuidance } from './skills';
import {
  clearUserSkillsCache,
  getCachedUserSkills,
  setCachedUserSkills,
} from '../lib/skills/user-skills';
import { composeToolGuidance } from './prompt';

const silentLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
type Executable = { execute: (args: unknown, opts: unknown) => Promise<unknown> };
const execOpts = { toolCallId: 't1', messages: [] };

function fakePrisma(rows: Array<{ userId: string; name: string; description: string }>) {
  const matches = (where: { userId: string; name?: string }) =>
    rows.filter((r) => r.userId === where.userId && (!where.name || r.name === where.name));
  return {
    skill: {
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        matches(where).map(({ name, description }) => ({ name, description }))
      ),
      findFirst: vi.fn(async ({ where }: { where: { userId: string; name: string } }) => {
        const row = matches(where)[0];
        return row ? { ...row, instructions: `Do ${row.name}` } : null;
      }),
    },
  };
}

function ctx(overrides: Partial<ToolContext> & { prisma?: unknown } = {}): ToolContext {
  const { prisma, ...rest } = overrides;
  return {
    ...createToolContext({
      userId: 'user-a',
      mode: 'single',
      abortSignal: new AbortController().signal,
      prisma: (prisma ?? fakePrisma([])) as unknown as PrismaClient,
      logger: silentLogger,
      services: { sandboxRunner: undefined },
    }),
    ...rest,
  };
}

async function loadSkill(c: ToolContext, name: string) {
  const tools = skillsModule.create(c);
  return (tools.load_skill as unknown as Executable).execute({ name }, execOpts);
}

describe('skills tool module', () => {
  afterEach(() => clearUserSkillsCache());

  it('is active in every mode and adds the compact catalog to the prompt', () => {
    for (const mode of ['single', 'council', 'mixin'] as const) {
      const kit = buildChatTools(ctx({ mode }));
      expect(kit.tools.load_skill).toBeDefined();
      expect(kit.activeModules).toContain('skills');
    }
    const block = composeToolGuidance(buildChatTools(ctx()).guidance)!;
    expect(block).toContain('`load_skill`');
    expect(block).toContain('`deep-research`');
    expect(block).toContain('`/<nombre>`');
    // Only one-liners: the full instructions are not in the prompt.
    expect(block).not.toContain('## Process');
  });

  it('localizes catalog descriptions', () => {
    const es = skillsGuidance(ctx({ locale: 'es' }))!.capability;
    const en = skillsGuidance(ctx({ locale: 'en-US' }))!.capability;
    expect(es).toContain('Investiga un tema');
    expect(en).toContain('Researches a topic');
  });

  it('warms the per-user cache on a cold catalog and lists user skills next turn', async () => {
    const prisma = fakePrisma([
      { userId: 'user-a', name: 'weekly-report', description: 'My weekly report' },
      { userId: 'user-b', name: 'secret-skill', description: 'Not yours' },
    ]);
    const first = skillsGuidance(ctx({ prisma }))!.capability;
    expect(first).not.toContain('weekly-report');
    await vi.waitFor(() => expect(getCachedUserSkills('user-a')).toBeDefined());
    expect(prisma.skill.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a' } })
    );
    const second = skillsGuidance(ctx({ prisma }))!.capability;
    expect(second).toContain('`weekly-report` (del usuario): My weekly report');
    expect(second).not.toContain('secret-skill');
  });

  it('loads a built-in skill by name, tolerating a leading slash', async () => {
    const result = (await loadSkill(ctx({ locale: 'en' }), '/Deep-Research')) as {
      name: string;
      title: string;
      source: string;
      instructions: string;
    };
    expect(result).toMatchObject({
      name: 'deep-research',
      title: 'Deep research',
      source: 'builtin',
    });
    expect(result.instructions).toContain('Sources');
  });

  it("loads the user's own skill and never another user's", async () => {
    const prisma = fakePrisma([
      { userId: 'user-a', name: 'weekly-report', description: 'Mine' },
      { userId: 'user-b', name: 'other-skill', description: 'Theirs' },
    ]);
    const own = await loadSkill(ctx({ prisma }), 'weekly-report');
    expect(own).toMatchObject({
      name: 'weekly-report',
      source: 'user',
      instructions: 'Do weekly-report',
    });
    expect(prisma.skill.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-a', name: 'weekly-report' } })
    );

    const other = (await loadSkill(ctx({ prisma }), 'other-skill')) as {
      error: string;
      available: string[];
    };
    expect(other.error).toMatch(/not found/);
    expect(other.available).toContain('deep-research');
    expect(other.available).not.toContain('other-skill');
  });

  it('soft-fails when the database is down', async () => {
    const prisma = { skill: { findFirst: vi.fn().mockRejectedValue(new Error('db down')) } };
    setCachedUserSkills('user-a', []);
    const result = await loadSkill(ctx({ prisma }), 'unknown-skill');
    expect(result).toEqual({ error: 'Skill lookup failed.', available: [] });
  });
});
