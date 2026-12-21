# Slice 1: Booking Schema and Integrity
Status: Complete.
Depends on: Phase 1 (committed as `000c9b4`: scaffolded `client/` and `server/`, Supabase PostgreSQL dev DB + separate real PostgreSQL test DB `pickle_test`, Core Commands in `AGENTS.md`, custom JWT auth, `users` and `refresh_tokens` tables with RLS, Express `requireAuth` guard, seeded OWNER and ADMIN).

## 1. Goal(s)

Establish the database-enforced booking foundation, venue-timezone helpers, insert-only venue/court seed, and core Express booking creation service (reused by Slices 2–5) so double-bookings are impossible at the PostgreSQL level:

- **SQL migration (new migration file, never editing `0001_phase1_auth.sql`):** Enable `btree_gist` and create `venue_settings` (singleton row), `courts`, and `bookings` (`kind: ONLINE | WALK_IN | BLOCK`; `status: PENDING | CONFIRMED | COMPLETED | NO_SHOW | CANCELLED | EXPIRED`) with the overlap exclusion constraint on `(court_id, tstzrange(start_at, end_at, '[)'))` for `PENDING | CONFIRMED | COMPLETED` (`NO_SHOW`, `CANCELLED`, `EXPIRED` excluded), whole-hour/price/kind/`created_by`/`expires_at` checks, partial unique `(user_id, idempotency_key)`, required indexes, and RLS enabled with zero public policies (+ conditional `anon`/`authenticated` grant revokes).
- **Insert-only seed:** Seed default `venue_settings` (`Asia/Manila`, `06:00`–`22:00`, and all locked MVP defaults) if missing, and 3 default courts only when no courts exist (never overwriting existing data, alongside Phase 1 OWNER/ADMIN accounts).
- **Venue-time helpers & core booking service:** Build `server/src/lib/time.ts` (whole-hour UTC offset IANA validation + venue-timezone slot helpers) and `server/src/modules/bookings/` (shared booking statuses/kinds/rules + `createOnlineBooking` with `BOOKER`-only enforcement, `user -> court` lock order, inactive-court rejection, DB-time overdue-hold expiry on the locked court, cross-court active pending-hold limit, server-side price snapshot, `idempotency_key` replay `200` / mismatch `422`, and `409` overlap handling).
- **Real-PostgreSQL verification:** Prove concurrency non-overlap, back-to-back bookings, sweep-independent expiry, idempotency, role/constraint enforcement, and RLS lockdown against `TEST_DATABASE_URL` (`pickle_test`).

## 2. Success Criteria

- [x] New raw SQL migration applies cleanly on both dev (`DATABASE_URL`) and separate test (`TEST_DATABASE_URL`) PostgreSQL databases without touching `0001_phase1_auth.sql`, enabling `btree_gist` and creating `venue_settings`, `courts`, and `bookings`.
- [x] RLS is enabled with zero `pg_policies` on `venue_settings`, `courts`, and `bookings`, and a non-bypass Postgres role (`anon` or temporary `NOBYPASSRLS` role) is blocked from reading/inserting rows.
- [x] `venue_settings` enforces a singleton row (`id = 1`), `close_time > open_time`, and whole-hour UTC offset IANA timezones (default `Asia/Manila`).
- [x] Insert-only seed inserts default `venue_settings` and 3 default courts only when none exist; running seed a second time changes nothing and never overwrites existing settings, courts, or Phase 1 user accounts.
- [x] Two (and parallel bursts of) overlapping booking inserts on the same court yield exact 1 success and overlap conflict (`409`) for the rest, enforced by the PostgreSQL exclusion constraint.
- [x] Back-to-back bookings (`[10:00, 11:00)` and `[11:00, 12:00)`) on the same court both succeed.
- [x] `CANCELLED`, `EXPIRED`, and `NO_SHOW` bookings do not block new bookings for the same court and time range.
- [x] An overdue `PENDING` hold (`expires_at <= now()`) is expired in-transaction and can be rebooked with no background sweep job running, and overdue `PENDING` holds on other courts do not count against `max_pending_per_user`.
- [x] Active `PENDING` holds (`expires_at > now()`) at or above `max_pending_per_user` (across all courts) reject new online bookings with `422`.
- [x] Booking an inactive court (`is_active = false`) is rejected (`422` / inactive court error) while holding the court row lock (`user -> court` lock order).
- [x] Only `BOOKER` accounts can create `ONLINE` bookings; `OWNER` and `ADMIN` receive `403`.
- [x] Database constraints enforce `end_at > start_at`, whole-hour boundaries, `total_price >= 0`, `PENDING` requires `expires_at`, `ONLINE` requires `user_id`, `WALK_IN` requires `guest_name` + `created_by`, and `BLOCK` requires `note` + `created_by` + `total_price = 0`.
- [x] Server calculates and snapshots `total_price` from court `hourly_rate * hours` (ignoring any client price) and sets `CONFIRMED` when `proof_required = false` or `PENDING` with `expires_at = now() + hold_minutes` when `proof_required = true`.
- [x] Repeating `idempotency_key` for the same user with the same court and start/end times returns the original booking (`200` / replayed); repeating the same key with different court or times returns `422`.
- [x] `npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1 suites on `pickle_test`), and `npm run build` all pass.

## 3. Documentation to Reference

- [AGENTS.md](../../AGENTS.md) — Stack, domain rules, no-mock validation rule, RLS/migration guardrails, Core Commands
- [PRD.md](../../PRD.md) — Court rules, configurable booking rules & MVP defaults, booking lifecycle
- [WBS.md](../../WBS.md) — Slice 1 scope and done-when criteria (and Slice 2 reuse expectations)
- [LOG.md](../../LOG.md) — Prior architecture & product decisions (`NO_SHOW`, idempotency, whole-hour timezones, RLS)
- [FILETREE.md](../../FILETREE.md) — Target layout for `server/db/`, `server/src/lib/`, `server/src/modules/bookings/`, and `server/tests/`
- [schema.md](../reference/schema.md) — `courts`, `venue_settings`, `bookings` columns, constraints, indexes, lock ordering, hold expiry, seed rules
- [ui-api.md](../reference/ui-api.md) — `POST /api/bookings` contract, status codes (`201`/`200`/`403`/`409`/`422`), and Slice 2 endpoint alignment
- [phase-1-auth.md](phase-1-auth.md) — Existing `users`/`refresh_tokens` schema and Express `requireAuth` guard to reuse without duplicating

## 4. Task List

1. **Add Slice 1 SQL migration (`server/db/migrations/0002_slice1_bookings.sql`):**
   - Enable `CREATE EXTENSION IF NOT EXISTS btree_gist;`.
   - Create `public.venue_settings` (singleton `id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1)`, `timezone`, `open_time`, `close_time > open_time`, `currency`, `booking_window_days`, `lead_cutoff_min`, `cancel_cutoff_hours`, `hold_minutes`, `review_window_hours`, `no_show_grace_min`, `max_hours_per_booking`, `max_pending_per_user`, `proof_required`, `updated_at`).
   - Create `public.courts` (`id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `name TEXT NOT NULL UNIQUE`, `type TEXT NOT NULL`, `hourly_rate INTEGER NOT NULL CHECK (hourly_rate >= 0)`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `sort_order INTEGER NOT NULL DEFAULT 0`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`).
   - Create `public.bookings` with all columns from `schema.md`, `ON DELETE RESTRICT` FKs, overlap exclusion constraint `EXCLUDE USING gist (court_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&) WHERE (status IN ('PENDING', 'CONFIRMED', 'COMPLETED'))`, whole-hour UTC check (`EXTRACT(MINUTE FROM start_at AT TIME ZONE 'UTC') = 0` & seconds = 0, same for `end_at`, `end_at > start_at`), `total_price >= 0`, `PENDING` requires `expires_at`, kind constraints (`ONLINE` -> `user_id`, `WALK_IN` -> `guest_name` & `created_by`, `BLOCK` -> `note`, `created_by`, `total_price = 0`), required indexes `(court_id, start_at)`, `(user_id, start_at)`, partial `expires_at` where `status = 'PENDING'`, and partial unique `(user_id, idempotency_key)` where both are non-null.
   - Enable RLS with zero public policies on `venue_settings`, `courts`, and `bookings`, plus conditional `REVOKE ALL ... FROM anon, authenticated` inside `IF EXISTS (SELECT 1 FROM pg_roles ...)`.
2. **Extend insert-only seed (`server/db/seed/index.ts`):**
   - Add `seedVenueAndCourts(pool)`: insert singleton `venue_settings` with locked MVP defaults (`Asia/Manila`, `06:00`, `22:00`, `PHP`, `14`, `60`, `12`, `15`, `12`, `15`, `4`, `2`, `TRUE`) using `ON CONFLICT (id) DO NOTHING`.
   - Insert 3 default courts (`Court 1`, `Court 2`, `Court 3`) only when `SELECT COUNT(*) FROM public.courts` is `0` (never overwriting or re-adding courts if any already exist).
   - Keep Phase 1 `OWNER`/`ADMIN` seed intact and insert-only.
3. **Create venue-timezone helper module (`server/src/lib/time.ts`):**
   - Validate IANA timezones and verify whole-hour UTC offset (`isValidWholeHourTimezone(tz)`), shared by Slice 1 rules and Slice 2 settings.
   - Helpers to parse/format venue dates, check whole-hour boundaries, compute venue open/close instants for a given date, and derive effective booking status from DB `now()` (overdue `PENDING` -> `EXPIRED`, ended `CONFIRMED` -> `COMPLETED`).
4. **Create core booking domain & service (`server/src/modules/bookings/`):**
   - `types.ts`: shared `BookingKind`, `BookingStatus`, `ACTIVE_BLOCKING_STATUSES`, `VenueSettings`, `CourtRecord`, `BookingRecord`, `BookingError` (status codes `403`, `409`, `422`, `404`, `410`).
   - `rules.ts`: pure rule checks (whole-hour boundaries, consecutive hours `1..max_hours_per_booking`, venue open/close hours, booking window, lead-time cutoff, `getEffectiveBookingStatus(row, dbNow)`).
   - `service.ts`: `createOnlineBooking(pool, actor, input)` enforcing:
     - `actor.role === 'BOOKER'` (else `403`),
     - Single transaction with strict lock order: lock `users` row (`FOR UPDATE`), then check `idempotency_key` (if found: same `court_id`/`start_at`/`end_at` -> return original booking with `replayed: true` / `200`; different details -> `422`),
     - Lock `courts` row (`FOR UPDATE`), confirm court exists and `is_active = TRUE`,
     - Load `venue_settings` and DB `now()`, validate booking rules in venue timezone,
     - Mark overdue `PENDING` rows on that court as `EXPIRED` (`expires_at <= now()`),
     - Count active `PENDING` holds for this user across all courts (`status = 'PENDING' AND expires_at > now()`), reject with `422` if `>= max_pending_per_user`,
     - Calculate `total_price = court.hourly_rate * hours`, insert `PENDING` (with `expires_at = now() + hold_minutes`) or `CONFIRMED` (if `!proof_required`), mapping PostgreSQL exclusion violation (`23P01`) to `409` and unique `idempotency_key` race (`23505`) cleanly to `200`/`422`.
5. **Write unit & real-PostgreSQL integration tests (`server/tests/`):**
   - Unit tests (`server/tests/unit/time.test.ts`): whole-hour timezone validation (accepts `Asia/Manila`, `America/New_York`, `UTC`; rejects `Asia/Kolkata`, `Asia/Kathmandu`, invalid names), venue-time slot boundaries, booking rules.
   - Integration tests (`server/tests/integration/bookings/bookings.integration.test.ts` on `TEST_DATABASE_URL`): migration + RLS (+ non-bypass role block), seed idempotency (never overwrites or re-adds after court exists), parallel overlapping creates (exact 1 success, rest `409`), back-to-back bookings, overdue `PENDING` rebookable without sweep + cross-court hold limit ignoring overdue holds, `CANCELLED`/`EXPIRED`/`NO_SHOW` non-blocking, inactive court rejected, `OWNER`/`ADMIN` `403` on online booking, DB check constraints (`WALK_IN`/`BLOCK` `created_by`, `BLOCK` price 0, `end_at > start_at`, `PENDING` requires `expires_at`), and `idempotency_key` `200` replay vs `422` mismatch.
6. **Run migrations on dev DB, verify all checks, and update `FILETREE.md` & `LOG.md`.**

### Out of Scope
- Courts CRUD, venue settings API/UI, and public availability grid (**Slice 2**).
- `POST /api/bookings` HTTP route UI, payment proof upload to Supabase Storage, hold countdown, My Bookings (**Slice 3**).
- Payment approve/reject, cancellation (**Slice 4**).
- Owner all-bookings, walk-ins, blocks, no-show, sweep job, and Admin owner-account management (**Slice 5**).

## 5. Validation Strategy

1. **Static checks:**
   - `npm run lint` — exits `0` with zero errors/warnings across `client/` and `server/`.
   - `npm run typecheck` — exits `0` across `server` (`src`, `db`, `tests`) and `client`.
   - `npm run build` — exits `0` for both `server/` (`tsc`) and `client/` (`vite build`).
   - Verify `0001_phase1_auth.sql` is completely untouched (`git diff HEAD -- server/db/migrations/0001_phase1_auth.sql` is empty).
2. **Unit tests (`npm --workspace server run test:unit`):**
   - Existing Phase 1 auth unit tests (`12/12`) pass.
   - New `server/tests/unit/time.test.ts` proves whole-hour UTC offset timezone validation (`Asia/Manila`, `UTC`, `America/New_York` accepted; `Asia/Kolkata`, `Asia/Kathmandu`, bogus zones rejected), whole-hour slot checks, venue-hours & cutoff rules, and effective status derivation.
3. **Real-PostgreSQL integration tests (`npm test` against `TEST_DATABASE_URL` = `pickle_test`):**
   - Existing Phase 1 auth integration tests (`10/10`) continue to pass.
   - New `server/tests/integration/bookings/bookings.integration.test.ts` proves:
     - Fresh `0002_slice1_bookings.sql` migration applies cleanly (`btree_gist` installed, exclusion constraint present).
     - RLS enabled (`relrowsecurity = true`), zero `pg_policies`, and non-bypass role (`anon` / `NOBYPASSRLS`) denied on `venue_settings`, `courts`, and `bookings`.
     - Insert-only seed creates `venue_settings` + 3 courts once; re-running seed changes nothing, never overwrites modified settings/courts/users, and never re-adds default courts if at least 1 court exists.
     - Parallel overlapping `createOnlineBooking` calls (e.g., 10 concurrent calls on the same court/slot): exact `1` success, remaining fail with `409`.
     - Back-to-back bookings (`[10:00, 11:00)` + `[11:00, 12:00)`) both succeed.
     - `CANCELLED`, `EXPIRED`, and `NO_SHOW` bookings do not block a new booking on the same slot.
     - Overdue `PENDING` (`expires_at <= now()`) is expired in-transaction and rebookable with no sweep running; overdue `PENDING` on court B does not count toward `max_pending_per_user` when booking court A.
     - Active `PENDING` count `>= max_pending_per_user` rejects with `422`.
     - Inactive court (`is_active = false`) rejects with `422`.
     - `OWNER` and `ADMIN` actors receive `403` from `createOnlineBooking`.
     - Direct DB constraint checks: `WALK_IN` without `created_by` fails, `BLOCK` without `created_by` or with `total_price > 0` fails, `PENDING` without `expires_at` fails, `end_at <= start_at` fails, non-whole-hour `start_at`/`end_at` fails.
     - Server price snapshot (`hourly_rate * hours`) and `proof_required` on/off (`PENDING` vs `CONFIRMED`).
     - `idempotency_key` replay with same court & times returns original booking (`replayed: true` / `200`); same key with different court or times fails with `422`.
4. **Dev database migration & RLS check:**
   - Run `npm run migrate` against dev `DATABASE_URL` (`postgres`) and confirm `0002_slice1_bookings` applies cleanly with RLS enabled and `0` public policies on `venue_settings`, `courts`, and `bookings` (read-only `pg_class`/`pg_policies` query).
   - Confirm `git status` shows no `.env`, `node_modules/`, or `dist/` tracked.

## 6. Desired Codebase Structure

- `[NEW]` `server/db/migrations/0002_slice1_bookings.sql` — `btree_gist`, `venue_settings`, `courts`, `bookings`, exclusion & check constraints, indexes, partial unique `idempotency_key`, RLS with zero public policies + conditional `anon`/`authenticated` revokes
- `[MOD]` `server/db/seed/index.ts` — Add insert-only `seedVenueAndCourts(pool)` (default `venue_settings` + 3 default courts only if no courts exist) alongside existing Phase 1 account seed
- `[NEW]` `server/src/lib/time.ts` — Whole-hour UTC offset IANA timezone validator, venue-timezone slot boundary & open/close helpers, effective status helper
- `[NEW]` `server/src/modules/bookings/types.ts` — Shared `BookingKind`, `BookingStatus`, `ACTIVE_BLOCKING_STATUSES`, `VenueSettings`, `CourtRecord`, `BookingRecord`, `BookingError`
- `[NEW]` `server/src/modules/bookings/rules.ts` — Pure booking-rule validation (whole-hour boundaries, consecutive hours, venue open/close hours, booking window, lead cutoff, `getEffectiveBookingStatus`)
- `[NEW]` `server/src/modules/bookings/service.ts` — `createOnlineBooking` (`BOOKER`-only, `user -> court` lock order, idempotency `200`/`422`, inactive-court check, DB-time stale-hold expiry, cross-court pending-hold cap, server price snapshot, `409` overlap mapping)
- `[NEW]` `server/tests/unit/time.test.ts` — Unit tests for `time.ts` and `bookings/rules.ts`
- `[NEW]` `server/tests/integration/bookings/bookings.integration.test.ts` — Real-PostgreSQL integration tests against `TEST_DATABASE_URL` (`pickle_test`)
- `[MOD]` `.agents/plans/slice-1.md` — Expanded 6-section plan
- `[MOD]` `FILETREE.md`, `LOG.md` — Updated after Slice 1 verification passes

*(No changes to `0001_phase1_auth.sql` and no changes to `client/` in Slice 1.)*