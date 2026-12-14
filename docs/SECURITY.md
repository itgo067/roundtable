# Security model and hardening

How Roundtable protects users and operators, and what an operator must check.
To report a vulnerability, see [`SECURITY.md`](../SECURITY.md) at the repo root
(private reporting only).

Last reviewed: 2026-11-11 (full codebase audit).

## Accounts and sessions

- Access tokens: HS256 JWT, 15 minutes. Refresh tokens: 32 random bytes,
  stored only as a SHA-256 hash, rotated on every use, in an `HttpOnly`,
  `SameSite=Strict`, path-scoped cookie (`Secure` in production). Logout and
  «Sesiones» revoke them server-side.
- Passwords: bcrypt (cost 12); login takes constant time whether or not the
  account exists. Login, register and OAuth are rate-limited per client IP
  (set `TRUST_PROXY` to the real number of proxies in front of the API).
- Google / GitHub sign-in only accept verified emails. An OAuth sign-in links
  to an existing account with the same email only when that account has
  already proven the email (verification link, another OAuth identity, or no
  password). A password-only account keeps signing in with its password and can
  link Google/GitHub from Ajustes **while signed in**, only with an identity
  whose provider-verified email is the account's own (docs/email.md).
- Email verification and password reset (docs/email.md): single-use tokens of
  32 random bytes, stored only as SHA-256, bound to the address they were sent
  to, 24 h (verify) / 1 h (reset), carried in the URL fragment so they never
  reach server logs. «Forgot password» answers identically whether the account
  exists (no enumeration) and before any lookup. A reset revokes every session.
  Mail is throttled per account (1/min, 5/h) and per IP. The Resend API key is
  never logged; send errors log only the status and the user id.
- Admin requires the email in `ADMIN_EMAILS` AND a verified OAuth identity.
- In production the API refuses to start with the example secrets of
  `.env.example`. Never rotate `JWT_SECRET`, `ENCRYPTION_SECRET` or
  `ENCRYPTION_SALT` on a running instance: they protect sessions and stored
  provider keys.

## Data and authorization

- Every user resource (conversations, files, memory, assistant data,
  connectors, computers, Imagine projects) is read and written scoped by the
  signed-in user. Tools the model calls get the user from the server, never
  from the model's input.
- Provider keys, connector secrets and OAuth tokens are encrypted at rest
  (AES-256-GCM). Logs redact credentials, cookies and `Set-Cookie`.

## Outbound requests (SSRF)

- Connectors (MCP), document images, the browser agent and the cloud
  computer's egress only reach public addresses: the resolved IP is checked at
  connect time (no DNS rebinding) and redirects are re-checked or refused.
- A stored connector secret is only sent to the host it was given for; OAuth
  metadata must describe the same server it came from.
- The API never follows redirects from services that relay user-controlled
  content (the cloud computer preview).

## Untrusted code and content

- Python runs in WASI (no filesystem, network or env), with a timeout and an
  output cap; its scratch files are always removed.
- Imagine apps run under a CSP `sandbox` (opaque origin unless published on a
  separate site), no server access (`connect-src` limited to CDNs,
  `form-action 'none'`), no service workers.
- Cloud computers: one container per user, non-root, read-only root, no
  capabilities, resource limits, an internal network whose only exit is a
  filtering proxy. Their web preview is sandboxed and relays only safe
  headers. The Docker socket is only mounted into the computer service.
- Document services (Gotenberg, LibreOffice converter, LaTeX) sit on an
  internal network without internet; LaTeX has shell escape off and paranoid
  file access; timeouts kill the whole process group.

## Operator checklist

- Publish only the web container (nginx); Postgres, Redis and the API bind to
  127.0.0.1; document, browser and computer services publish no host port.
- Use strong `POSTGRES_PASSWORD`, `BROWSER_SERVICE_TOKEN`,
  `COMPUTER_SERVICE_TOKEN` (32+ chars) and real app secrets.
- Run the browser and computer services on a separate worker box, with
  gVisor (`runsc`) and the egress firewall scripts; use a hard disk quota
  (`COMPUTER_DISK_QUOTA=volume-opt`) on any shared host.
- Serve Imagine published apps from a separate registrable domain.
- Keep dependencies patched (`pnpm audit --prod`).
