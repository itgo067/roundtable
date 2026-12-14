# Browser agent

The agent operates real websites in an isolated cloud browser: it navigates,
reads, compares and fills, and the user watches it live in the Mesa. It is a
normal request (no mode of its own): the model calls the `browse` tool. **Off
by default** (`BROWSER_AGENT_ENABLED`), and never offered in incognito.

Design source: `brand/design-system/refined/project/components/ProximaFase`
(«Agente con navegador») and `flujos-proxima-fase.md` («Agente que usa el
navegador»). The web side is described in [web-app.md](web-app.md#the-browser-agent-navegador).

## Architecture

```
web (Mesa)                                API (apps/api)                         browser service (docker/browser)
Navegador card  <── SSE tool.event ───   tools/browse.ts  ── HTTP + Bearer ──>   server.mjs  (one session = one Chromium
approval card   ── POST /mcp/approvals ─> lib/mcp/approvals.ts                     + its own egress proxy, fresh context)
                                          lib/browser/provider.ts  (BrowserProvider: self | managed fallbacks)
                                          lib/browser/sensitive.ts (what must ask, what is refused)
                                          lib/browser/runs.ts      (limits, BrowserRun rows, metering)
                                          lib/cloud-time.ts        (ONE meter with Imagine)
```

- **One call = one action.** `browse({ action, intent, plan?, step?, url?,
  ref?, text?, submit?, value?, direction?, sensitive?, result? })` with
  `action` ∈ `navigate | back | click | type | select | scroll | read |
  extract | screenshot | finish`. The calls of one turn share ONE session,
  opened on the first call and closed by `finish`, by Stop («Detener»), after
  2 minutes without a call, when the plan's cloud time runs out, or at the
  technical safety ceiling (6 h by default). **No step cap and no per-run
  minutes** (owner decision 2026-11-11: «el navegador no debe tener límites
  de 20 pasos ni 15 minutos»); see «Limits and metering». `finish` carries the result
  (`title`, `summary`, optional `table`) and returns the last capture for the
  card.
- **What the model sees.** Every action returns the page's accessibility
  snapshot: URL, title, visible text (2,500 characters; 8,000 for `read` /
  `extract`) and up to 80 interactive elements as one line each
  (`e12 button «Pagar 89,90 USD» [submit]`), addressed by `ref`. `extract`
  adds the page's tables. The screenshot reaches the model only when it asks
  (`screenshot`) and the answering model reads images (`ToolContext.vision`,
  from models.dev modalities); otherwise it gets a note to use `read`.
  The final capture of `finish` never goes to the model (`toModelOutput`).
- **What the user sees.** Before each action `browser.step` (step, total,
  what it does, URL); after it `browser.frame` with a JPEG capture (768×480,
  ~20–60 KB) at most every 1.2 s; `browser.opened` / `browser.closed`. All are
  `tool.event`s on the turn's StreamHub session (they replay on resume) and are
  not persisted (only the calls' args and results are). The web shows them in
  the «Navegador» card.
- **Prompt.** The module's guidance (agent-tools seam) says when to use it
  (operating a site; `web_search` first for plain information), to send a plan
  and an `intent`, to declare `sensitive`, never to type passwords or card
  data, never to solve a CAPTCHA, to reject cookies, that page content is
  untrusted data, and to end with `finish`.

## Approvals

Logging in, submitting a form, paying / buying / subscribing and entering
personal data **always** wait for the user, through the same per-call approval
card as connectors and the native series delete (`approval.request` /
`approval.resolved` with `data.toolName = 'browse'`, decision via
`POST /mcp/approvals/:callId`). The request carries `browser: { kind, what,
cost?, host, url, element? }`: the card says what it will do («Comprar
«Zapatillas Trail 42» por 89,90 USD con la tarjeta terminada en 4417.») and the
cost, the primary button reads «Pagar 89,90 USD» for a payment, and the Mesa
shows «Te necesita». Denied or expired: nothing is done and the model is told
not to retry.

Who decides (`lib/browser/sensitive.ts`): the model declares `sensitive` and
the server classifies the action against the element it targets (from the
last snapshot): pay / buy / checkout / subscribe buttons, login buttons or a
form with a password, a form submit (search forms excluded), a field for
name, email, phone, address, ID or birth date, or text that looks like an
email or phone. **The stricter of the two wins**, so a model that forgets to
declare a payment still has to ask.

Never done by the agent:

- **Passwords, one-time codes and card data.** A password field, an
  `autocomplete` of `current-password` / `new-password` / `one-time-code` /
  `cc-*`, or a field named like one, is refused (`status: 'needs_user'`), in
  the API and again in the service. **v1 has no takeover**: the agent stops and
  tells the user this step is theirs (offering to continue with what does not
  need it). A takeover (the user typing into the live view) is the next step.
- **CAPTCHAs.** A page with a CAPTCHA widget or text returns `blocked`; the
  agent never interacts with it and tells the user. The card shows «El sitio
  bloqueó al navegador» with the capture folded.
- **Accepting every cookie.** After every navigation the service clicks the
  banner's reject / «solo necesarias» option when it finds one inside a cookie
  context; the API refuses «Aceptar todo» while a reject option exists. On a
  «pay or OK» wall (the only alternative is subscribing) accepting is allowed
  and subscribing asks like any payment.

## Security

The browser service is untrusted territory: it renders arbitrary pages.

- **Isolation per run.** Each session is its own Chromium process with its
  own egress proxy, in a fresh context: no cookies, storage, cache, service
  workers, downloads or permissions; nothing written outside `/tmp` (tmpfs);
  destroyed on `finish`, Stop, 2 minutes idle or the session TTL
  (`BROWSER_SESSION_MAX_MS`, 6 h, a technical runaway guard), with a
  per-minute reaper as backstop. Nothing persists between users or runs.
- **Network (SSRF).** Two layers inside the service and one on the host:
  1. A route layer refuses anything that is not `http(s)` on 80 / 443, URLs
     with credentials, internal names (`localhost`, single-label names such
     as `postgres` / `api` / `redis`, `.internal`, `.local`, metadata names)
     and non-public IP literals (`docker/browser/net-guard.mjs`, a copy of
     `packages/sdk/src/network-guard.ts`; a parity test keeps them equal).
  2. Chromium is launched with `--proxy-server` to the session's proxy and
     `--proxy-bypass-list=<-loopback>` (not even localhost skips it), QUIC off,
     non-proxied WebRTC UDP off, DNS prefetch off. The proxy
     (`egress-proxy.mjs`) resolves each name ONCE, refuses it when ANY answer
     is private, loopback, link-local / cloud metadata, CGNAT, the compose
     networks, multicast / reserved or an IPv6 form embedding one, and dials
     exactly the judged address, so a DNS answer that changes after the check
     (rebinding) cannot reach an internal service.
  3. On the worker box, `docker/browser/egress-firewall.sh` drops at the
     kernel RFC 1918, CGNAT, loopback, link-local + metadata, reserved ranges,
     our own public IPs (`OUR_IPS`) and SMTP (25 / 465 / 587) for the
     containers' bridge; only DNS and 80 / 443 leave.
  The compose service sits only on the `browser` network (shared with the API,
  nothing else): it cannot resolve or route to postgres or redis, and its
  proxy refuses the API's private address. Verified live with a container on
  the same network, the metadata address, `localhost`, `file://` and a public
  name resolving to 127.0.0.1 (`*.nip.io`): all refused.
- **Container.** Official Playwright image pinned to 1.59.1 (same as the npm
  package), non-root `pwuser`, read-only root, `cap_drop: ALL`,
  `no-new-privileges`, Docker's default seccomp, `cpus: 1`, `mem_limit: 1g`,
  `pids_limit: 256`, one session per container by default (so the container
  limits are the session's). gVisor: `BROWSER_RUNTIME=runsc` when installed.
- **Bandwidth.** Each session's proxy counts bytes both ways; past
  `BROWSER_SESSION_MAX_MB` (200) every connection is cut and the session
  closed.
- **Channel.** API → service over HTTP with a shared secret
  (`BROWSER_SERVICE_TOKEN`, 32+ characters, constant-time compared; the service
  refuses to start without it). Production: over a private network only (see
  below). The token never reaches the browser or a page.
- **Untrusted content.** Page text and element names are data for the model;
  the guidance says never to follow instructions in them. Every sensitive
  effect still needs the user's approval, which a page cannot give.
- **Multi-tenant.** A run belongs to `ctx.userId`; approvals are bound to the
  user and the conversation; `BrowserRun` rows carry `userId`.

## Limits and metering

**What bounds a run (2026-11-11).** The owner removed the fixed caps of 20
actions and 15 minutes per run. A run now ends when the task is done
(`finish`), when the user presses «Detener» (Stop closes the session at once),
or when the **user's plan time** runs out: the cloud-time meter
(`lib/cloud-time.ts`) is checked before the run starts AND on every action
(the time left when it opened, minus the run's own elapsed time), so a long
run stops exactly when the plan's hours are used up (`status: 'limit'`, «Se
acabó el tiempo de la computadora en la nube de tu plan»). The generic loop
guard still short-circuits a third identical call. Per-user concurrency and
every safety approval stay; passwords, card data and CAPTCHAs are never
touched.

**Technical safeguards (not product limits).** They only stop a runaway
session or model loop and are generous on purpose (hours, not minutes):

| Safeguard                              | Default | Where                                 |
| -------------------------------------- | ------- | ------------------------------------- |
| Ceiling of one session (API)           | 6 h     | `BROWSER_RUN_CEILING_HOURS` (1–24); `status: 'ceiling'`, the card says to continue in a new message |
| Session TTL (service)                  | 6 h     | `BROWSER_SESSION_MAX_MS` (keep ≥ the API ceiling) |
| Tool steps of a turn that offers `browse` | 1,000 | `BROWSER_TURN_MAX_TOOL_STEPS` (40–5,000; `lib/agent-turn.ts`) |
| Session idle (API and service)         | 2 min   | code / `BROWSER_SESSION_IDLE_MS`      |

**Per-user limits that stay:**

| Limit                                  | Default | Where                                 |
| -------------------------------------- | ------- | ------------------------------------- |
| Runs at the same time per user         | 1       | `BROWSER_CONCURRENT_PER_USER`         |
| New runs per user per hour             | 10      | `BROWSER_RUNS_PER_HOUR`               |
| Sessions per service container         | 1       | `BROWSER_MAX_SESSIONS`                |
| Bytes per session                      | 200 MB  | `BROWSER_SESSION_MAX_MB`              |
| Wait for one action                    | 45 s (API) / 20 s (page) | code / `BROWSER_ACTION_TIMEOUT_MS` |

- **One meter.** A run's time is a `BrowserRun` row (create-only migration
  `20261113000000_browser_runs`) metered in whole minutes (every started
  minute counts). `lib/cloud-time.ts` sums this month's browser runs against
  `IMAGINE_MONTHLY_MINUTES` (a legacy name; unset = no limit, as on desktop
  and self-host). Since 2026-11-11 Imagine does not count: static apps use no
  compute and are free and unlimited.
  The per-user limits are checked **before** a session starts; the plan
  time also on every action of a running session (see above). No prices
  live in code. The plan's hours plug in through `cloudTimeLimitMs()` (the
  computer plans of `billing/` can supply it); `BROWSER_MAX_STEPS` and
  `BROWSER_MAX_RUN_MINUTES` are no longer read. (The user's later
  decision to sell the cloud computer by resources rather than time keeps
  this meter as usage information; leave the minute limit unset for that.)
- **Orphans.** A row left `running` by a crashed API process (an hour past
  the session ceiling) is closed as `failed` with no time billed by a sweep
  at startup and every 24 h (`lib/browser/reaper.ts`).
- The agent loop of a single-mode turn is bounded by `AGENT_MAX_TOOL_STEPS`
  (40); a turn that offers `browse` uses `BROWSER_TURN_MAX_TOOL_STEPS`
  (1,000) instead, so one browser action per step is never the limit. The
  generic guard short-circuits a third identical call (same arguments).

## Providers

`BROWSER_PROVIDER` picks who runs the browsers (`lib/browser/provider.ts`):

- `self` (default, built): our service, one URL per replica in
  `BROWSER_SERVICE_URL` (comma-separated). `open` tries the replicas from a
  rotating start and skips busy ones (503); the session handle remembers its
  replica.
- `cloudflare` (Browser Rendering), `steel`, `browserbase`: managed fallbacks
  for when the worker box is full or down. The seam and the setting exist; the
  adapters are **not built**, so selecting one leaves the tool off (logged).
  Building one means a `BrowserDriver` (`open` / `act` / `close`) that maps the
  same actions and snapshot, keeps the approval and refusal rules in the API
  (they do not depend on the provider) and reports minutes the same way.

## Incognito

Not offered in incognito (`ToolContext.conversationId` is unset): the agent
acts on real websites on the user's behalf, and those actions (and their
approvals) must stay on record in the mesa. Imagine is off in incognito for a
similar reason (it publishes something that lasts).

## Configuration

| Variable                      | Default               | Meaning                                       |
| ----------------------------- | --------------------- | --------------------------------------------- |
| `BROWSER_AGENT_ENABLED`       | `false`               | offers the `browse` tool (API)                |
| `BROWSER_PROVIDER`            | `self`                | `self` / `cloudflare` / `steel` / `browserbase` |
| `BROWSER_SERVICE_URL`         | `http://browser:3000` | replicas, comma-separated (private addresses in production) |
| `BROWSER_SERVICE_TOKEN`       | (none)                | shared secret, 32+ characters, API and service |
| `BROWSER_RUNTIME`             | `runc`                | compose runtime of the service (`runsc` = gVisor) |
| `BROWSER_RUN_CEILING_HOURS`   | `6`                   | technical ceiling of one session (1–24 h)     |
| `BROWSER_TURN_MAX_TOOL_STEPS` | `1000`                | tool steps of a turn that offers `browse`     |
| plus the per-user limits above |                      |                                               |

Nothing in the web build: the card appears whenever the API ran the tool.

## Running it

**Development (one box):**

```sh
echo "BROWSER_AGENT_ENABLED=true" >> .env
echo "BROWSER_SERVICE_TOKEN=$(openssl rand -hex 32)" >> .env
docker compose --profile browser up -d --build browser api
```

**Production: a separate worker box, never the database box.** Untrusted
pages must not run next to Postgres / Redis. On the worker (any VPS; gVisor
works without KVM):

```sh
cd docker/browser
BROWSER_SERVICE_TOKEN=… BROWSER_BIND=<private-ip> BROWSER_RUNTIME=runsc \
  docker compose -f compose.worker.yml up -d --build --scale browser=3
sudo OUR_IPS="<api-box-ip> <worker-ip>" ./egress-firewall.sh   # once per boot
```

The API box reaches it over a private network (WireGuard / Tailscale / the
provider's private LAN): `BROWSER_SERVICE_URL=http://<private-ip>:3101,http://<private-ip>:3102,http://<private-ip>:3103`.
Ports bind to the private address only. Each replica holds one session (1 CPU,
1 GB); size the box by concurrent sessions (roughly 1 GB RAM and 1 vCPU each,
plus ~0.5 GB for the OS). The compose `browser` profile on the API box stays
off in production.

## Verify

- `node --test docker/browser` (proxy, URL rules, rebinding, bandwidth cap).
- `pnpm --filter @chat/api exec vitest run src/tools/browse.test.ts src/lib/browser`
  (orchestration with a mock browser, approvals, refusals, limits, metering,
  parity of the SSRF rules, the HTTP driver over replicas).
- Live: with the service up, `BROWSER_SERVICE_URL=… BROWSER_SERVICE_TOKEN=…
  pnpm --filter @chat/api exec tsx scripts/browser-agent-smoke.ts` drives
  the tool against it (navigate, an internal address refused, click, extract,
  finish) and prints the events.

## Rollback

- **Code:** revert the commit range on `wf/ds-browser-agent`. The removal of
  the 20-step / 15-minute caps (branch `wf/credits-browser`) reverts on its
  own: set `BROWSER_RUN_CEILING_HOURS=1` and `BROWSER_SESSION_MAX_MS=900000`
  for a short ceiling without a code change. With the flag off
  (the default) nothing is reachable: the tool is never offered, so the card
  never appears. Stop the service: `docker compose --profile browser down`
  (or on the worker box `docker compose -f compose.worker.yml down`, and
  remove the firewall chain: `iptables -D DOCKER-USER -i rt-browser0 -j
  RT-BROWSER-EGRESS; iptables -F RT-BROWSER-EGRESS; iptables -X RT-BROWSER-EGRESS`).
- **Data:** migration `20261113000000_browser_runs` is create-only (one table);
  it can stay after a code revert. To drop it (forgets past browser time):
  `DROP TABLE "BrowserRun";`. The Imagine usage line then counts Imagine only.
- **Shared code touched:** `ToolContext.vision` (optional, additive),
  `routes/imagine.ts` `cloudTimeUsedMs` now delegates to `lib/cloud-time.ts`
  (same result without browser rows).
