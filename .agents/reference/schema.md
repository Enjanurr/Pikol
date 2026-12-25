# Schema Spec

## Database & Access
- Supabase PostgreSQL, accessed exclusively by the Express backend (`server/`); never accessed from `client/`.
- Connection string (per Supabase docs for long-running Express servers): Direct Connection (`db.<project-ref>.supabase.co`, port `5432`) on IPv6-capable hosts (or IPv4 with the Supabase IPv4 add-on), or Supavisor Session Pooler (`<region>.pooler.supabase.com`, port `5432`, IPv4, username `postgres.<project-ref>`) on IPv4-only hosts, using a single bounded Express connection pool with TLS/SSL. Avoid Transaction Pooler (port `6543`).
- Use a separate PostgreSQL database for tests (`TEST_DATABASE_URL`).
- Auth uses custom `users` and `refresh_tokens` tables; do NOT use Supabase Auth.

## Entities
**users**: id, name, email (unique, case-insensitive), phone (nullable; optional on public registration, null for env-seeded OWNER/ADMIN), password_hash (Argon2id), role (BOOKER | OWNER | ADMIN; default BOOKER), is_active (boolean, default true), created_at
- Disabled users (is_active = false) cannot log in, refresh tokens, or access protected endpoints. Disabling revokes all active refresh_tokens (revoke_reason = DISABLED); re-enabling does not restore old sessions.

**refresh_tokens**: id (jti), user_id (FK -> users.id), family_id, token_hash (unique, SHA-256), expires_at, created_at, revoked_at (nullable), revoke_reason (ROTATED | LOGOUT | REUSE | DISABLED, nullable), replaced_by_id (nullable FK -> refresh_tokens.id)

**venues**: id, owner_id (FK -> users.id, UNIQUE in MVP — 1 venue per owner), name, location, payment_instructions, created_at, updated_at
- One venue per `OWNER` in MVP. `OWNER` ownership is always derived from `req.authUser.id -> venues.owner_id` (never from client-sent `owner_id` or `venue_id`).

**courts**: id, venue_id (FK -> venues.id, NOT NULL, indexed), name (unique per venue: `UNIQUE(venue_id, name)`), type, hourly_rate (>= 0), is_active, sort_order, created_at
- `OWNER` accounts only see and manage courts belonging to their own venue (`venues.owner_id = actor.id`) and bookings on those courts (`404` on another owner's venue, court, settings, booking, or proof). `ADMIN` manages all venues, courts, and bookings. Public APIs (`/api/venues`, `/api/courts`, `/api/availability`) display active venues/courts without exposing `owner_id`.

**venue_settings** (one row per venue): venue_id (PK, FK -> venues.id), timezone (default Asia/Manila; settings accept only IANA timezones with whole-hour UTC offsets), open_time, close_time (> open), currency, booking_window_days, lead_cutoff_min, cancel_cutoff_hours, hold_minutes, review_window_hours, no_show_grace_min, max_hours_per_booking, max_pending_per_user, proof_required, updated_at

**bookings**
- id, booking_group_id (nullable UUID; `NULL` for single-block bookings and pre-`0005` rows; shared across rows created together in one split-hour session via `0005_split_hour_bookings.sql`), court_id (required), user_id (nullable)
- kind: ONLINE | WALK_IN | BLOCK
- status: PENDING | CONFIRMED | COMPLETED | NO_SHOW | CANCELLED | EXPIRED
- start_at, end_at (timezone-aware instants)
- total_price (snapshot), expires_at (PENDING only)
- guest_name, guest_phone (walk-in), note (block reason)
- proof_file_key (random object key in private Supabase Storage bucket, accessed only through Express), payment_reference, proof_submitted_at
- rejection_reason (nullable text; required when payment proof is rejected)
- idempotency_key (unique per user when non-null; stored on the earliest block row of a split-hour group, `NULL` on sibling rows; same key with same court and sorted blocks returns original booking/group with 200, different details returns 422)
- created_by (nullable FK -> users.id; required for WALK_IN and BLOCK)
- created_at, updated_at, cancelled_at, cancelled_by (nullable FK -> users.id)

**booking_audit_logs** (append-only, `0006_booking_audit_trail.sql`)
- id (UUID PK), created_at (TIMESTAMPTZ UTC), booking_id (FK -> bookings.id ON DELETE RESTRICT), booking_group_id (nullable UUID), venue_id (FK -> venues.id ON DELETE RESTRICT), actor_user_id (nullable FK -> users.id ON DELETE RESTRICT), actor_role (BOOKER | OWNER | ADMIN | SYSTEM), action (CREATED | PROOF_UPLOADED | APPROVED | REJECTED | EXPIRED | CANCELLED | NO_SHOW | COMPLETED | PROOF_VIEWED), from_status (nullable iff CREATED), to_status (required), reason (nullable text, <= 500 chars; required non-empty for REJECTED and CANCELLED)
- Check constraints: `actor_role = 'SYSTEM'` iff `actor_user_id IS NULL`; `action = 'CREATED'` iff `from_status IS NULL`; `REJECTED`/`CANCELLED` require non-blank `reason`.
- Immutability: `BEFORE UPDATE OR DELETE` row trigger (`booking_audit_logs_no_update_delete`) and `BEFORE TRUNCATE` statement trigger (`booking_audit_logs_no_truncate`) raise PostgreSQL `42501` (`insufficient_privilege`); `UPDATE`, `DELETE`, and `TRUNCATE` are revoked from `PUBLIC`.
- Stores zero proof images, `proof_file_key`, payment references, emails, phone numbers, guest names, tokens, or secrets. Existing bookings are not backfilled.
- Indexes: `(booking_id, created_at ASC, id ASC)`, partial `(booking_group_id, created_at ASC, id ASC) WHERE booking_group_id IS NOT NULL`, `(venue_id, created_at DESC)`.
- RLS enabled with 0 public policies (`anon` and `authenticated` revoked conditionally).

## Relationships
- user 1:N refresh_tokens; user 1:1 venue (MVP); venue 1:1 venue_settings; venue 1:N courts; court 1:N bookings; booking 1:N booking_audit_logs; venue 1:N booking_audit_logs; user 1:N bookings (user_id, created_by, cancelled_by)
- Foreign keys restrict deletion.

## Design Note
Blocks live in bookings (kind = BLOCK) instead of a blocked_slots table, so one constraint covers online bookings, walk-ins, and maintenance.

## Database Constraints
1. No overlap: SQL migration enables `btree_gist` extension and defines an exclusion constraint on same court_id AND overlapping time range, applied only to rows with status PENDING, CONFIRMED, or COMPLETED. Range is start-inclusive, end-exclusive. NO_SHOW is excluded so marking NO_SHOW frees the slot (allowing owner/admin walk-ins to book the current hour).
2. end_at > start_at; both on whole-hour boundaries in venue time (venue timezone restricted to whole-hour UTC offsets).
3. PENDING requires expires_at.
4. ONLINE kind requires user_id; WALK_IN requires guest_name and created_by; BLOCK requires note, created_by, and zero price.
5. total_price >= 0.
6. Indexes: (court_id, start_at), (user_id, start_at), expires_at for PENDING, partial (booking_group_id, start_at) WHERE booking_group_id IS NOT NULL, partial unique (user_id, idempotency_key) WHERE user_id IS NOT NULL AND idempotency_key IS NOT NULL, refresh_tokens(user_id, family_id).
7. Public Data API lockdown: enable RLS with no public policies on every app table (`users`, `refresh_tokens`, `venues`, `courts`, `venue_settings`, `bookings`, `booking_audit_logs`) in SQL migrations, blocking public Supabase Data API access regardless of project defaults. Express connects with a privileged server-side Postgres role (bypassing RLS), while enabling RLS with no public policies (and conditionally revoking `anon`/`authenticated` table grants inside `IF EXISTS (SELECT 1 FROM pg_roles ...)` so migrations run cleanly on both Supabase and plain PostgreSQL test DBs) blocks all Supabase Data API access; tests verify `pg_class.relrowsecurity = true`, zero rows in `pg_policies`, and access denial for a non-bypass role.

## Hold Expiry
The constraint cannot depend on the current time, so an expired PENDING row still blocks until its status changes.
- Booking transaction: lock the user row first (ONLINE bookings), then lock the court row, confirm the court is active, mark that court's overdue PENDING rows EXPIRED, check active pending-hold limit (`COUNT(DISTINCT COALESCE(booking_group_id, id))` with status = PENDING AND expires_at > now()), pre-check block conflicts (409 naming the block), then insert all blocks in one transaction (`bookings_no_overlap` remains final guard).
- Availability reads treat overdue PENDING as free; booking list/detail/payment-queue reads derive effective status from DB `now()` (overdue PENDING treated as EXPIRED; ended CONFIRMED treated as COMPLETED) so UI stays consistent even if the Express server slept and the sweep has not run.
- Scheduled sweep (e.g., external cron calling `POST /api/jobs/sweep` with scheduler secret, plus optional catch-up on startup) expires overdue holds and completes ended bookings; it is idempotent, uses DB `now()`, and is safe if the Express server sleeps or restarts.
- Proof upload: one atomic update, allowed once (applies to the whole group when `booking_group_id` is set). Sets proof_submitted_at = now(), proof_file_key, payment_reference, and expires_at = LEAST(now() + review_window_hours, MIN(start_at)) only when status = PENDING, proof_submitted_at IS NULL, and expires_at > now(). A second upload returns 409; an expired hold returns 410.
- Approval and rejection update all rows in the group atomically when `booking_group_id` is set (only if all are PENDING, proof submitted, and expires_at > now()).
- Cancel updates enforce DB-time preconditions (PENDING requires `expires_at > now()`; CONFIRMED requires `end_at > now()`) so an un-swept expired or ended booking cannot be transitioned to CANCELLED. `BOOKER` cancel (and staff cancel on `PENDING`) cancels the whole group using earliest block `start_at` for cutoff; once `CONFIRMED`, `OWNER`/`ADMIN` cancel, `NO_SHOW`, and `COMPLETED` operate per individual block row.
- Use database time, never client time.

## Other Races
- Lock order everywhere: user row, then court row.
- Pending-hold limit: lock the user row first and count only active holds (status = PENDING AND expires_at > now(), using DB time).
- Deactivating a court locks the court row (same court lock as booking).
- Status changes are conditional on the current status.
- Constraint violations map to HTTP 409.

## Seed Rules
- Insert only if missing (ON CONFLICT DO NOTHING): first OWNER and ADMIN from env (Phase 1); two demo owners each with their own venue, per-venue `venue_settings`, and default courts (multi-owner seed).
- Re-seeding never overwrites an existing user's password_hash, role, or is_active.