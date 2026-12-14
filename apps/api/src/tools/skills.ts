import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import {
  findBuiltinSkill,
  getBuiltinSkills,
  normalizeSkillName,
  pickLang,
  type SkillCatalogEntry,
} from '../lib/skills/catalog';
import { findUserSkill, getCachedUserSkills, warmUserSkills } from '../lib/skills/user-skills';
import type { ToolContext, ToolGuidance, ToolModule } from './types';

/** Successful `load_skill` result (also what the web tool card reads). */
export interface LoadSkillResult {
  name: string;
  title: string;
  source: 'builtin' | 'user';
  description: string;
  instructions: string;
}

export interface LoadSkillError {
  error: string;
  available: string[];
}

/**
 * Compact catalog for the prompt: built-ins (localized) plus the user's own
 * skills when the per-user cache is warm. A cold cache triggers a background
 * warm-up so the next turn lists them.
 */
export function skillCatalog(ctx: ToolContext): SkillCatalogEntry[] {
  const lang = pickLang(ctx.locale);
  const entries: SkillCatalogEntry[] = getBuiltinSkills().map((s) => ({
    name: s.name,
    description: s.description[lang],
    source: 'builtin',
  }));
  const userSkills = getCachedUserSkills(ctx.userId);
  if (userSkills === undefined) {
    void warmUserSkills(ctx.prisma, ctx.userId, (err) =>
      ctx.logger.warn({ err: String(err) }, 'skills: user catalog warm-up failed')
    );
  } else {
    for (const s of userSkills) {
      if (!entries.some((e) => e.name === s.name)) {
        entries.push({ name: s.name, description: s.description, source: 'user' });
      }
    }
  }
  return entries;
}

function oneLine(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function skillsGuidance(ctx: ToolContext): ToolGuidance | null {
  const catalog = skillCatalog(ctx);
  if (catalog.length === 0) return null;
  return {
    capability: [
      '- `load_skill`: carga las instrucciones completas de una skill (guía experta para un tipo de tarea). Skills disponibles:',
      ...catalog.map(
        (s) =>
          `  - \`${s.name}\`${s.source === 'user' ? ' (del usuario)' : ''}: ${oneLine(s.description)}`
      ),
    ].join('\n'),
    rules: [
      '- Si la tarea encaja claramente con una skill de la lista, llama a `load_skill` con su nombre ANTES de responder y sigue sus instrucciones.',
      '- Si el último mensaje del usuario empieza con `/<nombre>` (por ejemplo `/deep-research ...`), el usuario está forzando esa skill: llama primero a `load_skill` con ese nombre (aunque no aparezca en la lista) y aplícala al resto del mensaje.',
      '- Si faltan datos o hay ambigüedad en lo que pide el usuario, PREGÚNTALE antes de actuar; nunca supongas valores por defecto.',
      '- No cargues la misma skill dos veces en un turno. Si `load_skill` devuelve un error, continúa sin la skill.',
    ],
  };
}

async function resolveSkill(
  ctx: ToolContext,
  rawName: string
): Promise<LoadSkillResult | LoadSkillError> {
  const name = normalizeSkillName(rawName);
  const lang = pickLang(ctx.locale);
  const builtin = findBuiltinSkill(name);
  if (builtin) {
    return {
      name: builtin.name,
      title: builtin.title[lang],
      source: 'builtin',
      description: builtin.description[lang],
      instructions: builtin.instructions,
    };
  }
  const own = name ? await findUserSkill(ctx.prisma, ctx.userId, name) : null;
  if (own) {
    return {
      name: own.name,
      title: own.name,
      source: 'user',
      description: own.description,
      instructions: own.instructions,
    };
  }
  return {
    error: `Skill "${name}" not found.`,
    available: skillCatalog(ctx).map((s) => s.name),
  };
}

/**
 * `load_skill`: returns the full instructions of a built-in or user skill. The
 * prompt only carries the compact catalog (name + one line); the model pulls
 * the instructions it needs, which keeps the system prompt small.
 */
export const skillsModule: ToolModule = {
  id: 'skills',
  toolNames: ['load_skill'],
  guidance: skillsGuidance,
  create(ctx): ToolSet {
    return {
      load_skill: tool({
        description:
          "Load the full instructions of a skill (an expert playbook for a kind of task) by its name from the skill catalog. If the user's request is missing details the skill needs, ask the user instead of assuming them.",
        inputSchema: z.object({
          name: z
            .string()
            .min(1)
            .max(64)
            .describe('Skill name from the catalog, e.g. "deep-research".'),
        }),
        execute: async ({ name }) => {
          try {
            const result = await resolveSkill(ctx, name);
            ctx.logger.info(
              { tool: 'load_skill', skill: normalizeSkillName(name), found: !('error' in result) },
              'load_skill: resolved'
            );
            return result;
          } catch (err) {
            ctx.logger.error({ tool: 'load_skill', err: String(err) }, 'load_skill: failed');
            return { error: 'Skill lookup failed.', available: [] } satisfies LoadSkillError;
          }
        },
      }),
    };
  },
};
