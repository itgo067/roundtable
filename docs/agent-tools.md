# Agent tools — extension seams

Roundtable's agent features plug into three seams. Every chat mode (single,
Council, Mixin) goes through the same ones, so a tool added once is available
everywhere it is enabled.

| Seam                         | Where                                         | What you add                              |
| ---------------------------- | --------------------------------------------- | ----------------------------------------- |
| Tool registry (API)          | `apps/api/src/tools/index.ts`                 | a `ToolModule` (factory `(ctx) => tools`) |
| System prompt contributors   | `apps/api/src/tools/prompt-contributors.ts`   | a `PromptContributor` (short text block)  |
| Tool-card registry (web)     | `apps/web/src/components/tool-cards/registry.tsx` | a React card for the tool's calls     |

The LLM layer underneath is the Vercel AI SDK 7 (`ai@7`, `@ai-sdk/*@4`), with
Zod 4 schemas. All provider adapters share one call path:
`packages/providers/src/runtime.ts`.

## Hard rules

- **Multi-tenant.** A tool acts only for `ctx.userId`. Every Prisma query a tool
  runs filters by that id; new tables carry a `userId` column.
- **Secrets** a tool stores (tokens, keys) are encrypted with `@chat/crypto`
  (AES-256-GCM), like provider keys. Never put secrets in tool results or
  `ctx.emit` payloads: both reach the browser.
- **No shell, filesystem or stdio-process tools.** (`run_python` runs in the
  WASI sandbox, stdlib only, no network, no filesystem.) The only browser is
  the isolated cloud browser service behind `browse` (see below and
  [browser-agent.md](browser-agent.md)); no tool drives a browser in the API
  process.
- **Soft-fail.** Return a structured `{ error }` result instead of throwing when
  the failure is expected (backend down, bad input). A throw is still handled —
  the AI SDK feeds it back to the model and the UI card closes with the error —
  but a clean result gives the model something to say.
- **i18n.** Any UI string a card shows exists in both
  `apps/web/src/i18n/locales/es.json` and `en.json`.

## 1. Add a tool (API)

Create `apps/api/src/tools/<tool>.ts`:

```ts
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { ToolModule } from './types';

export const unitConvertModule: ToolModule = {
  id: 'unit_convert', // also the ToolFlags key
  toolNames: ['unit_convert'],
  // modes: ['single'],            // optional: restrict to some chat modes
  // isAvailable: (ctx) => ...,    // optional: hide when a backend is missing
  guidance: {
    capability: '- `unit_convert`: convierte unidades de medida con precisión.',
    // rules: ['- ...'],           // optional extra "Reglas de uso" bullets
  },
  create(ctx): ToolSet {
    return {
      unit_convert: tool({
        description: 'Convert a value between units.', // describe WHAT, not WHEN
        inputSchema: z.object({ value: z.number(), from: z.string(), to: z.string() }),
        execute: async ({ value, from, to }) => {
          ctx.emit({ name: 'progress', data: { step: 'converting' } }); // optional
          return { value: convert(value, from, to), from, to };
        },
      }),
    };
  },
};
```

Then append it to `TOOL_MODULES` in `apps/api/src/tools/index.ts`, and add a
test next to `registry.test.ts`.

`ToolContext` (see `apps/api/src/tools/types.ts`) gives the factory:

| Field            | Meaning                                                                  |
| ---------------- | ------------------------------------------------------------------------ |
| `userId`         | authenticated user — filter every query by it                            |
| `conversationId` | conversation of the turn (undefined in incognito)                        |
| `mode`           | `'single' \| 'council' \| 'mixin'`                                       |
| `prisma`         | shared Prisma client                                                     |
| `abortSignal`    | aborted when the user presses Stop — pass it to any I/O                  |
| `locale`         | UI language (`preferences.locale`, sent by the web app)                  |
| `timezone`       | IANA timezone from the browser (`preferences.timezone`)                  |
| `emit(event)`    | push a custom SSE event `{ type: 'tool.event', tool, name, data }`       |
| `flags`          | per-turn switches; `preferences.tools = { <moduleId>: false }` disables  |
| `services`       | injected backends (`sandboxRunner`, `onWebSearch` observer)              |
| `logger`         | pino-compatible logger (redacts secrets)                                 |
| `vision`         | the answering model reads images (models.dev modalities); `browse` only sends it screenshots then |

Composition rules (`buildChatTools`): modules disabled by `flags`, outside
their `modes`, or with `isAvailable(ctx) === false` are skipped; a factory that
throws is logged and skipped (the turn continues); on a tool-name collision the
first module wins. The result is `{ tools, activeModules, guidance }`.

The multi-step loop is bounded by `MAX_TOOL_STEPS`
(`packages/providers/src/constants.ts`, `stopWhen: isStepCount(16)`).

### How a tool call reaches the UI

1. The provider stream yields `tool-call` / `tool-result` (or `tool-error`)
   parts; `runtime.ts` turns them into `ChatChunk.toolCall` / `toolResult`.
2. The route publishes SSE `tool.call` / `tool.result`, and persists the call
   in `Message.toolCalls` (single mode). Each saved call also keeps when it
   started (`at`, epoch ms) and how long it took (`ms`); `tool.result` carries
   that `ms` live (the card's «Cómo se hizo» shows it).
3. `ctx.emit` events are published as `tool.event` on the same StreamHub
   session, so they replay on resume.
4. The web client stores them on `ChatMessage.toolCalls[]` (`events[]` for
   custom events) and renders them through the tool-card registry.

While the model is still WRITING a call's arguments (a long `create_file`
payload can take a minute), the AI SDK streams `tool-input-start` /
`tool-input-delta`. `runtime.ts` (`createToolInputTracker`) turns them into a
lightweight `ChatChunk.toolPreparing` — once when the call starts and once
more when `filename` / `format` become readable in the partial JSON (only the
first 4 KB of each call are scanned; the payload is never forwarded) — and the
route publishes it as:

```jsonc
{ "type": "tool.preparing", "toolCallId": "call_…", "name": "create_file",
  "filename": "ensayo-memes.pdf", "format": "pdf" }   // filename/format: best effort
```

`tool.call` now also carries `toolCallId` (when the SDK gave one) so the client
replaces the preparing record in place (`placeToolCall` in
`useChatStreamHandlers.ts`; without an id, the oldest preparing record of that
tool). Preparing records are live only: never persisted, dropped from settled
turns. And at the start of every attempt (again after a silent fallback swap)
the route announces who answers, before the first token:

```jsonc
{ "type": "model.selected", "provider": "deepseek", "model": "deepseek-reasoner",
  "messageId": "…",            // persisted assistant message (thumbs up/down target); absent in incognito
  "reason": {                  // why this model (Auto) or "forced-model" when the user picked it
    "code": "auto", "key": "auto.coding.best-value", "task": "coding", "basis": "best-value",
    "strength": 7.3, "bar": 7, "profile": "DeepSeek Flash", "learnedFrom": 0,
    "summary": { "es": "Código → DeepSeek V4.1 Flash 1017: mejor valor que cumple el nivel (7.3/7)",
                 "en": "Coding → DeepSeek V4.1 Flash 1017: best value that meets the bar (7.3/7)" } } }
```

How Auto chooses, the strengths table and the learning layer: `docs/auto-router.md`.

Both are ordinary StreamHub events, so they replay on resume like the rest.
Council and Mixing do not stream provider chunks and never emit them; older
clients ignore unknown event types.

Every finished run (single, Council, Mixing; also incognito, where nothing is
saved) sends its receipt before the end, and the reply saves it on
`Message.receipt` (`apps/api/src/lib/run-receipt.ts`):

```jsonc
{ "type": "run.receipt", "receipt": {
    "models": [ { "provider": "anthropic", "modelId": "claude-sonnet-4-5",
                  "inputTokens": 6840, "outputTokens": 1210,
                  "costUsd": 0.0387 } ],     // null when the price is unknown; local: true → 0
    "inputTokens": 6840, "outputTokens": 1210,
    "costUsd": 0.0387,                         // null as soon as one model's price is unknown
    "durationMs": 9400 } }
```

One row per model that took part (a Council's members and its synthesis, a
Mixing's voices and its synthesizer), never the mode as a provider. Prices
come from models.dev (`estimateCostUsd`), never from a default estimate. The
web shows it as the Recibo (docs/web-app.md).

The Council's `vote.cast` carries `targetModelId` (whose proposal the vote
backed); it is saved on `CouncilVoice.targetModelId` so La Ronda draws the
votes after a reload. A mesa seated on its own sends its Council seats as
`preferences.councilModelIds` ("provider:modelId", the same shape as
`preferences.mixinModelIds`); `/chat/multi` uses them when they still hold a
valid Council (`validateCouncilConfig`), else the user's Council config.

Text across steps: each step of the loop streams its own text with nothing
between them, so `runStream` (`createStepTextJoiner`) prepends a paragraph
break (`\n\n`) to a step's first text when the earlier text does not end in
whitespace. The break is part of the token stream, so the live view, the
persisted `Message.content` and resumed clients all read «…en Ajustes.» /
«Dime el nombre…» as two paragraphs (messages saved before this fix keep the
glued text).

## 2. Add a system prompt contributor (API)

A contributor returns one short instruction block (or `null` to add nothing):

```ts
import type { PromptContributor } from './prompt';

export const answerLanguageContributor: PromptContributor = {
  id: 'answer-language',
  modes: ['single', 'mixin'], // omit for every mode
  contribute: (ctx) =>
    ctx.locale?.startsWith('en') ? 'If unsure of the language, answer in English.' : null,
};
```

Insert it into `PROMPT_CONTRIBUTORS` (`apps/api/src/tools/prompt-contributors.ts`).
Order = order of the blocks: `persona` → `temporal` → `tool-guidance` →
`plan` → `mode-suggestion` → `history-summary` → `memory`. Contributors are
synchronous and pure; resolve anything that needs I/O in the route and pass it
through `PromptContext`. A contributor that throws
is skipped. Each block becomes a `system` message; the providers hoist all
system messages into the AI SDK `instructions` option.

Per mode: single and Mixin get persona, temporal context, tool guidance and
memory; Council voices get temporal context and tool guidance (their role
prompts replace the persona, and memory stays out of the deliberation). The
Mixin synthesis step gets no tools and no tool guidance.

Tool usage guidance does not need its own contributor: set `guidance` on the
`ToolModule` and the `tool-guidance` contributor includes it whenever the tool
is active.

## 3. Add a tool card (web)

Create `apps/web/src/components/tool-cards/<Tool>Card.tsx`:

```tsx
import type { ToolCardProps } from './types';

export function UnitConvertCard({ toolName, calls }: ToolCardProps) {
  // `calls`: every call to this tool in the message, in order.
  // Each has `args`, `result` (undefined while running) and `events`.
  ...
}
```

Register it in `TOOL_CARDS` (`registry.tsx`) under the tool name. Without an
entry the tool renders with `GenericToolCard` (name + count, expandable
input/result JSON). Follow the existing cards for accessibility: a real
`<button>` toggle with `aria-expanded`, a translated label, and theme tokens
(`var(--text-3)`, `var(--bg-elevated)`…) instead of hard-coded colors.

A call may arrive with `preparing: true` (its arguments are still being
written; `args` holds only `filename` / `format` when readable) and no
`result`: render the card's running state from whatever `args` has, as
`CreateFileCard` does («Redactando ensayo.pdf…»). Anything that animates must
check `useTurnRunning()` (`lib/turn-running.ts`): a turn that ended or paused
for the user never spins (the plan shows an in-progress step as «en pausa»).

The live activity card says what the agent does with `activityLabel`
(`lib/tool-labels.ts`, keys `app.activity.*` ES/EN): give a new tool its own
«doing» phrase there (`ACTIVITY_TOOLS` + `app.activity.<tool>`), otherwise it
reads «Usando <Nombre legible>». Never a raw tool id.

## Tests

- API: `apps/api/src/tools/registry.test.ts`, `apps/api/src/tools/prompt.test.ts`.
- Providers (AI SDK 7 behavior with the SDK's mock model and a fake `fetch`):
  `packages/providers/src/runtime.test.ts`, `wire.test.ts`.
- Web: `apps/web/src/components/tool-cards/registry.test.tsx`.

## Built-in example: notes and reminders

`apps/api/src/tools/assistant-tasks.ts` registers two modules (`notes`,
`reminders`; single-model chats only) with eight tools (reminders can repeat,
be edited and snoozed). Their web card is
`apps/web/src/components/tool-cards/AssistantToolCard.tsx`, registered for all
six names in `registry.tsx`. See `docs/worker.md` for delivery.

## Built-in example: the native assistant (agenda, tasks, lists)

The user's own agenda, tasks and lists live in Roundtable and work with no
external account (openspec/changes/native-assistant, phase 1).
`apps/api/src/tools/native-assistant.ts` registers two modules, single-model
chats only, always offered (no connection check):

| Module   | Tools                                                                                              |
| -------- | -------------------------------------------------------------------------------------------------- |
| `agenda` | `agenda_list`, `agenda_create_event`, `agenda_update_event`, `agenda_cancel_event`, `agenda_free_slots` |
| `tasks`  | `task_add` (several at once, list by name), `task_list`, `task_complete` (`done: false` reopens), `task_update` |

and the `reminders` module gains `repeat` on `create_reminder`, plus
`update_reminder` and `snooze_reminder`.

- **One call answers «¿qué tengo…?»**: `agenda_list({ from, to })` returns,
  per local day, event occurrences, tasks due and pending reminders (recurring
  ones expanded), plus overdue tasks when the range includes today.
- **Time input** is the user's local wall clock (`YYYY-MM-DDTHH:mm`, or
  `YYYY-MM-DD` with `allDay`), resolved in the browser / profile timezone.
  `agenda_create_event` has `timeFromUser` (false → `needs_clarification`); a
  date without a time also asks. An overlap returns `status: 'conflict'` with
  the conflicting events and saves nothing until the call repeats with
  `allowConflict: true`.
- **Recurrence**: structured `repeat` (`freq` daily / weekly / monthly /
  yearly, `interval`, `byDay`, `byMonthDay`, `until` day or `count`) stored as
  an RRULE subset. ONE expansion, `assistant/domain/recurrence.ts`
  (`expandOccurrences`), used by the agenda, free slots, alerts, the daily
  briefing and reminders; occurrences keep their local time across DST.
- **Scopes**: `agenda_update_event` / `agenda_cancel_event` take
  `scope: 'one' | 'series'`; `one` on a recurring event needs `occurrence` (its
  local day or the `occurrenceStart` from `agenda_list`) and writes an
  exception (`exdates`) or a moved occurrence (`EventOverride`).
- **Approval**: cancelling a whole recurring series waits for Permitir /
  Denegar through the same per-call approval as MCP tools
  (`lib/mcp/approvals.ts`, `approval.request` / `approval.resolved` events with
  `data.toolName = 'agenda_cancel_event'`, decision via
  `POST /mcp/approvals/:callId`). Without a live stream it is never approved
  (`status: 'denied'`). One-off events and single occurrences need no approval.
- **Prompt**: the `native-assistant` contributor (after `deliverables`, only
  when `agenda_list` is active) says it is the user's agenda, one
  `agenda_list` call for «qué tengo», never bring up Google unless the user
  does, `ask_user` for missing details (and for `options` a tool returns, e.g.
  two lists matching «compras»), approval before deleting a series, confirm in
  one line. Google calendar guidance says «only when the user asks for Google
  explicitly».
- **Isolation and incognito**: every repository call filters by `userId`
  (contract test runs the same cases against the in-memory and Prisma adapters);
  incognito turns create items with `conversationId = null`.
- **Web cards** (`components/tool-cards/AgendaCards.tsx`): `AgendaEventCard`
  (the Mesa's «Evento», shared `EventCard` from `GoogleCards.tsx`) for create /
  update; `TaskAddCard` (checkable «Tarea» / «Lista · Compras») for `task_add`;
  `AgendaLineCard` (one quiet human line, approval prompt for a series) for the
  rest. Create, update and `task_add` are in `RESULT_TOOLS`. Every tool has a
  human line in `lib/tool-labels.ts` (`NATIVE_TOOL_LABELS`, i18n
  `agenda.tool.*`).
- **REST** for the UI (`routes/assistant.ts`, zod-validated): `GET /assistant/agenda?from&to`,
  `POST /assistant/events`, `PATCH /assistant/events/:id`,
  `POST /assistant/events/:id/cancel`, `GET|POST /assistant/tasks`,
  `PATCH|DELETE /assistant/tasks/:id`, `GET|POST /assistant/lists`,
  `DELETE /assistant/lists/:id`, `POST /assistant/reminders/:id/snooze`,
  `POST /assistant/reminders/:id/done`. Use-case outcomes map to
  `needs_clarification` → 422, `conflict` → 409, `not_found` → 404.

## Built-in example: contacts and notes (native assistant, phase 2)

`apps/api/src/tools/contacts.ts` registers the `contacts` module (single-model
chats only, always offered) and the `notes` module grows:

| Module     | Tools                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `contacts` | `contact_find` (name, alias, phone or email; accents and case ignored), `contact_upsert` (create, or edit by id; lists replace, `add*` append) |
| `notes`    | `create_note` (+ `tags`), `list_notes`, `search_notes` (every word, in text or tags; accent-insensitive), `update_note` (content and/or tags; `previous` in the result), `delete_note` |

and `create_reminder` takes `contact` (name, alias or id).

- **Resolution** (`assistant/domain/contacts.ts`, `application/contacts.ts`):
  exact name or alias (or a phone / email) wins alone; otherwise every first
  name / word / prefix match. «Marta» with Marta Pérez and Marta Gil returns
  `needs_clarification` with `options: ['Marta Gil', 'Marta Pérez']` (the agent
  asks with `ask_user`) and nothing is created; an unknown person asks whether
  to save them. A linked reminder carries `reminder.contact { id, name, phone,
  email }`: its card shows the phone to call.
- **No duplicates**: `contact_upsert` without an id and a name that already
  exists returns `needs_clarification` (pass the id to edit, or `createNew`
  when the user confirmed it is another person).
- **Birthdays** are calendar dates (`YYYY-MM-DD`, or `--MM-DD` when the year
  is unknown; stored as DATE, unknown year = 1604 as Apple's vCards do).
  `agenda_list` returns them per day (`days[].birthdays`: name, age turned,
  phone); the daily briefing lists today's. 29 February falls on the 28th in
  common years.
- **Prompt**: the `native-assistant` contributor adds, when the tools are
  active: resolve people with `contact_find`, ask with `ask_user` when several
  match, offer `contact_upsert` when none does, pass `contact` to
  `create_reminder`, never invent phones or dates; `search_notes` for «¿qué
  anoté de…?», `update_note` to correct one.
- **Isolation and incognito**: every query filters by `userId` (contract test
  `infrastructure/phase2-repositories.contract.test.ts`, memory + Prisma);
  incognito turns save contacts with `conversationId = null`. Note search reads
  the user's newest 5000 notes and matches in the application (so accents are
  ignored the same way on every adapter).
- **Web cards** (`components/tool-cards/ContactCards.tsx`): `ContactCard`
  («Contacto» / «Contacto actualizado»: name, nicknames, phone as `tel:`,
  email as `mailto:`, next birthday) for `contact_upsert`; `NoteEditedCard`
  («Nota editada»: new text, `#tags`, «Antes» struck through) for
  `update_note`; both in `RESULT_TOOLS` (one column on the board).
  `contact_find` and `search_notes` are quiet lines (`AgendaLineCard`: «Busqué
  en tus contactos · Marta Pérez, Marta Gil», «Busqué en tus notas · 1 nota»).
  Line and activity labels: `agenda.tool.*`, `app.activity.*`
  (`NATIVE_TOOL_LABELS`).
- **Auto router**: contacts, birthdays and notes are `assistant` chores
  (`assistant:people-notes` cue in `packages/router/src/task-classifier.ts`).
- **REST** (zod-validated, user-scoped): `GET /assistant/contacts?q=`,
  `POST /assistant/contacts`, `PATCH|DELETE /assistant/contacts/:id`,
  `GET /assistant/notes?q=&tag=` (search), `PATCH /assistant/notes/:id`,
  `GET /assistant/push`, `POST|DELETE /assistant/push/subscription`,
  `GET /assistant/export/:kind?format=` (agenda `ics`, contacts `vcf`, tasks /
  notes `md` or `csv`; a download) and `POST /assistant/import/:kind`
  (`{ content, format? }`, max 5 MB; `422` when nothing usable was found).
  Formats in `assistant/domain/{ical,vcard,plain-formats}.ts` (no
  dependencies): `.ics` with VTIMEZONE from the zone's real transitions, RRULE
  (our subset), EXDATE, moved occurrences (RECURRENCE-ID) and VALARM; a rule
  outside the subset imports the first occurrence with a warning; re-importing
  the same file skips events already imported (`externalId = ics:<UID>`).
  vCard 3.0 export, 2.1 / 3.0 / 4.0 import (contacts with a name already in the
  book are skipped). CSV with a BOM and the spreadsheet-formula guard (`'`).

## Built-in example: remote MCP servers

`tools/mcp.ts` uses the async `prepare` seam to load the user's MCP servers and
expose enabled tools as `mcp__<server>__<tool>`; `McpToolCard` renders them by
prefix (`TOOL_CARD_PREFIXES`). Tools that can modify data wait for the user's
Allow / Deny (a `tool.event` with `data.toolName` so the web attaches it to the
right call). See `docs/mcp.md`.

## Built-in example: the browser agent (`browse`)

`tools/browse.ts` (module `browse`, single mode, live stream and a saved mesa
only, so never in incognito; off unless `BROWSER_AGENT_ENABLED`): one call is
one action (`navigate`, `back`, `click`, `type`, `select`, `scroll`, `read`,
`extract`, `screenshot`, `finish`) on one ephemeral session per turn in the
isolated browser service, behind the `BrowserProvider` seam
(`lib/browser/provider.ts`, `self` built). The model gets the accessibility
snapshot (text + `ref`-numbered elements); a `toModelOutput` keeps captures
out of the model unless it asked and `ctx.vision`. Live: `browser.step` /
`browser.frame` (throttled JPEG) / `browser.opened` / `browser.closed`
`tool.event`s with `data.toolName = 'browse'`. Logging in, submitting,
paying and personal data use the same per-call approval as MCP tools, with
`data.browser = { kind, what, cost?, host, url, element? }` so the card says
what and how much; the stricter of the model's `sensitive` declaration and the
server's classification (`lib/browser/sensitive.ts`) wins. Passwords, codes and
card data are refused (`needs_user`), CAPTCHAs are `blocked`, accept-all
cookies refused while a reject option exists. Limits (monthly cloud minutes
shared with Imagine through `lib/cloud-time.ts`, runs per user, actions and
time per run) are checked before a session opens. Web: `BrowserCards.tsx`
(«Navegador», its approval card and the result card; turn-parts places them).
Everything else: [browser-agent.md](browser-agent.md).

## Built-in example: mode suggestions (`suggest_mode`)

Product rule: the agent **suggests** moving a request to a multi-model mode; it
never switches by itself. `apps/api/src/tools/suggest-mode.ts` registers
`suggest_mode` (single mode only, and only when a live stream is attached,
`ctx.interactive`). Input: `{ mode, reason }`, where `mode` is `council` or
`mixin`, plus `imagine` only when `IMAGINE_ENABLED=true`, and `reason` is at
most 140 characters in the user's language.

- The `mode-suggestion` prompt contributor (after `plan`) tells the model when
  to call it: an important decision → `council`; comparing perspectives on an
  open question → `mixin`; building something → `imagine` (only if allowed).
  Answer first, call it at most once at the end, never write the suggestion as
  prose. The block is only added when the tool is active (`PromptContext.modeSuggestion`).
- `execute` publishes a `tool.event` with `name: 'mode.suggest'` and
  `data: { mode, reason }`, and returns `{ suggested: true, mode }`.
- The call is persisted in `Message.toolCalls` like any other, so the
  suggestion survives a reload (the activity feed exposes it as `suggestion`).
- The web renders it as a one-tap chip («¿Lo llevo al Consejo?») that re-runs
  the last request in that mode. Nothing switches automatically.

## Imagine's team (not tools)

Imagine (`IMAGINE_ENABLED=true`, [imagine.md](imagine.md)) does not use the
tool registry: its five roles (Planifica, Diseña, Construye, Revisa,
Publica) are plain model calls with strict output formats, orchestrated by
`apps/api/src/imagine/engine.ts` on its own route (`POST /chat/imagine`). The
builder writes files as `<file path="…">…</file>` blocks into the project
workspace; nothing it writes is executed on the server or fetched by it.
Each role is routed by Auto with a known task type (`route(…, { task })`:
reasoning, writing, coding) over the user's models, or takes the seated
models in turn (`preferences.imagineModelIds`). Accepting the
`suggest_mode` chip for `imagine` re-runs the request there.

Since v1.1 the team decides only on typed checks (`ImagineCheck`, one
`isGood` rule): deterministic parse-only checks (acorn / postcss, never
executed), Diseña's design tokens, a runtime probe and an app self-test
observed in the user's own sandboxed preview, and Revisa's schema-validated
claims. A role call is retried on the same model only for typed retryable
failures (`classifyProviderError` in `@chat/providers`: rate-limited with
retry-after, transient) before falling back to the next candidate (auth,
quota, bad request); the decision never reads message text. «Solo preguntar»
(`POST /imagine/projects/:id/ask`) is one read-only call with no tools. A
question a live Imagine run waits on reaches the bell through the activity
feed (`pendingQuestions`), like `ask_user`'s `needs_clarification`. Details in
[imagine.md](imagine.md), «Verificaciones».

## Built-in example: questions (`ask_user`)

`ask_user` (single mode, live stream only; `apps/api/src/tools/ask-user.ts`)
has two input shapes:

- **One question** `{ question, options?, multi? }`: up to 6 short options
  (`multi` when several can be picked). Result (unchanged since the start):
  `{ status: 'needs_clarification', message, options, multi }`.
- **Several details at once** `{ questions: [...] }`: 1-4 short questions,
  each `{ id?, label?, question, options? (0-6), multi?, placeholder? }`.
  `id` defaults to `q1`…`qN` (duplicates get `-N`), options are de-duplicated,
  limits: question 160 chars, option 40, label 30, placeholder 60 (an invalid
  call soft-fails with `{ error }`). A `questions` array of ONE collapses into
  the single-question result. Two or more return
  `{ status, message, options: [], multi: false, questions: [{ id, label?, question, options, multi, placeholder? }] }`
  where `message` is the questions joined with « · » (what the bell and the
  activity feed show; they need no change).

Both emit the SSE tool event `question.asked` with
`{ question, options, multi }` plus `questions` for a form (the web reads the
persisted result, not this event). Readers that only know the original fields
keep working, and messages saved before forms existed render exactly as
before.

Guidance (rules + tool description): when several details are missing, ask
them in ONE call as separate short questions with a short `label` each (never
several calls, never one open question listing everything); give 2-6 concrete
options whenever plausible answers exist (nearby dates, typical durations,
«Sin preferencia», «Decídelo tú»); a question without options only when
nothing sensible fits (a name, an address), with a `placeholder`; never say
where the questions appear («arriba», «abajo», «above»); after asking, end the
turn with one short sentence.

The web (`questionOf` in `QuestionCard.tsx`): a single question renders as the
options list inside the composer (`QuestionPicker` in `ChatInputBar.tsx`;
↑/↓, Enter, 1-9, «Escribir otra respuesta…»), unchanged. A form renders as
`QuestionForm` (`components/composer/QuestionForm.tsx`): one fieldset/legend
per question, its options as chips (one tab stop per question, arrows move,
Enter/Space or 1-9 pick, a single-choice pick moves to the next question), an
«Escribir otra respuesta…» chip that opens a small field (a question without
options shows the field directly), ⌘/Ctrl+Enter or «Enviar respuestas» sends.
The answers go as ONE user message (`formatFormAnswer` in `lib/ask-form.ts`):
`Conferencia: Web Summit, FIL Lisboa · Regreso: 18 nov · Salida: Quito ·
Preferencias: sin preferencia` (a blank question reads «sin preferencia»; at
least one answer is required). The Mesa spine reads it back
(`parseFormAnswer`) as «↳ Te preguntó: 4 datos · Respondiste:» plus one row
per question; a free reply that does not match the form stays one line.
Tools that already return `needs_clarification` (reminders, notes, calendar)
ask the same way without options (the composer shows «Respondiendo a: …»).

## Built-in example: the user's files (`list_files`, `read_file`)

`apps/api/src/tools/files.ts`: the agent finds and reads ANY of the user's own
files across mesas: deliverables it generated and documents attached to a
message (id `upload:<messageId>:<index>`). Filters: name or mesa title,
format, generated / uploaded, mesa, date; 20 per page. `read_file` returns
text, tables and slides through the upload pipeline
(`lib/document-reader.ts`, `unpdf` for PDF), capped at 20,000 characters.
Every query is scoped to `userId`: another user's id is «not found». Guidance:
look a named file up before saying it is not available; a request carrying
«[archivo <id>]» (home suggestions about a file) reads it directly.

## Live plan (`todo_write`)

The plan must tick in real time. Besides the rules in `tools/todo-write.ts`
(mark a step done right after it, never all at the end), `guardToolSet`
(`tools/guards.ts`) adds a short `plan_reminder` to every work tool result while
the last `todo_write` of the generation still has open steps. Neutral tools
(`todo_write`, `ask_user`, `suggest_mode`, `load_skill`) never carry it.

## Reply length (output tokens)

There is no artificial ceiling on a reply. `defaultOutputTokens`
(`packages/providers/src/models-dev.ts`) gives each call the model's real
`limit.output` from models.dev, bounded only by 30% of its context window
(`REPLY_WINDOW_SHARE`): context compaction keeps the history under 70%, so
history plus reply always fit. Unknown models let the provider decide
(Anthropic falls back to 4096 because it requires a value). A flat 4096 used to
cut reasoning models in the middle of a `create_file` call.

## Loop guard for failing files and truthful answers

`create_file` refuses after 2 failed attempts in a turn and tells the model to
explain to the user what failed (`MAX_FILE_FAILURES`). The
`truthfulness` prompt contributor (single and mixin) requires the final text
to match the tool results (say what failed and why, never «listo» when it is
not) and asks the model to reason in the user's language when its reasoning is
visible. The web collapses repeated failures of one tool into one card with
the humanized reason, «Se intentó N veces» and «Reintentar».

## Home suggestions: `GET /home/suggestions`

Typed, ranked next steps for the home (`apps/api/src/lib/home-suggestions.ts`,
`routes/home.ts`): mesas that need the user (approval 100, question 90, failed
80), reminders overdue (95) or due today (75), today's Google Calendar events
when connected (70), the unfinished mesa (60) and a recent file to follow up
(50); max 3. With nothing worth suggesting the list is empty (no filler or
starter examples). Deterministic (no model call), cached 30 s per user, every query
scoped to `userId`; incognito chats are never persisted, so they never appear.
The web writes the copy (ES/EN).

## Activity feed: `GET /conversations/activity`

One card per recent conversation (auth required, scoped to the user, deleted
conversations excluded). Assembly lives in `apps/api/src/lib/conversation-activity.ts`.

- Query: `limit` (default 20, max 50); `before` = ISO `updatedAt` cursor
  (exclusive; invalid → 400). Ordered by `updatedAt` desc, one Prisma query
  (last 4 messages + plan per conversation).
- Response: `{ items, nextCursor }`; `nextCursor` is the last item's
  `updatedAt` when the page is full, else `null`.
- Each item: `id`, `title`, `createdAt`, `updatedAt`, `mode`
  (`single | mixin | council`, from the latest assistant `providerId`),
  `running`, `status` (`running | needs_you | failed | done`), `needs`
  (`{ kind: 'question' | 'approval' | 'failed', text }`), `request` (latest user
  text, ≤280), `answer` (latest assistant text, leaked tool payloads stripped,
  ≤480), `model` (`{ provider, id }`), `results` (the latest assistant tool
  calls, compacted: strings ≤600, arrays ≤8, depth ≤6, big
  `data`/`base64`/`content` payloads dropped), `plan`, `council` (winner,
  tally, confidence, voices), `suggestion` (from `suggest_mode`), `counts`
  (files, reminders) and `seats` (`[{ modelId, provider, weight }]`, heaviest
  first: the models that answered in the loaded messages: single answers,
  Council voices, Mixing members that answered; `council` / `mixin` / `auto`
  never become a seat). The web app draws the mesa's signature from it.
- Status, in order: a pending MCP approval → `needs_you` (approval); a running
  generation → `running`; last message from the user, or an empty assistant
  answer with no tool calls and no council turn → `failed`; an answer whose last
  paragraph ends in a question, updated within 7 days → `needs_you` (question,
  `text` = that sentence); otherwise `done`.

See also: [skills.md](skills.md) (`load_skill`) and [deliverables.md](deliverables.md) (`create_file`).
