# Assistant worker — reminders, notifications, daily briefing

Roundtable's assistant features (notes, reminders, the Tasks view, the
notification bell and the opt-in daily briefing) are split in two:

| Piece               | Where                              | Needs Redis? |
| ------------------- | ---------------------------------- | ------------ |
| Chat tools          | `apps/api/src/tools/assistant-tasks.ts` | no      |
| REST (`/assistant`) | `apps/api/src/routes/assistant.ts` | no           |
| Worker process      | `apps/api/src/worker.ts`           | **yes**      |

The API never connects to Redis. Postgres is the source of truth; the worker
scans it on a schedule and writes notifications back to it.

## What the worker does

Two BullMQ queues, each with one repeatable `tick` job (a job scheduler that is
upserted idempotently on every boot, so restarts and several replicas are safe):

- **`r8e-reminders`** (every `WORKER_REMINDERS_INTERVAL_MS`, default 15 s),
  the «due items» tick:
  - pending reminders with `dueAt <= now` or `snoozedUntil <= now` → one
    `Notification` (`kind=reminder`) per occurrence. Keys (unique
    `dedupeKey`): `reminder:<id>` for a one-off, `reminder:<id>:<occurrence
    ISO>` for a recurring one, `reminder:<id>:snooze:<ISO>` for a «Posponer».
    A one-off becomes `delivered`; a recurring one moves `dueAt` to its next
    occurrence (conditional on the `dueAt` it read; missed occurrences after an
    outage are skipped with one notice; `COUNT` counts down). A failure counts
    an attempt; after 5 the reminder is marked `failed`.
  - agenda event alerts (`Event.alertsMin`, default 10 min before a timed
    event): every occurrence (recurrence, exceptions and moved occurrences
    applied) yields an alert at `start − offset`, sent when that time is in the
    last 10 minutes (no stale floods after an outage) as a `Notification`
    (`kind=event`, title = event, body = local time · place), key
    `event:<id>:<occurrence ISO>:<offset>`.
  A retry or a second worker never creates a duplicate.
- **`r8e-briefing`** (every `WORKER_BRIEFING_INTERVAL_MS`, default 5 min): for
  each user with the briefing enabled, once per local day, at or after the
  configured local time (3 h window), the day is claimed atomically
  (`BriefingSettings.lastSentDay`), the user's agenda for today (native events,
  expanded), tasks due today, what stayed pending yesterday, overdue tasks,
  pending reminders and recent notes are collected and the user's **own** provider key/model writes the
  briefing through the normal chat pipeline (router → configured providers →
  tool registry with reminders/notes disabled → system prompt contributors).
  The exchange is saved as a new conversation and a `briefing` notification
  links to it. If generation fails (no key, quota…), the error is stored on the
  settings row and the user gets a `system` notification; it is not retried
  that day. Since phase 2 the context also lists today's birthdays from the
  user's contacts (with the age turned when the year is known).

The web offers «Posponer 10 min» and «Hecho» on reminder notices
(`POST /assistant/reminders/:id/snooze`, `.../done`).

Reminder times are resolved in the user's timezone (browser zone sent with the
chat request, else the profile timezone, else UTC) and stored in UTC.

## Browser notifications (Web Push, native assistant phase 2)

The inbox (`Notification`) stays the source of truth; Web Push is an extra
signal so a reminder, an event alert or the daily briefing reaches the user
with the tab closed. It uses the instance's own VAPID keys (no third-party
service) through the `web-push` library (MPL-2.0, see THIRD_PARTY_NOTICES.md).

- **When**: every inbox row the worker JUST created (`created: true`, never a
  deduplicated repeat) is pushed once to each browser the user subscribed
  (`withPush` in `assistant/application/deliver-push.ts`, wired in
  `infrastructure/worker-deps.ts`). Two racing ticks still push once.
- **Payload**: only `{ title, id }` (a short title, max 80 characters, and the
  notification id): the reminder's text, the event's title, the briefing's
  title. The detail is read from the inbox when the user opens it. The payload
  is encrypted end-to-end (aes128gcm) by the library; TTL 6 h, urgency high.
- **Subscriptions**: table `PushSubscription` (one row per browser endpoint,
  user-scoped). `GET /assistant/push` (configured? public key, this user's
  browsers), `POST /assistant/push/subscription`, `DELETE
  /assistant/push/subscription`. Only https endpoints of the browsers' push
  services are accepted (FCM, Mozilla, Apple, Windows; the worker POSTs to the
  endpoint, so an arbitrary URL would be a server-side request to anywhere).
  A push service answering 404 / 410 (the browser unsubscribed) removes the
  row; other failures are counted and ignored.
- **Browser side**: `apps/web/public/sw.js` handles `push` (shows the
  notification) and `notificationclick` (focuses an open tab, which routes
  itself, or opens `/tasks?n=<id>`: marked read, then its mesa or Pendientes →
  Hoy). No `fetch` handler, nothing cached. The user turns it on in Ajustes →
  Preferencias («Avisos del navegador»); never automatic.
- **Without keys** (`VAPID_*` unset): inbox only; the toggle says the server
  has no browser notifications and is disabled. Half-set keys log
  `worker: VAPID_* is incomplete` at boot.

## Environment

| Variable                       | Default                 | Used by     |
| ------------------------------ | ----------------------- | ----------- |
| `REDIS_URL`                    | unset (compose: `redis://redis:6379`) | worker (required), API (status only) |
| `WORKER_REMINDERS_INTERVAL_MS` | `15000`                 | worker      |
| `WORKER_BRIEFING_INTERVAL_MS`  | `300000`                | worker      |
| `VAPID_PUBLIC_KEY`             | unset (inbox only)      | API (served to browsers), worker |
| `VAPID_PRIVATE_KEY`            | unset                   | worker (secret) |
| `VAPID_SUBJECT`                | unset; `mailto:` or `https:` URL | worker (push services contact) |

Generate the pair once with `npx web-push generate-vapid-keys` and keep it:
changing the keys invalidates every browser subscription (users turn the
notices on again). The private key is a secret: only in the server's `.env` (never committed).

The worker also needs the same `DATABASE_URL`, `ENCRYPTION_SECRET` and
`ENCRYPTION_SALT` as the API (it decrypts the user's provider key for the
briefing) and validates the full API env at boot. Without `REDIS_URL` it exits
with an error.

**Degraded mode.** If `REDIS_URL` is not set on the API, the API logs a warning
at boot, `GET /assistant/status` returns `deliveryEnabled: false` with a
message, the Tasks view shows a banner, and `create_reminder` returns a
`warning` so the model tells the user the reminder will not fire.

## Docker compose

`docker-compose.yml` adds:

- `redis` — `redis:7-alpine`, append-only persistence on the `redis_data`
  volume, bound to `127.0.0.1:6380` only, `redis-cli ping` healthcheck.
- `worker` — built from `docker/Dockerfile.api` (same image as the API) and
  started with `command: ["worker"]`. `docker/entrypoint.sh worker` waits for
  Postgres, generates the Prisma client and runs `node dist/worker.js`; it does
  **not** run migrations (the `api` role owns them, and the worker starts only
  after the API is healthy). No ports are published.

To run without the worker: set `REDIS_URL=` (empty) in `.env` and
`docker compose up -d postgres api web searxng`.

## Native development

```bash
docker run -d --name r8e-redis -p 127.0.0.1:6379:6379 redis:7-alpine
echo 'REDIS_URL=redis://127.0.0.1:6379' >> .env
pnpm --filter @chat/api dev          # API
pnpm --filter @chat/api dev:worker   # worker (tsx watch)
```

## Operations

- Logs: one `worker: tick done` line per tick with counts
  (`scanned/delivered/failed`, `scanned/sent/skipped/failed`).
- Redis holds only scheduler/job state; losing it loses nothing durable. On a
  fresh Redis the schedulers are recreated at the next worker boot.
- Scaling: several worker replicas are safe (BullMQ runs one tick at a time per
  queue; delivery and briefing claims are idempotent in Postgres).

## Rollback

1. Stop the worker: `docker compose stop worker` (reminders stay `pending` and
   are delivered when it comes back).
2. To remove the feature entirely, revert the commits of the assistant-tasks
   track and drop the tables (data loss):
   `DROP TABLE "BriefingSettings", "Notification", "Note", "Reminder";` then
   `DELETE FROM "_prisma_migrations" WHERE migration_name = '20261108030000_add_assistant_tasks';`
3. Remove the `redis` / `worker` services and the `redis_data` volume.

Native agenda (2026-11-09): reverting the image is enough; the tables of
`20261109000000_native_agenda_tasks` stay unused (see the migration header for
the DROP statements if they must go).

Phase 2 (contacts, Web Push, note tags): unset `VAPID_*` (or revert the image)
and delivery is inbox-only again; browsers keep a harmless service worker
that only shows pushes (none arrive). The tables of
`20261110000000_native_contacts_push` stay unused after a revert (DROP
statements in the migration header).
