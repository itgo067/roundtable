# Email: verification, password reset and linking sign-in methods

Roundtable sends a few transactional emails: the **verification link** after an
email + password sign-up and the **password reset** link («¿Olvidaste tu
contraseña?»). Nothing else (no newsletters, no notifications by mail).

Email is **optional**. Without a provider (the self-host default) the instance
sends nothing and everything else works: the reset link and the «Reenviar
verificación» button hide themselves, and accounts can still be verified by
linking Google or GitHub from Ajustes.

## Providers

| `EMAIL_PROVIDER` | Needs | Behavior |
| --- | --- | --- |
| unset (default) | — | `resend` when `RESEND_API_KEY` and `EMAIL_FROM` are both set, otherwise `disabled` |
| `resend` | `RESEND_API_KEY`, `EMAIL_FROM` | sends through Resend's REST API (`POST https://api.resend.com/emails`, plain `fetch`, no SDK) with an `Idempotency-Key` per request |
| `disabled` | — | no email at all, even with a key set |

- `RESEND_API_KEY` is a secret: it lives only in the server `.env`, travels only
  in the `Authorization` header and is never logged. Send errors log the HTTP
  status, Resend's error name and the user id; never the address, the key or
  the link.
- `EMAIL_FROM` is the sender, e.g. `Roundtable <no-reply@r8e.org>`. Its domain
  must be verified in Resend.
- **SMTP** for self-host is not built yet (it would need a mail library). The
  provider interface (`apps/api/src/lib/email/types.ts`) is the place to add it:
  implement `EmailProvider` and pick it in `emailProviderFromEnv`.

Code: `apps/api/src/lib/email/` (provider interface, Resend, disabled,
templates ES/EN with HTML and plain-text bodies in the brand colors).

## Setup with Resend (cloud, r8e.org)

1. In Resend, **Domains → Add domain**: `r8e.org` (or a subdomain such as
   `mail.r8e.org` if you prefer to keep the root domain's mail separate; then
   `EMAIL_FROM` uses that subdomain). Pick the region closest to the server.
2. The domain's **Records** tab lists the DNS records to create. Copy them
   **exactly as Resend shows them** (names and values are generated per domain;
   do not type them from this page). At the time of writing they are:
   - **SPF** (`TXT`) and an `MX` record on the Return-Path subdomain (by default
     `send.r8e.org`). They cover the envelope sender, so the root domain's own
     SPF record does not change.
   - **DKIM** (`TXT`, a `…._domainkey` name) with the public key Resend
     generates.
   - If any record is a `CNAME`, do not proxy it (e.g. Cloudflare's orange
     cloud off), or verification never completes.
   - **DMARC** (recommended once the domain is verified; see Resend's DMARC
     guide): a `TXT` record
     `_dmarc.r8e.org`. Start in monitoring mode and tighten once reports look
     clean:
     `v=DMARC1; p=none; rua=mailto:[DMARC-REPORTS-ADDRESS]; adkim=r; aspf=r`
     then `p=quarantine` and later `p=reject`. If the root domain already has a
     DMARC record (another mail service), keep one record and merge.
3. Wait until Resend marks the domain **Verified**.
4. **API Keys → Create**: permission «Sending access», restricted to the
   domain. Copy it once.
5. On the server, add line by line to the instance's `.env` (back it up first):
   ```
   RESEND_API_KEY=re_...
   EMAIL_FROM="Roundtable <no-reply@r8e.org>"
   ```
   and restart the API (`docker compose up -d api`).
6. Check: sign up a test account → the verification mail arrives (also check
   the spam folder and the headers: `spf=pass`, `dkim=pass`, `dmarc=pass`);
   «¿Olvidaste tu contraseña?» appears on the login page.

To switch email off again: remove the two variables (or set
`EMAIL_PROVIDER=disabled`) and restart the API. Nothing breaks.

## Verification

- `User.emailVerifiedAt` (nullable). An account is **verified** when
  `emailVerifiedAt` is set **or** it is linked to Google or GitHub (those
  identities verified the email at sign-in; this keeps every account linked
  before the column existed verified without rewriting rows).
- `emailVerifiedAt` is set when the user clicks a verification link, resets the
  password through a mailed link, signs up / signs in with Google or GitHub with
  that same email, or links Google/GitHub from Ajustes.
- Existing password-only accounts are **unverified** but keep full access to
  everything that does not require verification. They see a quiet notice in
  Ajustes → Perfil with «Reenviar verificación».
- **Gate** (`lib/email-verification.ts`, `requiresEmailVerification`): only
  with `REQUIRE_EMAIL_VERIFICATION=true` (recommended on a public instance),
  the computer needs a verified email. Without it nothing is gated. The computer gate
  (`needsVerifiedEmail` in `lib/computer/service.ts`) uses `isEmailVerified`.
- `GET /auth/profile` reports `emailVerified`, `hasPassword`, `googleLinked`,
  `githubLinked`, `emailEnabled` and `verificationRequired` (the flag above).

## Tokens

- Table `EmailToken`: `purpose` (`verify` 24 h, `reset` 1 h), `tokenHash`
  (SHA-256 of 32 random bytes; the raw token exists only in the link), the
  `email` it was issued for (must still match the account), `expiresAt`,
  `usedAt`.
- Single use: claiming a token is a conditional update (`usedAt IS NULL`), so two
  concurrent clicks cannot both succeed. A reset retires every other open reset
  token of the account.
- Links put the token in the URL **fragment** (`/verify-email#token=…`,
  `/reset-password#token=…`): browsers never send it to a server, so it stays out
  of access logs and `Referer`. The page reads it, removes it from the address
  bar and POSTs it.

## Password reset

- `POST /auth/password/forgot { email }` answers **202 with the same body**
  whether the address exists, is OAuth-only, is throttled or email is off, and
  answers before the lookup and the send (no enumeration by content or timing).
- `POST /auth/password/reset { token, password }`: sets the new password (bcrypt
  12), marks the email verified, and **revokes every session** (all refresh
  tokens). Access tokens already issued expire within 15 minutes.
- OAuth-only accounts can use it to add a password.

## Rate limits

- Per account (`lib/email-tokens.ts`): one mail per purpose every 60 s and at
  most 5 per hour; `/verify-email/resend` answers 429 with `Retry-After`.
- Per IP (`index.ts`, `emailLimiter`): 10 requests / 15 min across
  `/auth/password/forgot`, `/auth/password/reset`, `/auth/verify-email` and
  `/auth/verify-email/resend`. `/auth/link/google` shares the login limiter.

## Linking Google / GitHub from Ajustes

Ajustes → Perfil → «Métodos de inicio de sesión». Only for a user who is
**already signed in** (audit H1: an OAuth sign-in still never attaches itself to
an unproven password account). The provider must have verified the account's
own email (Google `email_verified`; for GitHub any verified address on the
account); linking then also verifies the email.

- Google: the GIS button posts the ID token to `POST /auth/link/google`.
- GitHub: `POST /auth/link/github/start` sets a 10-minute `HttpOnly` cookie with
  a token signed by a key derived from `JWT_SECRET` and the scope (it can never
  pass as an access token), then the popup runs the normal GitHub flow with
  `?link=1`; the callback links instead of signing in and returns a fresh
  access token for the same user (no new session). A plain sign-in clears any
  stale link cookie.
- Errors: `identity_in_use`, `already_linked`, `email_mismatch`,
  `not_configured`.

## Rollback

Code: revert the commit. Database (after reverting the code):
`DROP TABLE "EmailToken"; ALTER TABLE "User" DROP COLUMN "emailVerifiedAt";`
and delete the `20261113050000_email_verification` row from
`_prisma_migrations`. The column can also stay: older code ignores it.
