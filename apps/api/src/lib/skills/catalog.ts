import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Skills: named markdown instruction packs the model loads on demand with the
 * `load_skill` tool (see docs/skills.md).
 *
 * Built-in skills ship as markdown files in `apps/api/skills/builtin/*.md`,
 * each with a small YAML-like front matter (`name`, `title_es/en`,
 * `description_es/en`). They are read once per process and cached. User skills
 * live in the `Skill` table (per user) and are handled by `./user-skills.ts`.
 */

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const MAX_SKILL_DESCRIPTION = 200;
export const MAX_SKILL_INSTRUCTIONS = 20_000;
export const MAX_USER_SKILLS = 50;

export interface LocalizedText {
  es: string;
  en: string;
}

/** Upstream origin of a third-party skill (front matter `source`, `license`...). */
export interface SkillAttribution {
  source: string;
  license: string;
  /** License text shipped next to the skill, relative to the skills folder. */
  licenseFile?: string;
  copyright?: string;
}

export interface BuiltinSkill {
  name: string;
  title: LocalizedText;
  description: LocalizedText;
  instructions: string;
  attribution?: SkillAttribution;
}

/** Entry of the compact catalog the model sees (name + one line). */
export interface SkillCatalogEntry {
  name: string;
  description: string;
  source: 'builtin' | 'user';
}

/** `apps/api/skills/builtin` from both `src/lib/skills` and `dist/lib/skills`. */
export function defaultBuiltinSkillsDir(): string {
  return process.env.SKILLS_DIR ?? join(__dirname, '..', '..', '..', 'skills', 'builtin');
}

/** Parses `---\nkey: value\n---\nbody`. Returns null when there is no front matter. */
export function parseFrontMatter(
  source: string
): { meta: Record<string, string>; body: string } | null {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return null;
  const end = text.indexOf('\n---', 4);
  if (end === -1) return null;
  const meta: Record<string, string> = {};
  for (const line of text.slice(4, end).split('\n')) {
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (m) meta[m[1]!] = m[2]!.trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  const body = text.slice(end + 4).replace(/^[^\n]*\n/, '');
  return { meta, body: body.trim() };
}

/** Builds a `BuiltinSkill` from a markdown file's contents (null when invalid). */
export function parseSkillFile(source: string): BuiltinSkill | null {
  const parsed = parseFrontMatter(source);
  if (!parsed) return null;
  const { meta, body } = parsed;
  const name = meta.name ?? '';
  if (!SKILL_NAME_RE.test(name) || !body) return null;
  const descEs = meta.description_es ?? meta.description ?? '';
  const descEn = meta.description_en ?? meta.description ?? descEs;
  if (!descEs && !descEn) return null;
  return {
    name,
    title: { es: meta.title_es ?? name, en: meta.title_en ?? meta.title_es ?? name },
    description: { es: descEs || descEn, en: descEn || descEs },
    instructions: body,
    ...(meta.source && meta.license
      ? {
          attribution: {
            source: meta.source,
            license: meta.license,
            ...(meta.license_file ? { licenseFile: meta.license_file } : {}),
            ...(meta.upstream_copyright ? { copyright: meta.upstream_copyright } : {}),
          },
        }
      : {}),
  };
}

/** Reads every `*.md` skill in `dir`, sorted by name. Invalid files are skipped. */
export function loadBuiltinSkillsFrom(dir: string): BuiltinSkill[] {
  if (!existsSync(dir)) return [];
  const skills: BuiltinSkill[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.md')) continue;
    const skill = parseSkillFile(readFileSync(join(dir, file), 'utf8'));
    if (skill && !skills.some((s) => s.name === skill.name)) skills.push(skill);
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

let cache: BuiltinSkill[] | undefined;

/** Built-in skills (read once, cached for the process lifetime). */
export function getBuiltinSkills(): BuiltinSkill[] {
  cache ??= loadBuiltinSkillsFrom(defaultBuiltinSkillsDir());
  return cache;
}

/** Test hook: forget the cached built-in catalog. */
export function resetBuiltinSkillsCache(): void {
  cache = undefined;
}

export function findBuiltinSkill(name: string): BuiltinSkill | undefined {
  return getBuiltinSkills().find((s) => s.name === name);
}

/** `en*` locales get English, everything else Spanish (the product default). */
export function pickLang(locale: string | undefined): 'es' | 'en' {
  return locale?.toLowerCase().startsWith('en') ? 'en' : 'es';
}

/** Normalizes what a user or model typed (`/Deep-Research ` → `deep-research`). */
export function normalizeSkillName(raw: string): string {
  return raw.trim().replace(/^\//, '').toLowerCase();
}
