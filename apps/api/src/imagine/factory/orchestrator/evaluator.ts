import { z } from 'zod';
import type { Attachment, Message } from '@chat/sdk';
import type { Evidence, EvidenceKind, TaskContract, TaskResult } from '../types';
import type { CallUsage, ModelRef, StructuredCall } from './calls';
import { rubricLines } from '../roles/design';

/**
 * The evaluator (design §2, «Evaluador → puertas con evidencia»). A task
 * advances only when EVERY acceptance criterion has `ok` evidence of the kind
 * it asks for. The runner's word is never enough:
 *   - command / http / file: the runner's own evidence (exit code, HTTP
 *     status, file check) of that criterion and kind must be ok;
 *   - review / screenshot: an INDEPENDENT verifier call judges them. It gets
 *     the contract and the evidence (and the captures), never the builder's
 *     conversation or summary, on a model that did not build the work.
 * Screenshots are judged with a fixed rubric (design §6).
 */

/**
 * The visual rubric (roles/design.ts `VISUAL_RUBRIC`): concrete PASS / FAIL
 * lines, so a generic or AI-slop look (centered-everything, default purple
 * gradients, emoji icons, cards in cards, low contrast, no hierarchy, broken
 * mobile) fails even when nothing is technically broken.
 */
export const SCREENSHOT_RUBRIC: readonly string[] = rubricLines();

type Criterion = TaskContract['acceptance'][number];

export interface JudgeRequest {
  kind: 'review' | 'screenshot';
  task: TaskContract;
  criteria: Criterion[];
  /** All the evidence the task produced (never its conversation). */
  evidence: Evidence[];
  /** Captures for screenshot criteria, when the computer could read them. */
  images: Array<{ criterionId: string; path: string; mimeType: string; base64: string }>;
  /** The task's last allowed correction round: only blockers fail. */
  finalRound?: boolean;
}

export interface JudgeVerdict {
  criterionId: string;
  ok: boolean;
  detail: string;
}

export type Judge = (
  req: JudgeRequest,
  model: ModelRef,
  signal: AbortSignal
) => Promise<{ verdicts: JudgeVerdict[]; usage: CallUsage }>;

export interface Evaluation {
  ok: boolean;
  /** One evidence per criterion, the one that decided it. */
  evidence: Evidence[];
  failing: Array<{ criterionId: string; text: string; detail: string }>;
  usage: CallUsage[];
  /** The verifier models used, by evidence kind. */
  verifiers: Partial<Record<'review' | 'screenshot', ModelRef>>;
}

export interface EvaluateDeps {
  judge: Judge | null;
  /** The verifier model for a kind (independent of the builders), null when none. */
  verifierFor: (kind: 'review' | 'screenshot') => Promise<ModelRef | null>;
  /** Reads a capture from the computer, null when it cannot. */
  loadImage?: (path: string) => Promise<{ mimeType: string; base64: string } | null>;
  /** Counts one verifier call against the run's budget. */
  onCall?: () => void;
  /** The task is its lineage's last allowed correction round. */
  finalRound?: boolean;
  now: () => number;
  signal: AbortSignal;
}

const JUDGED: ReadonlySet<EvidenceKind> = new Set(['review', 'screenshot']);

/** Evaluates a finished task's evidence against its contract. */
export async function evaluateTask(
  task: TaskContract,
  result: TaskResult,
  deps: EvaluateDeps
): Promise<Evaluation> {
  const decided = new Map<string, Evidence>();
  const usage: CallUsage[] = [];
  const verifiers: Evaluation['verifiers'] = {};

  for (const c of task.acceptance) {
    if (JUDGED.has(c.evidence)) continue;
    const own = result.evidence.filter((e) => e.criterionId === c.id);
    const sameKind = own.filter((e) => e.kind === c.evidence);
    const last = sameKind[sameKind.length - 1];
    decided.set(
      c.id,
      last ?? {
        criterionId: c.id,
        ok: false,
        kind: c.evidence,
        detail:
          own.length > 0
            ? `Evidencia de otro tipo (${own[own.length - 1]!.kind}); se pedía ${c.evidence}.`
            : 'Sin evidencia.',
        at: deps.now(),
      }
    );
  }

  for (const kind of ['review', 'screenshot'] as const) {
    const criteria = task.acceptance.filter((c) => c.evidence === kind);
    if (criteria.length === 0) continue;
    const fail = (c: Criterion, detail: string) =>
      decided.set(c.id, { criterionId: c.id, ok: false, kind, detail, at: deps.now() });

    const images: JudgeRequest['images'] = [];
    let judgeable = criteria;
    if (kind === 'screenshot') {
      judgeable = [];
      for (const c of criteria) {
        const shots = result.evidence.filter(
          (e) => e.criterionId === c.id && e.kind === 'screenshot' && e.artifact
        );
        if (shots.length === 0) {
          fail(c, 'Sin captura que revisar.');
          continue;
        }
        judgeable.push(c);
        for (const s of shots) {
          const img = deps.loadImage ? await deps.loadImage(s.artifact!).catch(() => null) : null;
          if (img) images.push({ criterionId: c.id, path: s.artifact!, ...img });
        }
      }
      if (judgeable.length === 0) continue;
    }

    const model = deps.judge ? await deps.verifierFor(kind) : null;
    if (!deps.judge || !model) {
      for (const c of judgeable) fail(c, 'No hay un verificador independiente disponible.');
      continue;
    }
    verifiers[kind] = model;
    deps.onCall?.();
    let verdicts: JudgeVerdict[];
    try {
      const out = await deps.judge(
        {
          kind,
          task,
          criteria: judgeable,
          evidence: result.evidence,
          images,
          ...(deps.finalRound ? { finalRound: true } : {}),
        },
        model,
        deps.signal
      );
      usage.push(out.usage);
      verdicts = out.verdicts;
    } catch (err) {
      if (deps.signal.aborted) throw err;
      for (const c of judgeable)
        fail(c, `El verificador no respondió: ${err instanceof Error ? err.message : 'error'}.`);
      continue;
    }
    for (const c of judgeable) {
      const v = verdicts.find((x) => x.criterionId === c.id);
      if (!v) fail(c, 'El verificador no dio un veredicto para este criterio.');
      else
        decided.set(c.id, {
          criterionId: c.id,
          ok: v.ok,
          kind,
          detail: v.detail,
          at: deps.now(),
          ...(kind === 'screenshot'
            ? { artifact: images.find((i) => i.criterionId === c.id)?.path }
            : {}),
        });
    }
  }

  const evidence = task.acceptance.map((c) => decided.get(c.id)!);
  const failing = task.acceptance
    .filter((c) => !decided.get(c.id)!.ok)
    .map((c) => ({ criterionId: c.id, text: c.text, detail: decided.get(c.id)!.detail }));
  return { ok: failing.length === 0, evidence, failing, usage, verifiers };
}

const VerdictsSchema = z.object({
  verdicts: z.array(z.object({ criterionId: z.string(), ok: z.boolean(), detail: z.string() })),
});

/** The verifier's messages: the contract and the evidence, nothing else. */
export function judgeMessages(req: JudgeRequest): Message[] {
  const system = [
    'You are an independent verifier in a software factory. You did not build this work: judge it ONLY from the contract and the evidence, and assume it fails until the evidence proves otherwise.',
    "For each criterion answer ok=true only when the evidence demonstrates it; missing, partial or doubtful evidence is ok=false. A verifier's recorded verdict counts as evidence only when its findings are specific; a blocker or major finding fails the criterion.",
    'Write `detail` in the language of the criteria (neutral «tú» in Spanish): one or two sentences on what you saw and, when it fails, exactly what to fix.',
    ...(req.kind === 'screenshot'
      ? [
          'Grade every capture against this rubric. A FAIL line fails the criterion when the problem is clear in the capture; name the item ids that failed in `detail`. A capture that looks like a generic template fails `distinctiveness` even when nothing is broken. Apply `responsive` to mobile captures; an item the capture cannot show (an error state on a happy-path screen) is not failed for its absence.',
          'Sizes, spacing and contrast you can only ESTIMATE from pixels (a tap target of about 40 px, a contrast near the limit) fail only when obviously wrong (controls clearly tiny, text hard to read); otherwise pass and add them to `detail` as notes.',
          ...SCREENSHOT_RUBRIC.map((r) => `- ${r}`),
        ]
      : []),
    ...(req.finalRound
      ? [
          'This is the task\'s LAST correction round. Fail only blockers a person would hit at once: broken or cut layout, horizontal scroll, overlapping or unreadable text, placeholder or raw content, a blank or error screen, a requirement plainly missing. Everything else: pass, and list it in `detail` as a note for later.',
        ]
      : []),
  ].join('\n');
  const contract = {
    title: req.task.title,
    role: req.task.role,
    outputs: req.task.outputs,
    criteria: req.criteria.map((c) => ({ id: c.id, text: c.text })),
  };
  const evidence = req.evidence.map((e) => ({
    criterionId: e.criterionId,
    kind: e.kind,
    ok: e.ok,
    detail: e.detail.slice(0, 2_000),
    ...(e.artifact ? { artifact: e.artifact } : {}),
  }));
  const attachments: Attachment[] = req.images.map((i) => ({
    type: 'image',
    base64: i.base64,
    mimeType: i.mimeType,
    name: `${i.criterionId}: ${i.path}`,
  }));
  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `Contract:\n${JSON.stringify(contract, null, 2)}\n\nEvidence:\n${JSON.stringify(evidence, null, 2)}`,
      ...(attachments.length > 0 ? { attachments } : {}),
    },
  ];
}

/** A `Judge` over structured calls (production). */
export function structuredJudge(structured: (model: ModelRef) => StructuredCall): Judge {
  return async (req, model, signal) => {
    const out = await structured(model)({
      messages: judgeMessages(req),
      schema: VerdictsSchema,
      signal,
      // Verdicts with findings, after a reasoning model's thinking.
      maxTokens: 8_000,
    });
    return { verdicts: out.object.verdicts, usage: out.usage };
  };
}
