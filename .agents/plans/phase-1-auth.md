# Phase 1: Authentication

Stack: React + Vite + TypeScript (`client/`) + Express + TypeScript REST API (`server/`) + Supabase PostgreSQL (Direct Connection port 5432 on IPv6 hosts or IPv4 with Supabase IPv4 add-on, or Supavisor Session Pooler port 5432 on IPv4-only hosts, using a bounded Express pool with TLS/SSL; avoid Transaction Pooler port 6543; separate PostgreSQL database for tests). Confirmed libraries: `pg`, `node-pg-migrate` (raw SQL migrations), `jose` (HS256), `@node-rs/argon2` (Argon2id), `zod`, `Vitest` + `Supertest`, `Playwright`. Custom JWT + HttpOnly cookies — do NOT use Supabase Auth.

## 1. Goal(s)

A user can register, log in, stay signed in through token rotation, and log out. Protected Express routes enforce allowed roles (BOOKER, OWNER, ADMIN) and active status (is_active).

**In scope:** libraries confirmed (`pg`, `node-pg-migrate`, `jose`, `@node-rs/argon2`, `zod`, `Vitest`, `Supertest`, `Playwright`), scaffold `client/` (React + Vite + `/api` dev proxy) and `server/` (Express + SQL migrations), Core Commands in AGENTS.md, register, login, refresh, logout, me, Express role guard (allowed roles list + is_active check), RLS blocking public Data API access on auth tables, insert-only owner and admin seed, rate limiting, CSRF checks, minimal auth pages.

**Out of scope:** email verification, password reset, social login, MFA, "log out all devices" UI, profile editing, owner account management endpoints/UI (Slice 5), booking features, Supabase Auth.

## 2. Success Criteria

- [ ] Register creates a BOOKER, even if the request sends role OWNER or ADMIN.
- [ ] Register and login set two HttpOnly cookies; no token appears in any response body.
- [ ] Nothing auth-related is in localStorage or sessionStorage; the frontend sends no Authorization header.
- [ ] Unknown email and wrong password give the same 401 message and do similar hashing work.
- [ ] Passwords are Argon2id hashes; refresh tokens are stored only as hashes.
- [ ] Refresh issues a new pair and revokes the old refresh token.
- [ ] Reusing a rotated token revokes its whole session family, returns 401 and clears cookies.
- [ ] Two parallel refreshes with one token yield at most one success (strict immediate revocation with no grace window; any reuse of a rotated token revokes the whole family).
- [ ] Logout revokes the family and clears cookies; repeating it is harmless.
- [ ] Expired, tampered, wrong-secret, wrong-type and unsigned tokens get 401.
- [ ] /api/auth/me returns only id, name, email and role.
- [ ] Disabled user (is_active = false) cannot log in, refresh, or access protected routes (and disabling a user revokes all their active session families).
- [ ] Guest gets 401; BOOKER gets 403 on owner/admin routes; OWNER gets 403 on ADMIN-only routes.
- [ ] First OWNER and ADMIN are seeded from env values only if missing; re-seeding never overwrites password, role, or is_active.
- [ ] RLS is enabled with no public policies on `users` and `refresh_tokens`, blocking public Supabase Data API access.
- [ ] `client/` contains no Supabase keys or database URLs; browser and API appear same-origin via Vite dev proxy (dev) / reverse proxy or rewrite (production).
- [ ] State-changing browser `/api/*` requests with a foreign, missing, or `"null"` Origin get 403 (no Referer fallback).
- [ ] App refuses to start if a secret is missing, too short, or identical to the other, or in production if `COOKIE_SECURE` is not `true` or `APP_ORIGIN` is not `https://`; seed credentials (`OWNER_*`/`ADMIN_*`) are validated only in the seed script, not on API boot.

## 3. Documentation to Reference

- AGENTS.md, PRD.md
- .agents/reference/schema.md (users)
- .agents/reference/ui-api.md (endpoints)
- .agents/reference/user-flows.md (visitor to login)

## 4. Desired Codebase Structure

- [MOD] AGENTS.md, FILETREE.md, LOG.md
- [NEW] .gitignore, project config files
- [NEW] server/.env.example, server/src/app.ts, server/src/server.ts
- [NEW] server/db/migrations/ (users, refresh_tokens, RLS with no public policies), server/db/seed/
- [NEW] server/src/lib/env, server/src/lib/db
- [NEW] server/src/modules/auth/ (password, tokens, cookies, sessions, service, guards, csrf, rate-limit, validation)
- [NEW] server/src/routes/ auth (register, login, refresh, logout, me), owner/ping, admin/ping (guard test routes)
- [NEW] server/tests/integration/auth/
- [NEW] client/vite.config.ts (dev `/api` proxy -> Express), client/src/routes/
- [NEW] client/src/pages/public/ (login, register)
- [NEW] client/src/lib/api-client (same-origin `credentials: include`, single-flight refresh)

## Blueprint

**Data**

- users: as in schema.md; `phone` is nullable in DB and optional on public BOOKER registration (null/omitted for env-seeded OWNER/ADMIN); role (BOOKER | OWNER | ADMIN) defaults to BOOKER; is_active (boolean, default true).
- refresh_tokens: id (jti), user_id, family_id, token_hash (unique, SHA-256), expires_at, created_at, revoked_at, revoke_reason (ROTATED, LOGOUT, REUSE, DISABLED), replaced_by_id.
- Public Data API lockdown: SQL migration enables RLS with no public policies on `users` and `refresh_tokens`; Express connects via a privileged server-side Postgres role (bypassing RLS), while RLS with no public policies blocks Supabase Data API access. Wrap `REVOKE ALL ... FROM anon, authenticated` in `IF EXISTS (SELECT 1 FROM pg_roles ...)` so migrations run cleanly on both Supabase and plain PostgreSQL test DBs.
- DB connection (Supabase PostgreSQL, accessed only by `server/`): Direct Connection (`db.<project-ref>.supabase.co`, port 5432) on IPv6 hosts (or IPv4 with Supabase IPv4 add-on), or Supavisor Session Pooler (`<region>.pooler.supabase.com`, port 5432, IPv4, username `postgres.<project-ref>`) on IPv4-only hosts, using a single bounded Express pool with TLS/SSL; avoid Transaction Pooler (port 6543). Use a separate database for tests.

**Tokens**
| | Access | Refresh |
|---|---|---|
| Algorithm | HS256 only | HS256 only |
| Secret | ACCESS_TOKEN_SECRET | REFRESH_TOKEN_SECRET |
| Life | 15 min | 7 days from login, not extended |
| Claims | sub, sid (family), type, iss, aud, iat, exp | sub, jti, sid, type, iss, aud, iat, exp |
| Cookie path | / | /api/auth |

**Cookies:** HttpOnly, SameSite=Lax, no Domain, Max-Age matching token life. Secure is always on in production; it may be off only in local development. Clearing uses the same name and path.

**Flows**

- Register: validate (`name`, normalized `email`, `password` 8-128, optional `phone`), hash (`@node-rs/argon2`), create BOOKER (ignoring client role), start session (auto-login).
- Login: verify against a dummy hash if the email is unknown; reject if is_active = false; then start a new family.
- Refresh: verify signature, find hash, check user is_active = true, atomically revoke only if still active, insert replacement, set cookies. All in one transaction. If is_active = false, revoke active sessions, return 401, and clear cookies.
- Already revoked by rotation: strict immediate revocation (no grace window): revoke whole family, 401, clear cookies. Multi-tab single-flight refresh uses client-side Web Locks (`navigator.locks`) + `BroadcastChannel` (zero Web Storage).
- Logout: revoke family from the refresh cookie if present; otherwise fall back to a verified access cookie's `sid` (`family_id`) if valid; always clear both cookies, 204.
- Rate limiting & proxy trust: explicit `TRUST_PROXY` hop count (`0` in dev, `1+` in prod; never blind `true`); in-memory rate limiter for single-instance MVP on register, login, and refresh; login is keyed by both per-IP and `(IP + normalized email)`.
- Guard: accept a list of allowed roles; verify access token, then check in the database that the session family is active, user is_active = true, and the current role is in the allowed list (401 if unauthenticated/revoked/disabled, 403 if role not allowed).
- Account disable (Slice 5 hook): set is_active = false and revoke all active refresh_tokens for the user (revoke_reason = DISABLED). Re-enabling sets is_active = true only and does not restore old sessions.
- React SPA auth bootstrapping and expired access tokens: on load, call `GET /api/auth/me`; if any API call returns 401, `api-client` triggers one single-flight `POST /api/auth/refresh` (shared across tabs where supported), retries the original request once, or redirects to `/login` (returning only to a same-site relative path).

**Same-Origin & CSRF:** Browser and API appear same-origin (Vite dev proxy `/api` -> Express in dev; reverse proxy or rewrite in production). SameSite=Lax, plus an exact Origin match against APP_ORIGIN on all browser state-changing `/api/*` requests (including register, login, refresh, logout, and cookie-authenticated writes) and JSON content type on JSON writes; only server-to-server `POST /api/jobs/sweep` (scheduler secret, no cookies) is exempt. Missing or `"null"` Origin headers are strictly rejected with 403 (no Referer fallback). GET never changes state. No CORS.

**`server/.env.example` keys (placeholders only):** PORT, TRUST_PROXY, DATABASE_URL, TEST_DATABASE_URL, ACCESS_TOKEN_SECRET, REFRESH_TOKEN_SECRET, ACCESS_TOKEN_TTL, REFRESH_TOKEN_TTL, APP_ORIGIN, COOKIE_SECURE, OWNER_EMAIL, OWNER_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD (`OWNER_*` and `ADMIN_*` are validated only by the seed script, not required by the runtime API server. Slice 3/5 add server-only Supabase Storage keys `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET` and scheduler secret `SWEEP_JOB_SECRET`.)

## 5. Task List

1. Confirmed Phase 1 stack: `pg` + `node-pg-migrate` (raw SQL migrations), `jose` (HS256), `@node-rs/argon2` (Argon2id), `zod`, `Vitest` + `Supertest`, `Playwright`.
2. Scaffold `client/` (React + Vite + TypeScript with `/api` dev proxy) and `server/` (Express + TypeScript), env validation (secrets at least 32 random bytes, `TRUST_PROXY`, production `COOKIE_SECURE=true` and `https://` `APP_ORIGIN` boot checks; `OWNER_*`/`ADMIN_*` validated only in the seed script), `server/.env.example`, `.gitignore`.
3. Set up separate dev and test PostgreSQL databases (Supabase connection guidance above; never run tests against production).
4. Write SQL migrations for `users` and `refresh_tokens` (enabling RLS with no public policies); seed first OWNER and ADMIN from env (insert only if missing; never overwrite password, role, or is_active).
5. Build password, token and cookie modules with tests.
6. Build session service: create, rotate, revoke family, revoke all families for a user (on disable).
7. Add the five Express endpoints under `/api/auth`. Validate input (password 8-128, normalized email), return 409 for duplicate email, set no-store on auth responses.
8. Add Express guards (allowed-roles list + active session family + is_active check), `/api/owner/ping` and `/api/admin/ping` routes, Origin check (strictly rejecting missing, `"null"`, or foreign Origin with 403, no Referer fallback), `TRUST_PROXY`, and rate limits (register, refresh, and dual-key login: per-IP and IP + normalized email).
9. Add React auth pages (login, register), client route guards, and API client (`credentials: include`, on 401 refresh once, shared across tabs, retry once, else go to `/login`).
10. Write integration tests for every success criterion that can be automated (including RLS blocking public Data API access).
11. Fill Stack and Core Commands in AGENTS.md; update FILETREE.md and LOG.md.

## 6. Validation Strategy

**Static:** lint, typecheck, build for both `client/` and `server/`; verify no Supabase keys or DB URL appear in `client/` or its build bundle; commands recorded in AGENTS.md.

**Integration (separate real PostgreSQL test database):** token rejection cases, rotation, reuse, parallel refresh, logout, disabled-user login/refresh/guard rejection and session revocation, multi-role guard (BOOKER, OWNER, ADMIN), forced-role register (OWNER/ADMIN ignored), insert-only seed idempotency, RLS enabled with no public policies on `users` and `refresh_tokens` (verified via `pg_class.relrowsecurity = true`, zero `pg_policies` rows, and a non-bypass role check).

**curl with a cookie jar (pass `-H "Origin: $APP_ORIGIN"` on state-changing requests):**

- Register, then confirm cookie flags and paths in response headers and no token in the body.
- Call me: 200. Refresh: both cookies change.
- Replay the saved old refresh cookie: 401 and cleared cookies.
- Log in again, save the cookies, log out, replay them: 401.
- Send a write with a foreign Origin: 403.

**Manual journey:** register, reload, check that storage is empty, shorten the access TTL and confirm silent refresh, use two tabs, log out, press Back, confirm protected data is not available.
