# Auto — model routing

«Auto» picks the model for each single-mode turn (and seeds Mixin/Council
candidates). It is **deterministic and explainable**: no extra model call, and
every decision carries a reason the UI can show.

Code: `packages/router/src/` — `task-classifier.ts` (what the request is),
`model-strengths.ts` (what each model is good at), `orchestrator.ts`
(`route()`: filters + optimisation + reason), `learning.ts` (usage-based
adjustment). API wiring: `apps/api/src/lib/auto-routing.ts`,
`apps/api/src/services/router-learning.ts`.

## 1. Task type

`classifyTask()` reads only the **last user message** (earlier turns would keep
a conversation "hard" forever), its attachments and a leading `/skill`
command. Cues are ES + EN, accent-insensitive. Each cue adds weight to a type;
the heaviest is the primary type, other types with weight ≥ 2 are secondary
(max 2). No cue → `chat`.

| Type | Example cues |
| --- | --- |
| `chat` | «hola», «gracias», short questions with no other cue |
| `writing` | ensayo, informe, presentación, essay, report; «redacta/escribe» + correo/carta/post; APA/MLA |
| `documents` | a production verb + a format: «hazme … en PDF», «crea un Excel», `/docx` `/pdf` `/pptx` `/xlsx` |
| `coding` | code fences, código, función, bug, Python, SQL, React…; `/code-review` |
| `reasoning` | demuestra, teorema, ecuación, calcula, probabilidad, «por qué», compara; arithmetic |
| `research` | investiga, busca en internet, fuentes, últimas noticias; `/deep-research` |
| `data` | «analiza los datos», CSV, dataset, estadística, gráfico, pandas; `/data-analysis` |
| `vision` | image / PDF / file attachments |
| `assistant` | agenda, reunión, recordatorio, tarea, calendario, «el lunes a las 9»; contactos, cumpleaños, «llama a…», «teléfono de…», «¿qué anoté…?», mis notas, etiquetas |
| `translation` | traduce, «al inglés», translate |
| `summarization` | resume, resumen, puntos clave, very long input |

## 2. Model strengths (the prior)

`MODEL_STRENGTHS` in `model-strengths.ts` is a curated table (reflects
**2026-11**) of model families → a 0-10 score per task type and a speed class.
First matching rule wins (matched against `provider/family/modelId`). Summary:

| Family | Strong at | Speed |
| --- | --- | --- |
| Claude Opus / Fable | writing, documents, coding, agentic tools (10) | slow |
| Claude Sonnet | writing, documents, coding, tools (9) | standard |
| Claude Haiku | chat, assistant chores (8); everyday writing/vision (7) | fast |
| GPT Astra / Pro | reasoning/math, coding (10) | slow |
| GPT (flagship, Sol) | reasoning, coding, data, translation (9) | standard |
| GPT Terra | reasoning, coding, data (8) | standard |
| GPT Luna / Mini | reasoning, translation (7.5); cheap chat (7) | fast |
| GPT Nano | cheap chat (6) | fast |
| GPT Codex | coding (9) | standard |
| DeepSeek Reasoner / Pro | reasoning (9), coding (8) | slow |
| DeepSeek Flash / Chat | coding, reasoning, chat (7); weak vision | fast |
| Gemini Pro / Argon | reasoning, vision, long input (9) | standard |
| Gemini Flash / Flash-Lite | vision, summaries, translation (7-8) | fast |
| Grok, Mistral, Codestral, Sonar, Kimi, GLM, Qwen Coder | see the table | — |

**Unknown models** get a neutral profile from models.dev metadata: 5 for every
task, +2 for flagship names (pro, opus, max, large, ultra…), −1 for light names
(flash, mini, nano, lite, haiku, small, 8b…), or by output price when the name
says nothing (≥ $8/M +2, ≥ $2/M +1, ≤ $1/M −1); +1 to reasoning/coding/data
with `reasoning`; vision 3 without image input. Small models keep chat at 5.

Each model also gets a small **recency** nudge relative to the newest model in
the catalogue (≤ 3 months +0.3, ≤ 12 months 0, ≤ 24 months −0.5, older −1).
Strength for a request = 0.75 × primary type + 0.25 × mean(secondary types)
+ recency + learned adjustment (§4).

## 3. Selection (an optimisation, not an argmax)

Hard filters, each skipped if it would leave nothing:

1. Modalities of the last message's attachments (image, pdf, file…).
2. The user's runnable models: `isAvailable`, built by `loadRoutingScope`
   from the single source of truth `apps/api/src/lib/model-availability.ts`
   (connected provider × provider switched «Activo» × «Modelos activos»
   selection × chat-capable model). An «Inactivo» provider never routes, even
   for a forced model (`resolveCandidate` refuses it), and a title
   regeneration routes over the same scope.
3. Tool support (tools are always on in single mode).
4. Context fit: estimated prompt tokens ≤ 70% of the window (the rest is the
   reply share). If nothing fits, the biggest window wins. The context window
   is never a scoring factor.

Then, per task type:

| Task | Quality bar | Cost weight | Speed bonus |
| --- | --- | --- | --- |
| chat | 4 | 1.5 | ±0.4 |
| assistant | 6 | 1.0 | ±0.4 |
| translation, summarization | 6 | 0.8 | ±0.2 |
| vision | 6 | 0.6 | — |
| writing, documents, coding, reasoning, research, data | 7 | 0.4 | — |

- Models that **clear the bar** come first, ordered by
  `value = strength − costWeight × log2(1 + price) + speedBonus`
  (price = 0.25 × input + 0.75 × output USD per 1M tokens, models.dev; unknown
  price is estimated from the profile). Trivial chat favours cheap/fast models;
  hard work is quality-first and cost only separates near-ties.
- Models **below the bar** follow, ordered by strength — so when nobody clears
  the bar, the strongest available wins.
- Ties → stable provider/model order. That order is also the fallback order.

### Picks for the reference set (claude-haiku-5-5, deepseek-flash, gpt-6-luna, gpt-5.6-luna)

| Request | Pick | Reason |
| --- | --- | --- |
| «hola» | Claude Haiku 5.5 | Conversación: best value (8.3/4) |
| «hazme un ensayo con normas APA y con imágenes en PDF» | Claude Haiku 5.5 | Documentos y archivos: the only one clearing 7 (7.3/7) |
| «Escribe un correo formal…» | Claude Haiku 5.5 | Redacción larga (7.3/7) |
| «¿Cómo invierto una lista enlazada en Python?» | DeepSeek Flash | Código: the only one clearing 7 (7.3/7) |
| «Demuestra que √2 es irracional» | GPT-6 Luna | Matemáticas y razonamiento (7.8/7) |
| «Investiga las últimas noticias…» | Claude Haiku 5.5 | Investigación: none clears 7, strongest (6.3) |
| «Analiza los datos de ventas…» | GPT-6 Luna | Análisis de datos (7.3/7) |
| image attached | Claude Haiku 5.5 | Imágenes y PDF (7.3/6) |
| «agenda reunión el lunes a las 9» | Claude Haiku 5.5 | Asistente personal (8.3/6) |
| «Traduce este párrafo al inglés» | GPT-6 Luna | Traducción (7.8/6) |
| «Resume este artículo…» | Claude Haiku 5.5 | Resumen (7.3/6) |

With Claude Sonnet/Opus also active, essays and code go to Opus while «hola»
and the agenda stay on Haiku (tests in `packages/router/src/auto-routing.test.ts`).

## 4. Learning from usage (instance-wide)

The table is the **prior**; usage adjusts it.

- **Signal** (per finished single-mode streaming turn that Auto routed, not incognito):
  outcome (done / failed / stopped by the user), tool-call errors (max 2 per
  turn), latency, cost (models.dev price × tokens). Later: 👍/👎
  (`PUT /conversations/messages/:id/feedback`, persisted on `Message.feedback`)
  and «Regenerar» (the client sends `preferences.regenerate`; the server marks
  the reply being replaced). The reply stores `Message.routedTask` so feedback
  credits the right row.
- **Aggregate**: table `RouterStat`, one row per (provider, modelId, taskType),
  updated with one atomic upsert per event. Counters are floats with
  **exponential decay** (half-life 14 days) applied on every increment, so the
  router adapts when a model changes. The API reloads a snapshot every 5 min.
- **Blend**: reward evidence `good = successes + 👍`,
  `bad = failures + 0.5·stopped + 2·👎 + regenerations + 0.25·toolErrors`.
  Posterior mean = Beta prior centred on the task's average reward across
  models (weight 10) updated with the evidence; adjustment = 10 × (posterior −
  task average), clamped to ±2 strength points. **Zero below 15 decayed uses**:
  until then the table decides alone. The reason says «aprendido de N usos»
  when data moved the score.
- **Exploration**: on non-critical tasks only (chat, translation, summary),
  with probability ≤ 5%, Auto tries a model that clears the bar but has fewer
  than 15 uses (reason basis `explore`, «exploración: modelo con pocos usos»).
  Never on writing, documents, code, reasoning, research, data, vision or the
  assistant.

**Privacy.** Only aggregates are stored: provider, model, task type and
counters. Never a user id, conversation id or content; incognito turns are not
counted. «Global» = every user of the same instance; a self-hosted instance
learns only from its own usage. Sharing aggregates across instances is out of
scope (possible future opt-in).

## 5. Reason, logs and the UI

`RoutingDecision.reason` (`@chat/sdk` `RoutingReason`): `code` (`auto`,
`forced-model`, `forced-provider`), `key` (`auto.<task>.<basis>`, i18n-ready),
`task`, `secondary`, `basis` (`best-value` | `strongest` | `explore` |
`forced`), `strength`, `bar`, `profile` (table label), `learnedFrom`, `signals`
and `summary` `{ es, en }` («Redacción larga → Claude Haiku 5.5: mejor valor
que cumple el nivel (7.3/7)»). The stream route sends it with
`model.selected` (see `docs/agent-tools.md`); after a fallback swap the event
carries the reason for the new model. The web shows `summary` as the title
(tooltip) of the «Auto · modelo» chip.

The API logs every decision at info level (`router: model selected`: provider,
model, task, secondary, basis, reason key, strength, learnedFrom, signals —
never content).

## Updating the table

Edit `MODEL_STRENGTHS` (keep the date line current), run
`pnpm --filter @chat/router test`, and update the summary above if a family's
standing changed. Bars and weights live next to it (`TASK_QUALITY_BAR`,
`TASK_COST_WEIGHT`, `TASK_SPEED_WEIGHT`).

## Future

- Per-step routing inside one turn (e.g. a cheap model for tool chores, a
  strong one for the final write-up).
- Opt-in sharing of anonymous aggregates across instances.

## Rollback

Revert the `wf/auto-router` merge. The `20261109120000_router_learning`
migration only adds a table and two nullable columns; older code ignores them
(drop SQL in `docs/DEPLOY.md`).
