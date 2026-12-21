# Slice 5: Owner Operations and Admin Owner-Account Management
Status: Complete.
Depends on: Phase 1 (`000c9b4`), Slice 1 (`1e81ae6`), Slice 2 (`140f161`), Slice 3 (`92137f4`), and Slice 4 (`58fbafc`).

## 1. Goal(s)

Complete the MVP operations suite for `OWNER` and `ADMIN` — all-bookings management, walk-in bookings, maintenance blocks, no-show marking, startup catch-up sweep — plus `ADMIN`-only lifecycle management for `OWNER` accounts:

- **Owner/Admin operations API (`OWNER` and `ADMIN` only; `BOOKER` `403`, guest `401`):**
  - `GET /api/owner/bookings` extended with optional venue-date range filters (`date_from`, `date_to` in `YYYY-MM-DD`), `can_mark_no_show` flag per booking (computed from DB `now()` and `no_show_grace_min`), and `no_show_grace_min` metadata.
  - `POST /api/owner/walk-ins` creates a `CONFIRMED` `WALK_IN` booking (`created_by = actor.id`, server-calculated `total_price = court.hourly_rate * hours`). Enforces court lock, active court check, overdue-`PENDING` expiry on that court, whole-hour boundaries, venue open/close hours, duration `1..max_hours_per_booking`, and allows booking the **current hour** (including after a `NO_SHOW` frees the slot) while rejecting already-ended hours (`422`) and overlaps (`409`).
  - `POST /api/owner/blocks` creates a `CONFIRMED` `BLOCK` booking (`total_price = 0`, required `note`, `created_by = actor.id`). Enforces court lock, active court check, overdue-`PENDING` expiry on that court, whole-hour boundaries, venue open/close hours, non-past current/future hours (`422`), and non-overlap (`409`).
  - `POST /api/owner/bookings/:id/no-show` atomically transitions `CONFIRMED` or `COMPLETED` (`ONLINE` / `WALK_IN` only; `BLOCK` rejected with `409`) to `NO_SHOW` strictly when DB `now() >= start_at + no_show_grace_min` (`422` before grace period ends, `409` from invalid status, `404` if missing), immediately freeing the slot so a walk-in may book the current hour.
  - Startup catch-up sweep in `server/src/server.ts` invokes idempotent `runSweep(pool)` best-effort on server boot (logging only counts, never PII/secrets), complementing `POST /api/jobs/sweep` and DB-time read/transition logic so ended `CONFIRMED` bookings become `COMPLETED` safely across sleep or restart.
- **Admin owner-account management API (`ADMIN` only; `OWNER` and `BOOKER` `403`, guest `401`):**
  - `GET /api/admin/owners` lists `OWNER` accounts (safe fields only — never `password_hash`).
  - `POST /api/admin/owners` creates a new `OWNER` account (Argon2id password hash, normalized lowercase email, duplicate email `409`, client role/active fields ignored).
  - `PATCH /api/admin/owners/:id` disables or re-enables an existing `OWNER` account (`422` if target is not `OWNER`, `404` if missing). Disabling (`is_active = false`) atomically revokes all active `refresh_tokens` with `revoke_reason = 'DISABLED'` so the disabled owner immediately cannot log in, refresh, or access protected endpoints. Re-enabling (`is_active = true`) allows fresh login only and never restores previously revoked sessions.
- **React UI (`client/`):**
  - Owner All-Bookings & Operations page (`/owner/bookings`, `ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}`) with filters (status, kind, court, date range), pagination, Cancel action, Mark No-Show action (shown only when `can_mark_no_show`), Walk-in booking form, and Maintenance Block form.
  - Admin Owner Accounts page (`/admin/owners`, `ProtectedRoute allowedRoles={['ADMIN']}`) with `Owner Accounts` nav link (visible to `ADMIN` only) to list, create, disable, and re-enable `OWNER` accounts.

## 2. Success Criteria

- [x] **Role, auth & CSRF enforcement (reusing Phase 1 `requireAuth`):**
  - Guest gets `401` on `POST /api/owner/walk-ins`, `POST /api/owner/blocks`, `POST /api/owner/bookings/:id/no-show`, `GET /api/admin/owners`, `POST /api/admin/owners`, and `PATCH /api/admin/owners/:id`.
  - `BOOKER` gets `403` on all `/api/owner/*` and `/api/admin/*` endpoints.
  - `OWNER` gets `403` on all `/api/admin/*` owner-account management endpoints (`GET /api/admin/owners`, `POST /api/admin/owners`, `PATCH /api/admin/owners/:id`).
  - Missing, `"null"`, or foreign `Origin` gets `403` on all state-changing `/api/owner/*` and `/api/admin/*` endpoints.
- [x] **Walk-ins & maintenance blocks (`WBS.md` Slice 5):**
  - `OWNER` and `ADMIN` can create a `WALK_IN` (`201`, `CONFIRMED`, server-computed `total_price`, `created_by` recorded) including for the **current hour**, and a `BLOCK` (`201`, `CONFIRMED`, `total_price = 0`, required `note`, `created_by` recorded).
  - Walk-in or block overlapping an active `ONLINE`, `WALK_IN`, or `BLOCK` booking is rejected with `409` (DB exclusion constraint).
  - Walk-in or block over an overdue `PENDING` hold expires the overdue hold and succeeds (`201`) even when sweep has not run.
  - Past ended hours, inactive courts, invalid hours, blank `guest_name` (walk-in), or blank `note` (block) fail with `422`.
- [x] **No-show & slot freeing (`WBS.md` Slice 5):**
  - `POST /api/owner/bookings/:id/no-show` fails with `422` before `start_at + no_show_grace_min`.
  - Succeeds (`200`, `NO_SHOW`) at/after `start_at + no_show_grace_min` for `CONFIRMED` and `COMPLETED` (`ONLINE` / `WALK_IN`), fails with `409` for `PENDING`, `CANCELLED`, `EXPIRED`, `NO_SHOW`, or `BLOCK`.
  - Marking a current-hour booking `NO_SHOW` frees the slot immediately so a walk-in for the same current hour succeeds (`201`).
- [x] **Auto-complete & sleep/restart-safe sweep (`WBS.md` Slice 5):**
  - Ended `CONFIRMED` bookings transition to `COMPLETED` via `POST /api/jobs/sweep` (and display effective `COMPLETED` on reads even before sweep runs).
  - Running `POST /api/jobs/sweep` repeatedly is idempotent (`0` extra changes on repeat) and safe across server sleep or restart.
- [x] **Admin owner-account management (`WBS.md` Slice 5):**
  - `ADMIN` can list (`GET /api/admin/owners`), create (`POST /api/admin/owners` -> `201`, `role = 'OWNER'`, duplicate email -> `409`, zero `password_hash` in response), disable (`PATCH /api/admin/owners/:id` with `is_active: false`), and re-enable (`is_active: true`) `OWNER` accounts.
  - Disabling an `OWNER` atomically revokes all their active `refresh_tokens` (`revoke_reason = 'DISABLED'`), immediately blocking login (`401`), refresh (`401`), and protected API requests (`401`).
  - Re-enabling an `OWNER` allows a fresh login (`200`) but does NOT restore previously revoked refresh tokens or old access-token session families (old cookies still return `401`).
  - Attempting to patch a `BOOKER` or `ADMIN` via `PATCH /api/admin/owners/:id` returns `422`.
- [x] **React UI (`client/`):**
  - `OWNER` and `ADMIN` can use `/owner/bookings` to filter/paginate all bookings, cancel active bookings, mark eligible bookings `NO_SHOW`, create walk-ins, and create maintenance blocks; `BOOKER` sees "Not authorized".
  - `ADMIN` can use `/admin/owners` to list, create, disable, and re-enable `OWNER` accounts; `OWNER` and `BOOKER` see "Not authorized".
- [x] **Applied migrations (`0001_phase1_auth.sql`, `0002_slice1_bookings.sql`) are untouched.**
- [x] **`npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1–5 on `pickle_test`), and `npm run build` all pass**, and `client/src` + `client/dist` contain zero Supabase keys, DB URLs, `localStorage`/`sessionStorage`, or `Authorization` headers.

## 3. Documentation to Reference

- [AGENTS.md](../../AGENTS.md) — Centralized booking service, sleep/restart-safe sweep, disabled-account revocation & re-enable rules, ADMIN-only owner management, no-mock PostgreSQL rule, no passwords/tokens in logs
- [PRD.md](../../PRD.md) — Roles (`OWNER` vs `ADMIN`), walk-in current-hour rule, block rule, no-show grace & slot freeing, auto-complete
- [WBS.md](../../WBS.md) — Slice 5 scope and done-when criteria
- [LOG.md](../../LOG.md) — Locked decisions (NO_SHOW frees slot, walk-in current hour, disable revokes sessions, re-enable does not restore old sessions)
- [FILETREE.md](../../FILETREE.md) — Target locations for `server/src/modules/owners/`, `server/src/routes/admin.ts`, `client/src/pages/owner/`, `client/src/pages/admin/`
- [schema.md](../reference/schema.md) — `WALK_IN`/`BLOCK` DB constraints (`guest_name`/`note`/`created_by`/`total_price = 0`), exclusion constraint excluding `NO_SHOW`, `refresh_tokens.revoke_reason = 'DISABLED'`
- [ui-api.md](../reference/ui-api.md) — `GET /api/owner/bookings`, `POST /api/owner/walk-ins`, `POST /api/owner/blocks`, `POST /api/owner/bookings/:id/no-show`, `GET/POST /api/admin/owners`, `PATCH /api/admin/owners/:id`
- [user-flows.md](../reference/user-flows.md) — Owner all-bookings, walk-in, block, no-show flows; Admin owner-account management flow
- [phase-1-auth.md](phase-1-auth.md) & [slice-4.md](slice-4.md) — Existing `requireAuth`, `hashPassword`, `normalizeEmail`, `revokeAllUserSessions`, `listOwnerBookings`, and `runSweep` to reuse without duplication

## 4. Task List

1. **Booking rules & validation (`server/src/modules/bookings/`):**
   - Add pure helpers in `server/src/modules/bookings/rules.ts`:
     - `validateStaffSlotRules({ startAt, endAt, dbNow, settings, maxHours })` — whole-hour boundaries, same venue date, within `open_time..close_time`, allows current hour (`startAt >= floorToWholeHour(dbNow)`), rejects past ended hours, enforces `1..maxHours` (`max_hours_per_booking` for walk-ins, full open-to-close span for blocks).
     - `canMarkNoShow(booking, dbNow, noShowGraceMin)` — `kind IN ('ONLINE', 'WALK_IN')`, raw/effective status in `('CONFIRMED', 'COMPLETED')`, and `dbNow >= start_at + noShowGraceMin`.
   - Extend `server/src/modules/bookings/validation.ts` with `createWalkInSchema`, `createBlockSchema`, and optional `date_from` / `date_to` (`YYYY-MM-DD`) on `ownerBookingsQuerySchema`.
2. **Walk-in, block, no-show & owner listing updates (`server/src/modules/bookings/service.ts`):**
   - Extend `OwnerBookingView` with `can_mark_no_show: boolean` and `listOwnerBookings` with `date_from`/`date_to` venue-date filtering and `no_show_grace_min` in response.
   - Add `createWalkInBooking(pool, actor, input)` (`OWNER`/`ADMIN`, locks court `FOR UPDATE`, confirms active, expires overdue `PENDING` on that court, validates `validateStaffSlotRules`, calculates `total_price = court.hourly_rate * hours`, inserts `kind = 'WALK_IN'`, `status = 'CONFIRMED'`, `created_by = actor.id`, maps `23P01` -> `409`).
   - Add `createBlockBooking(pool, actor, input)` (`OWNER`/`ADMIN`, locks court `FOR UPDATE`, confirms active, expires overdue `PENDING` on that court, validates `validateStaffSlotRules`, inserts `kind = 'BLOCK'`, `status = 'CONFIRMED'`, `total_price = 0`, `note`, `created_by = actor.id`, maps `23P01` -> `409`).
   - Add `markBookingNoShow(pool, bookingId, actor)` (`OWNER`/`ADMIN`, atomic conditional `UPDATE` checking `kind IN ('ONLINE', 'WALK_IN')`, `status IN ('CONFIRMED', 'COMPLETED')`, and DB `now() >= start_at + no_show_grace_min`, mapping `0` rows accurately to `404`, `409`, or `422`).
3. **Startup catch-up sweep (`server/src/server.ts`):**
   - Call `runSweep(pool)` best-effort on server startup, logging only `{ expiredCount, completedCount }` when non-zero (never PII/secrets) and catching non-fatal errors so startup never crashes.
4. **Admin owner-account management (`server/src/modules/owners/`, `server/src/routes/admin.ts`):**
   - Create `server/src/modules/owners/validation.ts` (`ownerIdParamSchema`, `createOwnerSchema`, `patchOwnerSchema`).
   - Create `server/src/modules/owners/service.ts`:
     - `listOwnerAccounts(pool)` — returns all `role = 'OWNER'` rows with safe fields only (no `password_hash`).
     - `createOwnerAccount(pool, input)` — Argon2id `hashPassword`, `role = 'OWNER'`, `is_active = true`, duplicate email `23505` -> `409`.
     - `setOwnerActiveStatus(pool, ownerId, isActive)` — transaction locking `users` row `FOR UPDATE`, `404` if missing, `422` if `role !== 'OWNER'`, updates `is_active`, and when `isActive === false` revokes all active `refresh_tokens` with `revoke_reason = 'DISABLED'` (never restores revoked sessions on re-enable).
   - Create `server/src/routes/admin.ts` mounted at `/api/admin` using Phase 1 `requireAuth(['ADMIN'], ...)` with `GET /ping`, `GET /owners`, `POST /owners`, and `PATCH /owners/:id`.
5. **Wire routes (`server/src/routes/owner.ts`, `server/src/app.ts`):**
   - Add `POST /walk-ins`, `POST /blocks`, and `POST /bookings/:id/no-show` to `createOwnerRouter`.
   - Replace inline `/api/admin/ping` in `server/src/app.ts` with `app.use('/api/admin', createAdminRouter({ pool, config }))`.
6. **React UI (`client/`):**
   - Extend `client/src/lib/booking-api.ts` with `can_mark_no_show`, `no_show_grace_min`, `date_from`/`date_to` filter params, `createWalkIn`, `createBlock`, and `markNoShow`.
   - Create `client/src/lib/admin-api.ts` (`OwnerAccount`, `fetchAdminOwners`, `createAdminOwner`, `setAdminOwnerActive`).
   - Create `client/src/pages/owner/OwnerBookingsPage.tsx` (`/owner/bookings` — filterable/paginated all-bookings table with Cancel + Mark No-Show actions, Walk-in form, Maintenance Block form, loading/empty/error states).
   - Create `client/src/pages/admin/AdminOwnersPage.tsx` (`/admin/owners` — list, create, disable, re-enable `OWNER` accounts with clear session-revocation messaging, loading/empty/error states).
   - Wire `/owner/bookings` (`Bookings` nav link for `OWNER`/`ADMIN`), `/admin/owners` (`Owner Accounts` nav link for `ADMIN` only, `/admin` redirecting to `/admin/owners`) in `client/src/App.tsx` and add styles in `client/src/styles.css`.
7. **Unit & real-PostgreSQL integration tests (`server/tests/`):**
   - Unit tests (`server/tests/unit/slice5.test.ts`): `validateStaffSlotRules` (current hour allowed, past ended hour rejected, out-of-hours, cross-midnight, walk-in max hours vs block multi-hour), `canMarkNoShow` grace boundary (`-1ms` / `0ms` / `+1ms`, `BLOCK` rejected), walk-in/block/admin-owner schemas.
   - Integration tests (`server/tests/integration/slice5/slice5.integration.test.ts` on `pickle_test` — real DB, real Express routes):
     - Role/auth/CSRF matrix: guest `401`, `BOOKER` `403` on all owner+admin routes, `OWNER` `403` on all `/api/admin/owners*` routes, missing/foreign `Origin` `403`.
     - Walk-in & block creation: valid walk-in (including current hour) calculates server price and sets `CONFIRMED`; valid block sets `total_price = 0`; overlap against existing `ONLINE`/`WALK_IN`/`BLOCK` returns `409`; walk-in/block over un-swept overdue `PENDING` expires it and succeeds `201`; inactive court / past ended hour / blank note or guest_name returns `422`.
     - No-show & slot freeing: before grace period returns `422`; `BLOCK` or `PENDING` returns `409`; at/after grace succeeds (`200`, `NO_SHOW`) and frees the current-hour slot so a walk-in for that same current hour succeeds (`201`).
     - Auto-complete & idempotent sweep: ended `CONFIRMED` booking becomes `COMPLETED` on `POST /api/jobs/sweep`; repeating sweep returns `expiredCount = 0, completedCount = 0`; `GET /api/owner/bookings` reflects effective `COMPLETED` even before sweep runs and supports status/kind/court/date filters + pagination.
     - Admin owner-account lifecycle: `ADMIN` creates `OWNER` (`201`, duplicate `409`, no `password_hash` leaked), new `OWNER` logs in (`200`) and accesses `/api/owner/courts` (`200`), `ADMIN` disables `OWNER` (`200`, revokes all `refresh_tokens` as `DISABLED`), disabled `OWNER` immediately gets `401` on `/api/owner/courts`, `/api/auth/refresh`, and `/api/auth/login`; `ADMIN` re-enables `OWNER` (`200`), old access/refresh cookies STILL return `401` (old sessions not restored), while fresh login succeeds (`200`); patching `ADMIN` or `BOOKER` returns `422`.
8. **Verification & docs:** Run `npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1–5 on `pickle_test`), `npm run build`, scan `client/src` + `client/dist`, confirm applied migrations untouched, update `FILETREE.md`, `LOG.md`, and `.agents/plans/slice-5.md` (do not commit until approved).

### Out of Scope
- Online payment gateways, automated refunds, peak/off-peak pricing, email/SMS notifications, multi-venue, recurring bookings, waitlist, memberships, or hours crossing midnight (**Phase 2 / Out of Scope in `PRD.md`**).
- New SQL migrations (all required tables and columns already exist in `0001_phase1_auth.sql` and `0002_slice1_bookings.sql`).

## 5. Validation Strategy

1. **Static & migration-immutability checks:**
   - `npm run lint` — exits `0` with zero errors/warnings across `client/` and `server/`.
   - `npm run typecheck` — exits `0` across `server` (`src`, `db`, `tests`) and `client`.
   - `npm run build` — exits `0` for `server/` (`tsc`) and `client/` (`vite build`).
   - `Select-String` scan on `client/src` and `client/dist` confirms zero matches for `supabase|DATABASE_URL|service_role|postgresql://|localStorage|sessionStorage|Authorization`.
   - `git diff HEAD -- server/db/migrations/` is empty (`0001_phase1_auth.sql` and `0002_slice1_bookings.sql` untouched).
2. **Unit tests (`npm --workspace server run test:unit`):**
   - Existing Phase 1 + Slice 1–4 unit tests pass.
   - New `server/tests/unit/slice5.test.ts` proves staff slot rules, no-show grace boundary math, and walk-in/block/admin-owner schemas.
3. **Real-PostgreSQL integration tests (`npm test` against `TEST_DATABASE_URL` = `pickle_test`):**
   - Existing Phase 1 + Slice 1–4 tests and new `server/tests/integration/slice5/slice5.integration.test.ts` all pass together, proving every Slice 5 walk-in, block, overlap, no-show, auto-complete/sweep, and admin owner-account disable/re-enable criterion against real PostgreSQL.

## 6. Desired Codebase Structure

**Server (`server/`)**
- `[MOD]` `server/src/modules/bookings/rules.ts` — Add `validateStaffSlotRules` and `canMarkNoShow`
- `[MOD]` `server/src/modules/bookings/validation.ts` — Add `createWalkInSchema`, `createBlockSchema`, and `date_from`/`date_to` on `ownerBookingsQuerySchema`
- `[MOD]` `server/src/modules/bookings/service.ts` — Extend `listOwnerBookings` (`date_from`/`date_to`, `can_mark_no_show`, `no_show_grace_min`); add `createWalkInBooking`, `createBlockBooking`, and `markBookingNoShow`
- `[NEW]` `server/src/modules/owners/validation.ts` — Zod schemas for admin owner-account endpoints
- `[NEW]` `server/src/modules/owners/service.ts` — `listOwnerAccounts`, `createOwnerAccount`, `setOwnerActiveStatus` (transactional disable + session revocation)
- `[NEW]` `server/src/routes/admin.ts` — `GET /api/admin/ping`, `GET /api/admin/owners`, `POST /api/admin/owners`, `PATCH /api/admin/owners/:id`
- `[MOD]` `server/src/routes/owner.ts` — Add `POST /walk-ins`, `POST /blocks`, `POST /bookings/:id/no-show`
- `[MOD]` `server/src/app.ts` — Mount `createAdminRouter` at `/api/admin`
- `[MOD]` `server/src/server.ts` — Best-effort startup catch-up `runSweep(pool)`
- `[NEW]` `server/tests/unit/slice5.test.ts` — Unit tests for staff slot rules, no-show grace, and Slice 5 schemas
- `[NEW]` `server/tests/integration/slice5/slice5.integration.test.ts` — Real-PostgreSQL integration tests on `pickle_test`

**Client (`client/`)**
- `[MOD]` `client/src/lib/booking-api.ts` — Add `can_mark_no_show`, `no_show_grace_min`, date filters, `createWalkIn`, `createBlock`, `markNoShow`
- `[NEW]` `client/src/lib/admin-api.ts` — Typed helpers for `GET/POST/PATCH /api/admin/owners`
- `[NEW]` `client/src/pages/owner/OwnerBookingsPage.tsx` — `/owner/bookings` all-bookings filters, Cancel, Mark No-Show, Walk-in form, Maintenance Block form
- `[NEW]` `client/src/pages/admin/AdminOwnersPage.tsx` — `/admin/owners` list, create, disable, and re-enable `OWNER` accounts
- `[MOD]` `client/src/App.tsx` & `client/src/styles.css` — Wire `/owner/bookings`, `/admin/owners`, nav links (`Bookings` for staff, `Owner Accounts` for `ADMIN` only), and form/filter styles

**Docs**
- `[NEW]` `.agents/plans/slice-5.md` — Saved 6-section `/piv-slice` plan
- `[MOD]` `FILETREE.md`, `LOG.md` — Updated after Slice 5 verification passes

*(No changes to `server/db/migrations/0001_phase1_auth.sql` or `0002_slice1_bookings.sql`.)*