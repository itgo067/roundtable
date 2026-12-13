# Web app (apps/web) — structure «Como el hero de la landing»

Direction contract: `apps/web/.impeccable/surfaces/apps-web.md`. Visual system:
`packages/brand/tokens.css` (light default, warm dark theme) mapped to app names
in `apps/web/src/index.css`; the system as a whole (tokens, layout,
components, voice, accessibility, use cases) is summarized in `DESIGN.md`. The app IS the landing's hero product frame made
real (`apps/landing/src/components/Hero.astro`, `Council.astro`): same frame
bar, «Tú» block, plan checklist, result cards, chips, hairlines and motion
grammar. The previous «Línea de actividad» + left rail were rejected and
removed.

## Shell (`components/Layout.tsx`, `components/shell/*`, `styles/shell.css`)

No sidebar or rail anywhere. A minimal top bar drawn like the landing frame
bar (`TopBar.tsx`): the Roundtable mark and name on the left (a fresh
conversation); in the centre the open mesas as tabs (`MesaTabs.tsx`, see
«Open mesas» below); on the right «Mesas», ONE bell and the avatar.

- «Mesas» (`HistoryDrawer.tsx`): a drawer from the right (button or
  ⌘K / Ctrl+K). Search over titles and messages (`GET /conversations/search`),
  every conversation grouped by day as one row (title, a mode tag only when
  it is not Único, relative time, a pulse while it runs), «Nueva
  conversación», rename / delete per row. Arrow keys move through rows;
  choosing one or Escape closes it. Data: `GET /conversations/activity`
  (`hooks/useConversationFeed.ts`, one instance in Layout), refreshed on
  `conversation:updated`, focus and polling (4 s while something runs).
- The bell (`BellPanel.tsx`): a popover with «Te necesita» on top (only real
  pending items, decided by the API in
  `apps/api/src/lib/conversation-activity.ts`: an MCP approval waiting, a tool
  result with `status: 'needs_clarification'`, a failed run) with one action
  each (Revisar / Responder / Reintentar, which open the conversation with the
  `focusReply` / `rerunMode` intent, `lib/thread-intent.ts`), then two tabs:
  «Hoy» (today's native agenda from `GET /assistant/agenda`: overdue tasks,
  then events, tasks due and reminders in time order; check a task off, cancel
  or change a reminder in chat) and «Avisos» (notifications, mark read / mark
  all; a reminder notice has «Posponer 10 min» and «Hecho», an event alert
  shows the event and its time). «Ver todo» opens `/tasks`, which is no longer
  in any navigation.
- Avatar menu (`UserMenu.tsx`): Ajustes, Tema (Sistema / Claro / Oscuro,
  default Sistema, persisted per user as `localStorage["theme:<userId>"]`,
  mirrored to `theme` so `index.html` applies it before paint; see
  `lib/theme.ts`), Idioma, Admin (only when the optional `src/admin/` module
  exists and the user is an admin, via `lib/optional-admin.ts`), Cerrar
  sesión.
- Settings, Pendientes, Uso, Admin and 404 render under the same top bar.

### Open mesas (`hooks/useOpenMesas.tsx`, `lib/open-mesas.ts`, `components/shell/MesaTabs.tsx`, `components/mesa/*`, `styles/mesa.css`)

Design system `MesasAbiertas`, `MesasVistaGeneral`, `FranjaDeMesa`. Several
mesas can be open; ONE is on screen (the route's, `/c/:id`). The list is
client-side: `OpenMesasProvider` (in `Layout`) keeps it per user in
`localStorage["openMesas:<userId>"]` (every access in try/catch; a broken or
missing store is simply no tabs), opens the route's mesa as a tab, follows
titles and signatures from the activity feed (`seats`, `mesaSeats`) and the
live state of the mesa on screen (ChatPage reports title, mode, seats and
state; `messageSeats` in `lib/seating.ts`).

- **Tabs** (desktop and tablet): FirmaDeMesa at 18px, title, state (cobalt
  dot «Trabajando», ring «Te necesita», danger dot «No se completó») and ×;
  the active tab on paper + hairline + shadow-sm; none active on the home,
  Ajustes, Pendientes. «+» = new mesa. Tabs that do not fit (≈168px each)
  collapse into «+N», which opens «Todas las mesas»; the active one always
  shows. Drag a tab onto another to reorder. Phones (< 768px): no tabs; the
  bar shows «‹ Mesa · 3 de 4 ›» (the title opens «Todas las mesas» as a full
  sheet) and a horizontal swipe on the strip moves to the previous / next.
- **Closing never stops a run.** Closing (×, ⌘W, ⌫ in the overview, dropping
  it on the overview's bottom strip) or minimizing only leaves the mesa: its
  generation keeps running in the background (StreamHub) and reattaches when
  reopened. A mesa closed while working is remembered (`background`); when
  the feed says it finished, the bell shows it under «Listo» («Terminó
  mientras estaba cerrada» · Abrir); a question or failure already appears
  under «Te necesita». «Detener» in the composer is still the only stop and
  stops only the mesa on screen.
- **Keyboard** (`mesaShortcut`): ⌘1…8 go to a tab, ⌘9 to the last, ⌃Tab /
  ⌃⇧Tab next / previous, ⌘W closes, ⌘⇧← / → move the mesa (ignored while
  typing, where they select text), ⌘⇧M opens «Todas las mesas»; Ctrl instead
  of ⌘ off Mac. A browser keeps ⌘1…9, ⌘W and ⌃Tab for its own tabs, so the
  same actions also answer to ⌥ (Alt): ⌥1…9, ⌥W, ⌥⇧← / →, ⌥⇧M. On a tab,
  ← / → move focus and Suprimir / ⌫ closes it.
- **The strip** (`components/mesa/MesaStrip.tsx`): ⋮⋮ handle (draggable onto
  a tab position; ← / → on it move the mesa), the who chip (ModeGlyph at
  20px with the seated voices + «Auto · modelo», just the model when it is
  fixed in Único, «Mezcla · N modelos», «Consejo · Claude, GPT, Gemini» or
  «Consejo · N modelos» on phones), skills, and on the right Incógnito, the
  latest run's status (the 16px Anillo instead of the dot / icon when the run
  has a plan) and 28px controls ▦ (overview), – (minimize: go home, the tab
  stays), × (close; for an incognito or new mesa it is «new mesa»). Phones
  hide –.
- **«Todas las mesas»** (`MesasOverview.tsx`): an overlay below the top bar
  (dialog, focus trap) with one miniature per open tab (signature, title, ×;
  a sketch of the column and up to four result cards from the feed; mode and
  state, only «Trabajando» breathes), the current one with a cobalt line.
  Drag to reorder (the gap in cobalt-wash, dotted); drop on the bottom strip
  to close. Arrows move, ⌘⇧← / → reorder, ⌫ closes, ↵ opens, Escape goes
  back. It orders what is open; Mesas (⌘K) still searches everything.
- **Results travel** (`components/mesa/BoardCell.tsx`, `lib/carry.ts`): a
  result card can be dragged onto a tab (the tab lights up cobalt-wash +
  cobalt border with «Soltar para llevarlo a «X»») or sent with «Mover a…»
  (its button shows on hover / focus, always on touch; the menu lists the
  other open mesas and «Nueva mesa»). The destination opens with its composer
  prefilled and one line «Trajiste <x> desde «<mesa>»» (× drops it). What
  travels: a document as a file reference («nombre» [archivo <id>], the id
  hidden by `lib/file-refs`; the agent reads it directly, the same flow as
  the user's files across mesas); every other card as its text (a note, a
  research query with its sources, an analysis output, a reminder, a model's
  answer or proposal). The plan, work lines, approvals and connector calls do
  not travel: they belong to the run that made them. Nothing is persisted in
  the destination until the user sends. A dragged card cannot also start a
  text selection inside it.

## The Mesa board (`components/conversation/Exchanges.tsx`, `ChatExchange.tsx`, `turn-parts.tsx`, `Board.tsx`, `ActivityLine.tsx`, `CouncilBlock.tsx`, `styles/cards.css`)

Every conversation is a «Mesa» (EN "Table"): a workspace with its
conversation, its context (plan) and everything it produced. Existing
conversations ARE mesas (same id, URLs stay `/c/:id`, no migration). A Mesa is
ONE panel, and inside it ONE scroller where every exchange reads as
«Columna + tarjetas»: the conversation in one centered column, and what the
agent produced as cards placed automatically across the whole width under
it (the user's decisions: «son tarjetas o bloques que se disponen dinámica
y automáticamente en toda la mesa»; the fixed two columns, conversation
left / results right, were rejected; then the mix of a light thread and a
board of request / answer cards was rejected for one spine for everything).

**The panel.** With a conversation on screen the Mesa is the landing hero
frame made real (the user: «debe mantener todo con el borde así como la
landing»): a bordered, rounded panel (hairline, `--rt-radius-lg`, the frame
shadow, the warm header strip) inset from the viewport by ONE gutter
(`--mesa-gutter`: 0.625rem on phones, 1rem from 768px, 1.5rem from 1280px),
filling the height between the app's top bar and the composer. The composer
sits BELOW the panel, outside it, centered (it does not float over the
board, so the board reserves no band for it). The page and the panel never
scroll: the board (`.mesaf__board`) is the ONE scroller, inside the panel
(styled under `.canvas[data-mesa]` in `styles/canvas.css`). «Ir al final»
is a strip at the panel's bottom edge, inside it and below the board
(`.mesaf__foot`, the `footer` prop of `Exchanges`), so it never covers a card.

- **Header strip** (once, at the top of the panel; handle, mode mesa and
  28px controls in «Open mesas» above): the «Auto · model» chip
  (who answers now, display names only, build suffixes stripped by
  `cleanModelName`; «Sintetizada por …» for Mixing, «Consejo» for the
  Council), the skills it loaded (once each), and on the right the status of
  the LATEST run: «● Trabajando» while it works, «✓ Listo en N pasos», «Te
  necesita» (a question is waiting, or ANY call waits for Permitir /
  Denegar: a connector or the native series delete, even while the stream
  is open; `waitsForApproval` in `lib/tool-labels.ts` reads the approval
  events, never the tool's name) or «No se completó». In an incognito Mesa
  the same small «Incógnito» chip sits next to the status, nothing else. No
  brand mark or name: the app's top bar already carries it. With Auto the
  chip shows the resolved model as soon as the server announces it
  (`model.selected`, before the first token; see docs/agent-tools.md). The
  only stop control is the composer's.
- **«Columna + tarjetas»: one spine, results as cards** (the user's
  decision, 2026-11-09, after seeing a Mesa that mixed a light thread for
  plain chat with a board of «Tú» / question / answer cards for tasks: «se
  ve raro»; then «Consejo y Mezcla y Imagine habría que seguir la misma
  estructura de columna + tarjetas»). EVERY exchange, whatever it is, has
  the same three parts (`ChatExchange.tsx`), in this order and in these
  positions:
  1. **The spine** (`.spine`): one centered column, the composer's column
     (`--col`, 46rem = 736px). Your message is a compact bubble ending on
     the column's RIGHT edge (fit-content, max 80% of the column, 88% on
     phones, warm surface, «Tú» only for screen readers, attachments
     inside); the agent's prose is plain text starting on the column's
     LEFT edge at a reading measure (70ch, `.spine__text`), never inside a
     card, however long. Both edges are the composer's own edges, so the
     conversation reads as one column straight down into the composer (the
     old thread put the bubble and the prose on different measures and read
     as two separate things). Then, in the order it happened: any prose the
     agent said before a question; each question as ONE compact line
     («↳ Te preguntó: … · Respondiste: …», `.spine__ask`; a pending one
     only «Te preguntó: …» while the composer shows the options); the final
     prose with copy / regenerate / 👍 / 👎 under it (shown on hover or
     focus, always on the latest exchange and on touch; 👍/👎 persisted);
     a «by model» note only when the model differs from the header. A
     failed turn shows its `TurnError` note (one «Reintentar») here.
  2. **The results board** (`Board.tsx`, `.board__grid`): only what the
     agent PRODUCED, as cards at the panel's FULL width (the board breaks
     out of the spine), directly under the prose that explains them
     (`resultBlocks` in `turn-parts.tsx`). No board when there are no
     results (`data-board` on the section says when there is one).
  3. **The activity line**, while it runs (`.spine--tail`): the inline
     `ActivityLine` («Pensando · 4 s», «Redactando ensayo.pdf · 40 s») in
     the spine, at the end of the exchange.

  Exchanges are separated by spacing only (no hairlines: your bubble on the
  right starts each one; a board gets a little more air before the next).
  Because the three parts keep their positions, a running exchange that
  starts calling tools just grows its board under the prose: the same
  section and the same spine node (nothing remounts, nothing above moves),
  and cards only append. The «simple vs task» split (`isSimpleExchange`,
  `data-mode`) is gone. Preview: `?route=/c/demo-spine` (everything below
  in one Mesa), `?route=/c/demo-thread`, `?scenario=live-chat&route=/c/demo-chat`.
- **Results, in the order of the story** (the user: «deben seguir un flujo,
  una historia»). `resultBlocks` turns each exchange (`groupExchanges`: a
  request plus the agent's turns, with the answers to its questions in the
  same exchange) into cards sorted by phase, then by when they happened:
  1. the plan (one card, updated in place);
  2. the work in the order it happened (by each card's first call):
     lines («Leí informe.pdf», «Revisé tu agenda»), approvals (a line that
     asks Permitir / Denegar is an `approval` card), connector calls,
     research, Análisis, reminders, notes, events (Google or the native
     Evento), tasks / lists (Tarea / Lista), contacts (Contacto), edited
     notes (Nota editada), mail, failures and recovered-failure lines;
  3. the deliverables (documents, `create_file`).
  Once the run finished, the exchange ends with its receipt (Recibo, in the
  spine; see «The run's receipt» below).
- **Council and Mixing follow the same rule** (no special frames any
  more): the question is your bubble, the synthesis / combined answer is
  the agent's prose in the spine (whole, at the reading measure, with the
  feedback actions; historical whole-answer ```text fences unwrapped), and
  the per-model material is result cards under it, in the landing's quiet
  language (`apps/landing/src/components/Council.astro`; references:
  `.impeccable/review/council-landing-*`, `mixing-landing-*`). The reply
  opens with one quiet line in the spine (`modeLine`): «Consejo · 2
  modelos» (the current round with a pulse while it deliberates) or «4
  modelos en paralelo · Sintetizada por X». The model's reasoning is never
  shown.
  - **Council = La Ronda** (design system `Ronda`; `CouncilRonda` in
    `CouncilBlock.tsx`, geometry and tallies in `lib/ronda.ts`), 2 columns:
    the models seated around the ring in their FIXED voices (short family
    names under the seats, `seatNames`), each vote an arc from the voter's
    seat to the proposal it backed in the voter's voice (a halo around the
    seat for its own proposal; the return vote between the same two seats
    bows outward), the winner's seat ringed in cobalt; beside it the
    proposals (one sentence each, `firstSentence` of `approachLabel`, the
    catalogue name via `memberName`: never «claude-haiku-5-5»; «N votos»;
    the chosen one in cobalt-wash + cobalt-line with «Elegida» in
    cobalt-ink; «Preparando su propuesta…» while it has none). The votes are
    also listed for screen readers; the scene is `aria-hidden`. Header:
    «Consejo · N modelos» and the round while live, «Votación cerrada · X de
    Y» when done. LIVE it follows the Council's own SSE events
    (`rondaPhase`): deliberan (proposals / debate: a cobalt arc turns
    around the table; each seat sits with a bounce when its
    `voice.proposal` arrives, 120 ms stagger) → votan (`vote.cast`: each
    arc draws) → gana (`council.decision`: the winner's seat pulses, its
    proposal lights up with «Elegida») → the turn ends and it holds the final
    state; history renders settled and reduced motion paints the final
    state. Each vote's target is `vote.cast.targetModelId`, saved on
    `CouncilVoice.targetModelId`; older turns only know who backed the
    winner, so only those arcs are drawn (no arc is invented). Its footer
    «Ver cómo deliberó el consejo» opens the deliberation card. Then
    «Votación» (`CouncilTallyCard`: one bar per proposal that got votes,
    with its author's voice, the winner first; older turns «Propuesta
    ganadora» / «Otras propuestas»); then «Ver cómo deliberó el consejo ·
    paso a paso» as its own collapsed card (`CouncilDeliberation`: a
    one-line stepper Propuestas · Debate · Voto, future rounds locked while
    live, one quiet row per model, the chosen one with a small accent check
    «Elegida» and an accent hairline on its left edge, never a filled row;
    in Voto «Votó por X · confianza media», the reason, and «Riesgo:» /
    «Mejora pedida:» as neutral labels clamped to two lines, `ui/Clamp.tsx`;
    «Votó por X» names the real target when it is known). A Council
    re-attached mid-run shows its Ronda from the first event (ChatPage adds
    the live reply when the deliberation starts). Preview of the live
    sequence: `?scenario=live-council&route=/c/demo-council-live`
    (`&hold=deliberate|vote|won` stops in that phase).
  - **Mixing** (design system `Mezcla`): one card per model, its FIXED
    voice as the card's 3px top border (a neutral one while it waits),
    (dot + pretty name + provider, that
    model's own answer clamped to two lines with «Ver más»; «No respondió»
    when it failed; «Respondiendo…» cards while live for models still
    out). The cards come live from `mixin.member` (`applyMixinEvent` in
    `hooks/useChatStreamHandlers.ts`) and after a reload from
    `Message.mixinMembers`; older replies without them show the combined
    answer only. The panel's header chip names the mode and count
    («Mezcla · 4 modelos»).
  - **Imagine** (hidden behind its flag, not built yet) follows the same
    rule when it ships: the request is the bubble, the agent's prose
    explains what it did in the spine, and its project / preview / publish
    results are cards on the board under that prose.
  - **Seats, not models** (2026-11-11). The same model may sit several
    times: in the Council each seat gets its own
    angle, in Mezcla each answers as its own instance. A seat is identified
    by its seat id, mirroring `apps/api/src/lib/seats.ts`: the model id for
    its first seat, «modelId#n» after (`seatIdsFor` / `seatModelId` in
    `lib/seating.ts`). The SSE events, `CouncilVoice`, `CouncilTurn` and
    `Message.mixinMembers` keep their `modelId` / `winnerModelId` /
    `targetModelId` field names, now holding seat ids (old data reads
    unchanged: its seat id is its model id); `model` carries the real model.
    A model seated twice reads with its angle in the Council
    («Claude Haiku · ángulo Crítico», `seatLabeler` in `CouncilBlock.tsx`)
    and numbered elsewhere («Claude Haiku 2», `memberName`); its voice is
    its model's. The big mesa (`SeatingDialog`) has «Sentar otra vez» and a
    «×2» count per model; a seat on the ring is removed by its position.
  Previews: `?route=/c/demo-council`, `?route=/c/demo-mix`.
- **Placement** (`Board.tsx`): a ROW-MAJOR CSS grid, read left → right,
  top → bottom, with no packing (`grid-auto-flow` row, never `dense`): a
  card never lands above one that came before it. Heights are natural
  (`align-items: start`), so a short card beside a tall one leaves a small
  gap: acceptable; a wrong order is not. Columns by the board's width
  (`boardColumns`): 1 on phones, 2 from 768px, 3 from 1280px, 4 from
  1800px, never narrower than ~300px each. Each card is as wide as its
  element (`spanOf`, the ONE mapping; clamped to the board's columns):

  | Element                                                  | Columns                       |
  | -------------------------------------------------------- | ----------------------------- |
  | Plan                                                     | 1                             |
  | Lines, approvals (incl. the native series delete), connector calls | 1                   |
  | Research                                                 | 1; 2 with 4 or more sources   |
  | Análisis                                                 | 1; 2 when its output is a table |
  | Document, reminder, note, event, task / list, contact, edited note, calendar, mail | 1   |
  | La Ronda (Council)                                       | 2                             |
  | Council «Votación», Mixing model                         | 1                             |
  | Council «Ver cómo deliberó»                              | 2                             |
| Navegador (browser agent): working / ended               | 2 / 1                         |
| Navegador result: 1, 2 with a table; its approval card   | 1                             |

  Prose, your request, the question lines and the activity are never cards
  (they live in the spine). Placement is stable: cards only append to the
  flow, so nothing already on the board moves when a new card lands. The
  DOM order is the reading order. On phones (one column) the board keeps
  the spine's measure, centered.
- **Análisis, a bare number.** When a run printed ONE bare value («2483»,
  «12,5 %»), the card titles it with what it computed: the plan step that
  was in progress when it ran (`CallPurposeContext`, `lib/call-purpose.ts`),
  else the script's own first comment or docstring, else «Resultado»; the
  value reads large below the title.
- **Groups.** Cards never interleave across requests: each exchange owns
  its board. Same-name files collapse ACROSS the Mesa into the latest card
  with «N versiones» (`collapseFileVersions` feeding `latestVersions`);
  recovered failures stay a quiet line (`isRecoveredFailure`, through
  `ToolCardGroup`); a reminder cancelled after its turn reads «Cancelado»
  from the Mesa's server state.
- **Motion.** Spine parts and cards enter in place with the brand resolve
  (fade, small rise); older exchanges render settled (`data-settled`, no
  replay); `prefers-reduced-motion` renders the finished state.

### The live activity (`ActivityLine.tsx`)

While a turn runs, its exchange ends with ONE quiet activity line in the
spine (`inline`, no card border; never a spinner wall, never in a result
card): three soft dots
breathing in turn, what the agent is doing in plain words and how long this
activity has lasted: «Pensando · 12 s», «Buscando fuentes · 3 s», «Leyendo
informe.pdf», «Redactando ensayo-memes.pdf · 40 s», «Revisando tu agenda»,
«Agendando», «Buscando huecos libres», «Agregando a tu lista»,
«Escribiendo la respuesta», «Esperando tu permiso» (any call waiting for
Permitir / Denegar), «El Consejo delibera» (`activityLabel` in
`lib/tool-labels.ts`, keys `app.activity.*`, ES/EN, never raw tool ids). The
timer restarts when the activity changes and shows from 2 s. It is the only
polite live region of the run (`role="status"`), its text throttled to one
announcement per 4 s (`useThrottledValue`); the seconds are `aria-hidden`.
The dots stand still with reduced motion. It disappears when the turn ends.

While the model writes a `create_file` call (`tool.preparing`), the pending
Documento card («Redactando ensayo-memes.pdf…», `CreateFileCard`'s running
state) lands on the board BEFORE the arguments finish, and the real call
replaces it in place.

A plan step «in progress» only spins while its turn runs
(`lib/turn-running.ts`); when the turn ended or paused waiting for the user,
it is a still half ring with «en pausa». There are no blurred placeholder
cards; the fade under the composer is a plain gradient of the background.

Analysis runs whose output is only a list of file names, paths or URLs read as
one human line («Revisó 6 imágenes», «Encontró 3 enlaces»,
`listOutputSummary`) with the raw output behind «Ver salida», like «Ver
código».

Data for the current state: `GET /conversations/:id/artifacts` (owner-scoped;
deliverables and reminders by `conversationId`, notes and sources found
through the persisted tool calls, `apps/api/src/lib/conversation-artifacts.ts`)
merged with what the live turn just produced (`lib/mesa.ts`,
`hooks/useMesa.ts`), refetched when a turn ends or on `conversation:updated`,
exposed to cards through `MesaStateContext`. «Tus mesas» (the Mesas
dialog) shows small counts per mesa («3 archivos · 1 recordatorio», `counts`
in `GET /conversations/activity`). Copy: «Nueva mesa», rename / delete «mesa».

## Exchanges, cards and questions (`conversation/turn-parts.tsx`, `tool-cards/*`)

Exchanges are alive like the hero: «● Trabajando» then «✓ Listo en N pasos»
(plan steps or tool calls), each card resolves in as its result lands and the
activity line says what is happening now (no blurred placeholders); older
exchanges render settled (no replay). Questions have no text box or card of their own: the
options render INSIDE the composer as a list (↑/↓ + Enter, digits 1–9,
multi-choice rows toggle and «Enviar N opciones»), the last row «Escribir otra
respuesta…» turns it back into the text field with «Respondiendo a: …» as
context. The agent must ask through `ask_user`, never in plain text; when
several details are missing it calls `ask_user` once with `questions` (2-4
short questions, each with its own options) and the composer shows ONE compact
form (`composer/QuestionForm.tsx`: a fieldset per question, chips, «Escribir
otra respuesta…» per question, a small field for text-only questions,
«Enviar respuestas»), sent as one message («Salida: Quito · Regreso: 18 nov»)
that the spine shows as «Te preguntó: N datos · Respondiste:» with one row per
answer (`apps/api/src/tools/ask-user.ts`, details in `docs/agent-tools.md`).
Cards, ported 1:1 from `apps/landing/src`: Recordatorio (large date «Jue ·
09:30»), Nota, Investigación (the query as title + 3 source chips + «ver N
más»; never raw scraped snippets), Documento (type tile, Descargar; pending
«Redactando …» with a sweeping hairline), Análisis (never the language in
the UI: tag «Análisis», «Hice un análisis», activity «Ejecutando el
análisis» / «Analizando ventas.csv» when the code reads a data file)
(the result first: a table when tabular, a one-line summary when the output
is only a list of files / URLs («Revisó 6 imágenes», raw list behind «Ver
salida»), otherwise the raw output capped at about six lines with «Ver más»,
wrapping long URLs and hashes inside the card; the code behind «Ver código»,
«Calculado con código en el entorno aislado»),
Evento (Google Calendar calls that all came back «not connected» collapse
into one line, «Google Calendar no está conectado · Conectar», linking to
Ajustes > Conectores), Conector, and the approval card (lock, server, call, Denegar /
Permitir) from the trust demo. Internal tools never show raw ids:
`list_files` / `read_file` read «Busqué en tus archivos» / «Revisé los
archivos de esta mesa» / «Leí informe.pdf», any other tool «Usé <Nombre
legible>» (`lib/tool-labels.ts`), with the JSON only behind the collapsed
line. Failures say why in one human sentence (`lib/human-error.ts`, ES/EN)
with ONE «Reintentar» and the raw error behind a collapsed «Detalles», once
per tool («Se intentó N veces»); a failed exchange's error note (`TurnError`)
owns the single retry. Long card bodies are height-capped with «Ver más»
(`ui/Capped.tsx`). Every running affordance follows ONE source of truth
(`useSSE().streaming`); a live or re-attached stream that goes silent (45 s
live, 10 s resumed) is probed and settled when its generation already ended.
The server guarantees a terminal event (`StreamHub.guard` / `settle`): a
thrown, rejected or silent generation still ends with error + finish, the
chat turn finishes BEFORE its background title (20 s timeout) and a provider
usage report cannot hold the stream open (5 s, `USAGE_TIMEOUT_MS`).

## The run's receipt and «Cómo se hizo» (`conversation/Recibo.tsx`, `lib/receipt.ts`, `mesa/BoardCell.tsx`)

Design system `Recibo` («caja abierta»): every finished run says what it
cost in the same fields, in Onest with tabular figures (never mono).

- **Data.** The API builds the receipt when a run finishes
  (`apps/api/src/lib/run-receipt.ts`, from every model call of the run:
  single, Council, Mixing): the models with their tokens in / out and the
  estimated cost (models.dev prices through `estimateCostUsd`; never the
  default estimate), the totals and the run's duration. It arrives live as
  the SSE event `run.receipt` (before the end) and is saved on
  `Message.receipt`; replies saved before it get one from their own
  `inputTokens` / `outputTokens` / `latencyMs`, without a cost
  (`legacyReceipt`). The steps (plan steps done, else the work calls) and the
  tools used, in words (`toolsUsed` / `toolUsedLabel`: «Busqué en la web ·
  Redacté informe.pdf · Hice un análisis»), come from the run's own calls.
  An exchange that spans two replies (a question answered) folds both
  (`exchangeReceipt`). Never an invented figure: an unknown price is «—»
  (and the total too), a local model «local». Council and Mixing rows are
  per SEAT (`seatId`; a model seated twice is two rows, the Council's named
  with their angle).
- **In the strip**: after «✓ Listo en N pasos» of the latest run, «· 1 modelo
  · 8,3 k tokens · ≈ 0,0024 US$ · 21 s» (`ReciboMini`; hidden below 1024px).
- **At the end of each exchange** (`Recibo`, in the spine after the board,
  only once the run finished and did not fail): one quiet warm line («✓
  Listo en 3 pasos · 1 modelo · 8,3 k tokens · ≈ 0,0024 US$ · 21 s», a
  disclosure button) that opens the table: each model with its voice,
  «Entrada», «Salida», «Costo estimado» (a total row with two models or
  more), then «Herramientas», «Pasos», «Tiempo» and one line saying the cost
  is an estimate from public prices.
- **«Cómo se hizo»**: every finished result card that made something (never
  a failure, a question, a «no está conectado» line or an approval;
  `madeSomething`) has a quiet 36px ↻ button in its corner («Ver cómo se
  hizo», `aria-pressed`). It turns the card over on the Y axis
  (`dur-reveal`; reduced motion swaps the faces at once; the reverse is
  mounted the first time it is asked for, and the face that is away is
  `inert`): the model of the reply that made it, with its voice; the tool in
  words; its sources (research: its sites; a document: the files the run
  read and the sites it searched; an analysis: the data file it read); its
  time (the calls' `ms`, measured by the API and sent on `tool.result`);
  the run's cost and tokens; «Ver el código de esta herramienta →» (the
  tool's file in the public repository; none for a connector). The front
  sets the card's height; a longer reverse grows it only while it shows.
  «Mover a…» sits beside it (on hover / focus, always on touch).

## Imagine (`components/imagine/*`, `lib/imagine.ts`, `styles/imagine.css`)

The factory (multi-agent runs) has its own cards: `FactoryCards.tsx`,
`FactoryDag.tsx`, `lib/imagine-factory.ts`, `styles/imagine-factory.css`;
see docs/imagine.md, «Fábrica: la Mesa».

Design system ImagineEntrada / ImagineEquipo / ImagineConstruyendo /
ImaginePublicado; the engine, events and security are in
[imagine.md](imagine.md). Hidden unless `VITE_IMAGINE_ENABLED=true`.

- **Entrada.** «Modo» → Imagine (the fourth tile: «Un equipo construye y
  publica una app.», «5 agentes · nube»); in incognito the tile is disabled
  with its reason and a mesa switched to incognito leaves Imagine. The agent's
  one-tap «¿Lo construyo con Imagine?» re-runs the request in Imagine (its
  cost note is the mode's own). The composer's mode chip draws the five-agent
  mesa and the model chip «5 agentes» with the role voices; under the composer
  the limits line (`ImagineLimits`) reads the real cloud time used this month
  and the instance limit («… · Sin límites en esta instancia» without one).
- **A run** posts to `/chat/imagine` (`preferences.imagineMode`); every
  `imagine.*` event carries the whole state, applied to the live reply
  (`provider: 'imagine'`, `ChatMessage.imagine`); a reload reads
  `Message.imagine`. While it works the text field stays writable: Enter
  queues the message (`POST /chat/imagine/:id/queue`) and it shows as a bubble
  after the prose with «El equipo lo toma en el siguiente paso» / «Lo tomó
  Construye». «Detener» is still the only stop.
- **The team asks** (`state.question`, `imagine.ask`): the composer turns
  into the question's options during the open run (`ChatInputBar` answers a
  question while streaming only with `canQueue`), multi-select and «Escribir
  otra respuesta…» included; the answer goes to `POST
  /chat/imagine/:id/answer` and the same run resumes. The ring's centre reads
  «Te necesita · Pregunta de Planifica» (the asking seat «Te pregunta», its
  halo still), the strip and the tab «Te necesita», the activity «Esperando
  tu respuesta»; answered questions stay in the spine as «Te preguntó: … ·
  Respondiste: …» («Sin respuesta: el equipo eligió lo más razonable» when it
  went on with defaults). Capture: `dsim-pregunta-*`
  (`scenario=live-imagine&route=/c/demo-imagine-live&hold=ask`).
- **The board** («Columna + tarjetas», MesaAnatomia): while it runs, Equipo
  (1 col) + Vista previa (2 cols) + Plan (1 col). Equipo is the Anillo at
  160px with one seat per role in its fixed voice (Planifica 1, Diseña 4,
  Construye 2, Revisa 3, Publica 5), the active seat with a cobalt halo and
  breathing arc, done in ink, waiting in the control line; the centre says
  «Construyendo · 3 de 5 · 1 min 20 s» (ticking locally), «Corrigiendo ·
  Revisión 2 de 3» with the dotted chord Revisa → Construye and «↺ Revisa
  devolvió 2 cambios a Construye», «Listo · 5 agentes · 6 min» or «No se
  completó · Falló Construye» (seat and arc in danger). Each role has its
  one-line status and Hecho / Trabajando / Espera / Falló. Vista previa is the
  app inside a browser frame (bar with the address), an `<iframe sandbox="allow-scripts
  allow-forms allow-popups allow-modals allow-downloads">` (never
  `allow-same-origin`) on the signed preview path, «En vivo · vN», the last
  change badge «Construye cambió el calendario · hace 4 s» and «Abrir en otra
  pestaña». The Plan is the same Plan card (28px Anillo).
- **The end.** «Te necesita»: the approval card first (what it will do,
  `publish({ slug, version })`, «Reemplaza la versión publicada.» when one is
  live, «Denegar» / «Publicar»), then the preview, the team, the plan and
  GitHub. Published: Equipo, Publicado (address, «hace 1 min · versión 3»,
  versions with «actual» / «Restaurar», «Abrir», «Copiar enlace»,
  «Despublicar»), GitHub («Exportar» downloads the .zip; «Conectar repo» is
  announced as coming and will ask too), then the preview and the plan. A
  failure puts the failure card (2 cols, ONE «Reintentar», the reason in
  «Detalles») next to the team; the last good version stays in the preview.
  The spine closes with the run's line («6 pasos · 5 agentes · 1 revisión ·
  12 archivos · 6 min») above the usual Recibo. The strip reads «Imagine ·
  equipo de 5 agentes» with the five voices and Trabajando / Te necesita /
  Listo / No se completó. Approving or declining updates the reply in place
  (`ImagineActionsContext`) and on the server.
- Spans (`Board.tsx`): Equipo, Plan, Publicar / Publicado, GitHub 1; Vista
  previa and the failure card 2.

## The browser agent («Navegador») (`components/tool-cards/BrowserCards.tsx`, `styles/browser.css`)

Design system ProximaFase, «Agente con navegador»; the tool, the service and
the security are in [browser-agent.md](browser-agent.md). A normal request:
the `browse` calls of an exchange are ONE run (`browserViewOf` reads their
args, results and `browser.*` / approval events); `turn-parts.tsx` places up
to three cards in the story's «work» phase:

- **Navegador** (`BrowserCard`, 2 columns while it works): tag with the
  spinner and «En vivo» (or the lock and «Te necesita» while an action waits),
  the site in Imagine's browser frame (bar with the address, the latest
  capture as an image, cropped from the top at a fixed height), what it does
  now («Comparando precios en 3 tiendas», the call's `intent`) and «Paso 4 de
  7 · en la computadora en la nube», and under it «Sin límite de pasos ni de
  minutos: pulsa «Detener» cuando quieras.» (there is no per-run cap; the
  the instance's safety ceiling and Stop bound it). When the run ends it collapses to ONE
  column: the last capture as a thumbnail, «Listo en N pasos» and «tienda.example
  · 1 min · sesión cerrada». A run that ended on a blocked page (CAPTCHA,
  private address) is a human failure («El sitio bloqueó al navegador»); the
  month's computer hours used up read «Se acabaron las horas de la computadora
  de este mes», the technical ceiling of several hours «La sesión llegó a
  su tope de seguridad…; sigue en un mensaje nuevo»; the capture is folded
  behind «Ver la última captura»; a denied action is not a failure.
- **The approval card** (`BrowserApprovalCard`, 1 column): «El agente quiere
  pagar / iniciar sesión / enviar un formulario / escribir tus datos»,
  «Navegador · tienda.example», what it will do and what it costs, the
  arguments in mono, «Es un pago: no se puede deshacer desde aquí.» for
  payments, «Denegar» / «Pagar 89,90 USD» (else «Permitir») and «Iniciar
  sesión, enviar un formulario o pagar: siempre se pide.» Same endpoint as the
  connector card (`POST /mcp/approvals/:callId`); the strip's «Te necesita»
  and the activity «Esperando tu permiso» come from the generic approval
  events.
- **The result** (`BrowserResultCard`, 1 column, 2 with a table): a normal
  result card («Resultado», title, summary, the table, «Visto en tienda.example
  con el navegador») with «Cómo se hizo».

The spine opens the reply with «Navegador · en la computadora en la nube»
(`modeLine`). Activity: «Navegando en tienda.example» (navigate), «Leyendo la
página» (read / extract / screenshot), otherwise the step's own words;
receipt tools «Navegué en tienda.example»; lines «Usé el navegador» (keys
`app.browser.*`, `app.activity.browse*`, ES/EN). Nothing animates once the
turn stops (`useTurnRunning`); reduced motion stills the «En vivo» dot. No
flag in the web build: the card appears whenever the API ran the tool.

Preview: `?scenario=live-browser&route=/c/demo-browser-live` (working,
«Paso 4 de 7»), `…&hold=needs` (paying waits), `route=/c/demo-browser`
(done: collapsed + result with a table), `route=/c/demo-browser-fail` (the
site blocked the browser); `dev-preview/fixtures-browser.ts`, captures of a
fake local store page in `fixtures-browser-shots.ts`.

## Brand primitives (`components/brand`)

Shared by every surface (the strip uses the 16px `Anillo`; tabs, «Todas las
mesas» and «Mover a…» use `FirmaDeMesa`; the Plan card adopts the 28px
Anillo, filled by its real steps: done ink, current cobalt, still when the
turn waits, POP on «Listo», danger when the turn failed through
`TurnFailedContext`): `Marca` (re-export of `ui/BrandMark`), `Anillo` (progress and
state: steps / done / `running | paused | done | failed`, spins only while
running, POP on done, danger on failure, «N de M pasos» for screen readers),
`FirmaDeMesa` and `voiceOf` / `voiceColor` (`voices.ts`): the fixed voice of
a model FAMILY (Claude 1, GPT 2, Gemini 3, Llama 4, DeepSeek 5; others rotate
by their family name), never the seat order. The rule itself lives ONLY in
`lib/voices.ts`; `brand/voices.ts` adapts it to voice numbers (1…5) and
paints `var(--voice-N)` (the refined tokens are in place). Styles: `brand/brand.css`
(imported by the components). Tests: `components/brand/brand.test.tsx`.

## «Tus mesas» (`components/shell/MesasDialog.tsx`, `components/mesas/*`)

«Mesas» and ⌘K open a large centered dialog in frame chrome (a full-screen
sheet on phones): search, filter chips (Todas · Con archivos · Te necesitan ·
Único · Mezcla · Consejo) and the mesa cards grouped Hoy / Ayer / Esta semana /
Antes, with arrow-key navigation, focus trap and Escape. `/mesas` renders the
same browser in-page. Every mesa is a card (its signature, title, a strip of what it
holds: reminder time, document tile, «N fuentes», Análisis, calendar; the state
as a word, mode when not Único; relative time) of equal height; mesas that
produced nothing are quieter cards. The signature is `FirmaDeMesa`
(`components/brand`): a 28px ring with one arc per model that sat at the mesa,
in its fixed voice and sized by its weight, plus the cobalt stake;
reproducible from the mesa id. Its data is `seats` on each activity item
(`lib/conversation-feed.ts` `mesaSeats`; an older API without `seats` falls
back to the Council voices or the last answer's model). Mesas still titled with their raw
first prompt are re-titled automatically (`lib/mesa-titles.ts`, once per mesa
per session through `POST /conversations/:id/retitle`).

## The canvas = conversation and home (`pages/ChatPage.tsx`, `components/conversation/*`, `styles/canvas.css`)

- A fresh conversation shows one line («¿Qué hacemos hoy, Elías?», first
  name) and up to four personalized next steps as mini cards from
  `GET /home/suggestions` (`HomeSuggestions.tsx`): a mesa that needs you
  («Retomar»), reminders due today, today's calendar, the unfinished mesa, a
  recent file to follow up; three starter actions for a new account. One tap
  opens the mesa or prefills the composer. Provider onboarding (the
  connect panel + wizard) shows here when no provider is connected.
- A conversation is ONE Mesa panel in «Columna + tarjetas» (see «The Mesa
  board» above): every exchange is the same spine (your bubble, the agent's
  prose, question lines, the activity line) with its results as cards under
  the prose; Council and Mixing too (the synthesis / combined answer is the
  prose, La Ronda, «Votación», «Ver cómo deliberó el consejo»; Mezcla one
  card per model with its voice on top), and each finished run closes with
  its receipt.
- The composer is the design system's canonical one (`ChatInputBar.tsx`,
  `components/composer/*`): the «Modo» chip draws the mode's mesa at 20px
  (`components/mesa/ModeGlyph.tsx`, the same drawing at 16 / 18 / 20 / 28 /
  40 / 72px; seats move in place when the mode changes, dur-morph, reduced
  motion jumps) and opens a grid of the four mesas at 72px with one line and
  the honest cost (arrows, Enter, Escape; 2 × 2 on phones; Imagine only with
  `VITE_IMAGINE_ENABLED`). The model chip: «Automático» (no voice), the fixed
  model with its voice dot, the seated models of Mezcla / Consejo as voice
  dots + short names («N modelos» past three and below 600px; names in the
  aria-label), or Imagine's team. «Modelo» lists Automático and every model
  with its voice and «Sentar varios modelos…»; in Mezcla / Consejo it lists
  the seated models with «Quitar» and «Sentar modelos en la mesa…», which
  opens the big mesa (`SeatingDialog.tsx`): drag models onto the ring (or
  click / Enter a model), drag a seat off or press Suprimir / ⌫ to remove it;
  with two or more, ONE tap on «¿Cómo trabajan?» (Mezcla / Consejo) applies
  seats and mode; one seat is Único with that model fixed; none is
  Automático. The mode never changes by itself, and it belongs to the
  MESA (`hooks/useMesaComposer.ts`, `lib/mesa-composer.ts`: kept per user in
  `localStorage["mesaComposer:<userId>"]`, the 60 most recent mesas, every
  access guarded): switching tabs brings back that mesa's mode, fixed model
  and seated models; a mesa never kept here takes the mode and seats of its
  last turn (a Consejo reopens as that Consejo); a new mesa created from
  the home keeps the composer it was sent with; the home's composer is the
  user's default and changes there change the default. Seating in an open
  mesa changes only that mesa: its Council seats travel as
  `preferences.councilModelIds` (the API uses them when they still hold a
  valid Council, else the default config), its Mezcla seats as
  `preferences.mixinModelIds`. «Auto · modelo» belongs to each reply
  (`routed`, from its saved `routedTask` or a live routing reason), so a
  mesa's mode change never relabels its history. Seating (`hooks/useSeating.ts`,
  `lib/seating.ts`): Consejo's seats are the manual Council config
  (`PUT /council/config`, "provider:modelId", 2 to 8 models from two
  providers or more, else Consejo is disabled with the reason); Mezcla's are
  remembered in this browser (`localStorage.mixinSeated`) and sent as
  `preferences.mixinModelIds` (the API keeps the still-eligible ones in that
  order and falls back to the automatic group when none is,
  `selectMixinModels` in `apps/api/src/lib/mixin.ts`). Without a choice each
  mode shows the models it would seat on its own (the Council's automatic
  pick; Mezcla's first eight text models). Voices everywhere come from ONE
  helper, `lib/voices.ts` (`components/brand/voices.ts` adapts it to voice
  numbers for the brand primitives).
- The composer sits at the bottom (`ChatInputBar.tsx`): on the home it is
  docked below the greeting; in a conversation it sits BELOW the Mesa
  panel, outside it, centered (`.canvas[data-mesa] .dock`, a normal flex
  row: it never floats over the board, so nothing is reserved for it).
  «Ir al final» is the panel's bottom strip in a Mesa, and the first row of
  `.dock__in` on the home. «¿Qué
  necesitas?», a «+» menu (Adjuntar imagen o PDF, Incógnito), the «Modo»
  dropdown (Único / Mezcla / Consejo, Imagine only with
  `VITE_IMAGINE_ENABLED=true` (see «Imagine» above), each with its one-line explanation and the cost
  note for multi-model modes), the model dropdown («Automático» / the chosen
  model / «Usará N modelos»), send, and Detener while it runs (the only stop
  control in the app). A pending question replaces the text field with its
  options (see above). `/skill`
  autocomplete, drag / paste attachments, one focus ring
  (`.composer:focus-within`). The agent's mode suggestion («¿Lo llevo al
  Consejo?») appears as a chip above the composer; nothing switches by itself.
- Incognito announces itself ONCE (the user: keep it, make it discreet): a
  removable chip «Incógnito ×» in the composer's control row
  (`IncognitoChip.tsx`, `.incog-chip`: neutral ink on surface, the eye-off
  icon; tooltip and screen-reader text «No se guarda ni aparece en tu
  historial»; × turns it off, hidden while a turn runs) and the placeholder
  «Pide algo sin guardarlo…». The «+» menu holds the switch (accent, like
  every switch) and the «Qué hace el modo incógnito» link (the explainer
  dialog). No banner, no tinted or dashed composer, no footer line, nothing
  on the model selector, no swapped «+» icon. An incognito Mesa shows the
  same small chip (without ×) in its header status area. Behavior is
  unchanged: never saved, never in Mesas.
- A turn that is not running (history, resumed after a re-login, stopped,
  failed) never shows a call in flight: calls without a result render settled
  (`lib/tool-calls.ts`). Live results pair with their call FIFO by name, the
  same rule the API persists (`apps/api/src/lib/tool-call-log.ts`, which also
  settles every waiting call when the turn ends: `incomplete`, `aborted` or
  `error`). Reopening a conversation mid-run replays the live stream; if it
  already finished (`stream.inactive`) the persisted turn is restored.
- One view, no page scroll: the shell is exactly `100dvh` and the window
  never scrolls. The top bar is fixed; on the home `.canvas__scroll` is the
  scroll pane above the docked composer; in a conversation it is clipped
  (`overflow: clip`, never a scroll container) and only the Mesa's board
  scrolls. The board follows the bottom ONLY while the user is there
  (`hooks/useStickToBottom.ts`): any move up (wheel / trackpad, touch, ↑ /
  PageUp / Home, the scrollbar, a jump to an earlier request) unpins it at
  once and from then on nothing moves it (new cards, plan updates, the
  activity line changing or ticking, images); a clamp after content shrinks
  is not the user. It re-pins at the very end or with «Ir al final»; a new
  request or opening another mesa pins it. The board mounts inside the lazy
  Mesa chunk, so the hook binds through its `attach` callback ref (whenever
  the scroller appears), and it also observes the scroller itself, so a
  taller composer (a smaller board) keeps a pinned board at its end.
  Other pages scroll inside `<main>`.
- Motion: the landing grammar only. Cards and turns RESOLVE (fade, small rise,
  blur clearing), plan checks POP, streamed prose has a soft edge on its
  newest lines; the only perpetual motion (spinner, pulse, the activity
  dots) is on what is actually running: a turn that ended or waits for the
  user animates nothing. `prefers-reduced-motion` renders the finished state.

## Screens beyond the home (stage 2)

All screens share one page grammar from `index.css` (`.page*`, `.section*`,
`.panel` + `.rows`/`.row*`, `.field`/`.input`/`.select`, `.switch`,
`.segmented`, `.status`, `.notice`, `.empty`, `.dialog*`, `.popover`); per-area
CSS lives in `src/styles/{settings,usage,auth,tasks,assistant,overlays}.css` (admin
styles in `src/admin/admin.css`, so they stay private). Focus is keyboard-only
(`:focus-visible`) and follows each control's radius.

- **Settings** (`pages/SettingsPage.tsx`, `components/settings/*`): side list
  on desktop, scrollable strip on mobile, one section at a time. Sections and
  `?tab=` ids: Perfil `profile`, Idioma y tema `appearance`, Sesiones
  `sessions`, Proveedores `providers`, Modelos activos `models`, Consejo
  `council`, Conectores `connectors`, Computadora `computer`, Skills `skills`,
  Memoria `memory`, Datos `data`, Uso `usage` (Plan y uso was removed with
  payments on 2026-12-13; `?tab=billing|plan` falls back to Perfil). Preferencias (`appearance`) also holds «Avisos
  del navegador» (`components/settings/PushRow.tsx`): the user turns browser
  notifications on for this browser (permission, `public/sw.js`, subscription
  saved through `POST /assistant/push/subscription`, `lib/push.ts`); the row
  says when the browser blocks them, does not support them, or the server has
  no VAPID keys (the switch is then disabled; notices keep arriving in the
  bell). **Datos** (`components/settings/DataSection.tsx`): per kind (Agenda
  `.ics`, Contactos `.vcf`, Tareas y listas and Notas `.md` / `.csv`) a
  download button per format and «Importar» to import (format from the
  file name); the result is one plain line («Se importaron 2 elementos. 1 ya
  estaba.», or what could not be read). Legacy ids still work: `integrations` and `mcp` (and `conectores`)
  open Conectores and the URL is rewritten to `?tab=connectors`
  (`lib/settings-tabs.ts`).
- **States of every section** (UX pass 2026-11-13, audit
  `openspec/research/ux-settings-2026-11-13.md`): the open section sits in
  `SectionBoundary` (a section that throws shows «Esta sección no se pudo
  mostrar» + «Reintentar»; the side list keeps working; it used to blank the
  whole app). A list that fails to load says so with `LoadError` (one plain
  sentence + «Reintentar»), never as an empty state: Proveedores (no counts,
  search or «Sin proveedores conectados» on failure; counts hidden while
  loading, never «0 de 0»), Modelos activos and Consejo (one retry for both
  lists), Perfil and Sesiones. Failed requests read through
  `lib/settings-errors.ts`: `friendlyError` keeps a reason the API wrote for
  people when it is in the UI's language and otherwise shows the action's
  translated fallback (never «Internal error» / «Failed to …» or English in
  the Spanish UI); `keyTestError` turns a provider's raw answer to «Probar»
  and to the health probe into what to do («El proveedor rechazó la clave…»,
  «… no tiene saldo o cuota…»), shown under a failing connected provider too.
  Sesiones names devices in words («Safari en iPhone», phone or desktop
  icon), says «Activa hace 5 min» and «Cerrar sesión», and reports a failed
  sign-out. Perfil saves with «Guardando…» and says when saving failed.
  «Métodos de inicio de sesión» only mounts Google's sign-in hook when the
  instance has `VITE_GOOGLE_CLIENT_ID` (without it Google's script threw and
  Perfil went blank on self-host). Consejo with no provider shows «Nadie
  todavía…» and one action, «Ir a Proveedores» (no «Automático» claim).
- **Which models the user can use** has one source of truth on the API,
  `apps/api/src/lib/model-availability.ts`: connected provider × provider
  enabled (switch «Activo / Inactivo») × «Modelos activos» selection (no saved
  selection = all, also future models) × chat-capable (Models.dev reads and
  writes text, not excluded by the capability matrix). `GET
  /providers/connected` returns that list with NO top-N cap (OpenRouter
  lists ~370 chat models), plus `providers` («N de M activos» per connected
  provider, inactive ones included) and `auto` (the seats Consejo and Mezcla
  take on their own, computed by the API's own selectors). `useModels`
  exposes all three; every count in the UI is the length of one of these
  lists (composer model list, «Usará N modelos», Modelos activos, Consejo).
- **Proveedores**: each connected row has the «Activo / Inactivo» switch
  (`PATCH /providers/:providerId { enabled }`, column
  `ProviderConfig.enabled`). Inactive keeps the key, the model selection and
  the Council's manual seats; its models leave every picker, Auto, Consejo,
  Mezcla, Imagine and the health probe until it is switched back on. Status
  vocabulary and colours: «Conectado» success green (same as «N
  conectados»), «Inactivo» neutral ink-3, «Error de conexión» danger only
  when the live probe fails (the probe uses the user's cheapest active chat
  model of that provider).
- **Modelos activos** (page and `ActiveModelsModal`): «N de M modelos
  activos» per provider; the dialog lists every chat model (search from 9
  models up, active ones first, «Todos / Ninguno» act on the listed results,
  a saved id the catalogue dropped stays listed as «Ya no está en el
  catálogo»). Saving with none selected is blocked (switch the provider off
  instead); all selected saves as «all», which also takes in new models.
- **Consejo** (page and `CouncilMembersModal`): the automatic preview is the
  API's `auto.council`; a manual seat whose provider is inactive (or that is
  no longer available) is listed and labelled («Inactivo» neutral, «No
  disponible» warning), never counted: «Manual · 3 modelos · 1 no participa».
  When fewer than 2 usable seats remain, the page says the Council will use
  the automatic selection (what the API does). A checked model can sit again
  («Sentar otra vez», «×2», «−» removes one seat): each seat argues from its
  own angle. The «at least two providers» rule is gone (2026-11-11).
- **Conectores** (`components/connectors/*`): one list with Google Calendar
  (first-party, OAuth, Gmail only when the instance enables it; hidden when
  the instance does not offer it) and every MCP server of the user (status,
  on/off, «Probar y actualizar», tools with «Preguntar siempre / Permitir
  siempre» and on/off, edit, remove; a paused server shows no tool count),
  plus ONE «¿No está en la lista?» block with «Agregar por URL» (OAuth in a
  window) and «Con un token» (remote MCP URL + token or header); the two
  near-identical sections it replaces were merged on 2026-11-13. The Google OAuth callback redirects to
  `/settings?tab=connectors&google=…`.
- **Computadora** (`components/settings/ComputerSection.tsx`, `hooks/useComputer.ts`,
  public, every edition, `?tab=computer`): says which computer runs the agent's
  work from `GET /capabilities` `computerKind`: «Tu computadora» on the
  desktop (this device, local info only) and on self-host (the server running
  the open-source code from GitHub; with the admin's pool each user gets an
  isolated space, without it the tab explains how the admin turns it on and
  shows no controls). Where the API runs one (the admin's pool) it shows
  Estado, Recursos (live CPU / RAM / disk bars while on), Horas «N de M» with
  the reset date when a cap applies, Apagado automático, and «Encender» /
  «Apagar» / «Borrar archivos» (inline confirmation).
  Details: [computer.md](computer.md#ajustes--computadora-web). Dev preview:
  `/preview.html?route=/settings?tab=computer&scenario=computer-capped`
  (`computer-self-on`, `computer-self-off`, `computer-desktop`).
- **Pendientes** (`/tasks`, reachable from the bell's «Ver todo»): the native
  assistant's home, everything stored in Roundtable with no external account.
  `pages/TasksPage.tsx` holds the WAI-ARIA tabs; each panel lives in
  `components/assistant/`:
  - **Hoy** (`TodayPanel`): overdue tasks, today's timeline (time gutter;
    events, reminders and tasks due, all-day first), every reminder grouped
    as before (Vencidos / Próximos / Historial, with its repetition) and the
    daily briefing settings (`BriefingForm`).
  - **Agenda** (`AgendaPanel`): week (7 columns, a day list on phones) and
    month (6 × 7 grid, dots on phones, the selected day listed below), with
    previous / Hoy / next. «Nuevo evento» (title, date, time, duration,
    all-day, repeat); a 409 conflict offers «Guardar igual». An event's
    options cancel this occurrence or, after an inline confirmation, the
    whole series. The calendar breaks out of the narrow column so the tabs
    never move.
  - **Tareas** (`TasksPanel`): quick add (title + optional date), pending
    grouped Vencidas / Hoy / Próximas / Sin fecha, checkable (optimistic,
    rolls back with an alert), delete, «Hechas» folded.
  - **Listas** (`ListsPanel`): create, open (items checkable, «Agregar
    elemento»), delete with confirmation.
  - **Notas** (`NotesPanel`): search by words or `#etiqueta`, tags as chips
    (a chip filters), edit text and tags in place (pencil), use in chat,
    delete; «editada» when it changed after its creation.
  - **Contactos** (`ContactsPanel`, phase 2): search (name, nickname, phone,
    email), «Nuevo contacto» (name, phone, email, birthday as day + month +
    optional year, nicknames, notes), «Próximos cumpleaños» (next 30 days),
    rows with initials, `tel:` / `mailto:` links and the next birthday, edit
    in place and delete with an inline confirmation. Birthdays also show in
    Hoy (all-day line «Cumpleaños de …»), the agenda week / month and the
    bell's «Hoy».
  `/tasks?n=<notification id>` is where a browser notification lands: the
  notice is marked read, then its mesa opens (briefing) or Hoy stays.
  A click on a notification while a tab is open is routed the same way
  (`onNotificationOpen` in `components/Layout.tsx`).
  Styles in `styles/assistant.css`; strings under the `agenda` i18n namespace;
  calendar helpers in `lib/agenda-format.ts` (days are the API's local
  `YYYY-MM-DD`, no zone math in the browser). Dialogs and
  a 404 page for unknown signed-in routes; menus and the bell open in a portal
  popover with collision-aware placement (`components/ui/Popover.tsx`,
  `lib/placement.ts`).
- **Uso**: empty state first; the heatmap only shows once there is activity.
  «Detalle por modelo» shows the model's human name with its voice dot
  (`usageModelName` in `lib/usage-helpers.ts`: the API's display name when it
  is a real name, else `prettyModelId`; the API echoes the raw id today),
  never «claude-sonnet-4-5»; Council / Mixing rows read «Varios modelos».
  Chart series take the provider family's voice (`getProviderColor`), with
  brand names in the legend; cobalt is never a model. Ajustes → Consejo and
  its members dialog use the same fixed voices and provider brand names.
- **Dates in words**: the bell's overdue tasks («sáb, 7 nov») and the daily
  summary's «Último envío» use `dayLabel`, never a raw `YYYY-MM-DD`.
- **Auth and onboarding**: centered column with a still of the hero frame on
  wide screens; Google and GitHub buttons are one pair (same 40px pill, width
  = the form column up to 400px, centered logo; the GIS iframe keeps
  `color-scheme: normal` so it is never painted opaque in dark; it re-renders
  on theme and language change). BYOK guidance from `lib/provider-guides.ts`
  in the first-run wizard.

## Dev-only fixture preview

`pnpm --filter @chat/web dev` then open `/preview.html?route=/&theme=dark&lang=es`
(`scenario=empty` for the first run, `route=/c/demo-week` for a thread with a
skill, the plan, results, a clarification and a Council turn;
`route=/c/demo-ask` for a question in the composer, `route=/c/demo-agenda`
for the native agenda cards (Evento, Lista, a series approval),
`route=/c/demo-contacts` for Contacto, a reminder about a person and Nota
editada (`fixtures-contacts.ts`), `route=/tasks`
for Pendientes (agenda data relative to today, `fixtures-agenda.ts`), `route=/c/demo-answered`
for an answered question continuing in the same exchange with long analysis
output and a failed tool,
`scenario=live&route=/c/demo-live` for a running turn, `route=/c/demo-long`
for a long Mesa ending in a question, with Google not connected;
`scenario=live-think&route=/c/demo-think` for a turn that stays «Pensando»
with Auto's resolved model, `scenario=live-file&route=/c/demo-file` for a
turn writing `create_file`: «Redactando ensayo-memes.pdf» and the pending
Documento card before its arguments finish). It renders the real app with
`/api` answered from `src/dev-preview/fixtures.ts`. It is not a build entry,
so it never ships. Review captures live in `apps/web/.impeccable/review/`.
`&tabs=demo-running,demo-spine,demo-question` seeds the open mesas (the
fixture user is `u1`); the Council config fixture keeps what seating saves
for the session. Design-system phase A captures (composer states, «Modo»
grid, «Modelo» and seated menus, the big mesa, tabs, strip, overview, «Mover
a…», phones, light and dark): `ds-a/*.png`.
The board: `board-{desktop,wide,mobile}-{top,bottom}-{light,dark}.png`
(1440×900, 1920×1080, 390×844) and the running turn:
`live-{thinking,file}-{desktop,mobile}-{light,dark}.png`, made by
`node .impeccable/review/capture-board.mjs` against `vite --port 5199` (it
also prints the geometry: page scroll 0, columns, overlapping cells 0, the
narrowest card, the activity text and the bar). «Columna + tarjetas»
(`ONLY=spine`, route `/c/demo-spine`: «Hola», a Q&A, a task with ask_user +
plan + research + Análisis + document, a Council and a Mixing turn):
`spine-{chat,task,task-cards,council,council-cards,mix}-{desktop,wide,mobile}-{light,dark}.png`;
it prints the spine geometry (bubble right edge and prose left edge equal
the composer's edges: 352 / 1088 at 1440, 592 / 1328 at 1920; boards span
the panel's inner width; page scroll 0). `ONLY=panel` refreshes
`panel-*` (route `/c/demo-story`). Captures of rejected layouts
(two columns, full-bleed frame, per-turn boxes) were removed on 2026-11-10;
the thread-vs-board and Council / Mixing frame captures (`thread-*`,
`council-{desktop,mobile,steps}-*`, `mixing-{desktop,mobile,long}-*`) on
2026-11-09 (the landing references `council-landing-*` /
`mixing-landing-*` stay).
«Several questions, one form» (`node .impeccable/review/capture-ask-form.mjs`,
routes `/c/demo-trip` and `/c/demo-trip-answered`):
`ask-form-{pending,filled,answered}-{desktop,mobile}-{light,dark}.png`.
The native assistant: `assistant-tasks-{today,agenda-week,agenda-month,tasks,lists,notes}-*`,
`assistant-bell-today-*`, `assistant-mesa-cards{,-top}-*`. Phase 2
(`node .impeccable/review/capture-assistant2.mjs`):
`assistant2-{contacts,contact-edit,notes,today,data,push,mesa-contact}-{desktop,mobile}-{light,dark}.png`.
Design system phase B1 (`node .impeccable/review/capture-ds-b1.mjs`, compare
with `brand/design-system/refined/local/<Component>.html`):
`dsb1-{historial,uso,consejo,bell,hoy,agenda,first-run,login}-{desktop,mobile}-{light,dark}.png`.
Design system phase B2 (`node .impeccable/review/capture-ds-b2.mjs` against
`vite --port 5310`, compare with `refined/local/{Ronda,Mezcla,Recibo,TarjetaPlan,TarjetaAnalisis,…}.html`):
`dsb2-{ronda,ronda-live-deliberate,ronda-live-vote,ronda-live-won,mezcla,recibo,como,plan-live,analisis,tabs-mode,tabs-mode-mix}-{desktop,mobile}-{light,dark}.png`.
The browser agent (`pnpm exec vite --port 5330`, then
`node .impeccable/review/capture-ds-browser.mjs`; compare with
`refined/local/ProximaFase.html`, captured as `dsnav-ds-reference-{light,dark}.png`):
`dsnav-{trabajando,necesita,listo,fallo}-{desktop,mobile}-{light,dark}.png`.
Imagine (`VITE_IMAGINE_ENABLED=true pnpm exec vite --port 5320`, then
`node .impeccable/review/capture-ds-imagine.mjs`; compare with
`refined/local/Imagine{Entrada,Equipo,Construyendo,Publicado}.html`):
`dsim-{entrada,sugerencia,construyendo,equipo-revision,pregunta,necesita,publicado,fallo}-{desktop,mobile}-{light,dark}.png`;
Imagine v1.1 (`ImagineChecks.tsx`: Revisa's checklist, «N supuestos» under the
Plan, «Decidí por ti», «Solo preguntar» with «Decídelo tú», and the relay of
the preview's probe / hidden `#selftest` frame to `POST
/imagine/runs/:id/probe`): `dsim-{revisa,revisa-ok,supuestos,decidi,preguntar}-*`
(routes `/c/demo-imagine{,-pub,-fail,-ask}` and
`scenario=live-imagine&route=/c/demo-imagine-live[&hold=review|plan|ask]`,
`dev-preview/fixtures-imagine.ts`; the generated app is a data: URL).
Ajustes, every section and state (`pnpm exec vite --port 5207`, then
`node .impeccable/review/capture-ux-settings.mjs`; `ONLY=`, `THEMES=`,
`LANGS=es,en`): `ux-settings-<section>[-empty|-error|-loading|-modal|-connect]-{desktop,mobile}-{light,dark}.png`.
`scenario=error` makes every data call fail (the shell, profile and
capabilities still answer) and `scenario=slow` never answers them, to review
error and loading states anywhere.
Saved preview replies carry receipts (`dev-preview/fixtures-receipts.ts`:
plausible models, tokens, prices and `ms`; single-model replies marked as
picked by Auto).

The README demo (`docs/media/roundtable-demo.gif`, plus a `.mp4` of the same
clip) is the live Council from this preview, so it carries no real account
data: Playwright `recordVideo` at 1280×800, light theme, of
`/preview.html?lang=es&scenario=live-council&route=/c/demo-council-live`
for ~15 s; then ffmpeg trims the first 0.75 s (loading), plays it at 1.25×
(`setpts=PTS/1.25`, ~11 s) and writes a 960px, 12 fps GIF with
`palettegen=max_colors=128:stats_mode=diff` / `paletteuse=dither=bayer`
(~2 MB) and a CRF 28 H.264 MP4 (~160 KB).

### Public build without `src/admin`

The admin module is optional (`lib/optional-admin.ts`). Verified for the
native assistant by moving `apps/web/src/admin` aside, running
`tsc --noEmit` and `vite build` (both green), and putting it back.
Verified again for phase 2 (2026-11-10). The service worker is a static file
(`public/sw.js`, copied as is to `dist/sw.js`): it is not part of the Vite
graph, has no `fetch` handler and caches nothing; nginx serves it
`no-cache` (`docker/nginx.conf`, `location = /sw.js`).

## Rollback

The browser agent is the commit range on `wf/ds-browser-agent`; with
`BROWSER_AGENT_ENABLED` off (the default) the tool never runs, so its cards
never appear. Reverting the web commit removes the cards, labels and
fixtures; the API side, the service and the migration are described in
[browser-agent.md](browser-agent.md#rollback).

Imagine is the commit range on `wf/ds-app-imagine`; with
`VITE_IMAGINE_ENABLED` off (the default) none of it is reachable. Reverting
the web commit removes the cards, the queueing composer and the limits
line; the API side and its migration are described in
[imagine.md](imagine.md#rollback).

Design-system phase B2 is the commit range on `wf/ds-app-b2` (off local
main `40bafaa`). Two create-only, nullable migrations:
`20261111000000_council_vote_target` (`CouncilVoice.targetModelId`) and
`20261111010000_run_receipt` (`Message.receipt`); both can stay after a web
revert (older clients ignore them) or be dropped with the `ALTER TABLE …
DROP COLUMN` in each migration's header. The other API changes are
additive: the SSE event `run.receipt`, `ms` on `tool.result` and on saved
tool calls, `preferences.councilModelIds`; older clients ignore them.
Reverting the web commits restores the per-model Council cards, the
receipt-less board, «Análisis en Python», the 14px mark in the Plan tag
and the global composer mode; the stored `mesaComposer:<userId>` key is
then simply unused.

Design-system phase A is the commit range on `wf/ds-app-a` (tokens, voices,
composer + menus + mode selector, open mesas). Web only except one additive
API change (`preferences.mixinModelIds` in the Mixing route; older clients
never send it, no data or migration). Reverting restores the single mesa
view, the list «Modo» menu and the text model chip; stored
`openMesas:<userId>` and `mixinSeated` keys are then simply unused.

«Columna + tarjetas» is the commit range on `wf/mesa-spine` (off `2dcb7f8`,
web only: components, CSS, fixtures, tests, captures, docs; no API, data or
migration). Reverting it restores the thread-vs-board split
(`isSimpleExchange`) and the Council / Mixing frames.

The board, the live activity and the streamed tool preparation are the
commit range on `wf/live-activity` (from `3b5f5d5`, off `225e640`).
Reverting the web commit restores the two fixed columns and the bar's
brand mark; the API / provider commit is additive (two new SSE event types,
`toolCallId` on `tool.call`, nothing persisted, no migration) and can stay:
older clients ignore unknown events.

The full-bleed Mesa is the commit range on `wf/mesa-fullscreen` (from
`d8cbdb9`); reverting it restores the centered frame card in a scrolling pane
with the docked composer (CSS + ChatPage/Exchanges only; the step paragraph
break in `packages/providers/src/runtime.ts`, the «Ajustes > Conectores»
wording and the collapsed Google line are independent and need no
migration).

The single Mesa frame is the commit range on `wf/mesa-frame` (from
`87ac1a9`); reverting it restores one frame per exchange and the «En esta
mesa» panel / sheet (no data or API migration involved). The hero-frame
layout is the commit range on `wf/app-hero` (from `edf2c60`); reverting it
restores the activity line + rail. The API changes are additive
and need no migration: `tool-call-log.ts` (FIFO pairing and settling tool
calls at turn end; old messages still load and the web settles them on
render), `GET /conversations/:id/artifacts` and the `counts` field of the
activity feed.
