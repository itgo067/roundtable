import { z } from 'zod';
import raw from './kinds.json';

/**
 * Kinds of app as DATA (`kinds.json`): how to recognise each one in a request
 * (ES / EN phrases), the brief sections Diseña covers, the CDN libraries with
 * pinned versions Construye may use, the deterministic checks that apply and
 * the self-test steps an interactive kind must drive. Planifica names the
 * kind; when it does not (or names an unknown one) the phrases decide.
 * Adding a kind is editing the JSON (its checks must exist in
 * `static-checks.ts`, which a test enforces).
 *
 * Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 */

const Lang = z.object({ es: z.array(z.string()), en: z.array(z.string()) });

const KindSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/),
  name: z.object({ es: z.string(), en: z.string() }),
  interactive: z.boolean(),
  detect: Lang,
  brief: Lang,
  libs: z.array(
    z.object({
      name: z.string(),
      // Pinned: a version after «@» (esm.sh / jsDelivr / unpkg style).
      url: z.string().regex(/^https:\/\/[a-z0-9.-]+\/.+@\d+\.\d+\.\d+/),
      why: z.object({ es: z.string(), en: z.string() }),
    })
  ),
  /**
   * The kind's own checks. A plain id always applies; `{ id, when }` applies
   * only when the request or the plan mentions one of the `when` phrases
   * (e.g. «numeric-input» for a tool only when it really computes numbers:
   * a study guide or a quiz never needs a number field).
   */
  checks: z.array(z.union([z.string(), z.object({ id: z.string(), when: Lang })])),
  selftest: Lang,
});

export type ImagineKind = z.infer<typeof KindSchema>;
export type KindCheckRule = ImagineKind['checks'][number];

/** The id of a kind check, plain or conditional. */
export function kindCheckId(rule: KindCheckRule): string {
  return typeof rule === 'string' ? rule : rule.id;
}

export const KINDS: readonly ImagineKind[] = z
  .object({ version: z.literal(1), kinds: z.array(KindSchema).min(1) })
  .parse(raw).kinds;

export function kindById(id: unknown): ImagineKind | null {
  return typeof id === 'string' ? (KINDS.find((k) => k.id === id) ?? null) : null;
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** How many of `phrases` appear in `text` as whole words (accents and case folded). */
function mentions(text: string, phrases: readonly string[]): number {
  return phrases.filter((p) =>
    new RegExp(`(^|[^a-z0-9])${fold(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(
      text
    )
  ).length;
}

/**
 * The kind checks that apply to THIS app: every plain one, and each
 * conditional one only when `intent` (the request, the title and the plan
 * steps) mentions one of its phrases in either language.
 */
export function kindChecksFor(kind: ImagineKind | null, intent = ''): string[] {
  if (!kind) return [];
  const text = fold(intent).replace(/\s+/g, ' ');
  return kind.checks
    .filter(
      (rule) => typeof rule === 'string' || mentions(text, [...rule.when.es, ...rule.when.en]) > 0
    )
    .map(kindCheckId);
}

/**
 * The kind a request reads as, from the phrases (both languages; the one with
 * more matches wins, earlier kinds win ties). Null when nothing matches.
 */
export function detectKind(request: string): ImagineKind | null {
  const text = fold(request).replace(/\s+/g, ' ');
  let best: { kind: ImagineKind; hits: number } | null = null;
  for (const kind of KINDS) {
    // Whole words only («form» never matches «information»).
    const hits = mentions(text, [...kind.detect.es, ...kind.detect.en]);
    if (hits > 0 && (!best || hits > best.hits)) best = { kind, hits };
  }
  return best?.kind ?? null;
}

/**
 * Planifica's `kind` when it is a known id, none when it said null on
 * purpose, else (absent or unknown) the request's phrases.
 */
export function resolveKind(
  planned: unknown,
  request: string,
  said = planned !== undefined
): ImagineKind | null {
  if (planned === null && said) return null;
  return kindById(planned) ?? detectKind(request);
}

/** The kind's section for a role's prompt (English instructions, user-language lists). */
export function kindSection(
  kind: ImagineKind | null,
  role: 'design' | 'build' | 'review',
  locale: 'es' | 'en'
): string {
  if (!kind) return '';
  const lines: string[] = [`\n\nThis app is a «${kind.name.en}».`];
  if (role === 'design' || role === 'review')
    lines.push(`It should cover: ${kind.brief[locale].join('; ')}.`);
  if (role === 'build') {
    lines.push(`Cover: ${kind.brief[locale].join('; ')}.`);
    if (kind.libs.length > 0)
      lines.push(
        `Recommended libraries (pinned, use these exact URLs if you need them): ${kind.libs
          .map((l) => `${l.name} → ${l.url} (${l.why.en})`)
          .join('; ')}.`
      );
    if (kind.interactive && kind.selftest[locale].length > 0)
      lines.push(
        `SELF-TEST (required): also write «selftest.js» and load it from index.html with <script type="module" src="selftest.js"></script>. It must do NOTHING unless location.hash === '#selftest'. When active, it waits for the app to be ready and then drives the core flow through the real DOM (set values, dispatch input/click/keydown events), step by step: ${kind.selftest[
          locale
        ]
          .map((s, i) => `${i + 1}. ${s}`)
          .join(
            ' '
          )}. Finally it calls parent.postMessage({ type: 'r8e-selftest', steps: [{ name, passed, detail }] }, '*') once (name in the user's language; detail says what it saw). Wrap each step in try/catch so one failure still reports the rest. It must never change how the app behaves for a normal visit.`
      );
  }
  return lines.join(' ');
}
