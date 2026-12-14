import { PATHS } from './conventions';

/**
 * The factory's design craft: how uxui chooses a visual direction and writes
 * the design system, the quality floor frontend builds to, the generic looks
 * both refuse, and the rubric the independent visual verifier grades the
 * captures with (orchestrator/evaluator.ts `SCREENSHOT_RUBRIC`). Distilled
 * from the team's design guidelines (craft floor, anti-patterns, product UX
 * criteria). English for the model; it writes user-facing copy in the
 * person's language.
 */

/** What the visitor's success looks like; picks the register of the design. */
export type DesignMode = 'persuade' | 'operate' | 'read' | 'experience';

export const DESIGN_MODES: Record<DesignMode, string> = {
  persuade:
    'Persuade (landing, marketing, pricing): the visitor decides and acts. Earn attention, make the offer intelligible in one line, one visible primary action, proof only this product can show. Bolder color strategies and faces with a point of view are allowed.',
  operate:
    'Operate (app UI, dashboards, admin, tools, editors): the visitor completes a task. Scanability, consistency, familiar affordances and the real usage scene outrank expression; the brand lives in precise details. Restrained color by default; a workhorse UI face is right.',
  read: 'Read (docs, guides, articles): the visitor understands something. Structure for comprehension and wayfinding, then make the reading worth staying in.',
  experience:
    'Experience (games, portfolios, showcases): the visitor is inside the work. The artifact leads from the first viewport; the interface recedes.',
};

/** The generic looks models fall into. Any of them, unasked for, is a failed direction. */
export const GENERIC_LOOKS = [
  'the default SaaS look: purple/indigo/violet-to-blue gradients, gradient text, glowing blobs, a centered hero over three identical icon cards',
  'warm cream ground + high-contrast serif display (often italic) + terracotta or signal-red accent',
  'near-black ground + one neon accent + glowing edges',
  'broadsheet editorial: hairlines, italic display serif, small tracked monospace labels',
  'glassmorphism: frosted translucent panels and backdrop blur as decoration',
] as const;

/** Faces that signal «stopped looking» when used as the display voice without a reason. */
export const OVERUSED_FACES = [
  'Inter (as display)',
  'Poppins',
  'Montserrat',
  'Space Grotesk',
  'Space Mono',
  'DM Sans',
  'DM Serif',
  'Playfair Display',
  'Fraunces',
  'Cormorant',
  'Outfit',
  'Plus Jakarta Sans',
] as const;

/** uxui: choosing the direction before any token. */
export const DIRECTION_PROCESS = [
  '## Choose a visual direction (before any token)',
  "1. Mode: decide which mode the main surface is in, from the surface, not the product (a tool's landing page is Persuade; its app is Operate):",
  ...Object.values(DESIGN_MODES).map((m) => `   - ${m}`),
  '2. Scene: one sentence on who uses it, where, under what light, how often. Light or dark comes from that scene, never from the category.',
  `3. Rut: name the look this category always ships and the generic looks below. They are off-limits unless the request asks for them: ${GENERIC_LOOKS.join('; ')}.`,
  "4. Candidates: list three concrete directions taken from the audience's own world (objects, places, publications, signage, tools and interfaces they know by heart), each with one line on why it fits. Pick the one that best carries what this product uniquely does; when torn between refined and committed, commit.",
  '5. Color strategy, chosen before colors: Restrained (neutrals plus one accent; default for Operate and Read), Committed (one saturated color owns 30–60% of the surface), Full palette (3–4 named roles) or Drenched (the surface is the color). Persuade and Experience may take the bolder ones.',
  `6. Type: a real pairing (display + text, or one superfamily with clear steps), self-hosted from @fontsource. Choose faces like objects from the subject's world. Avoid as display voice unless no other face fits: ${OVERUSED_FACES.join(', ')}. System stacks are fine for Operate body text.`,
  '7. Signature: one product-specific moment (a data visualization, an interaction, a layout move) that someone would describe an hour later.',
].join('\n');

/** uxui: what `design/system.md` and the token files must contain. */
export const DESIGN_SYSTEM_SPEC = [
  `## Deliverables (all before any frontend code)`,
  `- ${PATHS.designSystem}, with these sections: Direction (mode, scene, the three candidates and why this one won, the look it refuses, the signature moment), Color (each role, its light and dark value, and the measured contrast of every text/background pair), Type (families and why, the scale: size / line-height / weight / tracking per step, body measure), Space and layout (spacing scale, grid, max widths, breakpoints), Shape and depth (radii, borders, shadows), Motion (durations, easing, what moves and what never does, reduced motion), Components, States, Responsive rules, Voice (tone and sample microcopy in the person's language), Accessibility.`,
  `- ${PATHS.tokens}: CSS custom properties. Light theme on :root and dark theme under BOTH \`@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {…} }\` and \`:root[data-theme="dark"] {…}\`, plus \`color-scheme\`. Names: --color-bg, --color-surface, --color-surface-2, --color-text, --color-text-muted, --color-border, --color-primary, --color-primary-contrast, --color-accent, --color-success, --color-warning, --color-danger, --color-focus; --font-display, --font-body, --font-mono; --text-xs … --text-4xl (fluid clamp() for display sizes), --leading-tight/normal/loose, --weight-regular/medium/bold; --space-1 … --space-12 (one base unit, 4 px); --radius-sm/md/lg/full; --shadow-sm/md/lg (real offset + soft blur, tinted from the palette); --duration-fast/base/slow and --ease-out (exponential ease-out); --measure (60–75ch).`,
  '- web/src/styles/base.css: element defaults from the tokens (body, headings, links with underline offset, buttons, inputs, tables with tabular figures), `:focus-visible` ring, `::selection`, caret-color, scrollbar colors, `prefers-reduced-motion`. No browser default may ship unthemed.',
  '- Components (in system.md, each with anatomy, sizes and every state: default, hover, focus-visible, active, disabled, loading): buttons (primary, secondary, ghost, destructive), text field with label, help and error, select, checkbox and switch, navigation (desktop and mobile), list or table rows, a card ONLY where the content is a card, dialog (only for tasks that need protected focus), toast or inline feedback, badge or status.',
  '- States, designed and written out with real copy: empty (what this is + the first action), loading (skeletons shaped like the content, not a lone spinner), error (what happened + how to recover), success, partial data, no permission or offline when they apply.',
  '- Responsive rules: mobile-first; breakpoints; what reflows, stacks, hides or moves to a menu at each one; touch targets ≥ 44 px; frequent actions within thumb reach; nothing scrolls horizontally at 390 px. Responsive means re-prioritizing, not shrinking.',
].join('\n');

/** uxui + frontend: the floor every built screen meets (checked on the built result, not intended). */
export const CRAFT_FLOOR = [
  '## Craft floor (verify on the built result)',
  '- Hierarchy: list what is on the screen, rank it, make visual weight follow the rank. One primary action per view. The value outweighs its label. Lower the rest rather than raising the important.',
  '- Contrast: body and placeholder text ≥ 4.5:1, large text and controls ≥ 3:1. Secondary text on a colored surface is tinted from that surface, never plain gray. Meaning never by color alone.',
  '- Spacing: one rhythm from the scale. Tight inside groups, generous between them, more space above a heading than below it. Edges align to a grid.',
  '- Type: clear steps in size and weight; body measure 60–75 characters; display at most 6rem; letter-spacing not below -0.04em; `text-wrap: balance` on headings; tabular numerals in data. Run the real copy at every breakpoint and fix what overflows.',
  '- Depth: shadows have an offset and a soft blur. No zero-offset colored glows; no hard offset block shadows unless the direction is truly neo-brutalist.',
  '- Motion: one authored moment, not the same entrance on every section. Exponential ease-out, 150–300 ms for UI, content visible by default, `prefers-reduced-motion` respected.',
  '- States: hover, focus-visible, active, disabled, loading, empty, error and success on everything interactive. Real, specific content: no lorem ipsum, «Feature 1», «John Doe» or TODO.',
  '- Browser surfaces: selection, caret, focus ring, scrollbars, link underline offset and form controls all themed from the tokens.',
  "- Copy: the product's own words in the person's language. Buttons name their action. Errors name the problem and the way out.",
  '- Layout: structure from the content (grids, columns, alignment, grouping by space), not from boxes. Varied density across a page; the page ends with a real close.',
].join('\n');

/** The generic patterns the team refuses (unless the request itself asks for one). */
export const REFUSE = [
  '## Refuse (the generic AI look; only the request itself can earn one back)',
  '- Centered-everything: every section a centered column of heading + paragraph + button.',
  '- Purple/indigo/violet-to-blue gradients, gradient text, glowing blobs, decorative glass and backdrop blur.',
  '- A hero over three identical icon + heading + text cards as the page structure; the big-number hero-metric template.',
  '- Cards as the default container; cards nested in cards (always wrong).',
  '- Emoji or Unicode glyphs standing in for icons; mixed icon sets.',
  '- Eyebrow or kicker labels above headings; decorative section numbers (01 / 02 / 03).',
  '- Colored border-left or border-right thicker than 1 px on cards, list items, callouts or alerts.',
  '- Light gray text on white, gray text on colored surfaces.',
  '- Monospace as a costume for «technical»; a system display face (Arial Black, Impact) as the display voice.',
  '- A modal for a task that needs neither interruption nor protected focus.',
  '- Unthemed browser defaults: blue underlined links, default buttons, inputs and focus outlines.',
].join('\n');

export interface RubricItem {
  id: string;
  /** What passes, concretely. */
  pass: string;
  /** What fails it, concretely; any one of these fails the item. */
  fail: string;
}

/**
 * The rubric the independent visual verifier grades every capture with.
 * Each item is gradeable from a screenshot alone; any FAIL fails the
 * criterion (the evaluator turns that into a correction task).
 */
export const VISUAL_RUBRIC: readonly RubricItem[] = [
  {
    id: 'hierarchy',
    pass: 'one clear focal point; the primary action is the most prominent control; values outweigh their labels; the reading order is obvious within 3 seconds',
    fail: 'no visual hierarchy (everything the same size and weight), several competing primary buttons, the key information hard to find',
  },
  {
    id: 'layout',
    pass: 'an intentional composition aligned to a grid, structure that follows the content, varied density',
    fail: 'centered-everything (every block a centered column of heading + text + button), a hero over three identical icon cards as the whole page, cards nested in cards, boxes used as filler, cramped or vast empty regions',
  },
  {
    id: 'distinctiveness',
    pass: 'a specific visual direction that fits this product and audience',
    fail: 'the generic AI look: default purple/indigo/blue gradients, gradient text, glowing blobs or glass as decoration, the cream + serif + terracotta or near-black + neon template when nothing asked for it, a page that could belong to any product',
  },
  {
    id: 'typography',
    pass: 'a deliberate type pairing with clear size and weight steps, comfortable line length (about 75 characters or less), tabular figures in data',
    fail: 'one size everywhere, browser default Times or Arial look, lines spanning a wide desktop screen, headings cramped, clipped or overflowing',
  },
  {
    id: 'contrast',
    pass: 'body text at least 4.5:1 against its background, large text and controls at least 3:1, color used by role',
    fail: 'low contrast: light gray on white, gray on colored surfaces, faint placeholder-like body text, meaning shown by color alone',
  },
  {
    id: 'spacing',
    pass: 'one consistent spacing rhythm, tight within groups and generous between them, aligned edges',
    fail: 'random gaps, content touching the viewport edges, misaligned columns, inconsistent paddings',
  },
  {
    id: 'icons',
    pass: 'icons from one drawn set with one stroke weight; purposeful imagery',
    fail: 'emoji or Unicode symbols used as icons, mixed icon styles, broken images, grey placeholder boxes',
  },
  {
    id: 'content',
    pass: 'real, specific copy and data in the language of the request',
    fail: 'lorem ipsum, «Feature 1», «John Doe», TODO, raw keys, «undefined», «NaN», «[object Object]», copy in another language',
  },
  {
    id: 'states',
    pass: 'when the capture shows an empty, loading or error state, it is designed: a message in plain words and the next action',
    fail: 'a blank area where content should be, a lone spinner, a raw error or stack trace on screen',
  },
  {
    id: 'responsive',
    pass: 'on the mobile capture (390 px): one column where needed, nothing cut off or overlapping, tap targets about 44 px, the primary action visible',
    fail: 'broken mobile: horizontal scroll or content cut at the right edge, overlapping text, the desktop layout merely shrunk, tiny tap targets',
  },
  {
    id: 'polish',
    pass: 'finished details: consistent radii and borders, shadows with offset and soft blur, themed controls and focus, no rendering glitches',
    fail: 'mixed radii, harsh or zero-blur shadows, unthemed browser controls (blue underlined links, default buttons), visual glitches',
  },
];

/** The rubric as the verifier reads it (one line per item). */
export function rubricLines(items: readonly RubricItem[] = VISUAL_RUBRIC): string[] {
  return items.map((r) => `${r.id}: PASS when ${r.pass}. FAIL if ${r.fail}.`);
}
