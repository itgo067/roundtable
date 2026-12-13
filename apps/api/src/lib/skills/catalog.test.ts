import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  defaultBuiltinSkillsDir,
  getBuiltinSkills,
  loadBuiltinSkillsFrom,
  normalizeSkillName,
  parseFrontMatter,
  parseSkillFile,
  pickLang,
  SKILL_NAME_RE,
} from './catalog';

describe('skill catalog', () => {
  it('parses front matter and body', () => {
    const parsed = parseFrontMatter('---\nname: a-b\ntitle_es: "Hola"\n---\n\n# Body\ntext\n');
    expect(parsed).toEqual({ meta: { name: 'a-b', title_es: 'Hola' }, body: '# Body\ntext' });
    expect(parseFrontMatter('# no front matter')).toBeNull();
  });

  it('rejects files without a valid name, description or body', () => {
    expect(parseSkillFile('---\nname: Bad Name\ndescription: x\n---\nbody')).toBeNull();
    expect(parseSkillFile('---\nname: ok-name\n---\nbody')).toBeNull();
    expect(parseSkillFile('---\nname: ok-name\ndescription: x\n---\n')).toBeNull();
    expect(parseSkillFile('---\nname: ok-name\ndescription: x\n---\nbody')).toMatchObject({
      name: 'ok-name',
      description: { es: 'x', en: 'x' },
      title: { es: 'ok-name', en: 'ok-name' },
    });
  });

  it('ships the required built-in skills with ES and EN descriptions', () => {
    const skills = loadBuiltinSkillsFrom(defaultBuiltinSkillsDir());
    const names = skills.map((s) => s.name);
    for (const required of [
      'deep-research',
      'draft-message',
      'code-review',
      'project-plan',
      'data-analysis',
      'meeting-notes',
    ]) {
      expect(names).toContain(required);
    }
    for (const s of skills) {
      expect(SKILL_NAME_RE.test(s.name)).toBe(true);
      expect(s.description.es).not.toEqual('');
      expect(s.description.en).not.toEqual('');
      expect(s.description.es).not.toEqual(s.description.en);
      expect(s.title.es && s.title.en).toBeTruthy();
      expect(s.instructions.length).toBeGreaterThan(200);
      // One-line descriptions keep the prompt catalog compact.
      expect(s.description.en.length).toBeLessThanOrEqual(160);
      expect(s.description.es.length).toBeLessThanOrEqual(160);
    }
    expect(getBuiltinSkills().map((s) => s.name)).toEqual(names);
  });

  it('ships the ported open-source document and design skills with attribution', () => {
    const skills = loadBuiltinSkillsFrom(defaultBuiltinSkillsDir());
    const ported = [
      'docx',
      'pdf',
      'pptx',
      'xlsx',
      'canvas-design',
      'frontend-design',
      'theme-factory',
    ];
    for (const name of ported) {
      const skill = skills.find((s) => s.name === name);
      expect(skill, name).toBeDefined();
      expect(skill!.attribution).toMatchObject({ license: 'Apache-2.0' });
      expect(skill!.attribution!.source).toMatch(
        /^https:\/\/github\.com\/anthropics\/skills\/tree\/[0-9a-f]{40}\/skills\//
      );
      // The original license travels with the skill, unmodified.
      const licensePath = join(defaultBuiltinSkillsDir(), skill!.attribution!.licenseFile!);
      expect(existsSync(licensePath)).toBe(true);
      expect(readFileSync(licensePath, 'utf8')).toMatch(
        /Apache License\s+Version 2\.0, January 2004/
      );
      // Attribution header at the top of the instructions.
      expect(skill!.instructions.slice(0, 400)).toMatch(/anthropics\/skills/);
    }
    // Anthropic's own brand skill is deliberately not ported.
    expect(skills.some((s) => s.name === 'brand-guidelines')).toBe(false);
  });

  it('returns an empty catalog for a missing directory', () => {
    expect(loadBuiltinSkillsFrom('/nonexistent/skills')).toEqual([]);
  });

  it('normalizes names and picks a language', () => {
    expect(normalizeSkillName(' /Deep-Research ')).toBe('deep-research');
    expect(pickLang('en-US')).toBe('en');
    expect(pickLang('es')).toBe('es');
    expect(pickLang(undefined)).toBe('es');
  });
});
