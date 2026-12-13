import { describe, expect, it } from 'vitest';
import type { RoleId, TaskContract } from '../types';
import { ROLE_IDS, ROLE_REGISTRY } from '../orchestrator/roles';
import { SCREENSHOT_RUBRIC, judgeMessages } from '../orchestrator/evaluator';
import { FACTORY_KINDS, detectFactoryKind, factoryKindById, kindForPlanner } from '../kinds';
import { checkFromText } from '../runtime/checks';
import { normalizePlan, validatePlan, type RawPlan } from '../orchestrator/planner';
import {
  ROLE_BRIEFS,
  VERIFIER_STANCE,
  createRoleInstructions,
  isCorrection,
  roleInstructions,
} from './instructions';
import { GENERIC_LOOKS, VISUAL_RUBRIC } from './design';
import { PATHS } from './conventions';

const task = (role: RoleId, over: Partial<TaskContract> = {}): TaskContract => ({
  id: `${role}-1`,
  role,
  title: 'Tarea',
  dependsOn: [],
  inputs: [],
  outputs: [],
  acceptance: [],
  budget: { maxSteps: 10, maxTokens: 10_000, maxMinutes: 5 },
  ...over,
});

const text = (role: RoleId, over: Partial<TaskContract> = {}, kind?: string) =>
  roleInstructions(task(role, over), ROLE_REGISTRY[role], kind ? { kind } : {});

const VERIFIERS = ROLE_IDS.filter((id) => ROLE_REGISTRY[id].independent);
const BUILDERS = ROLE_IDS.filter((id) => !ROLE_REGISTRY[id].independent);

describe('role instructions', () => {
  it('every one of the 18 roles has a complete brief and instructions', () => {
    expect(Object.keys(ROLE_BRIEFS).sort()).toEqual([...ROLE_IDS].sort());
    for (const id of ROLE_IDS) {
      const b = ROLE_BRIEFS[id];
      expect(b.mission.length, id).toBeGreaterThan(40);
      expect(b.boundaries.length, id).toBeGreaterThan(0);
      expect(b.workflow.length, id).toBeGreaterThan(0);
      expect(b.done.length, id).toBeGreaterThan(0);
      expect(b.handoff.length, id).toBeGreaterThan(0);
      const t = text(id);
      for (const h of [
        '# Your role: ',
        '## Boundaries',
        '## How you work',
        '## Using the computer',
        '## Done means',
        '## Hand-off',
        '## Language',
      ])
        expect(t, `${id}: ${h}`).toContain(h);
      expect(t).toContain('never claim success');
      expect(t).toContain('neutral «tú»');
    }
  });

  it('plugs into the runner as instructions(task, role)', () => {
    const fn = createRoleInstructions({ kind: 'dashboard' });
    const out = fn(task('frontend'), ROLE_REGISTRY.frontend);
    expect(out).toContain('# Your role: frontend');
    expect(out).toContain('## This project: Dashboard');
  });

  it('verifiers are adversarial; builders are not', () => {
    expect(VERIFIERS.sort()).toEqual(['auditor', 'performance', 'qa', 'reviewer', 'security']);
    for (const id of VERIFIERS) {
      const t = text(id);
      expect(t, id).toContain(VERIFIER_STANCE);
      expect(t).toMatch(/assume it is broken/);
      expect(t).toMatch(/No evidence means fail/);
      expect(t).toMatch(/Never from what a builder claims/);
      expect(t).toContain('record_verdict');
      expect(ROLE_BRIEFS[id].boundaries.join(' ')).toMatch(/never fix/i);
    }
    for (const id of BUILDERS) expect(text(id), id).not.toContain(VERIFIER_STANCE);
  });

  it('the tool guide only names tools the role has', () => {
    expect(text('backend')).toContain('proc_start');
    expect(text('reviewer')).not.toContain('proc_start:');
    expect(text('reviewer')).toContain('git_checkpoint');
    expect(text('qa')).toContain('heredoc');
    expect(text('product')).toContain('ask_human');
    expect(text('docs')).not.toContain('- exec:');
  });

  it('builders hand work over through files in the repository', () => {
    expect(text('architect')).toContain(PATHS.openapi);
    expect(text('architect')).toContain(PATHS.decisions);
    expect(text('uxui')).toContain(PATHS.designSystem);
    expect(text('uxui')).toContain(PATHS.tokens);
    expect(text('frontend')).toContain(PATHS.openapi);
    expect(text('backend')).toContain(PATHS.openapi);
    expect(text('product')).toContain('docs/product.md');
  });

  it('uxui chooses a direction and writes a full design system before any frontend code', () => {
    const t = text('uxui');
    for (const s of [
      'Choose a visual direction',
      'Color strategy',
      'prefers-color-scheme: dark',
      '--font-display',
      '--text-',
      '--space-',
      '--radius-',
      '--shadow-',
      '--duration-',
      'Components',
      'empty',
      'loading',
      'error',
      'Responsive rules',
      'Craft floor',
      'Refuse',
    ])
      expect(t, s).toContain(s);
    for (const look of GENERIC_LOOKS) expect(t).toContain(look);
  });

  it('frontend implements the system faithfully and checks desktop and mobile captures', () => {
    const t = text('frontend');
    expect(t).toContain('var()');
    expect(t).toContain('desktop AND mobile');
    expect(t).toContain('Craft floor');
    expect(t).toContain('Visual rubric');
    expect(t).toContain("base: './'");
    expect(t).toContain('vite preview');
  });

  it('a correction task gets the correction section', () => {
    expect(isCorrection(task('backend', { id: 'api.fix1' }))).toBe(true);
    expect(isCorrection(task('backend', { inputs: ['Corrección (ronda 1): x'] }))).toBe(true);
    expect(isCorrection(task('qa', { id: 'qa.r1' }))).toBe(false);
    expect(text('backend', { id: 'api.fix2' })).toContain('## This is a correction');
    expect(text('backend')).not.toContain('## This is a correction');
  });

  it('keeps internal names out', () => {
    for (const id of ROLE_IDS)
      expect(text(id, {}, 'webapp')).not.toMatch(/roundtable|r8e|wonder|synesis/i);
  });
});

describe('visual rubric', () => {
  const all = SCREENSHOT_RUBRIC.join('\n').toLowerCase();

  it('covers the generic and broken looks the owner complained about', () => {
    for (const failure of [
      'centered-everything',
      'purple',
      'gradient',
      'emoji',
      'cards nested in cards',
      'low contrast',
      'no visual hierarchy',
      'broken mobile',
      'horizontal scroll',
      'lorem ipsum',
    ])
      expect(all, failure).toContain(failure);
  });

  it('every item is gradeable: a pass and a fail line', () => {
    expect(SCREENSHOT_RUBRIC).toHaveLength(VISUAL_RUBRIC.length);
    for (const r of SCREENSHOT_RUBRIC) expect(r).toMatch(/PASS when .+ FAIL if .+/);
  });

  it('the visual verifier gets the rubric and a strict stance', () => {
    const t: TaskContract = task('frontend', {
      acceptance: [{ id: 's', text: 'captura de `:5173/` en móvil', evidence: 'screenshot' }],
    });
    const [system] = judgeMessages({
      kind: 'screenshot',
      task: t,
      criteria: t.acceptance,
      evidence: [],
      images: [],
    });
    expect(system!.content).toContain('distinctiveness');
    expect(system!.content).toContain('assume it fails');
    for (const r of SCREENSHOT_RUBRIC) expect(system!.content).toContain(r);
  });
});

describe('project kinds', () => {
  const ids = FACTORY_KINDS.map((k) => k.id);

  it('covers the kinds the factory supports', () => {
    expect(ids).toEqual([
      'landing',
      'webapp',
      'dashboard',
      'api',
      'cli',
      'native',
      'game',
      'data-ai',
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("default teams are valid against the registry and every template's role is on the team", () => {
    for (const k of FACTORY_KINDS) {
      expect(new Set(k.team).size, k.id).toBe(k.team.length);
      for (const r of k.team) expect(ROLE_REGISTRY[r], `${k.id}: ${r}`).toBeDefined();
      for (const c of k.criteria) expect(k.team, `${k.id}: ${c.role}`).toContain(c.role);
      for (const r of k.team)
        expect(
          k.criteria.some((c) => c.role === r),
          `${k.id}: ${r} has no criterion`
        ).toBe(true);
      expect(k.team, k.id).toContain('product');
      expect(k.team, k.id).toContain('auditor');
      expect(
        k.team.some((r) => ROLE_REGISTRY[r].independent && r !== 'auditor'),
        k.id
      ).toBe(true);
      if (k.mode) {
        expect(k.team, k.id).toContain('uxui');
        expect(k.team, k.id).toContain('frontend');
      }
    }
  });

  it('every runnable template has a spec the runtime parses; review only for verifiers', () => {
    for (const k of FACTORY_KINDS)
      for (const c of k.criteria) {
        if (c.evidence === 'review')
          expect(ROLE_REGISTRY[c.role].independent, `${k.id}/${c.id}`).toBe(true);
        else expect(checkFromText(c), `${k.id}/${c.id}: ${c.text}`).not.toBeNull();
      }
  });

  it("a plan built from a kind's defaults passes the planner's validation", () => {
    const deps: Partial<Record<RoleId, RoleId[]>> = {
      architect: ['product'],
      uxui: ['product'],
      data: ['architect'],
      backend: ['architect'],
      integrations: ['architect'],
      frontend: ['uxui'],
      native: ['frontend'],
    };
    for (const k of FACTORY_KINDS) {
      const builders = k.team.filter(
        (r) => !ROLE_REGISTRY[r].independent && r !== 'docs' && r !== 'release'
      );
      const raw: RawPlan = {
        brief: { title: k.name.es, summary: 'x', audience: 'x', goals: [], outOfScope: [] },
        team: k.team.map((role) => ({ role, reason: 'x' })),
        tasks: k.team.map((role) => ({
          id: role,
          role,
          title: role,
          dependsOn: ROLE_REGISTRY[role].independent
            ? role === 'auditor'
              ? k.team.filter((r) => r !== 'auditor')
              : builders
            : role === 'docs' || role === 'release'
              ? builders
              : (deps[role] ?? []).filter((d) => k.team.includes(d)),
          inputs: [],
          outputs: [],
          acceptance: k.criteria
            .filter((c) => c.role === role)
            .map(({ id, text, evidence }) => ({ id, text, evidence })),
          budget: { maxSteps: 40, maxTokens: 100_000, maxMinutes: 20 },
          approval: null,
        })),
      };
      expect(validatePlan(normalizePlan(raw)), k.id).toEqual([]);
    }
  });

  it('detects a kind from the request and describes it for the planner', () => {
    expect(detectFactoryKind('Quiero un dashboard de ventas con métricas')?.id).toBe('dashboard');
    expect(detectFactoryKind('A CLI to rename photos')?.id).toBe('cli');
    expect(detectFactoryKind('un juego de memoria')?.id).toBe('game');
    expect(detectFactoryKind('algo')).toBeNull();
    expect(factoryKindById('nope')).toBeNull();
    const note = kindForPlanner(factoryKindById('webapp')!);
    expect(note).toContain('Equipo por defecto: product, architect, uxui, backend, frontend');
    expect(note).toContain('`GET :3000/api/health` responde 200 con `ok`');
  });
});
