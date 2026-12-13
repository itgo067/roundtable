import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ProjectFile } from './workspace';

/**
 * Typed check results (docs/imagine.md, «Verificaciones»). Every check the
 * team runs on a version (the deterministic static checks, the design-token
 * scan, the runtime probe in the user's preview, the app's self-test and
 * Revisa's model review) produces an `ImagineCheck`. The engine decides ONLY
 * on these typed fields (`isGood`), never on prose.
 *
 * Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 */

export interface CheckClaim {
  /** Stable id («js-syntax», «viewport», «does-what-asked»…). */
  id: string;
  /** What was claimed, in one human line. */
  title: string;
  passed: boolean;
  /** Why it passed or failed (where, what to change). */
  detail: string;
  /**
   * Must hold: a failure here is a defect (broken script, blocked request);
   * it triggers «Ronda 0» self-repair before Revisa. Absent = should hold.
   */
  must?: boolean;
}

export interface ImagineCheck {
  /** static · tokens · runtime · selftest · review */
  id: string;
  passed: boolean;
  /** Optional score (0–1). Without a threshold it is informational only. */
  score?: number;
  threshold?: number;
  claims: CheckClaim[];
  /** What could not be observed. An unknown is never a pass. */
  unknowns: string[];
  /** One short line about the check (warnings, «reutilizado de v3»). */
  note: string;
}

/**
 * THE rule: a check is good only when it passed, nothing is unknown, every
 * claim passed and the score (when it has a threshold) reaches it.
 */
export function isGood(c: ImagineCheck): boolean {
  return (
    c.passed &&
    c.unknowns.length === 0 &&
    c.claims.every((x) => x.passed) &&
    (c.score === undefined || c.threshold === undefined || c.score >= c.threshold)
  );
}

export function allGood(checks: readonly ImagineCheck[]): boolean {
  return checks.length > 0 && checks.every(isGood);
}

/** A check from its claims: passed = every claim passed. */
export function makeCheck(
  id: string,
  claims: CheckClaim[],
  extra: Partial<Pick<ImagineCheck, 'score' | 'threshold' | 'unknowns' | 'note'>> = {}
): ImagineCheck {
  return {
    id,
    passed: claims.every((c) => c.passed),
    claims,
    unknowns: extra.unknowns ?? [],
    note: extra.note ?? '',
    ...(extra.score !== undefined ? { score: extra.score } : {}),
    ...(extra.threshold !== undefined ? { threshold: extra.threshold } : {}),
  };
}

/** A check that could not observe anything: never a pass. */
export function unknownCheck(id: string, why: string): ImagineCheck {
  return { id, passed: false, claims: [], unknowns: [why], note: '' };
}

export function failingClaims(checks: readonly ImagineCheck[]): CheckClaim[] {
  return checks.flatMap((c) => c.claims.filter((x) => !x.passed));
}

/** «Título: detalle» lines for Construye, deduplicated, at most `max`. */
export function findingsOf(claims: readonly CheckClaim[], max = 8): string[] {
  const lines = claims.map((c) =>
    (c.detail ? `${c.title}: ${c.detail}` : c.title).replace(/\s+/g, ' ').slice(0, 240)
  );
  return [...new Set(lines)].slice(0, max);
}

/**
 * The digest of a file set: SHA-256 over the paths (sorted) and their
 * contents. Two versions with the same digest are the same app.
 */
export function filesDigest(files: readonly ProjectFile[]): string {
  const h = createHash('sha256');
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    h.update(f.path);
    h.update('\0');
    h.update(String(Buffer.byteLength(f.content, 'utf8')));
    h.update('\0');
    h.update(f.content);
    h.update('\0');
  }
  return h.digest('hex');
}

// ─── Revisa's model output ───────────────────────────────────────────────────

/** The JSON schema Revisa answers with (validated, never trusted). */
export const ReviewOutputSchema = z.object({
  claims: z
    .array(
      z.object({
        id: z.string().min(1).max(60),
        title: z.string().min(1).max(200),
        passed: z.boolean(),
        detail: z.string().max(400).default(''),
      })
    )
    .min(1)
    .max(12),
});

/**
 * Revisa's answer → the `review` check. Anything that does not match the
 * schema becomes an unknown («Revisa no devolvió verificaciones legibles»):
 * a malformed answer is never read as approval.
 */
export function reviewCheck(json: unknown, unreadable: string): ImagineCheck {
  const parsed = ReviewOutputSchema.safeParse(json);
  if (!parsed.success) return unknownCheck('review', unreadable);
  const seen = new Set<string>();
  const claims: CheckClaim[] = [];
  for (const c of parsed.data.claims) {
    const id =
      c.id
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .slice(0, 40) || 'claim';
    if (seen.has(id)) continue;
    seen.add(id);
    claims.push({ id, title: c.title.trim(), passed: c.passed, detail: c.detail.trim() });
  }
  return makeCheck('review', claims);
}

/** Stored JSON → checks, dropping anything malformed. */
export function readStoredChecks(raw: unknown): ImagineCheck[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c) => {
    if (!c || typeof c !== 'object') return [];
    const r = c as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.passed !== 'boolean' || !Array.isArray(r.claims))
      return [];
    const claims = (r.claims as unknown[]).flatMap((x) => {
      const k = x as Record<string, unknown> | null;
      return k &&
        typeof k.id === 'string' &&
        typeof k.title === 'string' &&
        typeof k.passed === 'boolean'
        ? [
            {
              id: k.id,
              title: k.title,
              passed: k.passed,
              detail: typeof k.detail === 'string' ? k.detail : '',
              ...(k.must === true ? { must: true } : {}),
            },
          ]
        : [];
    });
    return [
      {
        id: r.id,
        passed: r.passed,
        claims,
        unknowns: Array.isArray(r.unknowns)
          ? (r.unknowns as unknown[]).filter((u): u is string => typeof u === 'string')
          : [],
        note: typeof r.note === 'string' ? r.note : '',
        ...(typeof r.score === 'number' ? { score: r.score } : {}),
        ...(typeof r.threshold === 'number' ? { threshold: r.threshold } : {}),
      },
    ];
  });
}
