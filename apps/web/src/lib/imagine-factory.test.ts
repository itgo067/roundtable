import { describe, expect, it } from 'vitest';
import {
  applyFactoryEvent,
  budgetUse,
  factoryNeedsYou,
  isFactoryEvent,
  lineages,
  memberStatus,
  parseFactoryState,
  planStages,
  progress,
  slugOf,
} from './imagine-factory';

import { rawState, rawTask } from '../test/factory-state';

describe('factory state', () => {
  it('parses a FactoryState and rejects the v1 engine state', () => {
    const s = parseFactoryState(rawState())!;
    expect(s.title).toBe('Turnos Lola');
    expect(s.slug).toBe('turnos-lola');
    expect(s.team).toHaveLength(7);
    expect(s.preview).toEqual({ port: 5173 });
    expect(parseFactoryState({ projectId: 'p1', phase: 'build', team: [] })).toBeNull();
    expect(slugOf('/etc/passwd')).toBeNull();
  });

  it('keeps the newest revision: an older or repeated event changes nothing', () => {
    const newer = parseFactoryState(rawState({ revision: 12 }))!;
    expect(applyFactoryEvent(newer, { state: rawState({ revision: 11 }) })).toBe(newer);
    expect(applyFactoryEvent(newer, { state: rawState({ revision: 12 }) })).toBe(newer);
    expect(applyFactoryEvent(newer, { state: rawState({ revision: 13 }) })!.revision).toBe(13);
    // A re-attach starts from nothing and draws the same from one event.
    expect(applyFactoryEvent(undefined, { state: rawState() })!.revision).toBe(10);
    expect(isFactoryEvent({ type: 'imagine.factory.task' })).toBe(true);
    expect(isFactoryEvent({ type: 'imagine.member' })).toBe(false);
  });

  it('reads the saved shape and keeps the app port across snapshots', () => {
    const saved = parseFactoryState({ kind: 'factory', state: rawState({ preview: undefined }) })!;
    expect(saved.runId).toBe('run-1');
    expect(saved.preview).toBeNull();
    const started = applyFactoryEvent(saved, {
      type: 'imagine.factory.agent',
      event: { type: 'task.tool.call', tool: 'proc_start', input: { port: 4321 } },
      state: rawState({ preview: undefined, revision: 11 }),
    })!;
    expect(started.preview).toEqual({ port: 4321 });
    // The next snapshot (no port in the state) keeps it.
    const later = applyFactoryEvent(started, {
      state: rawState({ preview: undefined, revision: 12 }),
    })!;
    expect(later.preview).toEqual({ port: 4321 });
  });

  it('groups corrections with the task they correct', () => {
    const s = parseFactoryState(rawState())!;
    const all = lineages(s);
    expect(all.map((l) => l.id)).toEqual(['req', 'arch', 'fe', 'be', 'qa', 'rev', 'ship']);
    const qa = all.find((l) => l.id === 'qa')!;
    expect(qa.attempts.map((a) => a.id)).toEqual(['qa', 'qa.r1']);
    expect(qa.current.id).toBe('qa.r1');
    // A dependency on a correction points at its planned task.
    expect(qa.after.sort()).toEqual(['be', 'fe']);
    expect(progress(s)).toEqual({ done: 4, total: 7, corrections: 1 });
  });

  it('lays out stages in order with parallel tasks side by side', () => {
    const s = parseFactoryState(rawState())!;
    const stages = planStages(s);
    expect(stages.map((x) => x.stage)).toEqual([
      'discovery',
      'design',
      'build',
      'verify',
      'deliver',
    ]);
    const build = stages.find((x) => x.stage === 'build')!;
    expect(build.rows).toHaveLength(1);
    expect(build.rows[0]!.map((l) => l.role)).toEqual(['frontend', 'backend']);
    const verify = stages.find((x) => x.stage === 'verify')!;
    expect(verify.rows[0]!.map((l) => l.role)).toEqual(['qa', 'reviewer']);
  });

  it('reads the model ladder step (1-based) and why it climbed', () => {
    const s = parseFactoryState(
      rawState({
        tasks: {
          a: rawTask('a', 'backend', [], 'done', {
            model: { model: { provider: 'p', modelId: 'm' }, step: 2, steps: 6, climbed: 'review' },
          }),
          b: rawTask('b', 'frontend', [], 'done', {
            model: { model: { provider: 'p', modelId: 'm' }, step: 0, steps: 1 },
          }),
          c: rawTask('c', 'docs', [], 'done', {
            model: { model: { provider: 'p', modelId: 'm' }, step: 0, steps: 3, climbed: '??' },
          }),
        },
        order: ['a', 'b', 'c'],
      })
    )!;
    expect(s.tasks.a!.ladder).toEqual({ step: 3, of: 6, climbed: 'review' });
    // A one-step ladder says nothing; an unknown reason is dropped.
    expect(s.tasks.b!.ladder).toBeUndefined();
    expect(s.tasks.c!.ladder).toEqual({ step: 1, of: 3 });
  });

  it('a stage with a chain puts each step in its own row', () => {
    const s = parseFactoryState(
      rawState({
        tasks: {
          req: rawTask('req', 'product', [], 'done'),
          req2: rawTask('req2', 'requirements', ['req'], 'running'),
          res: rawTask('res', 'research', ['req'], 'pending'),
        },
        order: ['req', 'req2', 'res'],
      })
    )!;
    const [discovery] = planStages(s);
    expect(discovery!.rows.map((r) => r.map((l) => l.id))).toEqual([['req'], ['req2', 'res']]);
  });

  it('derives each member status from its current tasks', () => {
    const s = parseFactoryState(rawState())!;
    expect(memberStatus(s, 'product')).toBe('done');
    expect(memberStatus(s, 'frontend')).toBe('working');
    expect(memberStatus(s, 'qa')).toBe('waiting');
    expect(memberStatus(s, 'release')).toBe('blocked');
    const failed = parseFactoryState(
      rawState({ tasks: { qa: rawTask('qa', 'qa', [], 'failed') }, order: ['qa'] })
    )!;
    expect(memberStatus(failed, 'qa')).toBe('failed');
  });

  it('budget use and when the run needs the person', () => {
    const s = parseFactoryState(rawState())!;
    const u = budgetUse(s.budget);
    expect(u.tokens).toBe(400_000);
    expect(u.minutes).toBe(50);
    expect(u.worst).toBe(0.5);
    expect(factoryNeedsYou(s)).toBe(true);
    expect(factoryNeedsYou(parseFactoryState(rawState({ approvals: [] }))!)).toBe(false);
    expect(
      factoryNeedsYou(parseFactoryState(rawState({ approvals: [], status: 'budget_exhausted' }))!)
    ).toBe(true);
  });
});
