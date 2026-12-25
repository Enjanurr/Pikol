# Agent Guardrails: Pickle Court

## Stack
- Frontend: React + Vite + TypeScript (client/)
- Backend: Express + TypeScript REST API (server/)
- DB: Supabase PostgreSQL, accessed only by server/ (needs btree_gist extension for range exclusion constraints). Per Supabase docs for long-running Express servers, use Direct Connection (port 5432) on IPv6 hosts (or IPv4 with Supabase IPv4 add-on) or Supavisor Session Pooler (port 5432) on IPv4-only hosts, using a bounded in-process connection pool with TLS/SSL; avoid Transaction Pooler (port 6543). Use a separate database for tests.
- ORM / migrations: pg (node-postgres) + node-pg-migrate (raw SQL migrations keeping btree_gist, exclusion constraint, and RLS in SQL)
- Auth: Custom JWT (jose HS256) + @node-rs/argon2 (Argon2id) + zod + HttpOnly cookies in Express (.agents/plans/phase-1-auth.md); do NOT use Supabase Auth.
- File storage: Private Supabase Storage bucket, accessed only through server/ (never from client/).
- Tests: Vitest + Supertest (unit/integration) + Playwright (E2E)

## Core Commands
- Install: npm install (root, client/, and server/ workspaces)
- Dev: npm run dev (starts server/ and client/ together)
- Dev (single): npm run dev:server / npm run dev:client
- Migrate: npm run migrate
- Seed: npm run seed
- Lint / typecheck: npm run lint && npm run typecheck
- No-AI branch check: npm run check:no-ai
- Test: npm test
- Build: npm run build

## Workflow
- Read WBS.md and LOG.md first. Build ONE phase or slice at a time.
- Write the plan in .agents/plans/phase-N-*.md or .agents/plans/slice-N.md, then wait for approval.
- Do not add features outside PRD.md. Ask when a rule is unclear.
- Update FILETREE.md and LOG.md when a phase or slice is done.

## Domain Rules
- Never hardcode court count, court IDs, names, hours, or prices.
- The database enforces non-overlap; UI checks are only a convenience.
- Never hard-delete courts or bookings.
- Store instants in UTC; display and evaluate rules in the venue timezone.
- Never trust client values for price, status, role, user ID, or time rules.
- Derive venue and court ownership strictly from the logged-in user (never from a client-sent `owner_id` or `venue_id`); another owner's record returns 404.
- Status changes go through one booking service that validates transitions.
- Expiry and auto-complete jobs must be safe if the Express server sleeps or restarts (idempotent, DB-time driven, and booking, availability, proof, approval, cancel, and read paths never depend on the sweep timer).

## Security
- Secrets only in env files that git ignores; keep .env.example current.
- No server secrets, Supabase keys, or database URLs in client/.
- Block public Supabase Data API access on all app tables: enable RLS with no public policies in SQL migrations, regardless of project defaults.
- Auth uses our custom JWT cookie design (phase-1-auth.md); never use Supabase Auth.
- Browser and API appear same-origin (Vite proxy in dev; reverse proxy or rewrite in production). Tokens are stored only in HttpOnly, SameSite=Lax cookies (Secure in production); never in localStorage, sessionStorage, or response bodies. All browser state-changing /api/* requests (including auth and cookie-authenticated writes) require an exact Origin match against APP_ORIGIN; only server-to-server /api/jobs/sweep (scheduler secret, no cookies) is exempt. Missing or "null" Origin headers are strictly rejected with 403 (no Referer fallback).
- Check role (against an explicit list of allowed roles), active status (is_active), and ownership on the server for every protected request.
- Hash passwords with Argon2id (@node-rs/argon2); rate-limit auth and booking creation using an explicit TRUST_PROXY hop count (0 in dev, 1+ in prod; never blind true) and dual login keys (per-IP and IP + normalized email). Validate OWNER_*/ADMIN_* seed credentials only in the seed script (not on API boot); fail fast on API boot in production if COOKIE_SECURE is not true or APP_ORIGIN is not https://.
- Disabled accounts (is_active = false) cannot log in, refresh tokens, or access protected routes; check is_active on every protected request, login, and refresh, and revoke all active sessions when an account is disabled.
- Uploads: images only, size-limited, content-checked, private Supabase Storage bucket, random names, accessed only through Express (server/) (streamed on read; never expose direct or signed Supabase Storage URLs to client/).
- Public registration always creates BOOKER. First OWNER and ADMIN are seeded from env values (insert only if missing; never overwrite password, role, or is_active); additional OWNER accounts are created (together with their venue and default venue settings; 1 venue per owner in MVP), disabled, or re-enabled by ADMIN only (re-enabling does not restore old sessions).
- OWNER and ADMIN cannot make online BOOKER bookings.
- No passwords, tokens, or payment proofs in logs.

## Validation (no-mock rule)
- Constraint, concurrency, and expiry tests run against a separate real PostgreSQL test database.
- Never mock the database or booking service to make a check pass.
- Never weaken, skip, or delete a failing test without approval.
- "Done" requires showing the command run and its actual result.
- Never run tests or resets against production data.

## Migrations
- Never edit an applied migration; add a new one.
- Keep the booking overlap exclusion constraint (requiring btree_gist) and RLS-with-no-public-policies rules in SQL migrations.
- Ask before any destructive change.

## On-Demand Context
| When working on | Read |
|---|---|
| Tables, constraints, statuses, expiry | .agents/reference/schema.md |
| Screens and endpoints | .agents/reference/ui-api.md |
| User flows | .agents/reference/user-flows.md |
| Auth blueprint and cookies/CSRF | .agents/plans/phase-1-auth.md |
| Phase and slice plans | .agents/plans/phase-N-*.md, .agents/plans/slice-N.md |
| Scope and business rules | PRD.md |
| Frontend UI design and visual craft | .agents/skills/frontend-design/SKILL.md |