# Computer («computadora»)

Every user can have one small, isolated Linux computer, like a tiny VPS: Node,
Python and git, a home directory (persistent unless the pool says otherwise), outbound
web access through a filter, and nothing else. It is sized by **resources**
(vCPU, RAM, disk, persistent or not) and **awake hours per month**; every
computer sleeps when idle and wakes on use, none is «always on». Imagine v2
and later agent tools run commands in it; the user sees and controls it in
[Ajustes → Computadora](#ajustes--computadora-web) (every edition) and the API
exposes it at `/computer`.

One provider: `self` (our service `docker/computer`, on the server that runs
Roundtable or a worker box next to it). Roundtable sells no computers: since
2026-12-13 it is open source with no payments ([editions.md](editions.md)).
The Fly.io provider of the old hosted edition was removed (tag `pre-oss`).

Editions ([editions.md](editions.md)):

| Edition | Who gets a computer | Resources from |
|---|---|---|
| Self-host | every user, as soon as a computer service is configured (`COMPUTER_SERVICE_URL`) | the whole server by default; `COMPUTER_POOL_VCPU` / `_RAM_GB` / `_DISK_GB` (all three) cap every user's computer; no plans, no payments |
| Desktop | nobody (the desktop is the computer) | — |

Without a computer service (`COMPUTER_SERVICE_URL`) nothing is reachable:
`/computer` says `available: false` and every action answers `501
PENDING_INFRA`, as before.

## Verified email (optional)

With `REQUIRE_EMAIL_VERIFICATION=true` (recommended on a public instance) no
computer is created (nor woken) until the account has proven it owns its email
(`lib/email-verification.ts`, [email.md](email.md)): `User.emailVerifiedAt`
is set (verification link by mail, a password reset through a mailed link, or
Google/GitHub with that same email) or the account is linked to Google or
GitHub. A password account verifies with the link mailed at sign-up
(«Reenviar verificación» in Ajustes → Perfil and Ajustes → Computadora) or by linking Google or
GitHub from Ajustes while signed in (audit H1 stays: an OAuth sign-in never
links itself to an unproven password account). Accounts created with Google or
GitHub are verified from the start. Until then `GET /computer` says `available: false, reason:
'email_unverified'`, `POST /computer/wake` (and Imagine v2's `computer_run`, which wakes through the same function)
answers `403 EMAIL_UNVERIFIED` with that sentence, and Ajustes → Computadora shows
«Correo sin verificar» with how to verify. Without the flag nobody is gated.

**Static Imagine apps do not use it.** They are built by the user's models
and served from storage: free and unlimited, no time meter
([imagine.md](imagine.md)). Imagine v2 (server code, off) and the browser
agent are what run on the computer.

## Architecture

```
web (Computadora)         API (apps/api)                         computer service (docker/computer)        Docker on the worker box
GET/POST /computer  ───>  routes/computer.ts                     server.mjs   (Bearer + signed grant)
                          lib/computer/service.ts (resources:    computers.mjs (lifecycle, exec, files,    rt-computer-<key>  container
                            plan | pool | none; UserComputer)      preview, idle sleep, reaper)            rt-home-<key>      volume (/home)
                          lib/computer/provider.ts               docker-api.mjs (Engine API, unix socket) rt-cnet-<key>      internal /28
                          lib/computer/client.ts ── HTTP ──────>  ../browser/egress-proxy.mjs (per user)
                          imagine/computer-tool.ts (v2, OFF)
```

`<key>` = the first 20 hex characters of `sha256(userId)`. The service is
stateless besides Docker: labels (`rt.computer=1`, `rt.user`, `rt.plan`,
`rt.diskGb`) say whose a computer is.

## The computer service (docker/computer)

A small Node daemon (no npm dependencies) and the ONLY container with the
Docker socket. It never runs user code itself.

| Route | Does |
|---|---|
| `GET /health` | liveness (no auth) |
| `GET /computers` | every computer on the host (grant for `*`; the API's reaper) |
| `GET /computers/:user` | state: `absent` / `creating` / `running` / `stopped`, plan, container, volume, last activity |
| `POST /computers/:user/wake` | first time: volume + network + container; then applies the grant's plan (update) and starts it |
| `POST /computers/:user/sleep` | stops the container; the volume stays |
| `DELETE /computers/:user` | removes container, network **and volume** |
| `GET /computers/:user/stats` | CPU % of the plan's vCPU, RAM without page cache, disk of the volume, pids, egress bytes |
| `POST /computers/:user/exec` | `{ command, cwd?, timeoutMs?, maxOutputBytes?, env?, stream? }` (NDJSON when `stream`) |
| `GET/PUT /computers/:user/files?path=` | read / write one file inside `/home` (Docker archive API, owned by the user) |
| `GET /computers/:user/files/list?path=` | directory entries |
| `* /computers/:user/preview/:port/…` | HTTP to that port of the computer (1024–65535, not 3128) |

### Isolation of one computer

- **Image** `docker/computer/box`: `node:24.22.2-trixie-slim` + python3, git,
  curl, procps, headless `chromium` + fonts (Imagine factory captures,
  docs/imagine.md «Fábrica: runtime»; rebuild the image after pulling it); user `dev` (uid 1000), home `/home/dev`. Pinned base.
- **Limits, exactly from the plan**: `NanoCpus = vcpu × 1e9`, `Memory =
  MemorySwap = ramGb GiB` (no swap), `PidsLimit = COMPUTER_PIDS_LIMIT` (512),
  `/tmp` tmpfs (a quarter of the RAM, 64–512 MB, counts against it), `nofile`
  4096, logs capped at 2 × 1 MB.
- **Hardening**: read-only root, `/home` the only writable disk, `cap_drop:
  ALL`, `no-new-privileges`, Docker's default seccomp, not privileged, no
  published ports, `--init`, non-root user. `runsc` (gVisor) when
  `COMPUTER_RUNTIME=runsc` and the host has it (checked through `/info`),
  otherwise `runc` with a warning.
- **Restart policy**: always `no` (nothing is «always on»).
- **No persistent disk** (`persistent: false` in the grant, the free plan):
  the volume is a scratch `/home` while awake; sleep removes the container,
  its network and the volume.

### Network

- Each computer has its **own internal bridge**, a `/28` carved from
  `COMPUTER_SUBNET_POOL` (default `10.213.0.0/16`, 4096 computers): `.3` the
  computer, `.2` the service. `Internal: true` (no route out) and
  `inhibit_ipv4` (the host gets no address on it, so the computer cannot reach
  the host either). Other users' computers are on other bridges.
- The **only exit** is the user's own egress proxy, opened by the service on
  `.2:3128` (`HTTP(S)_PROXY` are set in the computer): the browser service's
  proxy and `net-guard` rules, reused as is. Names are resolved once and
  refused when any answer is private, loopback, link-local / cloud metadata,
  CGNAT, reserved or an IPv6 form embedding one; only ports 80 and 443 (so no
  SMTP, no Stratum); it dials exactly the judged address (no DNS rebinding).
  Bytes are counted per computer (`egressBytes`; optional cap
  `COMPUTER_EGRESS_MAX_MB` per awake period).
- **Inbound**: none, except the authenticated preview route. The API exposes
  it at `GET /computer/preview/:port/*` for the signed-in user only, with
  `Content-Security-Policy: sandbox` (no `allow-same-origin`: an opaque origin
  without the app's cookies or storage). The API never follows a redirect
  from the computer (a 3xx goes back to the browser as is), relays only an
  allowlist of response headers (`content-type`, `content-language`, `etag`,
  `last-modified`, `location`, `vary`), refuses answers over 20 MB and refuses
  paths with `..` / `%2e%2e` segments (they would reach the service's other
  routes).
- The service refuses its control API to any address of the pool, so a
  computer that reaches `.2` gets only the proxy.
- On the worker box, `docker/computer/egress-firewall.sh` adds the kernel layer:
  traffic from the service's bridge `rt-computer0` only to public addresses on
  53 / 80 / 443, never RFC 1918, CGNAT, link-local / metadata, reserved, our
  own IPs (`OUR_IPS`) or SMTP; and anything from the pool to the host is
  dropped.

### Lifecycle

- **Wake** creates on first use (pulls the image once if missing), applies a
  changed plan with `POST /containers/{id}/update` (CPU, RAM, pids, restart
  policy), joins the service to the user's network, opens the proxy, starts
  the container. Refused with `503 capacity` when `COMPUTER_MAX_RUNNING`
  computers are already awake on the host.
- **Sleep** stops the container (5 s grace), closes the proxy, leaves the
  network. Files in `/home` stay.
- **Idle**: every minute the service sleeps computers after their plan's
  `idleMinutes` (from the grant; else `COMPUTER_IDLE_MINUTES`, 15) without
  activity (exec, files, preview, wake) and never while a command runs. After a restart of the
  service, running computers get their proxy back and a fresh idle clock.
- **Delete** removes container, network and volume. Who deletes: the user
  («Borrar computadora», `DELETE /computer` with `{ confirm: true }`) and the
  API's daily reaper for accounts that no longer exist.
- **Plan changes**: an upgrade or a downgrade applies on the next wake (new CPU
  / RAM / restart policy); the volume is **kept**. If the files exceed the new
  disk, writes through the file API are refused (`507 disk_full`) and
  Ajustes → Computadora says the disk is full until the user deletes files.
- **Orphans**: the service's daily reaper removes networks without their
  computer, containers that never started (a half-done create, after 1 h),
  proxies of computers that are not running, and volumes left without a
  computer for `COMPUTER_ORPHAN_VOLUME_DAYS` (7). The API's daily reaper
  (`lib/computer/service.ts`) deletes the computers of deleted accounts (by the
  service's list and the `UserComputer` rows).

### Disk quota

`COMPUTER_DISK_QUOTA`:

- `soft` (default, works everywhere): the service measures each volume with
  `GET /system/df?type=volume` (cached `COMPUTER_DISK_CHECK_MINUTES`, 10) and
  refuses file writes above the plan's disk; the usage shows in Ajustes → Computadora.
  Commands (exec) are NOT stopped by it: only file writes through the API are
  refused, so a program in the computer can fill the volume. Use `volume-opt`
  on any shared host (see the security audit 2026-11-11).
- `volume-opt`: the volume is created with the local driver's `size` option,
  a hard quota enforced by the filesystem. It needs a backing filesystem with
  project quotas (XFS mounted with `pquota` under `/var/lib/docker`). **Not
  verified yet on a real box**: check it on the worker before turning it on
  (create a volume with `--opt size=100m` and write past it). The size is set
  at creation; a later plan change does not resize it.
- Alternative for hosts without XFS: one ext4 loop file per user mounted as the
  volume (`type=ext4,o=loop,device=…`); not built.

### Exec

`bash -lc` as `1000:1000` in `/home/dev` (or a `cwd` inside `/home`), under
`timeout -k 2 <s>` so a command past its time is killed with its whole process
group (the pid is kept in `/tmp` so the service can also kill it early: output
cap or client gone). Default 60 s, at most `COMPUTER_EXEC_MAX_SECONDS` (600);
output capped at `COMPUTER_EXEC_MAX_OUTPUT_KB` (1024) with `truncated: true`.
Reserved variables (`HOME`, `PATH`, the proxy ones…) cannot be overridden.
Exit code 124 = timed out.

## Hours (awake time per month)

Every computer sleeps when idle and nothing is «always on». The awake time is
metered (`lib/computer/usage.ts`, any provider):

- `ComputerSession` (migration `20261113070000_computer_usage`, create-only):
  one row per awake period, opened on wake, closed on sleep / wipe / delete
  (`endReason`: `sleep`, `idle`, `cap`, `…:wiped`, `deleted`, `reconciled`).
- Awake seconds of a month = overlap of the user's rows with the calendar
  month **in UTC** (a period across midnight of the 1st is split exactly). The
  hours reset on the 1st (UTC).
- **Crash-robust**: the minute watcher reconciles with the provider's list:
  an open row whose computer is no longer running is closed at its
  `lastSeenAt` (the last minute the API saw it awake: never bill time we did
  not see); a running computer without a row gets one; a wake first closes a
  stale row the same way. Limit: if the API is down while the `self`
  service idle-sleeps a computer, that gap is not counted (in favour of
  the user, never against them).
- **Cap**: `COMPUTER_POOL_MONTHLY_HOURS` (optional; empty = no cap). At the cap `POST
  /computer/wake` answers `403 HOURS_EXHAUSTED` «Usaste las N horas de tu
  computadora de este mes. Se renuevan el 1 de diciembre.» with `hours`
  (used, limit, reset date), and the watcher puts an awake computer to sleep
  when it reaches the cap.
- Shown as «N de M horas este mes» in Ajustes → Computadora (with a bar and the
  reset date) and in
  Imagine's line under the composer when v2 runs on the computer. `GET /computer` returns `hours`.

## Auth

- API → service over a private network with the shared secret
  `COMPUTER_SERVICE_TOKEN` (32+ characters, constant-time compared; the service
  refuses to start without it).
- Every request also carries a **grant** signed by the API:
  `x-computer-grant: v1.<base64url({ sub, plan?, iat, exp })>.<HMAC-SHA256>`,
  keyed by `HMAC(COMPUTER_SERVICE_TOKEN, 'roundtable-computer-grant-v1')`,
  valid 2 minutes (the service refuses more than 5). `sub` must be the user in
  the path (or `*` for the list). **The resources come only from the grant**,
  never from a request body, and the service also caps them at its own
  `COMPUTER_MAX_VCPU` / `_RAM_GB` / `_DISK_GB`.
- The API decides the resources: the admin's pool, or none. (The grant's
  `plan` field is the pool's resource grant: the service's own word.)

## Providers

`lib/computer/provider.ts` builds the `self` client (our service). Another
backend (e.g. a managed sandbox) would be a `ComputerClient` mapping wake /
sleep / delete / exec / files / stats with the same resources from the API
(never from the client), after checking its isolation for untrusted code.

## API

| Route | Does |
|---|---|
| `GET /computer` | `{ available, reason? (not_configured / no_plan / email_unverified), state: unavailable/absent/creating/awake/asleep, resources, usage: { cpuPercent, memory, disk }, lastActiveAt, hours }` |
| `POST /computer/wake` | creates / starts it (503 `CAPACITY`, 403 `NO_PLAN`, 403 `EMAIL_UNVERIFIED` (with `REQUIRE_EMAIL_VERIFICATION`), 403 `HOURS_EXHAUSTED`, 501 `PENDING_INFRA`) |
| `POST /computer/sleep` | stops it (wipes it when the pool has no persistent disk) |
| `DELETE /computer` `{ confirm: true }` | deletes it and its files |
| `GET /computer/preview/:port/*` | sandboxed GET of a web server in it |

`GET /capabilities` adds `computer: true|false` (a service is configured),
`computerKind: 'local' | 'self'` (which computer runs the agent's work:
desktop or the server; `lib/edition.ts` `computerKind`) and `computerPool`
(the admin turned the pool on). The `UserComputer` table
(migration `20261113030000_user_computer`, create-only, no foreign key so the
row outlives a deleted account until the reaper) caches plan, state,
container, volume and last activity.

## Ajustes → Computadora (web)

A public settings tab (`apps/web/src/components/settings/ComputerSection.tsx`
+ `hooks/useComputer.ts`), shown in
**every edition**, deep link `/settings?tab=computer` (also `?tab=computadora`),
right after Conectores. It first says which computer runs the agent's work,
from `GET /capabilities` `computerKind`:

| `computerKind` | Header | What else |
|---|---|---|
| `self` (self-host) | «Tu computadora» · the server running the [open-source code](https://github.com/wonder-red/roundtable) | on: «El agente usa la potencia de este servidor…», resources «Todo el servidor · N vCPU…» (or the caps) + state and controls; off: computers start with the computer service (`COMPUTER_SERVICE_URL`, link to [Configuration](#configuration)), no controls. Never mentions an «administrador» |
| `local` (desktop) | «Tu computadora» · this device | local info only (processor cores); no controls, no calls |

State and controls (from `GET /computer`, refreshed every 15 s while on and the
page is visible): **Estado** (Apagada / Encendiendo… / Encendida / Pendiente de
infraestructura / Correo sin verificar with «Reenviar verificación» / Horas
agotadas / No disponible), **Recursos** («1 vCPU · 2 GB RAM · 10 GB de disco»
or «sin disco persistente: se borra al apagarse», plus CPU / RAM / disk bars
while on), **Horas** («12,5 de 40 horas este mes», a bar and the reset date,
only when a monthly cap applies), **Apagado automático** (idle minutes), and
«Encender» / «Apagar» / «Borrar archivos» (inline confirmation: it cannot be
undone; the next wake starts empty). The tab is never hidden: every edition has
a computer to name, so an explanatory state beats an empty list.

No terminal card: the design system has none.

## Imagine (v2, off)

`apps/api/src/imagine/computer-tool.ts` defines `computer_run` (one bash
command in the user's computer, waking it first, output tail of 8,000
characters). It is offered only with `IMAGINE_COMPUTER_TOOL=true` **and** a
configured service, and no engine role uses it yet: Imagine v1 makes no tool
calls, so nothing in v1 changes. v2 wires it in together with its command
approval policy ([imagine.md](imagine.md#v2-server-side-code-design-not-built)).
v2 runs on the user's OWN computer with the pool's resources and hours:
`GET /imagine/usage` then answers `{ runtime: 'computer', resources, hours }`
and the composer says so («… · 12,5 de 40 horas este mes»); otherwise `{ runtime: 'static' }` (static apps use no
compute: free and unlimited).

## Configuration

API:

| Variable | Default | Meaning |
|---|---|---|
| `COMPUTER_SERVICE_URL` | (none) | `self`: the service; unset = no computers |
| `COMPUTER_SERVICE_TOKEN` | (none) | `self`: shared secret, 32+ chars, API and service |
| `COMPUTER_POOL_ENABLED` | on when `COMPUTER_SERVICE_URL` is set | self-host: `false` turns computers off |
| `COMPUTER_POOL_VCPU` / `_RAM_GB` / `_DISK_GB` | (none = the whole server) | set all three to cap every user's computer (recommended on a public instance) |
| `COMPUTER_MAX_VCPU` / `_RAM_GB` / `_DISK_GB` (service) | this host's cores / memory / root disk | ceilings no grant exceeds; a «whole server» grant runs with exactly these |
| `COMPUTER_POOL_IDLE_MINUTES` | (service default) | self-host: idle minutes of the pool |
| `COMPUTER_POOL_MONTHLY_HOURS` | (none = no cap) | self-host: optional awake hours per user per month |
| `IMAGINE_COMPUTER_TOOL` | `false` | Imagine v2 tool (keep off) |

Service:

| Variable | Default | Meaning |
|---|---|---|
| `COMPUTER_SERVICE_TOKEN` | (none) | required, 32+ chars |
| `COMPUTER_IMAGE` | `roundtable-computer-box:1` | image of the computers |
| `COMPUTER_RUNTIME` | `runc` | `runsc` = gVisor when installed |
| `COMPUTER_SUBNET_POOL` | `10.213.0.0/16` | one /28 per computer |
| `COMPUTER_MAX_RUNNING` | `20` (compose dev: `5`) | computers awake at once on the host |
| `COMPUTER_IDLE_MINUTES` | `15` | idle sleep when the pool sets no minutes |
| `COMPUTER_MAX_VCPU` / `_RAM_GB` / `_DISK_GB` | `4` / `16` / `100` | ceilings over any grant |
| `COMPUTER_PIDS_LIMIT` | `512` | processes per computer |
| `COMPUTER_DISK_QUOTA` | `soft` | `soft` / `volume-opt` |
| `COMPUTER_DISK_CHECK_MINUTES` | `10` | soft quota measurement |
| `COMPUTER_EXEC_DEFAULT_SECONDS` / `_MAX_SECONDS` | `60` / `600` | per command |
| `COMPUTER_EXEC_MAX_OUTPUT_KB` | `1024` | output cap |
| `COMPUTER_FILE_MAX_MB` | `5` | one file through the file API |
| `COMPUTER_EGRESS_MAX_MB` | `0` (none) | bytes per awake period |
| `COMPUTER_ORPHAN_VOLUME_DAYS` | `7` | orphan volumes kept |
| `DOCKER_SOCKET_GID` | `0` (dev) | group of the socket on Linux (`stat -c %g /var/run/docker.sock`) |

## Running it

**Development (one box, also Docker Desktop on a Mac):**

```sh
echo "COMPUTER_SERVICE_TOKEN=$(openssl rand -hex 32)" >> .env
echo "COMPUTER_SERVICE_URL=http://computer:3000" >> .env
docker compose --profile computer up -d --build computer computer-box api
```

`computer-box` only builds the computers' image and exits.

**Production: a separate worker box, never the database box:**

```sh
cd docker/computer
COMPUTER_SERVICE_TOKEN=… COMPUTER_BIND=<private-ip> COMPUTER_RUNTIME=runsc \
DOCKER_SOCKET_GID=$(stat -c %g /var/run/docker.sock) \
  docker compose -f compose.worker.yml up -d --build
sudo OUR_IPS="<api-box-ip> <worker-ip>" ./egress-firewall.sh   # once per boot
```

API box: `COMPUTER_SERVICE_URL=http://<private-ip>:3200`. Size the box by the
sum of the pool's resources of the computers awake at once (plus ~1 GB for the OS and the
service); nothing is always on, so only awake computers count.

## Verify

- `node --test docker/computer/*.test.mjs`
  (mocked Docker: per-plan idle, wipe on sleep without persistent disk, limits per plan,
  flags, runtime choice, network per user, lifecycle, plan change, capacity,
  idle sleep, restart recovery, reaper, exec timeout / cap / kill, files and
  paths, soft quota, stats, preview, auth and grants).
- `pnpm --filter @chat/api exec vitest run src/lib/computer src/routes/computer.test.ts src/imagine/computer-tool.test.ts`
  (`usage.test.ts`: month rollover, crash reconciliation, wake refused at the
  cap, watcher cap / idle; grant parity with the service, config, client,
  resources per edition, routes, reaper, the v2 tool off, the verified-email
  gate only with `REQUIRE_EMAIL_VERIFICATION`).
- `pnpm --filter @chat/web exec vitest run src/components/settings/ComputerSection.test.tsx`.
- Live (done 2026-11-10 on Docker Desktop, macOS): wake through the API,
  `node -v` / `python3 -V`, `docker inspect` of the limits and flags, egress
  refused to `169.254.169.254`, `10.0.0.1` and the postgres container (by IP
  and by name), allowed to `example.com`, a file in `/home` surviving sleep /
  wake, idle sleep after 1 minute, delete removing the volume.

## Rollback

- **Code:** revert the commits of `wf/computer-provisioning`. With
  `COMPUTER_SERVICE_URL` unset (the default) nothing is reachable: Ajustes →
  Computadora shows «Pendiente de infraestructura» and `/computer/wake` answers
  501, exactly as before.
- **Service:** `docker compose --profile computer down` (or on the worker
  `docker compose -f compose.worker.yml down`), then remove the computers:
  `docker rm -f $(docker ps -aq --filter label=rt.computer=1)`, `docker network
  rm $(docker network ls -q --filter label=rt.computer=1)`, and, only to
  delete the users' files, `docker volume rm $(docker volume ls -q --filter
  label=rt.computer=1)`. Firewall: `iptables -D DOCKER-USER -i rt-computer0 -j
  RT-COMPUTER-EGRESS; iptables -F RT-COMPUTER-EGRESS; iptables -X
  RT-COMPUTER-EGRESS; iptables -D INPUT -s 10.213.0.0/16 -j DROP`.
- **Data:** migration `20261113030000_user_computer` is create-only; it can
  stay. To drop it: `DROP TABLE "UserComputer";`. Hours: migration
  `20261113070000_computer_usage` (create-only): `DROP TABLE
  "ComputerSession";` (`ComputerExtraHours` was dropped by
  `20261213000000_drop_billing`).
- **Shared code touched:** the browser egress proxy takes a `host` option
  (default `127.0.0.1`, unchanged for the browser); `/capabilities` adds
  `computer`.
