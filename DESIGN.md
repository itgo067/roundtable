---
name: Roundtable
description: The free, open-source AI assistant that does things for you; the category standard executed with care.
colors:
  paper: '#ffffff'
  warm-neutral: '#f6f5f1'
  warm-neutral-pressed: '#efede7'
  hairline: '#e7e4dc'
  control-line: '#d8d4ca'
  elevated: '#ffffff'
  ink: '#141413'
  ink-secondary: '#55534d'
  ink-meta: '#6b6862'
  cobalt: '#2f5bea'
  cobalt-press: '#2448c9'
  cobalt-wash: '#eef2fe'
  cobalt-line: '#c9d5fb'
  cobalt-ink: '#2f5bea'
  on-cobalt: '#ffffff'
  success: '#1f7a55'
  success-wash: '#edf7f2'
  warning: '#8a5a0b'
  warning-wash: '#fbf4e6'
  warning-line: '#ecd6aa'
  danger: '#b42318'
  danger-wash: '#fdf1ef'
  danger-line: '#f3c9c3'
  model-1: '#c25b34'
  model-2: '#1f8a70'
  model-3: '#b7791f'
  voice-4: '#b23a62'
  voice-5: '#5f6b2e'
  dark-paper: '#1c1b19'
  dark-warm-neutral: '#232220'
  dark-warm-neutral-pressed: '#2b2a27'
  dark-hairline: '#34322e'
  dark-control-line: '#46433d'
  dark-elevated: '#282724'
  dark-ink: '#f2efe8'
  dark-ink-secondary: '#c9c4b9'
  dark-ink-meta: '#a8a397'
  dark-cobalt: '#3b63ee'
  dark-cobalt-press: '#2f5bea'
  dark-cobalt-wash: '#232a45'
  dark-cobalt-line: '#33427a'
  dark-cobalt-ink: '#8ea6ff'
  dark-success: '#6ccf9f'
  dark-warning: '#e3b25c'
  dark-danger: '#f0877c'
  dark-model-1: '#e0805c'
  dark-model-2: '#4fb896'
  dark-model-3: '#d9a24a'
  dark-voice-4: '#e7799b'
  dark-voice-5: '#a9b56a'
typography:
  display:
    fontFamily: "'Onest Variable', 'Onest', ui-sans-serif, system-ui, sans-serif"
    fontSize: 'clamp(2.5rem, 1.6rem + 3.4vw, 4.5rem)'
    fontWeight: 600
    lineHeight: 1.04
    letterSpacing: '-0.035em'
  headline:
    fontFamily: "'Onest Variable', 'Onest', ui-sans-serif, system-ui, sans-serif"
    fontSize: 'clamp(2rem, 1.45rem + 1.9vw, 3rem)'
    fontWeight: 600
    lineHeight: 1.12
    letterSpacing: '-0.025em'
  title:
    fontFamily: "'Onest Variable', 'Onest', ui-sans-serif, system-ui, sans-serif"
    fontSize: '1.5rem'
    fontWeight: 600
    lineHeight: 1.12
    letterSpacing: '-0.025em'
  lede:
    fontFamily: "'Onest Variable', 'Onest', ui-sans-serif, system-ui, sans-serif"
    fontSize: '1.25rem'
    fontWeight: 400
    lineHeight: 1.5
  body:
    fontFamily: "'Onest Variable', 'Onest', ui-sans-serif, system-ui, sans-serif"
    fontSize: '1.0625rem'
    fontWeight: 400
    lineHeight: 1.6
    fontFeature: "'ss01' on"
  ui:
    fontFamily: "'Onest Variable', 'Onest', ui-sans-serif, system-ui, sans-serif"
    fontSize: '0.875rem'
    fontWeight: 500
    lineHeight: 1.4
    fontFeature: "'ss01' on"
  label:
    fontFamily: "'Onest Variable', 'Onest', ui-sans-serif, system-ui, sans-serif"
    fontSize: '0.8125rem'
    fontWeight: 500
    lineHeight: 1.35
  mono:
    fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, Menlo, monospace"
    fontSize: '0.8125rem'
    fontWeight: 400
    lineHeight: 1.55
rounded:
  sm: '6px'
  row: '8px'
  md: '10px'
  popover: '14px'
  lg: '16px'
  pill: '999px'
spacing:
  '1': '4px'
  '2': '8px'
  '3': '12px'
  '4': '16px'
  '5': '24px'
  '6': '32px'
  '7': '48px'
  '8': '64px'
  '9': '96px'
  '10': '128px'
  gutter: '24px'
  container: '1200px'
  column: '46rem'
components:
  button-primary:
    backgroundColor: '{colors.cobalt}'
    textColor: '{colors.on-cobalt}'
    rounded: '{rounded.md}'
    padding: '0 0.9rem'
    height: '2.25rem'
    typography: '{typography.ui}'
  button-primary-hover:
    backgroundColor: '{colors.cobalt-press}'
    textColor: '{colors.on-cobalt}'
  button-secondary:
    backgroundColor: '{colors.elevated}'
    textColor: '{colors.ink}'
    rounded: '{rounded.md}'
    padding: '0 0.9rem'
    height: '2.25rem'
  button-secondary-hover:
    backgroundColor: '{colors.warm-neutral}'
  button-ghost:
    textColor: '{colors.ink-secondary}'
    rounded: '{rounded.md}'
    padding: '0 0.9rem'
    height: '2.25rem'
  button-danger:
    backgroundColor: '{colors.danger}'
    textColor: '{colors.paper}'
    rounded: '{rounded.md}'
    height: '2.25rem'
  button-small:
    height: '2rem'
    padding: '0 0.75rem'
    typography: '{typography.label}'
  chip:
    backgroundColor: '{colors.warm-neutral}'
    textColor: '{colors.ink-secondary}'
    rounded: '{rounded.sm}'
    height: '1.5rem'
    padding: '0 0.5rem'
  input:
    backgroundColor: '{colors.elevated}'
    textColor: '{colors.ink}'
    rounded: '{rounded.md}'
    height: '2.25rem'
  top-bar:
    backgroundColor: '{colors.warm-neutral}'
    height: '3.25rem'
    padding: '0 1rem 0 1.5rem'
  mesa-panel:
    backgroundColor: '{colors.paper}'
    rounded: '{rounded.lg}'
  mesa-panel-header:
    backgroundColor: '{colors.warm-neutral}'
  bubble:
    backgroundColor: '{colors.warm-neutral}'
    textColor: '{colors.ink}'
    padding: '0.625rem 0.95rem'
  prose:
    textColor: '{colors.ink}'
    typography: '{typography.body}'
    width: '70ch'
  result-card:
    backgroundColor: '{colors.elevated}'
    rounded: '{rounded.md}'
    padding: '1rem 1.1rem'
  composer:
    backgroundColor: '{colors.elevated}'
    rounded: '{rounded.lg}'
    width: '{spacing.column}'
  popover:
    backgroundColor: '{colors.elevated}'
    rounded: '{rounded.popover}'
    padding: '0.25rem'
  incognito-chip:
    backgroundColor: '{colors.warm-neutral}'
    textColor: '{colors.ink-secondary}'
    rounded: '{rounded.pill}'
    height: '1.75rem'
---

# Design System: Roundtable

<!-- Derived from the shipped code: packages/brand/tokens.css, apps/web/src/index.css + styles/*, the components in apps/web/src/components and the landing (apps/landing). The full, live specimen book (every component as the app renders it, plus every use case in detail) is private: brand/design-system/index.html. -->

## Overview

**Creative North Star: "The Product Frame Made Real"**

Roundtable is an assistant that does things for you, and the interface is the landing's product frame made real: a minimal top bar, ONE bordered Mesa (Table) per conversation, and the composer beneath it. It is the category standard executed at full craft, with Claude/Anthropic, Vercel and OpenRouter as the bar: clean, modern, confident and product-first, never a clone of any of them. Warm white and one warm neutral carry the ground, near-black warm ink carries the words, and a single cobalt means one thing only: action and the agent's own activity.

Density is calm and editorial. Prose reads at 70ch in one centered column; everything the agent produced lands as quiet hairline cards on a full-width board, in the order of the story. Detail is always available and always folded: code, JSON, raw errors and the Council's deliberation sit behind one tap. The user chooses the theme (System, Light, Dark); the dark theme is the same paper-and-ink logic inverted into warm neutrals, never a near-black canvas with a neon accent.

Rejected looks are part of the system (see Do's and Don'ts): a metaphor-led «Agenda de trabajo» landing, an activity timeline with a left rail, two fixed columns, per-turn boxes, a full-bleed frame and a shortest-column masonry were all built and rejected.

**Key Characteristics:**

- One accent, cobalt, for action and agent activity; never decoration.
- Hairlines carry structure; shadows are rare and real (panel, popovers, composer).
- «Columna + tarjetas»: one conversational spine, results as cards under the prose that explains them.
- Onest for everything; JetBrains Mono only for real commands, code and arguments.
- Only the agent's work moves: RESOLVE, STREAM, SWEEP, POP; reduced motion paints the end state.
- Provenance stays visible with human names: models, sources, tools, approvals, votes.

## Colors

Paper and ink, warm, with one cobalt voice; every pair measured at WCAG AA in both themes.

### Primary

- **Cobalt** (cobalt / dark-cobalt): the primary button fill, switches, the focus ring, the «Trabajando» pulse, the step that is running. White text on it is 5.5:1 (5.0 in dark).
- **Cobalt Press** (cobalt-press): hover and pressed primary (white on it 7.4:1).
- **Cobalt Ink** (cobalt-ink / dark-cobalt-ink): cobalt as TEXT: links, «Te necesita», active labels, «Probar →». In dark it lightens to a pale cobalt (7.4:1 on paper).
- **Cobalt Wash** and **Cobalt Line** (cobalt-wash, cobalt-line): backgrounds and hairlines of agent activity and selection: the selected menu option, the provider-connect panel, the chosen Council proposal's edge.

### Neutral

- **Paper** (paper / dark-paper): the app background and the Mesa panel's board.
- **Warm Neutral** (warm-neutral / dark-warm-neutral): the top bar, the panel's header strip, your bubble, chips, page sections.
- **Warm Neutral Pressed** (warm-neutral-pressed): pressed or inset states inside a surface.
- **Elevated** (elevated / dark-elevated): popovers, menus, the composer, result cards.
- **Hairline** (hairline): card borders and separators. **Control Line** (control-line): input and composer borders, dividers that must read.
- **Ink** (ink): primary text, 18.4:1 on paper (15.0 in dark). **Ink Secondary** (ink-secondary): supporting text, 7.7:1. **Ink Meta** (ink-meta): meta, tags, times, still AA everywhere (lowest 4.7:1 on the pressed neutral).

### State (product UI only)

- **Success** (success, success-wash): «Listo», «Permitiste», connected.
- **Warning** (warning, warning-wash, warning-line): overdue, destructive actions, the multi-model cost note.
- **Danger** (danger, danger-wash, danger-line): failures, invalid fields, «No se completó».

### Model identity

- **Voice 1 … 5** (voice-1..5; voice-1..3 are also model-1..3): one identity colour per seated model or agent, FIXED per model family (Claude 1, GPT 2, Gemini 3, Llama 4, DeepSeek 5; other families rotate by their family name), never by seat order; Imagine's agents by role (Planifica 1, Diseña 4, Construye 2, Revisa 3, Publica 5). One helper decides it (`apps/web/src/lib/voices.ts`). Dots, seats of the drawn mesa, arcs of the signature; never text, never a fill, never without the name.
- **Names.** The app's CSS speaks the refined spec's names (`--paper`, `--warm-neutral`, `--elevated`, `--hairline`, `--control-line`, `--ink*`, `--cobalt*`, `--voice-1…5`, `--radius-row/popover/bubble`, `--dur-beat/morph`, `--column`); the older semantic names (`--bg-app`, `--text-1`, `--accent`…) point at them. A test keeps every value equal to the design system's `tokens.json`.

### Named Rules

**The One Voice Rule.** Cobalt means action and agent activity. It never washes a whole section, never decorates, and no second accent exists.

**The Warm Dark Rule.** Dark is warm neutrals (#1C1B19 ground), never pure black, never a neon-on-black "AI" canvas. The cobalt fill keeps white text at AA; cobalt as text lightens.

**The No Hex Rule.** Components use the app's semantic names (`--bg-app`, `--text-1`, `--accent`…) mapped from `--rt-*` brand tokens; never raw hex.

## Typography

**Display Font:** Onest Variable (with Onest, ui-sans-serif, system-ui)
**Body Font:** Onest Variable, with `ss01`
**Label/Mono Font:** JetBrains Mono Variable, for real commands and code only

**Character:** one modern grotesque does everything with a short, clear scale; the product speaks at 13 / 14 / 17 px and saves the large sizes for the landing and the home greeting. Space Grotesk exists only for the «by wonder.red» endorsement wordmark.

### Hierarchy

- **Display** (600, clamp 40–72px, 1.04, −0.035em): landing h1 only.
- **Headline** (600, clamp 32–48px, 1.12, −0.025em): landing sections; the home greeting «¿Qué hacemos hoy, Ana?».
- **Title** (600, 24px): page titles (Ajustes, Pendientes); section titles step down to 16px / 600.
- **Lede** (400, 20px, 1.5): landing intros.
- **Body** (400, 17px, 1.6, max 70ch): the agent's prose in the spine; your bubble text is 16px.
- **UI** (400–500, 14px): buttons, rows, cards, menus. Card titles 14–15px / 600.
- **Label** (500, 12–13px, ink-meta): card tags («Investigación»), meta, counts, times; numbers use tabular figures.
- **Big date / value** (600, ~24px, tabular): «Jue · 09:30» on reminders and events; an Análisis card's single result («2483»).
- **Receipt figures** (Recibo): Onest with tabular figures, never mono («2,1 k tokens · ≈ 0,004 US$ · 38 s»).

### Named Rules

**The Honest Mono Rule.** Mono only when the text IS a command, code, arguments or raw output; never for labels, numbers or a "technical" look.

## Layout

One view, no page scroll: the shell is exactly `100dvh`. Pages other than the conversation scroll inside `<main>`.

- **Top bar** (52px, warm neutral, hairline below): the mark and name on the left (opens a new mesa); in the centre the open mesas as tabs (none active on the home or in Ajustes; on phones «‹ Mesa · 3 de 4 ›» instead); on the right «Mesas» (⌘K, the drawn-mesa icon), ONE bell and the avatar. No sidebar or rail anywhere.
- **Open mesas:** several can be open, ONE is on screen. Each tab: the mesa's signature at 18px, its title, its state (a breathing cobalt dot «Trabajando», a cobalt ring «Te necesita») and ×; the active one on paper with a hairline and shadow-sm; «+» opens a new mesa; what does not fit goes to «Todas las mesas». Closing a working mesa never stops it (the bell says «Listo» or «Te necesita»); only «Detener» stops, and only the mesa on screen. Keyboard: ⌘1…9, ⌃Tab, ⌘W, ⌘⇧←/→, ⌘⇧M (with ⌥ alternates, because browsers keep ⌘1…9, ⌘W and ⌃Tab).
- **«Todas las mesas»** (▦ in the strip or ⌘⇧M): the open mesas as live miniatures on paper (signature, title, ×; a sketch of the column and its cards; mode and state, only «Trabajando» breathes), the current one with a cobalt line; drag to reorder (lifted with shadow-frame and a slight tilt, the gap in cobalt-wash dotted), drop on the strip below to close; arrows, ⌘⇧←/→, ⌫, ↵, Escape; a full sheet on phones.
- **The Mesa panel**: bordered (hairline, 16px radius, frame shadow, warm header strip) and inset by ONE gutter (10px on phones, 16px from 768px, 24px from 1280px), filling the height between the top bar and the composer. The panel never scrolls; its board is the ONE scroller. «Ir al final» is the panel's bottom strip.
- **The composer** sits BELOW the panel, outside it, centered, as wide as the column; on the home it docks under the greeting.
- **«Columna + tarjetas»**: every exchange has three parts in fixed positions. (1) The spine, the composer's column (46rem = 736px): your bubble ends on its RIGHT edge (max 80%, 88% on phones), the agent's prose starts on its LEFT edge at 70ch, question lines «↳ Te preguntó: … · Respondiste: …», then actions. (2) The results board, at the panel's full width, directly under the prose: only what the agent produced. (3) The activity line, at the end while it runs. Exchanges are separated by space only.
- **Board grid**: row-major, read left → right, top → bottom, never `dense`; natural heights (`align-items: start`). Columns by width: 1 on phones, 2 from 768px, 3 from 1280px, 4 from 1800px, never narrower than ~300px. Each card as wide as its element:

| Element                                                            | Columns                         |
| ------------------------------------------------------------------ | ------------------------------- |
| Plan, lines, approvals, connector calls                            | 1                               |
| Research                                                           | 1; 2 with 4 or more sources     |
| Análisis                                                           | 1; 2 when its output is a table |
| Document, reminder, note, event, task / list, contact, edited note | 1                               |
| La Ronda (the Council's seats and votes)                           | 2                               |
| «Votación», Mixing model                                           | 1                               |
| «Ver cómo deliberó el consejo»                                     | 2                               |
| Prose, your request, question lines, activity                      | never cards                     |

- **Story order** inside an exchange: the plan (updated in place) → the work in the order it happened → deliverables (documents) → the receipt (Recibo, in the spine, once the run finished). Cards never interleave across requests; same-name files collapse into the latest with «N versiones».
- **Composition by mode** (MesaAnatomia): Único is the story above; Mezcla is one card per model (its voice as the top border) and the synthesis as prose; Consejo is La Ronda (2 columns) + «Votación», the decision as prose and the deliberation folded. The rule «Columna + tarjetas» never changes.
- **Scroll**: the board follows the bottom only while the user is there; any move up unpins it until the end or «Ir al final».
- **Pages** (Ajustes, Pendientes, Uso): one page grammar (`.page`, `.section`, `.panel` + rows). Settings has a side list on desktop and a scrolling strip on mobile; Pendientes is a narrow column whose calendar breaks out so the tabs never move.
- **Breakpoints**: 768px, 1280px, 1800px (board columns); 1100px stacks the landing hero.

## Elevation & Depth

Flat by default: hairlines and the warm neutral carry structure. Shadows are warm-black, offset plus blur, and reserved for things that float or frame.

### Shadow Vocabulary

- **Small** (`0 1px 2px rgba(20,20,19,.06), 0 1px 1px rgba(20,20,19,.04)`): result cards, home suggestions, the primary button.
- **Medium** (`0 2px 4px rgba(20,20,19,.05), 0 12px 24px -12px rgba(20,20,19,.16)`): popovers, menus, the composer.
- **Frame** (`0 1px 2px rgba(20,20,19,.05), 0 32px 64px -32px rgba(20,20,19,.28)`): the Mesa panel, dialogs, product frames on the landing.
- Dark mode deepens each to pure black at higher alpha.

### Named Rules

**The Lines Not Shadows Rule.** If a hairline can separate it, do not lift it. No glows, no glassmorphism, no gradient blobs.

**The Focus Ring Rule.** Keyboard focus only (`:focus-visible`): 2px paper + 2px cobalt that follows the control's radius; a composed control (the composer) shows ONE ring through `:focus-within`.

## Shapes

One radius family where nested radii step down: 6px chips and kbd; 8px menu rows; 10px buttons, inputs and result cards; 14px popovers and menus; 16px the Mesa panel, the composer and dialogs; pill for model chips, the incognito chip and the auth provider buttons. Your bubble is 18px with a 6px bottom-right corner pointing at you. Borders are 1px hairlines; a running card's border turns cobalt-line, a failed card's danger-line. Document cards carry a small file-type tile («PDF», «DOCX»).

## Components

Every component below is shipped; the private specimen book renders each one from the app's own markup.

### Buttons

- **Shape:** gently rounded (10px), 36px tall (32px small), Onest 14px / 500, no uppercase.
- **Primary:** cobalt fill, white text, small shadow; hover darkens to cobalt-press; press scales to 0.98.
- **Secondary:** elevated fill, control-line border, ink text; hover warm neutral. The default for «Descargar», «Reintentar», «Denegar».
- **Ghost / icon / link:** ink-secondary, hover wash; square 36px icon buttons; cobalt-ink link buttons («Ver todo», «ver 2 más»).
- **Danger:** danger fill for destructive confirmations only.
- **Rules:** ONE «Reintentar» per failure; «Detener» in the composer is the only stop control.

### Chips

- **Style:** 24px, 6px radius, warm-neutral fill, ink-secondary 12px / 500. The model chip carries a model-identity dot; source chips carry a tabular index.
- **Incognito:** one removable pill «Incógnito ×» (eye-off icon) in the composer, the same chip without × in the Mesa header; never a banner or tinted composer.

### Cards / Containers

- **Result card:** elevated paper, hairline, 10px radius, small shadow, 16–18px padding. Anatomy: tag (icon + kind in ink-meta) → title → big date or value when it matters → meta → actions; technical detail folded («Ver código», «Ver salida», «Detalles»); long bodies capped with «Ver más».
- **Kinds:** Plan (the 28px Anillo filled by its real steps, live checklist, «N de M», POP check, a still half ring «en pausa»), Investigación (query + numbered source chips), Documento (type tile, size, «Descargar», «N versiones», pending «Redactando …» with a sweeping hairline), Análisis (never the language: table / big number titled by its purpose / one human line / capped output, «Calculado con código en el entorno aislado», the code behind «Ver código»), Recordatorio («Posponer 10 min» / «Hecho» once it rang), Nota / Nota editada, Evento, Tarea / Lista, Contacto, work lines («Revisé tu agenda», «Leí informe.pdf»), Conector · server, approval, failure, recovered-failure line, La Ronda, «Votación», deliberation, Mixing model (its voice as the top border).
- **La Ronda** (Consejo, 2 columns): the models seated around the ring in their fixed voices, each vote an arc from the voter to the proposal it backed (a halo for its own), the chosen proposal in cobalt-wash + cobalt-line with «Elegida»; the proposals beside it with their votes. Live it follows the Council's events (deliberan: a cobalt arc turns, seats sit as proposals arrive → votan: arcs draw → gana: the winner pulses); finished turns and reduced motion paint the final state. «Ver cómo deliberó el consejo» opens the folded deliberation.
- **Recibo:** every finished run ends with its receipt: compact in the strip after «✓ Listo en N pasos» («1 modelo · 8,3 k tokens · ≈ 0,0024 US$ · 21 s», hidden below 1024px), and at the end of the exchange one quiet warm line that opens the table (each model with its voice, tokens in / out, estimated cost; the tools used in words, the steps, the time). Never an invented figure: an unknown price is «—», a local model «local».
- **«Cómo se hizo»:** each finished result card turns over (a quiet 36px ↻ in its corner, Y axis, dur-reveal; reduced motion swaps at once): the model with its voice, the tool in words, its sources, its time, the run's cost and «Ver el código de esta herramienta →». Never on a failure, a question, a «no está conectado» line or an approval.
- **Approval:** lock, «El agente quiere usar una herramienta», server, the full arguments in mono (scrollable), a destructive warning when it applies, «Denegar» secondary + «Permitir» primary, outcome line afterwards.

### Inputs / Fields

- **Style:** elevated fill, control-line border, 10px radius, 36px tall; labels 13px / 500 above.
- **Focus:** the cobalt ring. **Error:** danger border + a one-line danger message under the field. **Disabled:** 50% opacity.
- **Composer** (canonical, design system `Compositor` + `MenusDelCompositor`): elevated, control-line border, 16px radius, medium shadow; a textarea («¿Qué necesitas?», in a Mesa «Responde o pide algo más…»), a tool row with «+», the «Modo» chip drawing the mode's mesa at 20px with the seated voices, the model chip and send / «Detener». The model chip says who sits: «Automático» (no voice), one fixed model with its voice dot, Mezcla / Consejo's seated models as overlapping voice dots + short names («N modelos» past three and on phones), or Imagine's five agents. A pending `ask_user` question replaces the text field with an options list (↑/↓, Enter, digits 1–9, multi-select «Enviar N opciones», «Escribir otra respuesta…»). A result brought from another mesa shows one line «Trajiste <x> desde «<mesa>»» above the field.
- **The mode as a drawn mesa** (`ModeGlyph`, SelectorDeModo): ring, seats in their voices, and what joins them (Único: one seat and the cobalt stake; Mezcla: lines to a cobalt centre; Consejo: vote arcs between seats; Imagine: five agents around a cobalt square). The same drawing at 16 (suggestion), 18–20 (chips, strip), 28 (big mesa), 40 (seated menu) and 72px («Modo» grid); seats move in place when the mode changes (dur-morph; reduced motion jumps). The mode never changes by itself, and it belongs to the mesa: switching tabs brings back that mesa's mode, fixed model and seated models; a new mesa starts from the user's defaults.
- **«Modo» menu:** a grid of the four mesas (72px), name, one line and the honest cost («3 modelos · más tokens»), the chosen one in cobalt-wash + cobalt-line with the cost in cobalt-ink; 2 × 2 on phones; Imagine only behind its flag. **«Modelo»:** Automático or a fixed model, each row with its voice; Mezcla / Consejo list the seated models with «Quitar» and «Sentar modelos en la mesa…», the big mesa: drag models onto the ring (a dotted cobalt free seat, the pill «Suelta para sentar a Gemini»), Enter seats, Suprimir removes, and with two or more one tap answers «¿Cómo trabajan?» (Mezcla / Consejo); one seat goes back to Único.

### Navigation

- **Top bar** as described in Layout; the bell shows a cobalt count.
- **Popovers** (bell, avatar menu, mode, model, «+»): elevated, 14px radius, medium shadow, collision-aware.
- **Mesas · «Tus mesas»:** a large centered dialog in frame chrome (a full sheet on phones): search, filter chips, equal-height mesa cards grouped Hoy / Ayer / Esta semana / Antes, arrow keys, focus trap, Escape. Each card opens with the mesa's signature (FirmaDeMesa, 28px) above the title; the state stays a word in the card's foot («Trabajando», «Te necesita», «No se completó»).
- **Segmented controls** for tabs (Pendientes) and theme; WAI-ARIA tabs where they switch panels.

### Brand primitives (`apps/web/src/components/brand`)

- **Marca:** the mark (ring in ink + cobalt stake), 20px beside «Roundtable» in the bar; never on a cobalt field.
- **Anillo:** progress and state with the brand ring: fills by real plan steps (done in ink, the current step in cobalt, pending in control-line), spins only while running, closes with a POP check on «Listo», breaks in danger on «No se completó»; always with words for screen readers («3 de 5 pasos»). 16px in the Mesa strip, 28px in the Plan card (shipped), 96px+ only in the brand register.
- **FirmaDeMesa:** a mesa's signature, one arc per model that sat at it (its fixed voice, its weight in the recent turns; reproducible from the mesa id) and the cobalt stake. Shape only, no text over it.
- **Fixed voices:** a model's voice belongs to its family, never to the seat order: Claude 1, GPT 2, Gemini 3, Llama 4, DeepSeek 5; other families rotate by name. Ajustes (Consejo, Uso) and the Uso charts use it; cobalt is never a model. Model names are always the catalogue or readable name («Claude Sonnet 4.5»), never the raw id.

### The brand register (outside the product only)

The loud register (design system `RegistroDeMarca`) lives on the landing's closing poster (`FinalCta`) and the share card (`og.png`): one whole cobalt field with on-cobalt type, «Todos los modelos. Una mesa. Tú la presides.» in Onest 800 at poster size (tracking -0.04em) and the Anillo at poster scale with the voices as arcs. Still one accent: no gradients, glows, photos or mascots. Inside the app (Mesa, Pendientes, Ajustes, first run, sign in) the calm register rules.

### The Mesa header strip (signature)

Warm neutral strip at the top of the panel: the ⋮⋮ handle (drag the mesa; ← / → on it or ⌘⇧← / → move it), the who chip with the mode's mesa at 20px and the seated voices + «Auto · modelo» (just the model when it is fixed; «Mezcla · N modelos»; «Consejo · Claude, GPT, Gemini», «Consejo · N modelos» on phones; reason in its tooltip), loaded skills once, and on the right the incognito chip when it applies, the LATEST run's status («● Trabajando» or the 16px Anillo when there is a plan, «✓ Listo en N pasos», «Te necesita» in cobalt-ink, «No se completó» in danger) and three 28px controls: Todas las mesas ▦, Minimizar –, Cerrar ×. On phones a swipe on the strip moves between open mesas. No brand mark.
- **Results travel:** a result card can be dropped on a tab (it lights up in cobalt-wash with a cobalt border and the pill «Soltar para llevarlo a «X»») or sent with «Mover a…»; a file goes as a file reference, anything else as its text.

### The activity line (signature)

Inline, never a card or a spinner wall: three soft dots breathing, what the agent is doing in plain words and for how long («Pensando · 12 s», «Redactando ensayo.pdf · 40 s», «Esperando tu permiso»). The run's only polite live region.

### Imagine (behind its flag)

The team of five agents sits in the Anillo (`ImagineTeamCard`, 160px): one seat per role in its fixed voice (Planifica 1, Diseña 4, Construye 2, Revisa 3, Publica 5), the agent at work with a cobalt halo and a breathing arc, done in ink, waiting in the control line, a failure in danger; when Revisa sends changes back, a dotted chord in voice 3 returns to Construye. Each role has its one human line and Hecho / Trabajando / Espera / Falló. On the board: Equipo (1 col) + Vista previa (2 col: the generated app inside a browser frame, sandboxed, «En vivo · vN», the last change as a cobalt-wash pill) + Plan; at the end the publish approval (always asked) or Publicado (address, versions with «Restaurar»), GitHub (export) and the run's line (steps, agents, reviews, files, time) above the Recibo. When a missing detail truly changes the result, the team asks once in the composer (its options, multi-select, «Escribir otra respuesta…»): the run pauses, the ring says «Te necesita · Pregunta de Planifica» with the asking seat's halo still, the strip and tab say «Te necesita», and the spine keeps it as «Te preguntó · Respondiste»; otherwise it decides with sensible defaults. Under the composer, one honest line of cloud time used and available. The generated app never borrows Roundtable's chrome: it always sits in the browser frame. v1.1 adds, with the same card grammar (tag line, one bold status, quiet meta): «Revisa · lo que comprobó» (1 col; one row per claim with a round mark — success-wash ✓, danger-wash ✕, warning-wash «?» for what could not be verified, which is never shown as a pass —, failing and unverified first, passing folded into «N comprobaciones superadas», design-token coverage as a meta line), «N supuestos» folded under the Plan (a high one with a warning left rule), steps of a stopped run as «detenido» (dashed empty ring), «Decidí por ti» (1 col: «Decidí: …», the question, why, and «Cambiar a:» chips; the pressed one in cobalt-wash) and «Solo preguntar» (1 col: the last Q&As, one input, and the «Decídelo tú» switch). The running seat's status reads «Trabajando · 42 s».

## Do's and Don'ts

### Do:

- **Do** use the `--rt-*` tokens (or the app's semantic names) for every color, radius, shadow and duration.
- **Do** put each new result as a card under the prose that explains it, with its span from the Layout table, in story order.
- **Do** keep the bubble and the prose on the composer's edges (46rem column, prose at 70ch).
- **Do** fold technical detail and translate tool and model ids into human names; name an analysis by what it computed, never by its language.
- **Do** animate only the agent's work with `--rt-ease-out` and the system durations (150 / 240 / 640 / 1100ms); paint the end state under reduced motion.
- **Do** check light and dark, desktop and phone, before closing a UI task.

### Don't:

- **Don't** put long prose, the user's request, a question or the activity inside a card.
- **Don't** add a sidebar, a left rail, a dashboard or page / panel scrolling; the board is the only scroller.
- **Don't** reintroduce the rejected directions: the «Agenda de trabajo» metaphor look (costume colours, approval stamps as the brand story); the «Línea de actividad» timeline with a left rail; one box per turn with an «En esta mesa» side panel; two fixed columns (conversation left, results right); the full-bleed frame with a floating composer; the shortest-column masonry that broke reading order; a light thread for chat beside a board of «Tú» / answer cards; special Council and Mixing frames with raw ids.
- **Don't** use a second accent, gradients, glows, glassmorphism or a near-black canvas with a neon or violet accent.
- **Don't** announce incognito more than once, tint the composer, or swap icons for it.
- **Don't** add a second stop control or more than one «Reintentar» per failure; don't switch modes automatically (suggest with a one-tap chip).
- **Don't** show raw tool names, model ids, mesa ids or scraped snippets; don't show the model's reasoning.

## Content & Voice

- Neutral Spanish with «tú» (never voseo) and natural English; every string lives in the locale files.
- A concise orchestrator: it acts, then confirms in one line; it explains in depth only when asked; decisive, calm, warm, human.
- Ask, don't assume: one precise question with options in the composer (`ask_user`), never a question in prose, never justified at length.
- Never raw names: `list_files` reads «Busqué en tus archivos»; unknown tools «Usé <Readable name>»; models by catalogue name.
- Errors say why in one human sentence, offer ONE action, fold the raw error; never claim «listo» when it is not.
- Activity in gerunds («Buscando fuentes»), buttons as verbs («Descargar», «Permitir», «Retomar»).
- Product vocabulary: Mesa (EN Table), Nueva mesa, Tus mesas, Mesas (the top-bar entry, formerly Historial), Pendientes, Te necesita, Hoy, Avisos, Único / Mezcla / Consejo / Imagine, Auto / Automático, Créditos Roundtable.
- No hype, no invented numbers or customers; never enumerate Imagine examples in copy. The native agenda never says it has no agenda and never brings up Google unprompted.

## Accessibility

- WCAG AA contrast measured for every text pair in both themes (lowest: ink-meta on the pressed neutral, 4.7:1).
- Keyboard first: visible keyboard-only focus following each radius; ⌘K / Ctrl+K for Mesas; arrow keys in «Tus mesas» and question options, digits 1–9; Escape closes; dialogs trap focus; a skip link.
- One polite live region per run (the activity line, throttled to one announcement per 4s, seconds `aria-hidden`); failures use `role="alert"`.
- Decorative icons are `aria-hidden` with the name on the control; «Tú» is screen-reader only; the Roundtable mark has an accessible name.
- Reduced motion paints finished states; perpetual motion stops.
- Touch targets ≥ 36px for primary controls; the actions under the prose are always visible on touch; phones get one column with no horizontal scroll and full-sheet dialogs.

## Use Cases

The full catalogue (goal, entry point, step-by-step flow, components and states for each) lives in the private specimen book. 44 shipped (35 before the refined design system, and the 9 it added: open mesas, «Todas las mesas», results that travel, the drawn mesas, seating, fixed voices, the Anillo, the run's receipt and the brand register) and 10 planned (next phase). Planned flows follow the same «Columna + tarjetas» rule: the request is the bubble, the agent's prose explains, and every result is a card under it.

| Use case                                                                                                                                                                                | Status  | Entry point                                     | Components and cards                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------------------------------------- | ----------------------------------------------------------------- |
| Sign up / sign in (email, GitHub, Google)                                                                                                                                               | SHIPPED | /login, /register                               | Auth column, provider pills, hero-frame still                     |
| First run: connect a provider (BYOK)                                                                                                                                                    | SHIPPED | Home without providers                          | Connect panel, 4-step wizard, Proveedores                         |
| Home and suggestions (max 3, dismiss / mute)                                                                                                                                            | SHIPPED | Logo / «Nueva mesa»                             | Greeting, suggestion mini cards, toast with undo                  |
| Simple chat (the spine)                                                                                                                                                                 | SHIPPED | Composer                                        | Bubble, prose, actions, header status                             |
| Task with results                                                                                                                                                                       | SHIPPED | Any request that calls tools                    | Board: plan → work → deliverables                                 |
| Live plan                                                                                                                                                                               | SHIPPED | Multi-step tasks                                | Plan card with its 28px Anillo (running, paused, done, failed)    |
| Research with sources                                                                                                                                                                   | SHIPPED | «investiga…», /deep-research                    | Investigación card, activity line                                 |
| Documents in every format (incl. LaTeX) + versions                                                                                                                                      | SHIPPED | «hazme… en PDF / Word…», /pdf /docx /pptx /xlsx | Pending Documento, Documento, «N versiones»                       |
| Analysis (Análisis)                                                                                                                                                                     | SHIPPED | «analiza», data attachments                     | Análisis: table, number, summary + «Ver salida», capped output    |
| Attachments (image, PDF, documents; drop / paste)                                                                                                                                       | SHIPPED | Composer «+»                                    | Bubble attachments, «+» menu                                      |
| Files across mesas                                                                                                                                                                      | SHIPPED | «el informe de…», file suggestions              | Work lines («Leí informe.pdf»)                                    |
| Agent questions (`ask_user`)                                                                                                                                                            | SHIPPED | Missing detail                                  | Options in the composer, question line, «Te necesita»             |
| Approvals (Permitir / Denegar)                                                                                                                                                          | SHIPPED | Connector writes, deleting a series             | Approval card, bell «Revisar»                                     |
| Skills with /                                                                                                                                                                           | SHIPPED | «/» in the composer                             | Autocomplete, header skill chip, Ajustes → Skills                 |
| Stop, retry, regenerate, 👍 / 👎                                                                                                                                                        | SHIPPED | Composer, actions under prose                   | «Detener», turn error, failure card                               |
| Context compaction                                                                                                                                                                      | SHIPPED | Automatic                                       | None (invisible by design)                                        |
| Memory and incognito                                                                                                                                                                    | SHIPPED | Ajustes → Memoria, «+» → Incógnito              | Incognito chip (composer and header), Memoria                     |
| Único, Mezcla, Consejo                                                                                                                                                                  | SHIPPED | «Modo» menu, mode suggestion chip               | Mode line, La Ronda, Mezcla cards, «Votación», deliberation       |
| The run's receipt and «Cómo se hizo»                                                                                                                                                    | SHIPPED | Every finished run                              | Recibo (strip + end of exchange), card reverse                    |
| Open mesas as tabs (several open, one on screen; keyboard; phones)                                                                                                                     | SHIPPED | Top bar tabs, «+», ⌘1…9                         | MesasAbiertas, FranjaDeMesa                                       |
| «Todas las mesas» (live miniatures, reorder, close)                                                                                                                                    | SHIPPED | ▦ in the strip, ⌘⇧M                             | MesasVistaGeneral                                                 |
| Results that travel between mesas                                                                                                                                                      | SHIPPED | Drag a card onto a tab, «Mover a…»              | Board cell, «Trajiste x desde «mesa»»                             |
| The mode drawn as a mesa (16–72px), «Modo» grid with honest cost                                                                                                                       | SHIPPED | Composer «Modo» chip                            | SelectorDeModo, MenusDelCompositor                                |
| Seat models at the mesa (drag or keyboard); mode and seats per mesa                                                                                                                    | SHIPPED | Model chip → «Sentar modelos…»                  | Big mesa, seated menu                                             |
| Fixed voice per model family                                                                                                                                                           | SHIPPED | Everywhere a model appears                      | Dots, seats, arcs, Mezcla top border                              |
| The Anillo (progress and state)                                                                                                                                                        | SHIPPED | Strip (16px), Plan card (28px)                  | Anillo, TarjetaPlan                                               |
| The brand register (outside the product)                                                                                                                                               | SHIPPED | Landing poster, share card                      | RegistroDeMarca                                                   |
| Auto router (task type × strengths, learning, reason tooltip)                                                                                                                           | SHIPPED | Model chip «Automático»                         | Header chip + reason tooltip, model picker                        |
| Agenda: events, recurrence, free slots, conflicts, alerts                                                                                                                               | SHIPPED | «¿qué tengo mañana?», Pendientes → Agenda       | Work line, Evento, week / month views, series approval            |
| Tasks and lists                                                                                                                                                                         | SHIPPED | «agrega pan a compras», Pendientes              | Tarea / Lista card, Tareas, Listas                                |
| Reminders (repeat, snooze, done)                                                                                                                                                        | SHIPPED | «recuérdame…»                                   | Recordatorio card, bell Avisos, Hoy                               |
| Notes (edit, search, tags)                                                                                                                                                              | SHIPPED | «anota…», Pendientes → Notas                    | Nota / Nota editada, Notas                                        |
| Contacts and birthdays                                                                                                                                                                  | SHIPPED | «llama a Marta», Pendientes → Contactos         | Contacto card, «¿Cuál Marta?», Contactos                          |
| Daily briefing                                                                                                                                                                          | SHIPPED | Pendientes → Hoy                                | Briefing settings, notice                                         |
| Browser notifications (Web Push)                                                                                                                                                        | SHIPPED | Ajustes → Preferencias                          | Push row (on, blocked, unsupported, not configured)               |
| Bell: Te necesita, Hoy, Avisos                                                                                                                                                          | SHIPPED | Top bar bell                                    | Bell popover, «Ver todo»                                          |
| Pendientes (Hoy · Agenda · Tareas · Listas · Notas · Contactos)                                                                                                                         | SHIPPED | Bell → «Ver todo»                               | Page head, segmented tabs, panels                                 |
| Import / export (Ajustes → Datos)                                                                                                                                                       | SHIPPED | Ajustes → Datos                                 | Data rows (.ics, .vcf, .md / .csv), result line                   |
| Google Calendar (optional connector)                                                                                                                                                    | SHIPPED | Ajustes → Conectores                            | Google row, «no está conectado · Conectar» line                   |
| Mesas: Tus mesas / Historial, rename, delete                                                                                                                                            | SHIPPED | «Historial», ⌘K                                 | Mesas dialog, mesa cards with their signature (running, needs you, failed, quiet) |
| Theme and language                                                                                                                                                                      | SHIPPED | Avatar menu, Preferencias                       | Theme control, language segmented                                 |
| Settings (profile, preferences, sessions, providers, active models, council, connectors, skills, memory, data, usage)                                                                   | SHIPPED | Avatar → Configuración                          | Settings nav + sections                                           |
| Custom MCP connectors                                                                                                                                                                   | SHIPPED | Ajustes → Conectores                            | Custom connector form, Conector card, approvals                   |
| Administration (internal)                                                                                                                                                               | SHIPPED | Avatar → Admin (admins only, optional module)   | Internal; not documented here                                     |
| Imagine (4th mode: a team of 5 agents builds static web apps, live sandboxed preview, publish on approval, versions, GitHub export as .zip; server sandboxes for other stacks are v2) | BUILT (flag off) | «Modo» → Imagine, «¿Lo construyo con Imagine?»  | Equipo (Anillo), Vista previa (2 col), Plan, publish approval, Publicado, GitHub, limits line |
| Connectors directory (remote MCP with OAuth, one click; «Agregar por URL»)                                                                                                              | SHIPPED | Ajustes → Conectores                            | `.res` service cards (text mark + category, «Conectar» / «Conectado · N herramientas» + «Administrar»); Administrar dialog = Conector card; docs/connectors.md |
| Roundtable desktop app (local, no cloud; later remote session control)                                                                                                                  | PLANNED | Download from r8e.org                           | The same app shell                                                |
| Browser agent (operates the browser in the cloud computer)                                                                                                                              | PLANNED | Requests that need a website                    | Navegador card (2 col), approvals for sign-in / submit / pay      |
| Plan y uso (hosted cloud edition only): Créditos Roundtable, cloud computer plans by resources (no time limits), Imagine apps; self-host has no payments (docs/editions.md) | BUILT (cloud only) | Ajustes → Plan y uso                            | Panel rows: balance + «Recargar», computer resources + state + «Cambiar plan», apps meter; fair-use line |
| Privacy policy and terms                                                                                                                                                                | PLANNED | Landing footer, sign-up, Ajustes                | Read-mode pages (70ch)                                            |
| Admin hardening (2FA, audit log, roles, own subdomain)                                                                                                                                  | BUILT (cloud only) | Internal                                        | Internal                                                          |
| Landing publish gate                                                                                                                                                                    | PLANNED | Before publishing the landing                   | Every landing claim verified in the app                           |
| Per-step routing inside a turn                                                                                                                                                          | PLANNED | Automatic with Auto                             | Header chip shows the current model; «by model» note              |
| Cross-instance router learning (opt-in)                                                                                                                                                 | PLANNED | Operator opt-in                                 | One explanatory line; aggregates only                             |
