import type { ModelRef } from './calls';
import { AGENT_PROVIDER } from '../runtime/cli-agents';

/**
 * The model ladder (idea from Reactobus/claude-orchestra, MIT, made
 * provider-agnostic): for one kind of work, the person's connected models
 * ordered from the cheapest capable step to the strongest one, each model
 * split into its effort levels. A task starts on its class's step and climbs
 * one step when its WORK fails (a rejected review, checks still red), never
 * down within a run. Classes are the roles; each class's start learns from
 * the person's past runs (three identical outcomes in a row move it).
 *
 * Pure: the pool supplies strengths, prices and efforts (pool.ts), the
 * scheduler climbs, and the attempt log feeds `learnedOffset`.
 */

/** Everything the ladder needs about one candidate model. */
export interface LadderCandidate {
  ref: ModelRef;
  /** Router strength for the work (0-10, model-strengths.ts). */
  strength: number;
  /** Blended USD per million tokens (an estimate when unknown). */
  price: number;
  /** Effort ids the model supports, in the catalogue's order (empty: none). */
  efforts: readonly string[];
}

export interface LadderStep {
  model: ModelRef;
  strength: number;
  price: number;
}

export interface Ladder {
  steps: LadderStep[];
  /** The step a class starts on before learning (light work: 0). */
  base: number;
}

/** Steps kept at most (orchestra's ladder has 15). */
export const MAX_LADDER_STEPS = 15;
/** Effort levels kept per model: the low end, the default and the top. */
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/** Strengths this close count as a tie (then cost and time decide). */
const TIE = 0.5;

/** Up to three of a model's efforts, from lightest to strongest. */
export function ladderEfforts(efforts: readonly string[]): string[] {
  const known = [...new Set(efforts)]
    .filter((e) => EFFORT_ORDER.includes(e) && e !== 'none' && e !== 'minimal')
    .sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
  if (known.length <= 3) return known;
  const mid = known.includes('medium') ? 'medium' : known[Math.floor(known.length / 2)]!;
  const top = known.includes('high') && !known.includes('xhigh') ? 'high' : known.at(-1)!;
  return [...new Set([known[0]!, mid, top])];
}

/** Past results of one option (a model) for a class: accepted attempts only. */
export interface OptionStats {
  samples: number;
  avgCostUsd: number;
  avgMinutes: number;
}

/**
 * Orchestra's money-versus-time rule between two options with at least two
 * samples each: one at least 30 % cheaper and at most 25 % slower wins; when
 * it saves under 15 %, the faster wins; in between, the faster wins only when
 * it saves more than 30 minutes a task. Negative: `a` first; positive: `b`;
 * 0: no verdict (too few samples or a draw).
 */
export function compareOptions(a?: OptionStats, b?: OptionStats): number {
  if (!a || !b || a.samples < 2 || b.samples < 2) return 0;
  const [cheap, dear, sign] = a.avgCostUsd <= b.avgCostUsd ? [a, b, -1] : [b, a, 1];
  if (dear.avgCostUsd <= 0) return 0;
  const saving = 1 - cheap.avgCostUsd / dear.avgCostUsd;
  const slower = dear.avgMinutes > 0 ? cheap.avgMinutes / dear.avgMinutes - 1 : 0;
  const cheapWins = () => sign;
  const fasterWins = () =>
    cheap.avgMinutes === dear.avgMinutes ? 0 : cheap.avgMinutes < dear.avgMinutes ? sign : -sign;
  if (saving >= 0.3 && slower <= 0.25) return cheapWins();
  if (saving < 0.15) return fasterWins();
  return Math.abs(cheap.avgMinutes - dear.avgMinutes) > 30 ? fasterWins() : cheapWins();
}

const refKey = (r: ModelRef) => `${r.provider}:${r.modelId}`;

/**
 * Builds the ladder for one kind of work: models from weakest to strongest
 * (near-ties: cheaper first, or the money/time rule when there is history),
 * each expanded into its efforts. Over `MAX_LADDER_STEPS`, the lowest steps
 * go first: the top of the ladder is what a failing task needs.
 */
export function buildLadder(
  candidates: readonly LadderCandidate[],
  qualityBar: number,
  stats: ReadonlyMap<string, OptionStats> = new Map()
): Ladder {
  const unique = candidates.filter(
    (c, i) => candidates.findIndex((o) => refKey(o.ref) === refKey(c.ref)) === i
  );
  const ordered = [...unique].sort((a, b) => {
    if (Math.abs(a.strength - b.strength) >= TIE) return a.strength - b.strength;
    const rule = compareOptions(stats.get(refKey(a.ref)), stats.get(refKey(b.ref)));
    return rule !== 0 ? rule : a.price - b.price;
  });
  let steps: LadderStep[] = ordered.flatMap((c) => {
    const efforts = ladderEfforts(c.efforts);
    const base = { provider: c.ref.provider, modelId: c.ref.modelId };
    return efforts.length === 0
      ? [{ model: base, strength: c.strength, price: c.price }]
      : efforts.map((effort) => ({
          model: { ...base, effort },
          strength: c.strength,
          price: c.price,
        }));
  });
  if (steps.length > MAX_LADDER_STEPS) steps = steps.slice(steps.length - MAX_LADDER_STEPS);
  // Demanding work starts on the first model that clears the router's bar for
  // it (its default effort when it has several); none clears it: the strongest.
  const firstCapable = steps.findIndex((s) => s.strength >= qualityBar);
  let base = firstCapable >= 0 ? firstCapable : Math.max(0, steps.length - 1);
  const same = (i: number) => steps[i] && sameRef(steps[i]!.model, steps[base]!.model);
  if (steps.length > 0 && same(base + 1) && same(base + 2)) base += 1;
  return { steps, base };
}

const sameRef = (a: ModelRef, b: ModelRef) => a.provider === b.provider && a.modelId === b.modelId;

/** Where a class starts: its base, light work at the bottom, plus what it learned. */
export function startStep(ladder: Ladder, light: boolean, offset: number): number {
  if (ladder.steps.length === 0) return 0;
  const from = light ? 0 : ladder.base;
  return Math.min(ladder.steps.length - 1, Math.max(0, from + offset));
}

/** The next step up, or null at the top. */
export function nextStep(ladder: Ladder, current: number): number | null {
  return current + 1 < ladder.steps.length ? current + 1 : null;
}

/** How one line of work (a task and its corrections) ended, for learning. */
export type LineOutcome = 'held' | 'raised';

/** Identical outcomes in a row that move a class's start (orchestra: three). */
export const LEARN_STREAK = 3;
/** How far learning moves a class from its base, either way. */
export const MAX_OFFSET = 3;

/**
 * A class's learned offset, replaying its outcomes oldest first: three lines
 * in a row that held on their start step lower it one step (cheaper work did
 * the job); three that had to climb raise it one.
 */
export function learnedOffset(outcomes: readonly LineOutcome[]): number {
  let offset = 0;
  let kind: LineOutcome | null = null;
  let n = 0;
  for (const o of outcomes) {
    n = kind === o ? n + 1 : 1;
    kind = o;
    if (n === LEARN_STREAK) {
      offset = Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, offset + (o === 'raised' ? 1 : -1)));
      kind = null;
      n = 0;
    }
  }
  return offset;
}

/** Why a task is on its step, in one human line (shown on the graph node). */
export type ClimbReason = 'review' | 'checks' | 'stuck' | 'failed';

export const CLIMB_REASON_TEXT: Readonly<Record<ClimbReason, string>> = {
  review: 'la revisión encontró errores',
  checks: 'las pruebas siguieron en rojo',
  stuck: 'no avanzó',
  failed: 'la tarea no se completó',
};

/** Steps of an agent CLI («Usa tu agente»): its model alias and effort. */
export function agentLadder(agentId: string): ModelRef[] {
  if (agentId === 'claude-code')
    return [
      { provider: AGENT_PROVIDER, modelId: 'claude-code', variant: 'sonnet', effort: 'medium' },
      { provider: AGENT_PROVIDER, modelId: 'claude-code', variant: 'sonnet', effort: 'high' },
      { provider: AGENT_PROVIDER, modelId: 'claude-code', variant: 'opus', effort: 'high' },
    ];
  return [
    { provider: AGENT_PROVIDER, modelId: agentId, effort: 'medium' },
    { provider: AGENT_PROVIDER, modelId: agentId, effort: 'high' },
  ];
}
