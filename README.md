# Roundtable

![Roundtable's Council: three models (Claude, DeepSeek, GPT) propose answers to one question, debate, vote, and the winning proposal is chosen](docs/media/roundtable-demo.gif)

Free, open-source (AGPL-3.0) multi-model AI chat and agent by [wonder.red](https://wonder.red). Full-stack TypeScript monorepo with React frontend, Node.js/Express API, PostgreSQL persistence and a Redis-backed worker. Supports multiple AI providers with capability-based routing (bring your own API keys), Council-style multi-model deliberation, agent tools (plans, notes, reminders, MCP servers, skills, downloadable files, Google Calendar), SSE streaming, JWT auth, Google Sign-In, encrypted secret storage, and OpenAI Codex/ChatGPT Plus OAuth.

## Architecture

```
apps/
  web/       React + Vite frontend
  api/       Express backend + BullMQ worker (src/worker.ts)
  landing/   Astro marketing site (r8e.org)
packages/
  sdk/       Provider plugin interface & shared types
  providers/ OpenAI, Anthropic, Google, OpenAI-compatible adapters
  router/    Capability registry & orchestration engine
  db/        Prisma schema & client
  crypto/    AES-256-GCM encryption utilities
```

## Quick Start

### Docker (recommended)

```bash
docker compose up --build -d
```

- **Web** (SPA): http://localhost
- **API**: http://localhost/api (direct `:4000`)
- **PostgreSQL**: host `:5433` (internal `:5432`)

Stop: `docker compose down` (add `-v` to drop the DB volume).

### Native dev (no Docker)

Requires **Node 24 LTS** (pinned in `.nvmrc`; `nvm use`) and pnpm 9. Prisma Client
is generated automatically by the `generate` turbo task before `build`/`dev`,
so a fresh clone needs no manual `pnpm db:generate`.

```bash
pnpm install
cp .env.example .env  # edit with real secrets
DATABASE_URL='postgresql://user@localhost:5432/roundtable?schema=public' pnpm db:migrate:deploy
DATABASE_URL='postgresql://user@localhost:5432/roundtable?schema=public' pnpm dev
```

- Frontend: http://localhost:3000 (Vite with proxy to API)
- API: http://localhost:4000

Docker keeps the legacy default database name `chatia` unless `POSTGRES_DB` is set. That preserves existing local volumes after the Roundtable rebrand; fresh installs can set `POSTGRES_DB=roundtable`.

### Lazycat MicroServer

Lazycat LPK V2 packaging lives under `lazycat/`. It includes passwordless Lazycat OIDC sign-in with gateway-header fallback, persistent `/lzcapp/var` mappings, the file chooser injection script required for uploads, and dev/release build configs.

See `lazycat/README.md` for the migration notes and release checklist.

## Features

| Feature | Status |
|---------|--------|
| Single-provider chat (SSE streaming) | ✅ |
| **Council deliberation** (strong + light model per provider, consenso convergente) | ✅ |
| **Mixing synthesis** (all active chat models, capped at 8, parallel contributions + final synthesis) | ✅ |
| **Background stream resume** (generation survives navigation, re-attach via `/live`) | ✅ |
| **AI Usage dashboard** (input/output tokens, cost, charts; filtered by connected providers) | ✅ |
| JWT auth (email/password) + **refresh token (httpOnly cookie)** | ✅ |
| **Sign in with Google** | ✅ |
| Conversation management (**rename** + **AI re-title** + **soft delete**) | ✅ |
| Conversation search (Postgres FTS over titles + message content; ⌘K overlay) | ✅ |
| Encrypted API key storage (AES-256-GCM) | ✅ |
| OpenAI Codex / ChatGPT Plus OAuth | ✅ |
| **Auto** routing: task type × model strengths with a quality bar and best value, explainable, learns from instance-wide usage (aggregates only) — [docs/auto-router.md](docs/auto-router.md) | ✅ |
| Rate limiting + input validation | ✅ |
| Health checks (`/health` + `/ready`) | ✅ |
| Graceful shutdown | ✅ |
| Structured logging (pino + pino-http) | ✅ |
| **Image attachments** (preview persisted in the conversation) | ✅ |
| **Reasoning / thinking** (collapsible block, when the model streams it) | ✅ |
| **Web search** (`web_search` tool offered to all providers; sources persisted and shown with favicons) | ✅ |
| **Agent tools** (pluggable registry, prompt contributors and tool cards — see [docs/agent-tools.md](docs/agent-tools.md)) | ✅ |
| **Live plan checklist** (`todo_write`), loop guards (repeated calls, per-tool timeouts, leaked tool payloads) and **context compaction** for long chats | ✅ |
| **Notes, reminders and in-app notifications** + opt-in daily briefing (worker + Redis — [docs/worker.md](docs/worker.md)) | ✅ |
| **Remote MCP servers** per user with SSRF guard and per-call approval ([docs/mcp.md](docs/mcp.md)) | ✅ |
| **Browser agent** (`browse`): operates websites in an isolated cloud browser, live in the Mesa; logging in, forms and payments always ask — behind `BROWSER_AGENT_ENABLED` ([docs/browser-agent.md](docs/browser-agent.md)) | ✅ (off by default) |
| **Computer**: one small isolated Linux computer per user (Node, Python, git, filtered egress), sized by resources; created, slept and woken on a separate Docker box — behind `COMPUTER_SERVICE_URL` ([docs/computer.md](docs/computer.md)) | ✅ (off by default) |
| **Skills** (built-in + user-defined, `/skill` in the composer — [docs/skills.md](docs/skills.md)) | ✅ |
| **Downloadable files** (md, txt, csv, json, html, docx, pdf with Unicode fonts — [docs/deliverables.md](docs/deliverables.md)) | ✅ |
| **Google Calendar** (and optional Gmail read-only) per user — [docs/google-integration.md](docs/google-integration.md) | ✅ |
| Agent actions **ask instead of assuming** missing details (day, time, duration, format…) | ✅ |
| Tests: API 1012 + Web 655 + packages (providers 58, router 105, sdk 14, crypto 2) + landing 20 | ✅ **1866 total** |
| **Playwright E2E** in CI (docker-compose stack) | ✅ |
| Coverage (vitest v8) | ✅ (72% API, 50% Web) |

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm dev` | Start all dev servers |
| `pnpm build` | Build all packages |
| `pnpm test` | Run all tests (745: 380 backend + 288 frontend + 77 packages) |
| `pnpm coverage` | Coverage report (API ~72%, Web ~50%) |
| `pnpm test:e2e` | Playwright E2E (requires API running at :4000) |
| `pnpm docs:openapi` | Generate OpenAPI spec (`openapi.json`) |
| `pnpm lint` | ESLint (flat config) across the monorepo |
| `pnpm lint:fix` | ESLint with autofix |
| `pnpm format` | Prettier write |
| `pnpm format:check` | Prettier check (no writes) |
| `pnpm db:push` | Apply Prisma schema to DB |
| `pnpm db:studio` | Open Prisma Studio |

## Environment Variables

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET` | Min 32 chars for JWT signing (required) |
| `ENCRYPTION_SECRET` | Min 32 chars for AES-256-GCM |
| `ENCRYPTION_SALT` | Min 16 chars, scrypt salt (required) |
| `GOOGLE_CLIENT_ID` | OAuth client ID for Google Sign-In |
| `VITE_GOOGLE_CLIENT_ID` | Same ID, exposed to Vite at build time |
| `PORT` | API port (default 4000) |
| `NODE_ENV` | `development` \| `production` \| `test` |
| `WEB_URL` / `FRONTEND_URL` | CORS origins + OAuth redirect target |
| `REDIS_URL` | Redis for the worker (reminders, briefing). Empty disables delivery; the API still works |
| `GOOGLE_INTEGRATION_ENABLED` / `GOOGLE_CLIENT_SECRET` | Enable Google Calendar integration (see docs/google-integration.md) |
| `GOOGLE_GMAIL_ENABLED` | Gmail read-only (restricted Google scope; default `false`) |
| `MCP_*` | MCP limits and `MCP_ALLOW_PRIVATE_NETWORKS` (self-host only) — see docs/mcp.md |
| `EDITION` | `self_host` (default) or `desktop`. Roundtable has no payments: every model runs on your own keys, subscriptions or local models — see docs/editions.md |
| `DELETED_CONVERSATION_DAYS` / `COMPUTER_SESSION_DAYS` | Data retention: a deleted mesa is erased for good after 30 days; computer hours records after 400 |
| `REQUIRE_EMAIL_VERIFICATION` / `IMAGINE_MAX_PUBLISHED_APPS` | Fair-use settings for a public instance (verified email before a computer; published apps per person) |
| `MCP_OAUTH_REDIRECT_URI` / `MCP_OAUTH_COOKIE_PATH` | Connectors directory OAuth (defaults derive from `WEB_URL`) — see docs/connectors.md |
| `BROWSER_AGENT_ENABLED` / `BROWSER_SERVICE_URL` / `BROWSER_SERVICE_TOKEN` | Browser agent and its isolated service (off by default) — see docs/browser-agent.md |
| `COMPUTER_SERVICE_URL` / `COMPUTER_SERVICE_TOKEN` / `COMPUTER_POOL_ENABLED` | Computer service and its per-user pool (off by default) — see docs/computer.md |
| `DELIVERABLE_MAX_BYTES` / `DELIVERABLE_USER_QUOTA_BYTES` / `SKILLS_DIR` | File and skill limits — see docs/deliverables.md, docs/skills.md |

Full list with defaults: [`.env.example`](.env.example).

The API validates all required vars at boot and aborts with a clear message if any is missing or too short.

**Important:** changing `ENCRYPTION_SECRET` or `ENCRYPTION_SALT` invalidates any
stored provider credentials encrypted with the previous values. If that happens,
users must reconnect those providers in Settings.

## Health checks

| Endpoint | Purpose |
|----------|---------|
| `GET /health` | Liveness — process is up |
| `GET /ready` | Readiness — DB reachable (503 if not) |

## Authentication

### Email/Password

```
POST /auth/register  { email, password }  → { token, user }  (+ Set-Cookie: refreshToken)
POST /auth/login     { email, password }  → { token, user }  (+ Set-Cookie: refreshToken)
```

### Token model (access + refresh)

`token` is a short-lived **access JWT (15 min)** sent in the `Authorization: Bearer`
header. A long-lived **refresh token (7 days)** is delivered as an **httpOnly cookie**
(`refreshToken`, `SameSite=Strict`, `Path=/auth`, `Secure` in production). The raw
refresh token is never readable by JS and only its `sha256` is stored server-side.

```
POST /auth/refresh   (cookie)  → { token, user }   # rotates the refresh token
POST /auth/logout    (cookie)  → 204               # revokes it + clears the cookie
```

The web client sends requests with `credentials: "include"` and runs a single-flight
401 interceptor: on an expired access token it calls `/auth/refresh`, stores the new
access token, and replays the request once; if the refresh fails it clears the token
and redirects to login. Requires `cookie-parser` and CORS `credentials: true` (both set).

### Google Sign-In

```
1. User clicks "Continue with Google" → Google popup → returns ID token
2. POST /auth/google  { credential }  → { token, user }
```

First-time Google users get a new account automatically. Existing email+password accounts get their `googleId` linked on first Google sign-in (no password duplication).

To enable Google Sign-In you need a Client ID from Google Cloud Console (OAuth client ID, type "Web application", origins `http://localhost` and `http://localhost:3000`). Add it to `.env` as both `GOOGLE_CLIENT_ID` and `VITE_GOOGLE_CLIENT_ID`. Docker Compose already has it pre-configured in the api environment and web build args.

## Chat Endpoints

### Single-provider (SSE streaming)

```
POST /chat/stream  { messages, conversationId?, model?, provider? }
→ SSE events: message.delta, message.done
```

### Council / Multi-model deliberation (SSE)

```
POST /chat/multi   { messages, conversationId?, preferences? }
→ SSE events: council.start, round.start, voice.proposal, vote.cast,
              council.decision, council.answer.delta, council.answer.done
              (council.answer.done carries `summary`: the decision in 1–3 sentences)
```

The **Council mode** selects, for each connected provider, a **strong** and a **light** model whenever possible. Those models deliberate in 3 rounds:
1. **Proposals** — each model proposes an approach in structured markdown. Image
   attachments are routed to vision-capable members so they actually see them;
   text-only members receive a notice (so they don't claim "no image attached")
   and contribute methodology around the others' visual analysis
2. **Debate** — models compare proposals and identify the best common base
3. **Vote** — each model votes for the strongest base and contributes one improvement
4. **Synthesis** — the final answer integrates the winning base plus the best improvements from the rest of the council. It OPENS with the decision in 1–3 sentences (one plain paragraph, sent as `summary` and shown alone as the frame's «Síntesis»), then the full development only when the question needs it. It never invents participants or counts: the council is exactly the models that sat in it, and other numbers appear only if the user asked for them (`buildSynthesisPrompt`, `splitCouncilAnswer` in `apps/api/src/lib/council.ts`).

Results are persisted in `CouncilTurn` + `CouncilVoice` tables. The UI shows round progress, collapsible proposal details, provider logos, and a styled final synthesis. Image attachments are previewed inside the composer instead of above it.

### Mixing synthesis (SSE)

```
POST /chat/mixin  { messages, conversationId?, preferences: { mixinMode: true } }
→ SSE: mixin.start { modelCount }, mixin.member { modelId, provider, name?, answer?, failed? }
       (each model's own answer as it lands), mixin.member.error, then the synthesized
       token stream, mixin.done; persistence and background resume through the shared stream hub
```

**Mixing** is a third mode, separate from Single and Council. It runs all connected,
active, text-capable models in parallel (up to 8, ranked deterministically when the
user has more), then asks the leading successful model to synthesize one final answer.
It does not debate or vote. The composer shows the exact number of selected models and
warns that parallel calls can take longer and consume more tokens. Image attachments are
routed by capability — vision members receive them, text-only members get the images
stripped plus a notice (so they don't claim "no image attached"); the same applies to the
synthesizer. It also respects PDF attachments, incognito, memory, conversation
persistence, generated titles and usage tracking. Each model's own answer (capped at
4000 characters) is saved on the reply as `Message.mixinMembers` (JSON, nullable;
migration `20261109130000_mixin_members`), so the Mixing frame shows its rows after a
reload; replies saved before it render without rows.

### Council Members Configuration

Users can manually configure which models participate in Council mode via **Settings → Miembros del Consejo**. The modal shows all available models grouped by provider with checkboxes. Selections are persisted per-user in PostgreSQL (`CouncilConfig` table) and validated server-side:

- Minimum 2 models, maximum 8
- At least 2 different providers required
- All model IDs must exist in the current registry

If a saved configuration becomes invalid (e.g., a model is removed from the registry), the backend silently falls back to the automatic selection (`selectCouncilModels`) instead of failing. The composer dynamically shows the configured model count when a manual config is active.
