# Imagine

Imagine is Roundtable's fourth mode: the user describes what they need and a
team of agents plans it, designs it, builds it, reviews it and prepares it
for publishing, on the user's own models. Two engines: the v1 engine (five
fixed agents, below) and the factory (`IMAGINE_FACTORY=true`, sections
«Fábrica»): an orchestrator picks the minimal team out of 18 roles, gives
each task a step on the model ladder and climbs it when the work fails. The
landing describes the factory. Publishing always waits for the
user's approval. It is **off by default** (`IMAGINE_ENABLED` /
`VITE_IMAGINE_ENABLED`); the landing does not announce it yet.

Design source: `brand/design-system/refined/project/imagine.md` and the
components `ImagineEntrada`, `ImagineEquipo`, `ImagineConstruyendo`,
`ImaginePublicado` (the web side is described in [web-app.md](web-app.md)).

Idea credit (v1.1, «Verificaciones» and the rest of that section):
[storytold/craft-anything](https://github.com/storytold/craft-anything)
(MIT OR Apache-2.0) — an independent re-implementation of its architecture
and methodology ideas; no code or prompts copied. Listed in
`THIRD_PARTY_NOTICES.md` («Ideas e inspiración»).

## Scope (v1)

- **Static web apps**: HTML, CSS and JavaScript that run in the browser, with
  an `index.html` entry page. Libraries come as ES modules from esm.sh,
  jsDelivr, unpkg or cdnjs; fonts from Google Fonts.
- **No server-side code execution of any kind.** Generated code is stored and
  served back to a sandboxed browser origin; the server never runs it, never
  installs packages, never fetches anything the code names.
- Browser storage is blocked in the sandbox (opaque origin), so v1 apps keep
  their state in the page. The builder is told so.
- Server-side stacks (an API, a database, a build step) are **v2**; their
  design is at the end of this document.

## Architecture

```
web (composer, mode «Imagine»)
  └─ POST /api/chat/imagine (SSE) ──> routes/imagine.ts
        ├─ models.ts      who sits in each seat (Auto per role, or the seated models)
        ├─ engine.ts      Planifica → Diseña → Construye ⇄ Revisa (≤ 2 rounds) → Publica
        │    ├─ prompts.ts      each role's instructions and strict output format
        │    └─ workspace.ts    paths, limits, builder parser, static review, slugs
        ├─ StreamHub      the run survives a reload; GET /chat/stream/:id/live re-attaches
        └─ Postgres       ImagineProject · ImagineVersion · ImagineRun · Message.imagine
GET /api/imagine/p/:project/v/:n/:token/*   preview (serve.ts, sandbox headers)
GET /api/s/:slug/*  or  <slug>.<IMAGINE_PUBLISH_DOMAIN>   published app (serve.ts)
/api/imagine/projects/:id[/publish|/unpublish|/decline|/export]   project actions
/api/imagine/usage                                              where it runs (static: no meter)
```

### The team

| Seat      | Voice   | Task type (Auto) | Output                                                                     |
| --------- | ------- | ---------------- | -------------------------------------------------------------------------- |
| Planifica | voice-1 | reasoning        | JSON: title, slug, `kind`, the opening prose, 3–7 plan steps, `assumptions` |
| Diseña    | voice-4 | writing          | JSON: one line + a short brief + structured `tokens`, `assumptions`         |
| Construye | voice-2 | coding           | `<file path>` blocks, `<delete path/>`, `<change>`, `<done>`, `<assumptions>` |
| Revisa    | voice-3 | reasoning        | JSON `{ claims: [{ id, title, passed, detail }] }` (schema-validated)      |
| Publica   | voice-5 | writing          | JSON: the final prose (what is ready; publishing needs approval)           |

- **Models.** With Auto (the default), each role is routed by its own task type
  over the user's runnable models (`route(…, { task })` in `@chat/router`); with
  `preferences.imagineModelIds` («provider:modelId» list) the roles take the
  seated models in turn. Each role keeps up to three candidates; a failing
  call is retried or falls back by its typed failure (see «Fallos de
  proveedor»). No tools are passed: each role is one call.
- **Workspace.** One flat list of text files per project. Every Construye pass
  creates a **version** (`ImagineVersion`, files as JSON), so the live preview
  moves v1 → v2 → v3 while Revisa sends work back.
- **Revisa** decides on typed checks only (see «Verificaciones»): the
  deterministic parse-only checks, the design-token scan, the runtime probe and
  self-test from the user's preview and its own claims. Failing claims go back
  to Construye at most twice; after that the run finishes with what it has and
  says what is left and what could not be verified.
- **Questions («Te necesita»).** Planifica, Diseña or Construye may ask ONE
  question (`"question": { text, options (2–5), multi }` in their JSON, or
  `<question>{…}</question>` instead of files) only when a missing detail
  truly changes the result and cannot be chosen sensibly (the name to show,
  the language, who uses it); everything else they decide with defaults. The
  run pauses: `state.question` is set, `imagine.ask` is emitted, the composer
  shows the options (multi-select, «Escribir otra respuesta…») and the Mesa,
  its tab and the ring say «Te necesita». `POST
  /chat/imagine/:conversationId/answer { text }` resumes the SAME run
  (`imagine.answer`): the asking role runs again with the answer, and every
  later role sees it (and is told not to ask about it again). At most two
  questions per run. Waiting is not working time: `durationMs`, the run
  budget and `ImagineRun.durationMs` (the receipt) exclude it. No
  answer within 20 minutes → the team goes on with sensible defaults and the
  spine says so («Sin respuesta: el equipo eligió lo más razonable»);
  «Detener» while it waits stops the run. A heartbeat (an SSE comment every
  15 s, never buffered or replayed) keeps proxies from closing the quiet
  stream; a reload re-attaches and the replayed snapshot shows the question
  again.
- **Follow-ups.** While the run works the composer stays writable; `POST
  /chat/imagine/:conversationId/queue` adds a message (≤ 5 pending, 2000 chars)
  and the next role takes it (`followUps[].takenBy`); every later role sees it.
- **Changing a project.** A new Imagine request in the same mesa continues the
  same project (one project per conversation): the latest version's files and
  the previous plan are the starting point; each publish is a new version.
- **Failure / stop.** A failing role turns its seat to `fail`; the run ends with
  `phase: 'failed'`, a human reason (never the raw provider error, which goes
  to the log) and the last good version still in the preview. «Detener» aborts
  between and during calls (`phase: 'stopped'`). Plan steps that did not
  happen read «detenido» (`status: 'stopped'`).

## Verificaciones (v1.1)

Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
re-implementation, no code copied. Modules: `checks.ts`, `static-checks.ts`,
`design-tokens.ts`, `kinds.ts` + `kinds.json`, `probe.ts`, `call-retry.ts`,
`live-runs.ts`, `@chat/providers` `failure.ts`.

- **Typed checks.** Every check is `ImagineCheck { id, passed, score?,
  threshold?, claims[{ id, title, passed, detail, must? }], unknowns[], note }`
  (`static`, `tokens`, `runtime`, `selftest`, `review`). ONE rule decides,
  `isGood`: passed AND no unknowns AND every claim passed AND score ≥ threshold
  (when there is a threshold). The engine reads only these fields, never
  prose. Revisa's answer is validated with a zod schema; anything else (the
  old `{ ok: true }`, garbage) becomes an unknown («Revisa no devolvió
  verificaciones legibles»), never approval. Checks are stored on
  `ImagineVersion.checks` with the file digest, streamed in `imagine.review`
  and drawn as a per-claim checklist («Revisa · lo que comprobó»).
- **Deterministic checks (parse only, nothing runs).** acorn parses every JS /
  MJS file and inline script; postcss parses every stylesheet. Claims:
  `entry`, `local-refs`, `cdn-allowlist`, `js-syntax`, `css-syntax`,
  `imports` (relative files that exist, the CDN allowlist, or the page's
  import map; an unpinned CDN version is a note), `dom-targets`
  (`getElementById` / `querySelector('#id')` targets in the HTML or created by
  the code), `storage` (localStorage / sessionStorage / indexedDB /
  `document.cookie` outside try/catch fail with guidance: the sandbox throws),
  `network` (`fetch` / `WebSocket` / `EventSource` / `sendBeacon` to anything
  outside `connect-src` — even the app's own files — fail; computed URLs are a
  note), `forms` (an action posting anywhere, or forms with no
  `preventDefault`), `viewport`, `lang`, `img-alt`, `headroom` (> 85 % of the
  file or size limit), plus the kind's own claims. `must` claims are defects.
- **Ronda 0.** If a must-hold deterministic claim fails, Construye gets ONE
  extra turn with exactly those claims before Revisa (`imagine.review` with
  `round: 0, selfRepair: true`; not a review round; at most once per run).
- **Stall and empty-output guard.** SHA-256 digest of the sorted file set
  before and after each Construye pass. A pass that writes nothing, or two
  passes in a row that change nothing, stop the run (`phase: 'stopped'`,
  `halt: 'empty' | 'stalled'`) with a plain message. An unchanged pass saves no
  version. `ImagineProject.notWorkingStreak` counts runs that halted or failed;
  only a NEW request resets it («Reintentar», `preferences.regenerate`, does
  not); a retry tells Construye to take another approach, and at 3 the retry is
  refused without any model call (`halt: 'not-working'`).
- **Runtime probe.** `serve.ts` puts a tiny script first in `<head>` of every
  PREVIEW page (never a published app). It only listens and measures (one IIFE,
  no globals, no DOM writes): uncaught errors and unhandled rejections, failed
  resource loads and CSP violations, horizontal overflow at the current width
  and focusables without an accessible name; 1.5 s after `load` it posts
  `{ type: 'r8e-probe' }` to the parent once. The web relays it (only from its
  own frame, once per version) to `POST /api/imagine/runs/:runId/probe`
  (auth, owner of a LIVE run, ≤ 16 KB, zod-validated, first report per version
  wins, 120/min per user). Reports are kept as they arrive while Revisa reads
  the code; once Revisa answers, the engine waits at most 5 s more for the
  probe (12 s when a self-test is expected). Until 2026-11-11 the 5 s window
  started WITH Revisa's call, so any report that came after 5 s was lost even
  when Revisa took a minute (seen live: «La autoprueba no informó
  resultados»). No report = unknown «No se pudo observar en ejecución», never
  a pass. The probe is an inline script allowed by the existing
  `'unsafe-inline'`; a CSP hash was deliberately not added: with a hash present
  browsers ignore `'unsafe-inline'`, which would break the app's own inline
  scripts.
- **Self-test (interactive kinds).** Construye also writes `selftest.js`,
  loaded from `index.html`, inert unless `location.hash === '#selftest'`; then
  it drives the kind's core steps through the real DOM and posts
  `{ type: 'r8e-selftest', steps: [{ name, passed, detail }] }`. While the run
  waits (`state.awaiting.selftest`) the web loads a second sandboxed frame at
  `…#selftest` and relays its report. That frame sits over the preview, fully
  transparent and inert (`opacity: 0`, no pointer events, `aria-hidden`):
  before 2026-11-11 it was off-screen with `visibility: hidden`, and Chrome
  never runs `requestAnimationFrame` in a hidden cross-origin frame (measured:
  0 callbacks in 1.5 s, 91 in view), so a self-test that waited for a frame
  never reported. Reports are relayed only once the frames load the version
  the run waits for (right after a new version they may still show the
  previous one). Steps become claims; no report is an unknown with a plain
  sentence («No se pudo verificar la autoprueba: no envió resultados a
  tiempo»). `selftest-file` (present and loaded) is a must-hold claim.
- **Kinds as data** (`apps/api/src/imagine/kinds.json`, validated at load):
  landing, herramienta / calculadora, tablero, formulario / flujo, juego
  (canvas), presentación, cuestionario / guía de estudio (`quiz`, 2026-11-11)
  — ES / EN detection phrases (whole words), brief sections, recommended CDN
  libraries with pinned versions, the kind's checks and self-test steps.
  Planifica outputs `kind` (an explicit `null` = none; absent or unknown →
  the phrases) and is told never to force one; prompts add the kind's
  section; checks register per kind (a test enforces that each exists).
- **Checks per app, not only per kind.** A kind check is a plain id (always
  applies) or `{ id, when: { es, en } }`: it applies only when the request,
  the title or the plan steps mention one of those phrases
  (`kindChecksFor`). `numeric-input` («Tiene campos numéricos») is
  conditional on the tool kind (calculadora, precio, monto, porcentaje…), so
  a study guide planned as a «tool» no longer fails it (seen live: «Jornada
  Electoral»). The quiz kind checks `answer-options` (buttons, radio /
  checkboxes or a select).
- **Design-token contract.** Diseña outputs `tokens { palette, fonts, radii,
  spacing, breakpoints }` with its prose brief; Construye must declare them as
  `--color-*`, `--font-*`, `--radius-*`, `--space-*` and use `var()`. The
  postcss scan (`tokens` check) fails `vars-defined` (a `var()` without a
  declaration or fallback) and `fonts-loaded` (a named non-system family not
  loaded from Google Fonts); coverage (tokens declared + breakpoints used) is a
  score with NO threshold: informational, never blocking.
- **Assumptions ledger and honest close.** Roles list `assumptions [{ text,
  severity }]` (defaults chosen without asking); the Plan card shows «N
  supuestos». Publica is told not to mention them, nor what is left, and
  never to claim everything was verified: the engine appends a deterministic
  line that NAMES what remains («Queda 1 cosa por corregir: «Tiene campos
  numéricos».», each unknown as its own sentence, «Supuse N cosas…»).
- **Never a plain «Listo» with something left.** Failing claims go back to
  Construye within its rounds; when the rounds end with failing claims or
  unknowns, Publica's seat reads «Listo con N pendiente(s) · se puede publicar
  en …» / «Listo con N cosa(s) sin verificar · …», and the web status and
  receipt read «Listo con 1 pendiente», «No se pudo verificar la autoprueba»,
  «No se pudo observar en ejecución» or «Listo con N cosas sin verificar»
  instead of «Listo en N pasos» (`imagineOutcome` / `outcomeLabel` in
  `apps/web/src/lib/imagine.ts`).
- **«Decídelo tú».** `ImagineProject.decideForMe` (`PATCH
  /imagine/projects/:id { decideForMe }`; the user's default for new projects
  travels as `preferences.imagineDecide`). Roles never ask; they return
  `decided { question, choice, why, options }` and the engine emits
  `imagine.decided`; a question that slips through takes its first option and
  says so. The «Decidí por ti» card offers the other options with one tap
  (queued as a follow-up while the run works, else a new Imagine request).
- **Kept check.** If a version's digest equals one whose checks were ALL good,
  its checks are reused (note «Reutilizado de la versión N») and Revisa is
  skipped.
- **Fallos de proveedor.** `classifyProviderError` (`@chat/providers`) types a
  failure from structured fields only (status, headers, the body's error code,
  network codes): rate_limited (retry-after) / transient (5xx, 408, 529,
  network) retry the SAME model up to 3 times (retry-after honored up to 30 s,
  else exponential backoff; a longer retry-after moves on); auth / quota / bad
  request / unknown go to the next candidate. Waiting is not working time.
- **Per-role cost and activity.** `run.receipt.byRole [{ role, calls,
  inputTokens, outputTokens, costUsd | null, estimated: true }]`; a running
  seat has `since` (working-time ms) and the ring reads «Trabajando · 42 s»;
  the log gets one scrubbed line per call and per run (ids, models, tokens,
  figures; never prompts or replies).
- **Solo preguntar.** `POST /imagine/projects/:id/ask { question, locale }`:
  one read-only model call over the latest files and plan (no run, no version,
  no cloud time; 1000 chars, 20 per 10 min). The last 10 Q&As stay on
  `ImagineProject.asks`; the last 3 reach the next run as background only.
- **The bell.** A question a live run waits on appears in the bell («Te
  necesita»): the activity feed reads `pendingImagineQuestions(userId)` from
  the live-run registry (per user, never another user's runs).

### v1.5 / v2 (not built)

- Server-side screenshot verification at three widths and likeness to a
  reference: needs an isolated render worker (the browser service being built
  on another branch could host it).
- Real npm builds (part of the v2 server-side design below).
- A command approval policy for agents that run commands (v2).
- «Recreate this URL» (fetching a third-party page is out of scope: SSRF and
  rights questions).
- Stand-in backends (mock APIs / storage) for apps that need a server.

### Events (SSE)

Every `imagine.*` event carries the whole state snapshot in `state` (the client
just draws it, so re-attaching mid-run or receiving a late event draws the same):

| Event               | Extra fields                          | When                                  |
| ------------------- | ------------------------------------- | ------------------------------------- |
| `imagine.member`    | `role`, `status`, `line`, `since?`    | a seat starts / finishes / fails      |
| `imagine.plan`      | `steps`                               | the plan is written or a step is done |
| `imagine.files`     | `version`, `written`, `deleted`, `change` | Construye wrote files              |
| `imagine.preview`   | `version`                             | a version is ready to preview         |
| `imagine.review`    | `round`, `findings`, `returned`, `checks`, `good`, `selfRepair?`, `kept?` | a review round (round 0 = Ronda 0) |
| `imagine.decided`   | `role`, `question`, `choice`, `why`, `options` | «Decídelo tú»: a role decided |
| `imagine.followup`  | `text`+`queued` / `takenBy`+`count`   | a follow-up queued / taken            |
| `imagine.ask`       | `role`, `question`, `options`, `multi` | a role asks; the run pauses          |
| `imagine.answer`    | `role`, `answer` (null), `defaulted`  | answered (or defaulted); it resumes   |
| `imagine.done`      | `version`                             | ready; publishing waits for approval  |
| `imagine.failed`    | `role`, `message`                     | a role failed                         |
| `imagine.stopped`   | `role`, `message?`, `halt?`           | stopped by the user, or halted (no progress) |
| `imagine.saved`     | `messageId`                           | the reply is saved                    |

Plus the usual `turn.start` (`mode: 'imagine'`), `conversation.created`, the
opening prose as `token` chunks, `title.updated`, `assistant.content` (the
final prose), `run.receipt` and the final `{ isFinished: true }`.

The saved assistant reply has `providerId: 'imagine'`, the final prose as
`content`, the state on `Message.imagine` and the receipt on `Message.receipt`.

### State (`Message.imagine`)

`{ projectId, runId, title, slug, kind, phase, team[{ role, status, line, model?, since? }],
plan[{ text, status: pending | in_progress | done | stopped }], reviewRounds, returned,
selfRepaired, version, change{ role, text, at }, files[{ path, size }],
followUps[{ text, at, takenBy }], question{ role, text, options, multi, at } | null,
answers[{ role, question, answer, defaulted? }], decideForMe, decisions[{ role,
question, choice, why, options, at }], assumptions[{ role, text, severity }],
checks[ImagineCheck], good, unverified[], awaiting{ version, selftest } | null,
notWorkingStreak, halt?, startedAt, durationMs (working time),
publish{ status: pending | published | declined, version?, url? } | null, error? }`

Older saved states (v1) parse with safe defaults (no checks, `good: null`).

## Publishing

**Publishing is opt-in (2026-11-12), self-host and cloud alike.** It is on only
when `IMAGINE_PUBLISH_DOMAIN` is set (plus its DNS and vhost, see «Production
setup»). Without it:

- the run ends ready with `publish = null` (no approval card); Publica's words and
  the seat line say the app can be saved to the user's directory or exported, and
  never offer publishing (`EngineDeps.publishing = false`);
- `POST /imagine/projects/:id/publish` answers `409 { code: 'publishing_off' }`;
- `GET /imagine/projects/:id` carries `publishing: false`; the card hides
  «Publicar» / «Restaurar» and shows the hint;
- apps published before keep being served at `/s/<slug>/` and can still be
  unpublished: no stored row is changed.

**«Guardar en mi directorio»** (always available): `POST
/imagine/projects/:id/save { version? }` wakes the user's computer and writes the
version's files to `/home/dev/imagine/<slug-or-title>/` (`imagine/save-to-computer.ts`:
`mkdir -p`, then one file write each; paths that would leave the folder are
skipped). It answers `{ path, files, version }`, or `409 { code: 'no_computer',
reason }` (`not_configured`, `no_plan`, `email_unverified`, `hours_exhausted`,
`failed`); the web then downloads the `.zip` export instead and says so.

With publishing on:

- The run never publishes. It ends with `publish.status = 'pending'`; the board
  shows the approval card (what it will do, the arguments in mono, «Reemplaza
  la versión publicada» when one exists, «Denegar» / «Publicar»), the strip says
  «Te necesita».
- `POST /imagine/projects/:id/publish { version?, slug?, messageId? }` is the
  user's approval: it assigns the slug on the first publish (from Planifica's
  suggestion; ASCII, 3–40 chars, reserved names refused, `-2`, `-3`… when taken),
  points it at the version and marks the reply `published`. The same call with
  an older `version` is «Restaurar» (republish). `/unpublish` takes the site
  down (the slug stays with the project); `/decline` marks «Denegar».
- `GET /imagine/projects/:id` returns the versions, the published address and a
  freshly signed preview path (12 h).

### GitHub

There is no GitHub repository connector in the app (GitHub OAuth only signs in,
with `user:email`). v1 «Exportar» downloads the project as a `.zip` with a README
(`GET /imagine/projects/:id/export[?version=n]`); the code is the user's.

Next step, «Conectar repo»: a GitHub OAuth app (or GitHub App) with `repo` /
`contents:write` scope, the token encrypted at rest like provider keys, and
every push behind the same approval card (`Conectar repo` and each push ask
first). Not built: no token is handled today.

## Security

- **Per-user isolation.** Every project route checks `userId` (another user's
  project is a 404, as are unknown ids). Runs refuse a conversation that is not
  the caller's.
- **Preview links** are capabilities: `/imagine/p/<projectId>/v/<n>/<exp>.<sig>/…`,
  an HMAC (key derived from `JWT_SECRET`, domain-separated) over owner, project,
  version and expiry, verified against the project's real owner. An `<iframe>`
  cannot send the Bearer token, so the path carries it; relative links inside
  the app keep it.
- **Sandboxed origin.** Preview and published responses carry
  `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups
  allow-modals allow-downloads` (no `allow-same-origin`): the document runs in an
  opaque origin even when opened in its own tab, so it cannot read the app's
  cookies or storage, nor call the API as the user. Also `default-src 'none'`,
  scripts / styles / fonts only from the page and the allowed CDNs,
  `connect-src` limited to the CDNs, `frame-src 'none'`, `object-src 'none'`,
  `base-uri 'none'`, `form-action 'none'`, `frame-ancestors 'self'`,
  `nosniff`, `Referrer-Policy: no-referrer`, a restrictive `Permissions-Policy`,
  no cookies ever set. The web app also frames it with the same `sandbox`
  attribute and `referrerpolicy="no-referrer"`. Verified in Chromium with
  `apps/api/scripts/imagine-sandbox-smoke.ts` (framed and top level: module
  scripts and CSS load; cookies, localStorage and `fetch` to the API blocked).
- These routes are mounted **before** helmet / CORS (they need
  `Access-Control-Allow-Origin: *` and `Cross-Origin-Resource-Policy:
  cross-origin` so the opaque-origin page can load its own module scripts and
  images; no credentials are involved).
- **SSRF-safe.** The server never fetches a URL from generated code or from a
  model; nothing generated is executed server-side.
- **Limits** (`apps/api/src/imagine/config.ts`): 40 files, 200 KB per file,
  512 KB per version, safe relative paths and static types only (html, css, js,
  mjs, json, svg, txt, md, csv, webmanifest), 30 versions kept per project (the
  published one is never pruned), 2 review rounds, 2 questions per run (each
  waits up to 20 min; answers up to 1000 chars), 15 min of working time per
  run (waiting for an answer does not count), one run per
  user at a time, 12 runs per user per 10 min, 600 requests per IP per minute on
  the preview / published routes; runtime reports ≤ 16 KB and 120 per minute per
  user, only for the caller's live run; «Solo preguntar» 1000 chars and 20 per
  10 min per user, 10 Q&As kept per project.
- **Runtime reports are data.** The probe and self-test reports come from
  generated code in the user's own browser: validated, size-limited, accepted
  only for the version the caller's live run is waiting on, and only ever
  affect that user's run. The server never executes or fetches anything they
  name.
- **No time meter (2026-11-11).** Static apps use no compute: they are built
  by the user's models and served from storage, so they are free and
  unlimited (no monthly minutes; the published-apps count is a plan setting,
  unlimited in the example free plan). The composer line says so («Apps
  estáticas · gratis y sin límite…», `GET /imagine/usage` → `{ runtime:
  'static' }`); the preview says what it is («Vista previa · se actualiza con
  cada cambio»), not «En la computadora en la nube». `IMAGINE_MONTHLY_MINUTES`
  no longer applies to Imagine (legacy name: it limits only the cloud
  browser). Server code (v2) runs on the user's OWN computer with their
  plan's resources: with `IMAGINE_COMPUTER_TOOL=true` and a computer for the
  user, `/imagine/usage` answers `{ runtime: 'computer', resources }` and the
  line reads «El código de servidor corre en tu computadora · 1 vCPU · 1 GB
  RAM · 2 GB disco · sin límite de tiempo».
- Not in incognito (it publishes something that lasts): the API refuses and
  «Modo» shows Imagine disabled with the reason.

### Browser storage of published apps (2026-11-11)

Published apps may keep localStorage / IndexedDB (progress, settings) ONLY
when they are served on their own subdomain AND the publish domain is a
different site than the instance (`publishedStorageAllowed` in
`apps/api/src/imagine/config.ts`): e.g. the app on `cloud.r8e.org` and apps on
`<slug>.r8e.app`. Then the CSP sandbox adds `allow-same-origin` and each app
has its own origin. On the same site (`<slug>.r8e.org` next to
`cloud.r8e.org`) a real origin could set cookies for the whole site («cookie
tossing») and interfere with sessions, so the sandbox stays opaque; the
preview and `/s/<slug>` are always opaque. `connect-src` and `form-action
'none'` still keep every app away from any server. Recommendation for
production: publish apps on a separate registrable domain.

Hardening (security audit 2026-11-11): `worker-src blob:` on every generated
app, so an own-origin app cannot register a service worker that would outlive
it (and keep serving on that origin after the project is deleted and the slug
reused). The host middleware reads the `Host` header itself, never
`X-Forwarded-Host`, so a client cannot make the app's own origin serve a
published app. Without the publish domain on the Public Suffix List, apps on
the same publish domain can still set cookies for each other (they share a
site): the instance's cookies are not affected (host-only, another site).

## Configuration

| Variable                 | Default | Meaning                                                               |
| ------------------------ | ------- | --------------------------------------------------------------------- |
| `IMAGINE_ENABLED`        | `false` | the API side: runs, projects, preview, published apps, the suggestion |
| `VITE_IMAGINE_ENABLED`   | `false` | the web side: «Modo» → Imagine and the limits line (baked at build)   |
| `IMAGINE_PUBLISH_DOMAIN` | empty   | `r8e.app` → publishing on, apps at `https://<slug>.r8e.app/`; empty → publishing off (save to directory / export; apps published before stay at `/api/s/<slug>/`) |
| `IMAGINE_MONTHLY_MINUTES`| empty   | legacy name: cloud-BROWSER time per user per month (Imagine is never metered); empty → no limit |

## Production setup for `<slug>.r8e.org` (not applied)

Nothing in production changes with this release (the flag stays off). To serve
published apps on their own subdomains:

1. **DNS:** a wildcard record `*.r8e.org` pointing to the server (DNS only, like
   the app's record). Existing names (`cloud`, `www`) keep their own records.
2. **TLS:** a wildcard certificate for `*.r8e.org` (Let's Encrypt needs the
   DNS-01 challenge for wildcards, e.g. certbot with the DNS provider's plugin).
3. **Host vhost** (nginx), proxying to the web container and keeping `Host`:

   ```nginx
   server {
       listen 443 ssl;
       server_name ~^(?<slug>[a-z0-9-]+)\.r8e\.org$;
       ssl_certificate     /etc/letsencrypt/live/r8e.org-wildcard/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/r8e.org-wildcard/privkey.pem;
       location / {
           proxy_pass http://127.0.0.1:8081/api/;   # the web container's /api → api:4000
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           limit_except GET HEAD { deny all; }
       }
   }
   ```

   The API recognises `<slug>.<IMAGINE_PUBLISH_DOMAIN>` in `Host`
   (`imagineHostMiddleware`) and serves the published version at `/`; the
   instance's own names (`cloud`, `www`, `api`, …) are reserved and pass
   through. Caddy equivalent: `*.r8e.org { reverse_proxy 127.0.0.1:8081 { rewrite /api{uri} } }`
   with a DNS-challenge TLS block.
4. **Env:** `IMAGINE_PUBLISH_DOMAIN=r8e.org` in the API's environment.
5. **Verify:** publish a test project, open `https://<slug>.r8e.org/`, check the
   CSP header starts with `sandbox` and that no cookie is sent or set.

**Isolation note.** The CSP sandbox already gives every page an opaque origin.
Production must still serve published apps from their subdomain, never under
the app's origin path. For full site isolation (separate cookie jar, storage
and the browser's site-isolation process), a later step is a separate
registrable domain for user apps (e.g. a dedicated `*.app` domain), which would
also allow `allow-same-origin` per app so apps can use their own storage.

`docker/nginx.conf` now matches `/api/` with `^~`, so an `/api/…` path ending
in `.js` / `.css` / `.png` reaches the API (the generated app's files) instead
of the static-asset rule.

## Fábrica: conexión (fase 3)

- **Encendido:** `IMAGINE_FACTORY=true` (con `IMAGINE_ENABLED=true` y una
  computadora configurada). Apagada, Imagine usa el motor anterior sin cambios.
- **Mismo pedido, mismo stream:** `POST /chat/imagine` crea la mesa, el
  proyecto y el `ImagineRun` como siempre; con la bandera, `runFactoryTurn`
  (`apps/api/src/routes/imagine.ts`) arma el orquestador con
  `createFactoryDeps` (`factory/production.ts`): el pool de modelos de la
  persona, **su** computadora (`computerClient()`: nube Fly, self-host o
  escritorio, el orquestador no sabe cuál), el estado en `ImagineFactoryState`
  y el lector de capturas para el verificador visual. Los eventos
  `imagine.factory.*` llevan el estado completo.
- **Sin computadora:** `turn.error` con `IMAGINE_NO_COMPUTER` («El equipo
  necesita una computadora para construir»); nunca se ejecuta código en el
  host del API.
- **Al terminar:** mensaje del asistente con `imagine: { kind: 'factory',
  state }` y `modelId: 'imagine-factory'`, más una línea de estado; eventos
  `imagine.factory.saved`, `assistant.content`, fin.
- **Aprobaciones:** si el run queda `awaiting_approval`, el orquestador se
  conserva en este proceso; `POST /imagine/:conversationId/factory/decide
  {approvalId, approved}` registra la respuesta y continúa en un stream nuevo
  de esa mesa. Tras reiniciar el API, una aprobación pendiente se pierde (el
  estado está guardado; reanudarlo desde la base queda pendiente).
- **Control:** `POST /imagine/:conversationId/factory/pause|resume|stop` y
  `/factory/limits {tokens?, usd?, minutes?}` (topes: 20 M tokens, 100 USD,
  600 min).
- **Una fábrica a la vez por persona** (como el motor anterior).
- Rollback: `IMAGINE_FACTORY=false`.


**Use your agent** (`IMAGINE_AGENT_CLIS=true`, off by default; design and
terms in `openspec/changes/use-your-agent/`). The person can have the roles
that build (architect, uxui, data, backend, frontend, native, integrations)
run in the coding-agent CLI they installed and signed in to in THEIR
computer, with their own subscription: Claude Code (`claude -p
--output-format stream-json`, edits allowed, publishing and secrets denied)
or Codex (`codex exec --json --sandbox workspace-write`); the review can go
to the other one. `runtime/cli-agents.ts` holds the commands and the JSON
adapters; `runtime/cli-runner.ts` launches the CLI in the background with the
brief in a file, follows its output (steps, tools, text in the Mesa), cuts it
off after 15 silent minutes or the task's time, reads a verifier's verdict
from `.factory/agent/<task>.verdict.json`, and closes the task with the same
`closeTask` as the tool loop (the runtime runs the checks). A CLI that is
missing, signed out, out of its plan's limits or failing ends as «El modelo
falló: …», so the task moves to the Roundtable models. Roundtable never
reads, copies or relays the agents' credentials: sign-in happens in the CLI
itself, and status comes from the CLI (`claude auth status --json`, `codex
login status`).

*Sessions, model per role and usage* (2026-12-13, ideas from
gentle-shell-gpui, MIT). **A correction resumes the agent's session:** the
CLI's session id (Claude Code `system/init` and `result.session_id`, Codex
`thread.started.thread_id`) is saved per line of work and agent in
`.factory/agent/<root>.<agent>.session.json` (root = the task id without the
scheduler's `.fix<n>`/`.r<n>`), and the next task of that line runs with
`claude --resume <id>` or `codex exec resume <id>` (sandbox and network as
`-c` overrides, since `exec resume` has no `--sandbox`/`-C`), so the agent
keeps what it already read and did. **Model and effort per role**
(`agentTuning`): architect and reviewer `--model opus --effort high`, the
other builders `--model sonnet --effort medium`; Codex keeps the model of its
own config and only gets `model_reasoning_effort` high/medium. A run that
fails before its first step (a session that is gone, a model the plan does
not offer) is launched once more fresh and on the CLI's defaults before it
counts as a model failure; if that fails the same way, the first error is
the one reported. **Usage:** tokens come from Claude Code's `result.usage`
(all turns of the run; cache reads × 0.1, writes × 1.25) and Codex's
`turn.completed.usage` (cached input × 0.1), the same weighting as the tool
loop, so they reach the run's token budget and the node's telemetry
(«3 min · 21 pasos · 1,2 M tokens»). They count as unpriced calls: the
person's plan pays, not Roundtable. Claude Code's list-price estimate
(`total_cost_usd`, cumulative over a resumed session) is reported per run in
a `task.agent` event as `costUsd` (this run's share). Not done yet: the plan's
limits (Claude Code emits `rate_limit_event` with its 5 h and 7 d windows),
the login-shell PATH for CLIs installed with nvm/fnm/mise, and caching the
status probe.

On desktop and single-owner self-host the computer is the
person's own machine («Esta máquina», `COMPUTER_BACKEND=host`,
`docker/computer/host.mjs`): the agents they already have installed and
signed in are listed. They appear in Settings → Providers as «Agentes de tu computadora», one switch each
(`FactoryAgentPrefs.enabled`, `GET /providers/agents`, `PUT /providers/agents/:id`);
the orchestrator decides the rest: the first agent on and signed in (Claude Code,
then Codex) takes the roles that build, a second one the review, everything else
stays with Roundtable models. Codex runs with
`-c sandbox_workspace_write.network_access=true` (outbound network), but its
sandbox still forbids opening ports (`listen EPERM`): a verifier agent is told
that this is its sandbox, never a finding nor a reason for `ok=false`, since
Roundtable runs the HTTP and browser checks itself (`cliRules`).

**One end-to-end run at a time.** Builders testing a fix and QA checking can
start the app on the same fixed ports (Playwright's `webServer`) and the
second fails with «port already used». Commands that look like e2e runs
(`playwright`, `cypress`, `e2e`) take a lock folder `.factory/e2e.lock`
(`oneE2eAtATime` in `runtime/paths.ts`: atomic `mkdir`, stale after ~15
min, released on exit, exit code kept), both in the runtime's command checks
and in the tool loop's `exec`; CLI agents get the same wrapper in their rules.
The live preview keeps the app on 5173/3000 while the team works, so the
conventions ask Playwright's `webServer` to start the app on other ports
(e.g. 5174/3101) with an isolated test database (a run failed with
«5173 is already used» against the preview).

**One live project per computer.** Every factory app uses the same ports
(web 5173, API 3000), so `createFactoryRun` first stops the servers other
factory projects left running (`stopOtherFactoryProjects`: their
`.factory/proc/*.pid` process groups, TERM then KILL). Without it a new
run's checks reached the previous app's API and «passed» against it.

## Fábrica: orquestador

Phase 1b of the factory redesign (Imagine as a multi-agent software factory
that works inside the user's computer): the orchestrator core, in `apps/api/src/imagine/factory/`. It is **not wired
into any route yet** (phase 3, behind `IMAGINE_FACTORY=true`); the v1 engine
above is untouched and is still what Imagine runs.

```
factory/
  types.ts                shared contracts (design §3, verbatim) + ToolId, RunContext, ApprovalRequest
  events.ts               imagine.factory.* event types (every event carries the whole state)
  orchestrator/
    roles.ts              the 18 RoleSpecs: phase, tools, independent, tier, one-line purpose
    planner.ts            one structured call → brief + team + task DAG; validation; one repair
    models.ts             model per task from the user's models; independent verifiers
    pool.ts               ModelPool over Auto (packages/router) + lib/select-provider
    calls.ts              structured calls (provider chatStructured; text+JSON fallback)
    evaluator.ts          evidence gates; independent verifier for review/screenshot
    budget.ts             tokens, estimated cost, time, steps, iterations; hard stop
    state.ts              FactoryState, recovery after restart, memory + Postgres stores
    scheduler.ts          FactoryOrchestrator: plan, parallel DAG, corrections, gate, approvals
```

**Contract with the runtime.** The orchestrator only knows
`AgentRunner.run(task, ctx)`. `ctx` (`RunContext`) carries the user, the
project dir (`/home/dev/imagine/<slug>/`), the `ComputerClient`, the model
chosen for the task, an `AbortSignal`, `emit`, `approve(request)` and
`budgetLeft()`. The runtime (phase 1a) implements the runner.

**Bounded visual review.** The screenshot judge fails a rubric line when the
problem is clear in the capture; sizes, spacing and contrast it can only
estimate from pixels fail only when obviously wrong (else they are notes).
On a task's last allowed correction round (`finalRound`) only blockers fail
(broken or cut layout, horizontal scroll, unreadable text, placeholder
content, blank or error screen, a requirement missing); polish becomes notes.
Without it the judge found one new detail per round and the frontend never
finished.

**Models by cost.** Each role has a tier. Heavy (`advanced`: Sonnet 5.5,
GPT-6.1 Sol), where quality decides the result: architect, uxui, backend,
frontend, reviewer (it found real bugs), plus the planner. Light (`light`,
cheapest first: Haiku 5.5, DeepSeek Flash, GPT-6 Luna) for writing and
checking work: product, qa (runs the tests), auditor, docs, devops and the
other support roles. A model that fails in a run is skipped by later tasks. `IMAGINE_FACTORY_MODELS=light` runs the whole factory (planner, roles,
verifiers) on light models only, cheapest first (`poolOrder`); the default
`balanced` uses each role's tier. Task token budgets are sized for a heavy model
(input $2/M): a cheaper model gets proportionally more tokens, up to 4×
(`budgetForModel`), so a task is bounded by about the same cost (a light
reviewer otherwise ran out of tokens for ~$0.08 before giving its verdict). The run's
`maxTokens` counts the same way (`weightedTokens`: each call's tokens ÷ the
factor of its own price per token), so a light-only run is bounded like a
heavy one by cost, not cut off at a third of the work.

**Planner.** One structured call (`chatStructured` of the provider adapter,
which already handles the ChatGPT/Codex «stream only» backend; plain text
parsed as JSON is the fallback, as in Council's vote) returns the brief, the
team (minimal set of roles, each with its reason) and the task contracts. The
schema has no optional fields (OpenAI strict mode). `validatePlan` checks:
unique ids, dependencies exist, no cycles, every task's role is on the team
and every team role has a task, an independent role never verifies a task of
its own role (and depends on something to verify), criteria present with
unique ids and a known evidence kind, per-task budgets within
`TASK_LIMITS` (80 steps, 400 k tokens, 30 min) and the sum of task tokens
within the run budget. An invalid plan gets ONE repair call with the list of
problems; still invalid → `PlanError` («No pude armar un plan válido…»).
`release` tasks always need a `publish` approval.

**Models.** Each role is routed by Auto over the user's own models
(`route()` with the role's task type and the user's routing scope, then
`selectAllConfiguredProviders`). `advanced` roles are routed by their own
task type (coding, reasoning…); `light` roles as `assistant` work (Auto's
cheaper, faster bar). Independent verifiers (qa, security, performance,
reviewer, auditor) take the first candidate from another **provider** than
the builders of what they verify (looking through other verifiers), else
another **model**, else the same one; the choice records which
(`independence: provider | model | none`).

**Model ladder** (`orchestrator/ladder.ts`, `ladder-log.ts`; idea credit:
[Reactobus/claude-orchestra](https://github.com/Reactobus/claude-orchestra),
MIT, made provider-agnostic). For each role's task type the pool builds a
ladder from the person's connected models, whatever the provider: models
from weakest to strongest by the router's strength for that work
(`model-strengths.ts`; near-ties: cheaper first, or orchestra's money/time
rule when the person has history: at least 30 % cheaper and at most 25 %
slower wins, under 15 % the faster wins, in between the faster only when it
saves over 30 min), each split into up to three of its effort levels
(`effort-catalog.ts`; low, the default, the top), at most 15 steps (the top
is kept). `light` roles start at the bottom; the others on the first model
that clears the router's quality bar (its default effort). A **correction
climbs one step** and records why (`climbed: review | checks | stuck |
failed`); a rejected review climbs the builder's fix; the re-review moves off
the fix's model if the climb landed on it; nothing climbs past the top or
down within a run. Agent CLIs have their own ladders (Claude Code: sonnet
medium → sonnet high → opus high; Codex: effort medium → high); deep roles
(architect, reviewer) start on top. The effort reaches the model as the
provider's options (`getModelEffortOptions`, merged into the handle's own;
Anthropic thinking gets room above its budget and no custom temperature) or
as the CLI's `--model` / `--effort`. Every attempt is logged in
`ImagineLadderAttempt` (role, step, model, effort, outcome, tokens, estimated
cost, time; anonymous when the account is deleted). **Learning:** each
role's start moves one step after three lines of work in a row ended the same
way (accepted without climbing: down; had to climb or never passed: up),
within ±3 of its base; provider errors and open lines don't count. The graph
node shows «Escalón n de m» and, after a climb, why.

**Scheduler.** Ready tasks (all dependencies `done` or `skipped`) run in
parallel, at most 3 at a time (`concurrency`). Delivery tasks (devops, docs,
release) also wait for the **quality gate**: every verification task (qa,
security, performance, reviewer) passed. The auditor is the final check and
is not part of the gate. A failed task gets a **correction** for the owner
of the failure: a builder's own role (`<id>.fix<n>`, same contract plus the
findings), or, when a verifier fails, a fix for each builder it verified and
a re-verification on the same independent model (`<id>.r<n>`); dependents are
rewired to the new tasks. At most `maxCorrectionRounds` (default 2) per
lineage; after that the task stays failed, its dependents are `blocked` and,
for a verification task, the gate fails and the run ends `failed` with the
reason. `AbortSignal` cancels (running tasks are aborted); `pause()` holds new
starts, `resume()` continues.

**Evaluator.** A task advances only when every acceptance criterion has `ok`
evidence of its kind. `command`, `http` and `file` use the runner's evidence.
`review` and `screenshot` are judged by an independent verifier call on a
model that did not build the work; it receives the contract and the evidence
(and the captures), never the builder's conversation or summary. Screenshots
use a fixed rubric: hierarchy, spacing, contrast, empty/loading/error states,
responsive. A missing capture, a missing verdict or a verifier error fails the
criterion.

**Budget.** Per run: tokens (3 M), estimated cost (USD 15, models.dev prices
like the run receipt; calls with an unknown price count tokens only and are
counted), working time (120 min; waiting for an approval does not count),
agent steps (1 500) and iterations (80: task attempts, corrections and
verifier calls). Any limit is a hard stop: running tasks are aborted and go
back to pending, no new task starts, and the run ends `budget_exhausted` with
«Presupuesto agotado: …». `raiseLimits()` lets the person continue from there.
No payment code: what the person pays is still accounted by the billing
module per model call.

**Approvals.** Publish, deploy, destructive and secret steps never run
without a yes. A planned approval (`release`, or a task the planner marked)
puts the task in `awaiting_approval` before it starts; a step the runtime
asks for mid-task (`ctx.approve`) resolves `false`, the runner returns
`blocked`, and the task waits. When nothing else can run, the run **ends**
`awaiting_approval` (event `imagine.factory.waiting`) instead of acting.
`decide(id, yes)` then `run()` again: approved → the task runs (and
`ctx.approve` for that task and kind resolves `true`); declined → `skipped`.

**State and checkpoints.** `FactoryState` holds the request, plan, tasks
(contract, status, attempts, round, model, verifier, evidence, git
checkpoint, usage), gate, approvals and budget. It is saved after every
transition (in order; a failed save is not silenced: `run()` rejects) to
`ImagineFactoryState` (one JSON row per `ImagineRun`, migration
`20261114050000_imagine_factory_state`, create-only). After an API restart
`FactoryOrchestrator.load(runId, userId)` restores it: tasks that were
running go back to pending (they run again from their git checkpoint);
finished tasks, the plan and the model choices are kept, so no work is
repeated. Loads are scoped by owner.

**Events.** `imagine.factory.state | planning | plan | task | evidence |
correction | gate | approval | agent | paused | resumed | waiting | done |
failed | stopped | budget`, each with the whole `state` snapshot and a growing
`revision`, like the v1 engine's `emit`: a client that re-attaches redraws
from the last event alone.

**Tests** (fake `AgentRunner`, mocked model calls; `orchestrator/*.test.ts`):
DAG validation and repair, parallelism and the cap, dependencies and
blocking, the correction loop and its limit, verifier corrections, the
gate, independent verifier models, budget stops (tokens, time mid-task) and
continuing, resume after a restart, approval wait (planned, mid-task,
declined), cancellation, pause/resume, event snapshots, save failures.

Not in 1b: role prompts and the visual rubric's tuning (phase 2), the
runtime (1a), the routes and the Mesa UI (phases 2–3).

## Fábrica: runtime

Phase 1a: the agent runtime that runs ONE task of the factory inside the
user's computer, in `apps/api/src/imagine/factory/runtime/`, plus the live
preview route. Like the orchestrator it is **not wired into Imagine yet**
(phase 3, `IMAGINE_FACTORY=true`); the v1 engine is untouched. The shared
contracts are `factory/types.ts` (owned with the orchestrator); runtime-only
types are in `runtime/contracts.ts`.

```
factory/runtime/
  runner.ts        createAgentRunner(opts): AgentRunner — one task = one streamText tool loop
  tools.ts         createFactoryTools({ ctx, task, … }): the role's tools, guarded
  project-ops.ts   createProjectOps(…): every computer operation (exec/files/procs/git/preview/capture)
  paths.ts         confinement to /home/dev/imagine/<slug>/
  policy.ts        classifyCommand(): what needs a person's yes (ApprovalKind)
  checks.ts        where each criterion's check comes from (contract text, else declare_checks)
  evidence.ts      runs the checks itself → Evidence[]
  screenshots.ts   loadScreenshot / screenshotLoader (the evaluator's loadImage)
  model.ts         poolModelResolver(pool), runModelFromSelected(selected)
  contracts.ts     RunModel, AcceptanceCheck, RunEvent, BudgetStop
factory/live-preview.ts   live preview of a project's port for the Mesa
```

**Everything through `ComputerClient`.** Tools only call `exec`, `readFile`,
`writeFile`, `listDir` and `preview(port)`, so they behave the same on the
self-host computer service and on Fly; nothing runs on the API host. Paths
are relative to the project dir (`/home/dev/imagine/<slug>/`); `..`, `~`,
NUL and absolute paths outside it are refused before any call, and writes
into `.git/` are refused (checkpoints belong to git).

**Tools** (AI SDK `tool()` + zod): `fs_read` (line ranges), `fs_write`,
`fs_edit` (exact string, unique unless `replace_all`), `fs_list`, `exec`
(`bash -lc` in the project, 120 s default / 600 s max, 64 KB kept, the model
sees the last 8 000 characters), `proc_start` / `proc_stop` / `proc_logs`,
`git_checkpoint` / `git_diff`, `preview_fetch` (GET/HEAD/POST/PUT/PATCH/DELETE
to a port, as the preview sees it), `preview_screenshot`, `ask_human`, plus
`declare_checks` whenever the task has runnable criteria. A task gets only its
role's tools (`orchestrator/roles.ts`); `guardToolSet` adds the repeat guard
and per-tool timeouts (exec 630 s, proc_start 6 min, capture 2 min, git 90 s,
others 60 s).

**Background processes.** `exec` is one-shot, so servers use `proc_start`:
`HOST=0.0.0.0 PORT=<port> setsid nohup bash -lc '<cmd>' >> .factory/proc/<name>.log 2>&1 < /dev/null &`,
pid in `.factory/proc/<name>.pid`. `setsid` gives the process its own
session, so the exec's timeout (which kills the command's process group) does
not take it down, and `proc_stop` kills the whole group (TERM, 5 s, KILL).
`HOST=0.0.0.0` matters: the self-host preview reaches the computer by its
network address, not loopback. With `port`, `proc_start` waits until the port
answers through `ComputerClient.preview` (502 `preview_unreachable` = not
yet). Zombies are reaped by the computer's init (`Init: true` on self-host,
Fly's init on Fly).

**Approvals.** `classifyCommand` (heuristic; isolation is the real boundary):
deleting outside the project or `mkfs`/`dd`/`shred` → `destructive`; `.env`,
`printenv`, `~/.ssh`, `/proc/*/environ`, credential files, and connecting to
private / link-local / metadata addresses → `secret`; `npm publish`, `git
push`, `gh release` → `publish`; `vercel`, `netlify deploy`, `fly deploy`,
`docker push`, `kubectl apply`, `scp user@host:` → `deploy`. `fs_read` of a
secret file (not `.env.example`) also asks. Only real uses count: a network
tool or `printenv`/`env` in command position (not a word in a string), an env
file being READ (`cat`, `grep`, `source`, `<`, `--env-file`, `open('.env')`),
not named; `printenv NAME` only for secret-looking names; the text of a
heredoc that only writes a file (`cat > f <<EOF`, `tee`) is ignored, one fed
to an interpreter is checked. A `secret` match is first REFUSED with other
ways to do it (ports: `ss -ltnp`; names: `.env.example`) and nothing runs;
only the same call again asks the person, so one incidental read does not
stop the run. `ctx.approve` resolves true only
when the person already said yes; otherwise the request is recorded, the tool
answers «approval pending, stop», the loop stops at once, the work so far is
checkpointed and the task ends `blocked` (the orchestrator re-runs it after
the yes). `ask_human` has no live answer: it emits `task.question` and the
agent goes on with a default it names in its summary.

**The loop** (`runner.ts`). `streamText` (always streamed, so the
ChatGPT/Codex stream-only backend works; the provider's own options such as
`store: false` come with the model), `instructions` = runtime rules + the
role prompt (`opts.instructions`, phase 2), one user message with the brief
(task, inputs, deliverables, criteria). Stops on: `task.budget.maxSteps`,
`maxTokens` (summed step usage), `maxMinutes` (timer), the run's
`budgetLeft()` (each step), a pending approval, or `ctx.signal`. The model is
resolved from `ctx.model` (`{ provider, modelId }`) by `opts.resolveModel`;
production uses `poolModelResolver(pool)` over the orchestrator's
`userModelPool`, which needs the provider plugin's new optional
`languageModel()` (`packages/sdk` + the four adapters). Progress goes through
`ctx.emit` (`task.started | step | text | tool.call | tool.result | approval |
question | budget | evidence | checkpoint | finished`).

**Stalled models.** A model call that sends nothing for 3 minutes while no
tool is running (`MODEL_STALL_MS`; tools such as a long `npm install` do not
count) is cut off and reported as «El modelo falló: no respondió…», so the
orchestrator switches model (a Haiku call once hung 26 minutes).

**Compact history** (`compact.ts`). Each step resends the whole history, so
before every step (`prepareStep`) the brief and the last 8 messages stay
whole and older tool payloads longer than 1 500 characters (files read,
command output, the `content` an agent wrote) become a short note saying
they can be read again. Without it a frontend task spent its 400 k tokens
before starting its server. Anthropic models are the exception: their
thinking blocks are bound to the exact history before them, so editing an
earlier message makes the next call fail («Invalid signature in thinking
block»). For them the history stays append-only and the server clears old
tool uses instead (`contextManagement: clear_tool_uses_20250919`, from 60 k
input tokens, keeps the last 6, inputs cleared too; `contextPlan`). Anthropic
loops also turn on automatic prompt caching (`cacheControl`). Task budgets
count input weighted by its cost (`effectiveInputTokens`: cache reads × 0.1,
writes × 1.25), so a history reread from cache does not spend a task's
tokens ten times faster than it costs. Commands run with `NO_COLOR`/`CI` and their
output is stripped of terminal codes.

**Evidence, not words.** After the loop the runtime runs each criterion's
check in the computer itself: `command` exits 0 (a sensitive check command is
refused unrun), `http` status 2xx (or the exact one) and an optional body
substring, `file` exists and matches, `screenshot` captured (judging it is
the orchestrator's verifier). `review` is left to the orchestrator. Where the
check comes from: the planner's spec in backticks in the criterion text
(`` `npm test` sale con 0 ``, `` `GET :3000/api/health` responde 200 con `ok` ``,
`` `src/tokens.css` contiene `--color-primary` ``, `` captura de `:5173/` en
móvil ``), else the agent's `declare_checks` (refused when trivial: `true`,
`echo`, `… || true`). The detail starts with `[contrato]` or `[declarada por
el agente]`. No check → the criterion fails. Status: `done` when every
runnable criterion passed (or there were none and the loop ended cleanly),
`failed` when one failed, the model failed or the budget ran out, `blocked`
when stopped, waiting for an approval, or the computer / model / budget is
unavailable at the start. Then `git_checkpoint` (init if needed, `.factory/`
and `node_modules/` excluded via `.git/info/exclude`) → `checkpoint`.

**Screenshots.** Headless Chromium inside the computer: the box image
(`docker/computer/box`, also the base of the Fly image) now installs
`chromium`, `fonts-liberation` and `fonts-noto-color-emoji`. The capture is
`chromium --headless=new --no-sandbox --window-size=1280,800|390,844 --virtual-time-budget=8000 --screenshot=… http://127.0.0.1:<port><path>`
with a throwaway profile in `/tmp`, saved as
`/home/dev/imagine/<slug>/.factory/shots/<name>-<desktop|mobile>.png`; the
evidence's `artifact` is that absolute path. The browser service
(`docker/browser`) was not used: it refuses private addresses by design and
runs on another box, so it cannot reach a computer. `loadScreenshot(computer,
userId, path)` reads a capture back (only PNGs under a project's
`.factory/shots/`); `screenshotLoader(computer, userId)` is the evaluator's
`loadImage`. Verified against the real image (2026-11-14, read-only root,
`HTTP(S)_PROXY` set): server start → `preview_fetch` POST → mobile capture →
checkpoint → diff → stop. **Needs the computer image rebuilt**
(docs/computer.md, «Running it»; Fly: rebuild the box and the Fly image);
without it a capture answers `screenshot_unavailable`.

**Live preview for the Mesa** (`factory/live-preview.ts`; needs
`IMAGINE_FACTORY=true` and `IMAGINE_ENABLED=true`, else 404):

| Route | What |
|---|---|
| `POST /imagine/factory/live { slug, port }` (Bearer) | `{ path: "/imagine/live/<token>/", expiresAt }`; 501 without a computer |
| `* /imagine/live/<token>/<path>` | the app's server on that port (GET, HEAD, POST, PUT, PATCH, DELETE; OPTIONS preflight) |

The token is `<exp>.<port>.<slug>.<user>.<HMAC>` (JWT_SECRET, domain
`imagine-live:v1`), valid 1 h, minted only for the caller's own user; the
proxy calls `ComputerClient.preview(<that user>, <that port>)` only, so no
other user's computer or other port can be named. Forged or expired → 404;
`..` → 400. Same sandbox as the Imagine preview: CSP `sandbox` without
`allow-same-origin` (opaque origin: no cookies, storage or API calls as the
user), `connect-src 'self'` so the frontend can call its backend through the
same prefix, `Access-Control-Allow-Origin: *` (never credentials), upstream
headers by allowlist (no `Set-Cookie`, CORS or CSP of the app), request
bodies ≤ 1 MB, answers ≤ 20 MB, root-absolute redirects rewritten to stay
under the prefix. Mounted before helmet and the JSON parser (raw bodies).
Limits: the app is served under a path prefix, so it must use **relative
URLs** (Vite `base: './'`, `fetch('api/items')`); WebSockets (hot reload) are
not relayed. To relay POST bodies, `ComputerClient.preview` now forwards a
body (self and Fly) and the Fly agent relays every method (it relayed only
GET).

**Tests** (fake `ComputerClient` in `runtime/__fixtures__/fake-computer.ts`,
mocked model `MockLanguageModelV4`): `runtime/tools.test.ts` (path
confinement, permissions per role, approvals, the policy table, process
lifecycle, declare_checks), `runtime/runner.test.ts` (write a file + start a
server + `http` evidence, the model's word not enough, step / token / global
budget, abort, pending approval and re-run, wake, unavailable model, model
failure, declared checks, evidence kinds, checks from text, screenshots read
back), `live-preview.test.ts`, and the Fly agent's POST relay
(`docker/computer/fly/agent.test.mjs`).

Not in 1a: role prompts (phase 2; the planner prompt should ask for the
backtick specs above), wiring the runner into the orchestrator and the Mesa
UI for the live preview (phases 2–3), a live answer channel for `ask_human`,
WebSocket relay.

## Fábrica: roles y diseño

Phase 2a: what makes the factory's agents good, especially at design (the
owner's complaint: «webs feas y simples»). Code in
`apps/api/src/imagine/factory/roles/` and `factory/kinds.ts`.

```
factory/roles/
  instructions.ts   ROLE_BRIEFS (18 roles) + roleInstructions(task, role, { kind? })
  design.ts         direction process, design-system spec, craft floor, refusals, VISUAL_RUBRIC
  conventions.ts    PORTS, PATHS, PROJECT_CONVENTIONS, TOOL_GUIDE (shared by planner, roles, kinds)
factory/kinds.ts    FACTORY_KINDS: default team, stack, criteria templates per project kind
```

**How the instructions reach the model.** `createAgentRunner({ instructions })`
appends `instructions(task, role)` to the runtime's base rules
(`RUNTIME_RULES`). `production.ts` passes `roleInstructions` by default
(`input.instructions ?? roleInstructions`); `createRoleInstructions({ kind })`
adds the project kind's section. Each role's text has: mission, boundaries,
how it works (in order), a tool guide filtered to the role's own tools (files,
`exec`, `proc_start` for servers, `preview_fetch` / `preview_screenshot`,
`git_checkpoint` at milestones, `ask_human`), «Done means» (every criterion with
evidence the runtime checks; never claim success it has not seen), the
hand-off (files in the repo: `docs/product.md`, `docs/requirements.md`,
`contracts/openapi.yaml`, `docs/decisions.md`, `design/system.md`,
`web/src/styles/tokens.css`, `e2e/`, `README.md`, `docs/reports/*.md`), the
project conventions, the kind, a correction section on `.fix<n>` tasks, and
the language rule (the person's language, neutral «tú»; code and design-doc
headings in English).

**Conventions** (so parallel agents fit together): `web/` (Vite + React +
TS) on port 5173, `api/` (Node + TS, Express or Hono) on port 3000, `/api`
proxied by Vite in `server.proxy` and `preview.proxy`; the live preview is one
port under a path prefix without WebSockets, so `base: './'`, the **built**
app served by `vite preview`, relative URLs (`fetch('api/items')`), hash
routing; `GET /api/health` → `{"ok":true}`; SQLite via `node:sqlite`;
@fontsource fonts and lucide icons (never emoji); Vitest + Playwright with the
computer's Chromium (`/usr/bin/chromium`, no `playwright install`).

**Independent verifiers** (qa, security, performance, reviewer, auditor) get
an adversarial stance: assume it is broken, judge only from the contract and
evidence they produced, no evidence = fail, never loosen a test, findings
with severity, location and fix. They record each `review` criterion with the
new runtime tool **`record_verdict`** (`{ criterionId, ok, summary, findings[] }`;
`ok` with a blocker/major finding is refused). The runner turns verdicts into
`review` evidence (`[veredicto de <role>] …`; no verdict → failing evidence),
so a failed review fails the task and its findings become the builders'
corrections; the orchestrator's judge still checks the verdict. Before this,
a verifier's judgement lived only in its summary, which nobody downstream
reads.

**Design.** uxui chooses a direction before any token: the surface's mode
(Persuade, Operate, Read, Experience), the usage scene (light or dark from it,
not from the category), the category's rut and the generic AI looks
(`GENERIC_LOOKS`: purple/blue gradient SaaS, cream + serif + terracotta,
near-black + neon, editorial hairlines, glass), three candidates from the
audience's world, a color strategy, a real font pairing (not the overused
faces), and one signature moment. It writes `design/system.md` (Direction,
Color with measured contrast, Type scale, Space and layout, Shape and depth,
Motion, Components with every state, States with real copy, Responsive rules,
Voice, Accessibility), `tokens.css` (light + dark, type scale, spacing,
radii, shadows, motion, measure) and `base.css` (every browser default
themed). frontend implements it through `var()` only, builds every
loading/empty/error state, and reviews its own desktop and mobile captures
(two rounds at most) against the craft floor, the refusal list and the rubric.
With a model that has the `vision` feature, `preview_screenshot` now returns
the capture as an image (`toModelOutput`), so the agent actually sees it; other
models get the path and are told to measure (overflow at 390 px, contrast).

**Visual rubric** (`VISUAL_RUBRIC` → `SCREENSHOT_RUBRIC`, one PASS/FAIL line
each; any FAIL fails the criterion): hierarchy (no hierarchy, competing
primaries), layout (centered-everything, hero + three icon cards, cards in
cards), distinctiveness (default purple/indigo gradients, gradient text, glass,
template looks), typography, contrast (light gray on white, gray on color),
spacing, icons (emoji or Unicode as icons), content (lorem ipsum, «undefined»),
states, responsive (horizontal scroll, overlap, shrunk desktop, tiny targets),
polish (mixed radii, harsh shadows, unthemed controls). The judge prompt is
strict: a generic-looking capture fails `distinctiveness` even when nothing is
broken.

**Planner.** The prompt (English; titles and criteria in the request's
language) asks for the minimal team, `contracts/openapi.yaml` first, frontend
and backend in parallel (frontend depends on architect + uxui, never on
backend), the conventions above, and a backtick spec in every runnable
criterion (`` `cd api && npm test` sale con 0 ``, `` `GET :3000/api/health`
responde 200 con `ok` ``, `` `web/src/styles/tokens.css` contiene
`--color-primary` ``, `` captura de `:5173/` en móvil ``). When the kind is
known, the user message carries its team, stack and criteria templates.
`validatePlan` now also rejects a command/http/file/screenshot criterion that
`checkFromText` cannot parse and a `review` criterion on a builder (only
independent verifiers can produce review evidence); both go to the one repair.

**Kinds** (`FACTORY_KINDS`; the v1 `kinds.json` is unchanged):

| Kind | Default team | Stack |
|---|---|---|
| `landing` | product, uxui, frontend, qa, auditor | Vite + React + TS |
| `webapp` | product, architect, uxui, backend, frontend, qa, reviewer, auditor | + Node/Express or Hono, SQLite |
| `dashboard` | + data | + Observable Plot or Recharts |
| `api` | product, architect, backend, qa, security, reviewer, docs, auditor | Node + TS, SQLite |
| `cli` | product, architect, backend, qa, reviewer, docs, auditor | Node + TS, commander |
| `native` | product, architect, uxui, frontend, native, qa, reviewer, auditor | installable PWA; Capacitor/Electron config only on request |
| `game` | product, uxui, frontend, qa, auditor | Vite + TS + Canvas 2D (Phaser when heavy) |
| `data-ai` | webapp team + data, integrations, security | provider called only from the backend, mock without a key |

Each kind's criteria templates use the backtick specs; a test builds a plan
from every kind's defaults and runs it through `validatePlan`.

**Registry changes.** product gains `fs_write`/`fs_edit` (writes
`docs/product.md`) and release gains `fs_read`/`fs_list`/`fs_write`/`fs_edit`
(writes `CHANGELOG.md`): tasks only hand work on through the repository, so a
role that cannot write loses what it decided. `RunModel.vision` comes from the
model's `vision` feature.

**Tests**: `roles/roles.test.ts` (every role has complete instructions,
verifiers adversarial and builders not, tool guide per role, hand-off files,
uxui and frontend design content, correction section, no internal names; the
rubric covers the listed failures and reaches the judge; kinds' teams valid,
templates parseable, a plan from each kind validates; detection),
`runtime/verdict.test.ts` (instructions reach the model, verdicts as
evidence, refused ok-with-blocker, missing verdict fails, builders never get
`record_verdict`, vision vs non-vision captures), and new planner tests
(prompt shape, specs parse, kind templates, validation, repair).

Not in 2a: detecting the kind in the Imagine route (`createFactoryRun` still
passes `kind: null`; `detectFactoryKind` and `createRoleInstructions({ kind })`
are ready), the Mesa UI for the team and the graph, tuning the prompts
against real runs.

## Fábrica: la Mesa

**The living graph (2026-11-18).** The board holds ONE block,
`FactoryGraph`: a dotted canvas with one column per stage after «Pedido»,
one node per task (its title without «Corregir:», who does it: Claude Code,
Codex or none for our models) and curves to what each task waits on,
measured from where the nodes land (columns on a wide screen, rows on a
phone). Node states: done (green, «Listo tras N correcciones»), live (glows,
a 3×3 dot loader whose rhythm follows the agent's action, and what it is
doing now from `imagine.factory.agent`: «Escribiendo `useTasks.ts`»), found
(amber: a verifier's problems, a reviewer's findings or a tester's failing
checks), waiting (amber: «Espera tu aprobación»), failed, next (dashed).
Live edges flow (animated dashes); still under reduced motion. Its panel
shows the app live, or the picked node's criteria in plain words
(`humanCriterion`: «Compila sin errores», «La app abre», «Se ve bien en el
teléfono»). The thread (`FactoryThread`) tells the story in bubbles: the
team, «Revisión encontró 3 problemas:» with the list, «Frontend y Backend ya
están corrigiendo», «Acción requerida» with the approval inline, the outcome
and «En curso · N de M» with Pausar. No team card, budget meters, folded DAG
or retry chains; the mode is named once, in the strip.

The canvas is React Flow (`@xyflow/react`, pinned 12.12.0, MIT): pan, zoom
buttons (the wheel scrolls the page), a minimap colored by node state, stage
labels as non-selectable nodes, and a badge «Plan revisado · N tareas» (or
«El plan tiene un ciclo» when the dependencies loop: `hasCycle`). Each node
carries its telemetry once it has run («3 min · 21 pasos», from the task's
`startedAt`/`endedAt`/`steps`). Layout notes: the width is read before the
first paint (`useLayoutEffect`) so a phone never starts in columns; the view
refits when the plan grows or the canvas resizes (the board opens narrow);
React Flow's measured sizes are fed back through `onNodesChange` (the minimap
only draws measured nodes) and dropped when the layout turns, so handles are
measured again. jsdom has no `ResizeObserver`/`DOMMatrixReadOnly` (shims in
`src/test/setup.ts`) and d3-zoom's mousedown needs a real window: tests pick
a node with a plain click.

Phase 2b: the factory's UI in the Mesa (`apps/web`), shown only for
`imagine.factory.*` events or a saved factory reply; v1 runs keep their own
cards. Same grammar as the board («Columna + tarjetas»): the prose in the
spine, results as cards. Show, don't explain.

```
lib/imagine-factory.ts          parse FactoryState, revisions, lineages, stages, team status, budget, API calls
lib/imagine-factory-actions.ts  FactoryActionsContext (ChatPage provides the mesa's controls)
components/imagine/FactoryCards.tsx   approvals, Presupuesto agotado, App en vivo, sin computadora
components/imagine/FactoryGraph.tsx   Living graph (React Flow): stages, nodes, live action, panel
components/imagine/FactoryThread.tsx  The story in bubbles (team, findings, fixes, approvals, outcome)
styles/imagine-factory.css
dev-preview/fixtures-factory.ts
```

**Events.** `imagine.factory.*` arrive through the Imagine stream handler
(`useChatStreamHandlers`, `onImagineEvent`). Each carries the whole state; the
message keeps the newest `revision` and ignores older or repeated ones
(`applyFactoryEvent`), so a re-attach draws the same thing from the first
event. `imagine.factory.saved` names the saved reply. On reload the loader
reads `Message.imagine = { kind: 'factory', state }` (v1 replies have no
`kind` and keep the v1 UI). The app's port is not in `FactoryState`: it is
taken from the runtime's `proc_start` call (`imagine.factory.agent`,
`task.tool.call` with `input.port`) and kept across snapshots of the live
stream; a reload of a finished run has no port, so no live card.

**Cards** (spans: Equipo and Plan full width, App en vivo 2, approvals 1):
- *Equipo:* one avatar per chosen role (initial in the voice of its stage),
  a short name («Producto», «Arquitectura», «Diseño», «Frontend»…) and one
  word of status (Espera / Trabajando / Listo / Falló / Bloqueado) derived
  from the role's current tasks; the router's reason on hover, focus or tap.
  Tokens and time meters under it; «Pausar / Reanudar» while it runs.
- *Plan:* stages Descubrimiento → Diseño → Construcción → Verificación →
  «¿Cumple los criterios de calidad?» (No: corregir y volver a probar · N
  vueltas / Sí: aprobar la entrega) → Entrega. Tasks of a stage that run in
  parallel sit side by side (a task waiting on another of its stage goes to
  the next row); on a phone it is one column. Each task: role, status,
  criteria as marks (✓ ✗ ○, «2/3»); open it for the evidence (end of the
  command output, HTTP answer, capture thumbnail when the artifact is a URL).
  A correction (`correctionOf`) is a retry chip in the same node («Primera
  vez → Corrección 1»), each chip opens that attempt's evidence.
- *Aprobaciones:* one card per pending approval (what will happen, the
  command, the task), «Aprobar» / «Rechazar».
- *Presupuesto agotado:* the reason and «Ampliar a … y seguir» (×1.5).
- *App en vivo:* `POST /imagine/factory/live {slug, port}` (slug = last
  folder of `projectDir`), sandboxed frame without `allow-same-origin`,
  desktop / mobile width, «Abrir en otra pestaña»; a fresh URL is requested
  two minutes before it expires.
- `turn.error` with `code: IMAGINE_NO_COMPUTER` shows a card with a link to
  Ajustes → Computadora instead of the generic error.

**Controls** (`/chat/imagine/:conversationId/factory/…`): `decide
{approvalId, approved}` (when the run was waiting, the web re-attaches to the
new stream), `pause`, `resume`, `limits {tokens, minutes}`. Stop is the
composer's «Detener».

**Preview:** `preview.html?route=/c/demo-imagine-factory` (team of 8, mid-run
re-attached, QA failed once and its correction round, evidence, the app live,
a destructive approval; the stream also sends an older revision that must be
ignored) and `?route=/c/demo-imagine-factory-spent` (presupuesto agotado,
saved shape).

## Rollback

- **Fábrica, la Mesa (`wf/imagine-factory-ui`):** revert its commits. Web
  only, no migration; factory replies then render as a plain Imagine reply.
- **Fábrica, roles y diseño (`wf/imagine-roles`):** revert its commits. No
  migration. Without it the runner gets no role instructions (base rules
  only), `record_verdict` disappears and the planner accepts criteria
  without specs again.
- **Fábrica, runtime (`wf/imagine-runtime`):** revert its commits. No
  migration. The computer image change is additive (Chromium + fonts); the
  previous image keeps working (captures answer `screenshot_unavailable`).
  The Fly agent change only adds methods to `/preview`; redeploying the
  previous agent image restores GET-only previews.
- **Fábrica, orquestador (`wf/imagine-orchestrator`):** revert its commits;
  nothing calls it yet. Migration `20261114050000_imagine_factory_state` is
  create-only and can stay; to drop it (deletes the factory runs' state):
  `DROP TABLE "ImagineFactoryState";` (verified on a clean database).
- **v1.1 (`wf/imagine-v11`):** revert its commits. Migration
  `20261113020000_imagine_checks` is create-only (nullable `ImagineVersion.checks`,
  `ImagineVersion.digest` + index, `ImagineProject.notWorkingStreak` /
  `decideForMe` with defaults, nullable `ImagineProject.asks`) and can stay after a
  code revert (v1 ignores the columns). To drop it:
  `DROP INDEX "ImagineVersion_projectId_digest_idx"; ALTER TABLE "ImagineVersion" DROP COLUMN "checks", DROP COLUMN "digest"; ALTER TABLE "ImagineProject" DROP COLUMN "notWorkingStreak", DROP COLUMN "decideForMe", DROP COLUMN "asks";`
  Saved v1.1 states keep extra fields that v1 ignores.
- **Code:** revert the commit range on `wf/ds-app-imagine`. With the flag off
  (the default) nothing is reachable anyway: every Imagine route is a 404 and
  the mode is hidden.
- **Data:** migration `20261112000000_imagine_projects` is create-only (three
  tables + nullable `Message.imagine`); it can stay after a code revert. To drop
  it (deletes every Imagine project):
  `DROP TABLE "ImagineRun"; DROP TABLE "ImagineVersion"; DROP TABLE "ImagineProject"; ALTER TABLE "Message" DROP COLUMN "imagine";`
  (verified on a clean database together with all migrations).
- **Published apps:** unset `IMAGINE_ENABLED` (all preview / published routes
  404 immediately) or `/unpublish` per project; remove the wildcard vhost if it
  was added.

## v2: server-side code (design, not built)

Non-static stacks (an API, a database, `npm install`, a build step) need real
execution, isolated per project:

- **Runtime:** one microVM per project run (Firecracker / Cloud Hypervisor, or
  gVisor containers as a lighter tier), from a minimal image with Node / Python
  and no host mounts; rootless; read-only base, a per-project writable overlay;
  CPU / memory / disk / process limits and a wall-clock budget per command.
- **Network:** default-deny egress through a proxy that allows only the
  package registries (npm, PyPI) during install and nothing private (no
  link-local, RFC 1918, metadata or the instance's own services); DNS pinned to
  the proxy. No secrets in the VM; user-provided env values only for the app.
- **Agent tools:** Construye and Revisa get `run(command)` / `read_logs` /
  `http_get(path)` against their VM (never the host), with outputs truncated and
  every command logged on the run.
- **Preview / publish:** the VM's HTTP port behind a per-project reverse proxy
  on the user-apps domain, idle-stopped (scale to zero) and woken on request;
  published = a frozen image of a version, rebuilt on publish.
- **Where it runs (built, off):** the user's cloud computer
  ([computer.md](computer.md)) already provides the isolated runtime, the
  filtered egress and the preview port; `apps/api/src/imagine/computer-tool.ts`
  defines the `computer_run` tool for Construye / Revisa, offered only with
  `IMAGINE_COMPUTER_TOOL=true` and not wired into the v1 engine.
- **Accounting:** none by time. Server code runs on the user's own computer
  (cloud: their plan's vCPU / RAM / disk; the computer sleeps when idle and
  wakes on use; it is created only for a verified email), so the limit is
  those resources, never minutes. `computer_run` wakes it through
  `wakeComputer`, so it inherits every gate (plan, email, capacity).
