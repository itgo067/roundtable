import type { Message } from '@chat/sdk';
import { CDN_HOSTS, FONT_STYLE_HOSTS, type ProjectFile } from './workspace';
import { IMAGINE_LIMITS, publishedStorageAllowed } from './config';
import { KINDS, kindSection, type ImagineKind } from './kinds';
import { tokensForPrompt, type DesignTokens } from './design-tokens';
import type { CheckClaim, ImagineCheck } from './checks';

/**
 * The five roles' instructions (plus «Solo preguntar»). Each role is one
 * model call with no tools: it reads the shared context (request, plan,
 * design brief and tokens, files, review findings, the user's follow-ups and
 * answers) and answers in a strict format the engine parses. User-facing text
 * is written in the user's language.
 */

export interface RoleContext {
  request: string;
  /** Messages the user wrote while the team worked (taken in this step). */
  followUps: string[];
  /** The project as it stands (empty on the first run). */
  files: ProjectFile[];
  title?: string;
  plan?: string[];
  brief?: string;
  findings?: string[];
  /** The plan of the previous run of this project, when this one continues it. */
  previous?: string;
  /** Questions the team asked in this run and the user's answers. */
  answers?: Array<{ question: string; answer: string; defaulted: boolean }>;
  /** False once the run asked its share of questions. */
  canAsk?: boolean;
  /** «Decídelo tú»: the team never asks; it decides and says so. */
  decideForMe?: boolean;
  /** The kind of app (kinds.json), once known. */
  kind?: ImagineKind | null;
  /** Diseña's structured tokens, once known. */
  tokens?: DesignTokens | null;
  locale?: 'es' | 'en';
  /** Earlier «Solo preguntar» Q&As about this project: background only. */
  background?: Array<{ q: string; a: string }>;
  /** Earlier runs of this request that did not work (stalled / failed). */
  notWorking?: number;
}

const STORAGE_ON =
  'The PUBLISHED app (its own subdomain) keeps localStorage and IndexedDB, so the app may remember progress and settings between visits; the PREVIEW sandbox blocks storage (it throws). So: use localStorage/IndexedDB when it helps, wrap EVERY storage access in try/catch, and keep working in memory when it fails. Never present «it is lost on reload» as a design decision: say the preview does not save, the published app does. Cookies stay unavailable.';
const STORAGE_OFF =
  'On this instance the sandbox blocks cookies, localStorage, sessionStorage and IndexedDB (they throw), in the preview AND in the published app: data lives in memory and is lost on reload. If the app would benefit from remembering progress, wrap every storage access in try/catch, keep working in memory, and state it plainly as a limit of this instance (not as a design choice).';
/** The team's scope. Storage wording follows what the instance really allows
 * (publishedStorageAllowed: only a publish domain on a different site). */
function scope(): string {
  const storage = publishedStorageAllowed() ? STORAGE_ON : STORAGE_OFF;
  return `Scope: a STATIC web app (HTML, CSS and JavaScript in the browser) with an index.html entry page. No server code, no build step, no package manager, no API keys, no backend: data lives in memory in the page. ${storage} fetch() is blocked too, even for the app's own files: put data in a JS module and import it. Forms cannot be submitted to anywhere: handle submit in JS with preventDefault. To use a library, import it as an ES module from ${CDN_HOSTS.join(', ')} with a pinned version (for example \`import { h, render } from 'https://esm.sh/preact@10.19.3'\`); fonts from ${FONT_STYLE_HOSTS.join(', ')}. Nothing else can be loaded: the app runs in a sandbox with no network access beyond those hosts.`;
}

const LANGUAGE =
  'Write every user-facing word (UI copy, plan, lines, summary) in the language of the user request.';

const ASSUMPTIONS_JSON =
  ' When you chose a default the user did not state (a name, a currency, opening hours, sample data), list it in "assumptions": [{"text": what you assumed in under 100 characters, in the user\'s language, "severity": "high" only if the user would likely want to change it, else "low"}] (at most 4; omit when none).';

function followUpBlock(ctx: RoleContext): string {
  const follow =
    ctx.followUps.length > 0
      ? `\n\nWhile the team worked, the user added (take it into account now):\n${ctx.followUps.map((f) => `- ${f}`).join('\n')}`
      : '';
  const answers =
    ctx.answers && ctx.answers.length > 0
      ? `\n\nThe team asked the user:\n${ctx.answers
          .map((a) =>
            a.defaulted
              ? `- ${a.question} → no answer: choose the most sensible option yourself`
              : `- ${a.question} → ${a.answer}`
          )
          .join('\n')}`
      : '';
  const background =
    ctx.background && ctx.background.length > 0
      ? `\n\nBackground only (earlier questions the user asked about this project; NOT requests to change anything):\n${ctx.background
          .map((b) => `- Q: ${b.q}\n  A: ${b.a}`)
          .join('\n')}`
      : '';
  return follow + answers + background;
}

/**
 * When a role may ask the user. Only for a missing detail that truly changes
 * the result and cannot be chosen sensibly (the site's name, its language, who
 * uses it); never for things the team can decide. At most one question. In
 * «Decídelo tú» it never asks: it decides and says what it decided.
 */
function askRule(ctx: RoleContext, how: 'json' | 'tag'): string {
  if (ctx.decideForMe) {
    const shape =
      '{"question": the question you would have asked (under 120 characters), "choice": what you chose, "why": one short reason, "options": 2 to 4 alternatives you considered (including your choice)}';
    return how === 'json'
      ? ` The user chose «Decide for me»: NEVER ask. If a missing detail would truly change the result, decide it yourself and add "decided": ${shape} to your JSON (at most one).`
      : ` The user chose «Decide for me»: NEVER ask. If a missing detail would truly change the result, decide it yourself and add <decided>${shape}</decided> (as JSON, at most one) after your files.`;
  }
  if (ctx.canAsk === false || (ctx.answers?.length ?? 0) > 0)
    return ' Do NOT ask the user anything now: decide sensibly with what you have.';
  const shape =
    '{"text": the question in under 120 characters, "options": 2 to 5 short answers, "multi": true only if several can apply}';
  return how === 'json'
    ? ` Only if a missing detail would truly change the result AND cannot be chosen sensibly (for example the name to show, the language, who will use it), add "question": ${shape} to your JSON; everything else you decide yourself with sensible defaults. Almost always: no question.`
    : ` Only if a missing detail would truly change the result AND cannot be chosen sensibly, answer ONLY <question>${shape}</question> (as JSON) instead of files; almost always: no question, just build.`;
}

function filesBlock(files: ProjectFile[], withContent: boolean): string {
  if (files.length === 0) return '\n\nThe project has no files yet.';
  if (!withContent) return `\n\nCurrent files: ${files.map((f) => f.path).join(', ')}`;
  return `\n\nCurrent files:\n${files
    .map((f) => `<file path="${f.path}">\n${f.content}\n</file>`)
    .join('\n')}`;
}

function planList(ctx: RoleContext): string {
  return (ctx.plan ?? []).map((s, i) => `${i + 1}. ${s}`).join('\n');
}

function sys(text: string): Message {
  return { role: 'system', content: text };
}
function user(text: string): Message {
  return { role: 'user', content: text };
}

export function planMessages(ctx: RoleContext): Message[] {
  const kinds = KINDS.map((k) => `"${k.id}" (${k.name.en})`).join(', ');
  return [
    sys(
      `You are «Planifica», the planner of a team of five agents (Planifica, Diseña, Construye, Revisa, Publica) that builds and publishes small web apps for a user. ${scope()} ${LANGUAGE}
Answer ONLY with a JSON object: {"title": short name of the app (2-4 words), "slug": lowercase-ascii-words-with-hyphens for its web address (3-40 chars), "kind": the one of ${kinds} that really matches, or null if none fits well (never force one: each kind brings its own checks), "summary": one or two sentences saying what the team will build, "steps": 3 to 7 short plan steps (each under 60 characters)}.${ASSUMPTIONS_JSON}${ctx.previous ? ' This run CHANGES an existing project: plan only the changes.' : ''}${askRule(ctx, 'json')}`
    ),
    user(
      `User request: ${ctx.request}${ctx.previous ? `\n\nPrevious plan of this project: ${ctx.previous}` : ''}${filesBlock(ctx.files, false)}${followUpBlock(ctx)}`
    ),
  ];
}

export function designMessages(ctx: RoleContext): Message[] {
  return [
    sys(
      `You are «Diseña», the designer of the team. ${scope()} ${LANGUAGE}
Decide the visual direction for the builder: palette, typography (system font stacks or Google fonts), layout of each screen, states (empty, error), responsive behaviour for phones and desktop, accessibility (contrast, focus, labels). Keep the brief concrete and short (at most 200 words).${kindSection(ctx.kind ?? null, 'design', ctx.locale ?? 'es')}
Answer ONLY with a JSON object: {"line": what you decided in under 50 characters (e.g. "Paleta, tipografía y 3 pantallas"), "brief": the design brief, "tokens": {"palette": {name: CSS hex, …} (4 to 8, names like "bg", "ink", "accent"), "fonts": {"heading": family, "body": family}, "radii": {name: CSS length}, "spacing": {name: CSS length}, "breakpoints": {name: CSS length}}}. Token names: lowercase words with hyphens.${ASSUMPTIONS_JSON}${askRule(ctx, 'json')}`
    ),
    user(
      `App: ${ctx.title ?? ''}\nUser request: ${ctx.request}\nPlan:\n${planList(ctx)}${filesBlock(ctx.files, false)}${followUpBlock(ctx)}`
    ),
  ];
}

export function buildMessages(ctx: RoleContext): Message[] {
  const retry =
    ctx.notWorking && ctx.notWorking > 0
      ? `\n\nThe last ${ctx.notWorking} attempt(s) at this request did not work (no progress or a failure). Take a different, simpler approach this time.`
      : '';
  return [
    sys(
      `You are «Construye», the builder of the team. ${scope()} ${LANGUAGE}
Write complete, working files. Limits: at most ${IMAGINE_LIMITS.maxFiles} files, ${Math.round(IMAGINE_LIMITS.maxFileBytes / 1024)} KB per file, ${Math.round(IMAGINE_LIMITS.maxProjectBytes / 1024)} KB in total. Allowed file types: html, css, js, mjs, json, svg, txt, md, csv, webmanifest. Paths are relative (e.g. "index.html", "app.js", "styles/main.css"); reference them relatively. index.html has <html lang="…"> and <meta name="viewport" content="width=device-width, initial-scale=1">; every image has alt text; every control has a visible label or aria-label.${ctx.tokens ? `\n${tokensForPrompt(ctx.tokens)}` : ''}${kindSection(ctx.kind ?? null, 'build', ctx.locale ?? 'es')}
Answer ONLY in this format, with nothing outside the tags:
<file path="index.html">
...the whole file...
</file>
(one <file> per file you create or change; files you do not mention stay as they are; <delete path="old.js"/> removes one)
<change>what you changed in under 60 characters, starting with a verb in the past tense (e.g. "Cambió el calendario")</change>
<done>numbers of the plan steps now finished, comma separated</done>
<assumptions>[{"text": "…", "severity": "low"}]</assumptions> (only for defaults you chose that the user did not state; omit the tag when none)${askRule(ctx, 'tag')}`
    ),
    user(
      `App: ${ctx.title ?? ''}\nUser request: ${ctx.request}\nPlan:\n${planList(ctx)}\n\nDesign brief:\n${ctx.brief ?? ''}${
        ctx.findings && ctx.findings.length > 0
          ? `\n\nThese checks failed; fix every one:\n${ctx.findings.map((f) => `- ${f}`).join('\n')}`
          : ''
      }${retry}${filesBlock(ctx.files, true)}${followUpBlock(ctx)}`
    ),
  ];
}

/** The claims Revisa judges by reading the code (ids are stable). */
export const REVIEW_CLAIMS = [
  ['does-what-asked', 'It does what the user asked'],
  ['plan-covered', 'Every plan step is covered'],
  ['phone-layout', 'The layout works on a 390px phone'],
  ['desktop-layout', 'The layout works on desktop'],
  ['states', 'Empty, error and loading states exist where they matter'],
  ['logic', 'The JavaScript logic is correct (names defined, events wired, no dead code paths)'],
  ['accessibility', 'Contrast, focus and labels are adequate'],
] as const;

export function reviewMessages(ctx: RoleContext, automatic: readonly ImagineCheck[]): Message[] {
  const failing: CheckClaim[] = automatic.flatMap((c) => c.claims.filter((x) => !x.passed));
  return [
    sys(
      `You are «Revisa», the reviewer of the team. ${scope()} ${LANGUAGE}
Read the files as a careful senior engineer and judge each claim below, true or false, with a concrete detail (where, and what to change when it fails). Only fail a claim for a problem that matters; never for style nitpicks.${kindSection(ctx.kind ?? null, 'review', ctx.locale ?? 'es')}
Claims: ${REVIEW_CLAIMS.map(([id, t]) => `"${id}": ${t}`).join('; ')}.
Answer ONLY with a JSON object matching this schema: {"claims": [{"id": one of the claim ids, "title": the claim in the user's language (under 80 characters), "passed": true | false, "detail": under 160 characters}]} with one entry per claim.`
    ),
    user(
      `User request: ${ctx.request}\nPlan:\n${planList(ctx)}${
        failing.length > 0
          ? `\n\nAutomatic checks that failed (already sent to the builder; do not repeat them):\n${failing.map((c) => `- ${c.title}: ${c.detail}`).join('\n')}`
          : ''
      }${filesBlock(ctx.files, true)}${followUpBlock(ctx)}`
    ),
  ];
}

/** `address` null: publishing is off on this instance; the app is handed over instead. */
export function publishMessages(ctx: RoleContext, address: string | null): Message[] {
  const ready = address
    ? `that it is ready to publish at ${address} with their permission (publishing always needs their approval)`
    : 'that it is ready and they can save it to their personal directory or export it (publishing is not available here: never offer or mention publishing it)';
  return [
    sys(
      `You are «Publica», the agent that prepares the release. ${LANGUAGE}
Write what the user reads at the end, in at most three sentences, plain and concrete: what the app does now and ${ready}. Never list file names or technical details; no hype. Do NOT mention assumptions, what is left to fix or what could not be verified, and never claim that everything works or was verified: the app adds that line itself, from the real checks.
Answer ONLY with a JSON object: {"summary": "..."}.`
    ),
    user(
      `App: ${ctx.title ?? ''}\nUser request: ${ctx.request}\nPlan:\n${planList(ctx)}${filesBlock(ctx.files, false)}${followUpBlock(ctx)}`
    ),
  ];
}

/** «Solo preguntar»: a read-only answer about the project (no run, no version). */
export function askMessages(
  ctx: { title: string; plan: string[]; files: ProjectFile[]; locale: 'es' | 'en' },
  question: string
): Message[] {
  return [
    sys(
      `You answer questions about a small static web app a team built for the user. You can NOT change anything: you only read the files and the plan and answer. Answer in the language of the question, in at most 120 words, plain and concrete; quote a file name only when it helps. If the question is really a change request, say briefly that changing it needs a new request to the team.`
    ),
    user(
      `App: ${ctx.title}\nPlan:\n${ctx.plan.map((s, i) => `${i + 1}. ${s}`).join('\n')}${filesBlock(ctx.files, true)}\n\nQuestion: ${question}`
    ),
  ];
}

/** The first JSON object in a model answer (fences and prose around it are ignored). */
export function readJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const v: unknown = JSON.parse(text.slice(start, end + 1));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
