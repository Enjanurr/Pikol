# Slice 2: Courts CRUD, Venue Settings and Availability Grid
Status: Complete.
Depends on: Phase 1 (`000c9b4`) and Slice 1 (`1e81ae6`: `0002_slice1_bookings.sql`, `time.ts`, `bookings/` rules & service, `pickle_test` DB).

## 1. Goal(s)

Deliver public court availability and OWNER/ADMIN management of courts and venue settings on top of Phase 1 auth and Slice 1 booking schema/helpers:

- **Public availability & active courts (Express + React):** `GET /api/courts` (active courts only, ordered by `sort_order`, no hardcoded count) and `GET /api/availability?date=YYYY-MM-DD` (reads real Slice 1 `bookings`, `courts`, `venue_settings` in the venue timezone; overdue `PENDING` treated as free; `CANCELLED`, `EXPIRED`, and `NO_SHOW` do not block; exposes slot states `open | held | booked | blocked` with zero booker PII), plus a mobile-scrollable React public Availability Grid page with a date picker and dynamic court columns (adding a 4th court appears automatically with no code change).
- **Owner/Admin Courts CRUD & Venue Settings (Express + React):** Reuse Phase 1's `requireAuth(['OWNER', 'ADMIN'])` guard (no duplicate auth guards; Guest `401`, `BOOKER` `403` on every management route) for `GET/POST /api/owner/courts`, `PATCH /api/owner/courts/:id` (edit name/type/rate/sort_order, deactivate keeping history & returning warning/list of future active bookings, and reactivate; rate changes never alter existing bookings), and `GET/PATCH /api/owner/settings` (validate `close_time > open_time`, whole-hour times, valid whole-hour UTC offset IANA timezone rejecting half/45-min zones with `422`; existing bookings unaffected), plus Owner/Admin React pages behind `ProtectedRoute` (loading state with no flash, guest -> `/login?next=...` -> return, wrong role -> Not authorized page).
- **Zero duplicate schema/logic:** Reuse Slice 1's tables (`courts`, `venue_settings`, `bookings`), `server/src/lib/time.ts`, and `server/src/modules/bookings/` rules/status helpers; never edit applied migrations (`0001_phase1_auth.sql`, `0002_slice1_bookings.sql`).

## 2. Success Criteria

- [x] `GET /api/courts` (public) returns only active courts (`is_active = true`) ordered by `sort_order, created_at`, with no hardcoded court count.
- [x] `GET /api/availability?date=YYYY-MM-DD` (public) validates date format and venue booking window (`today .. today + booking_window_days` in `venue_settings.timezone`; bad or out-of-window date returns `422`), returns dynamic active courts and 1-hour slots across `[open_time, close_time)` in the venue timezone (correct even when server/browser timezone differs from the venue), and returns zero booker PII (`user_id`, `email`, `name`, `phone`, `guest_name`, `guest_phone`, `note`, `payment_reference`).
- [x] Availability reads real Slice 1 `public.bookings`: active `PENDING` (`expires_at > now()`) shows `held`; `CONFIRMED`/`COMPLETED` (`ONLINE`/`WALK_IN`) shows `booked`; `CONFIRMED`/`COMPLETED` (`BLOCK`) shows `blocked`; overdue `PENDING` (`expires_at <= now()`), `CANCELLED`, `EXPIRED`, and `NO_SHOW` show `open`.
- [x] A booking created via Slice 1's `createOnlineBooking` service immediately shows as taken (`held` when `proof_required = true`, `booked` when `proof_required = false`) on `GET /api/availability`.
- [x] Adding a 4th court via `POST /api/owner/courts` makes it appear immediately in `GET /api/courts`, `GET /api/availability`, and the React grid with no code change; duplicate court name returns `409`.
- [x] `PATCH /api/owner/courts/:id` updates court fields (`name`, `type`, `hourly_rate`, `sort_order`), deactivates (`is_active = false`), and reactivates (`is_active = true`):
  - Rate changes keep existing bookings' `total_price` untouched.
  - Deactivating locks the court row (`FOR UPDATE`), removes the court from public `GET /api/courts` and `GET /api/availability`, preserves all booking history (never hard-deletes), and returns active future bookings (`futureBookings`) so the UI warns the owner/admin.
  - Reactivating restores the court to public views.
- [x] `GET /api/owner/settings` and `PATCH /api/owner/settings` read and update singleton `venue_settings` (`id = 1`); invalid hours (`close_time <= open_time` or non-whole-hour) and invalid or non-whole-hour UTC offset timezones (e.g., `Asia/Kolkata`) return `422`; existing bookings remain unaffected.
- [x] Phase 1's `requireAuth(['OWNER', 'ADMIN'])` guard is reused with no duplicate auth guard: Guest gets `401` and `BOOKER` gets `403` on every management endpoint (`GET/POST /api/owner/courts`, `PATCH /api/owner/courts/:id`, `GET/PATCH /api/owner/settings`); `OWNER` and `ADMIN` succeed; CSRF Origin check still enforces `403` on bad/missing `Origin`.
- [x] React `ProtectedRoute` shows a loading state while checking `/api/auth/me` (zero flash of protected content), sends guests to `/login?next=<path>` and returns them after login, and shows a `"Not authorized"` page for wrong roles (`BOOKER` visiting `/owner/courts` or `/owner/settings`).
- [x] Public Availability Grid React page renders date picker, dynamic court columns, open/held/booked/blocked states, loading/empty/error states, and horizontal scroll on mobile; Owner/Admin Courts & Settings pages provide full CRUD, deactivate warning banner with future bookings list, reactivate button, and settings form.
- [x] Applied migrations (`0001_phase1_auth.sql`, `0002_slice1_bookings.sql`) are untouched.
- [x] `npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1 + Slice 2 on `pickle_test`), and `npm run build` all pass, with zero Supabase keys/DB URLs/Web Storage in `client/dist`.

## 3. Documentation to Reference

- [AGENTS.md](../../AGENTS.md) — Stack, domain rules (never hardcode court count/hours/rates, never hard-delete courts, venue timezone), security & no-mock validation rules
- [PRD.md](../../PRD.md) — Court rules, configurable booking rules & defaults, lifecycle
- [WBS.md](../../WBS.md) — Slice 2 goals and done-when criteria
- [LOG.md](../../LOG.md) — Locked decisions (whole-hour timezones, `NO_SHOW` non-blocking, DB-time sleep-safe reads)
- [FILETREE.md](../../FILETREE.md) — Target module/route/page locations (`courts/`, `settings/`, `availability/`, `pages/public/`, `pages/owner/`)
- [schema.md](../reference/schema.md) — `courts`, `venue_settings`, `bookings` tables, court deactivation lock order, sleep-safe read rules
- [ui-api.md](../reference/ui-api.md) — Public & owner endpoint specs (`/api/courts`, `/api/availability`, `/api/owner/courts`, `/api/owner/settings`) and views
- [user-flows.md](../reference/user-flows.md) — Visitor grid flow, Owner/Admin courts & settings flows, loading/empty/error/unauthorized states
- [phase-1-auth.md](phase-1-auth.md) — Phase 1 `requireAuth` guard, CSRF, `api-client`
- [slice-1.md](slice-1.md) — Existing `0002_slice1_bookings.sql` schema, `time.ts`, and `bookings/` rules/service to reuse directly without duplicating

## 4. Task List

1. **Courts backend module (`server/src/modules/courts/`):**
   - `validation.ts`: Zod schemas for creating (`name` trimmed 1–100, `type` trimmed 1–60, `hourly_rate` int `>= 0`, optional `sort_order` int) and patching (`name`, `type`, `hourly_rate`, `sort_order`, `is_active`, requiring at least one field) a court, plus UUID validation on `:id`.
   - `service.ts`:
     - `listActiveCourts(pool)` — `WHERE is_active = TRUE ORDER BY sort_order ASC, created_at ASC`.
     - `listAllCourts(pool)` — returns all courts (active + inactive) ordered by `sort_order ASC, created_at ASC`, with active future booking count per court (using DB `now()`, excluding overdue `PENDING`, `CANCELLED`, `EXPIRED`, `NO_SHOW`) so owners see impact before deactivating.
     - `createCourt(pool, input)` — inserts new active court; maps PG `23505` duplicate name to `409`.
     - `updateCourt(pool, courtId, patch)` — inside `withTransaction`, locks the `courts` row `FOR UPDATE` (same lock as Slice 1 booking creation), updates allowed fields (`404` if missing, `409` on duplicate name), never touches existing bookings' `total_price`, and when `is_active` transitions to `false` (or stays `false`), queries active future bookings on that court (`end_at > now()`, effective status `PENDING` with `expires_at > now()` or `CONFIRMED`) and returns `{ court, futureBookings }` (`id`, `kind`, `status`, `start_at`, `end_at`) so the UI warns the owner/admin cleanly.
2. **Venue Settings backend module (`server/src/modules/settings/`):**
   - `validation.ts`: Zod patch schema validating `timezone` via Slice 1's `isValidWholeHourTimezone`, `open_time` & `close_time` via `parseTimeToHour` (`close_time > open_time`), `currency` (1–10 chars), and positive/non-negative bounds for all numeric rules (`booking_window_days >= 1`, `lead_cutoff_min >= 0`, `cancel_cutoff_hours >= 0`, `hold_minutes >= 1`, `review_window_hours >= 1`, `no_show_grace_min >= 0`, `max_hours_per_booking >= 1`, `max_pending_per_user >= 1`, `proof_required` boolean), returning `422` on any rule violation.
   - `service.ts`: `getVenueSettings(pool)` and `updateVenueSettings(pool, patch)` operating on singleton `id = 1` (validating merged `open_time < close_time` on partial updates so partial patches cannot leave invalid hours; existing bookings untouched).
3. **Availability backend module (`server/src/modules/availability/`):**
   - `service.ts`: `getAvailabilityForDate(pool, dateParam)`:
     - Reads singleton `venue_settings` + DB `now() AS db_now`.
     - Defaults `date` to `today` in venue timezone if omitted, or validates `YYYY-MM-DD` via `parseDateString` (`422` if invalid) and enforces `today <= date <= addDaysToDateString(today, booking_window_days)` (`422` if out of window).
     - Fetches active courts (`listActiveCourts`) dynamically and builds 1-hour slot boundaries `[openHour .. closeHour)` using Slice 1's `venueDateHourToUtc`.
     - Queries real rows from `public.bookings` for those active courts overlapping `[dayStartUtc, dayEndUtc)`.
     - Evaluates each booking with Slice 1's `getEffectiveBookingStatus(row, dbNow)`: overdue `PENDING`, `CANCELLED`, `EXPIRED`, `NO_SHOW` are ignored (`open`); active `PENDING` -> `held`; `CONFIRMED`/`COMPLETED` with `kind === 'BLOCK'` -> `blocked`; `CONFIRMED`/`COMPLETED` with `kind IN ('ONLINE', 'WALK_IN')` -> `booked`.
     - Returns `{ date, timezone, currency, openTime, closeTime, bookingWindowDays, minDate, maxDate, slots: [{ hour, label, startAt, endAt }], courts: [{ id, name, type, hourlyRate, sortOrder, slots: [{ startAt, endAt, state }] }] }` — zero booker PII.
4. **Express routes (`server/src/routes/public.ts`, `server/src/routes/owner.ts`, `server/src/app.ts`):**
   - Public router: `GET /api/courts`, `GET /api/availability`.
   - Owner router (protected by Phase 1's `requireAuth(['OWNER', 'ADMIN'])` — no second auth guard): `GET /api/owner/courts`, `POST /api/owner/courts`, `PATCH /api/owner/courts/:id`, `GET /api/owner/settings`, `PATCH /api/owner/settings` (keeping `/api/owner/ping` intact).
   - Mount both routers in `server/src/app.ts` (CSRF Origin middleware already protects all `/api/*` writes).
5. **React UI (`client/src/`):**
   - Add typed wrappers in `client/src/lib/venue-api.ts` using `apiFetch` for public courts/availability and owner courts/settings endpoints.
   - Update `ProtectedRoute.tsx` copy to clearly display `"Not authorized"` on role mismatch while keeping the zero-flash loading state and `/login?next=...` redirect + return.
   - Build public Availability Grid (`client/src/pages/public/AvailabilityPage.tsx`, rendered at `/` alongside clean nav links to `/owner/courts` and `/owner/settings` for `OWNER`/`ADMIN`): date picker bounded to venue window, horizontally scrollable table on mobile, dynamic court columns, color-coded `open` / `held` / `booked` / `blocked` slot cells, loading/empty/error states.
   - Build Owner/Admin Courts page (`client/src/pages/owner/OwnerCourtsPage.tsx` at `/owner/courts`): list active & inactive courts, create court form, inline edit form (name, type, hourly rate, sort order), deactivate action (showing future-bookings warning banner/list when returned) & reactivate button.
   - Build Owner/Admin Settings page (`client/src/pages/owner/OwnerSettingsPage.tsx` at `/owner/settings`): view & edit venue timezone, open/close hours, currency, booking window, cutoffs, hold/review windows, no-show grace, max hours, max pending holds, and `proof_required` toggle with server validation error display.
6. **Tests (`server/tests/`):**
   - Unit tests (`server/tests/unit/slice2.test.ts`): court & settings Zod validation (valid/invalid hours, whole-hour vs half-hour timezone rejection), slot-state mapping (`open`/`held`/`booked`/`blocked`, overdue `PENDING` free, `NO_SHOW`/`CANCELLED`/`EXPIRED` free, zero PII).
   - Integration tests (`server/tests/integration/slice2/slice2.integration.test.ts` on `TEST_DATABASE_URL` = `pickle_test`): role/CSRF guards, dynamic 4th court, rate-change snapshot safety, deactivate warning & history preservation + reactivate, real Slice 1 `createOnlineBooking` appearing on grid, timezone shifts & invalid zone/hour/date `422`.
7. **Verification & docs:** Run `npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1 + Slice 2 on `pickle_test`), `npm run build`, verify `client/dist` has zero secrets/Web Storage, verify `0001`/`0002` migrations untouched, and update `FILETREE.md` and `LOG.md` (do not commit until approved).

### Out of Scope
- Booker booking creation UI (`POST /api/bookings` route/confirm/hold pages), payment proof upload to Supabase Storage, My Bookings (**Slice 3**).
- Payment approve/reject and cancellation (**Slice 4**).
- Owner all-bookings view, walk-in form, block form, no-show action, `/api/jobs/sweep`, and Admin owner-account management (**Slice 5**).
- New SQL migrations (all Slice 2 tables and columns already exist in `0002_slice1_bookings.sql`).

## 5. Validation Strategy

1. **Static & migration-immutability checks:**
   - `npm run lint` — exits `0` with zero errors/warnings across `client/` and `server/`.
   - `npm run typecheck` — exits `0` for `server` (`src`, `db`, `tests`) and `client`.
   - `npm run build` — exits `0` for `server/` (`tsc`) and `client/` (`vite build`).
   - `Select-String` scan on `client/src` and `client/dist` confirms zero matches for `supabase|DATABASE_URL|service_role|postgresql://|localStorage|sessionStorage|Authorization`.
   - `git diff HEAD -- server/db/migrations/` is empty (applied migrations `0001_phase1_auth.sql` and `0002_slice1_bookings.sql` are untouched).
2. **Unit tests (`npm --workspace server run test:unit`):**
   - Existing Phase 1 (`auth.test.ts`, `12` tests) + Slice 1 (`time.test.ts`, `5` tests) pass.
   - New `server/tests/unit/slice2.test.ts` proves court/settings Zod validators (whole-hour time checks, `close > open`, whole-hour vs half-hour timezone rejection) and availability slot-state mapping (`open` / `held` / `booked` / `blocked`, overdue `PENDING` free, `CANCELLED`/`EXPIRED`/`NO_SHOW` free).
3. **Real-PostgreSQL integration tests (`npm test` against `TEST_DATABASE_URL` = `pickle_test`):**
   - Phase 1 (`auth.integration.test.ts`, `10` tests), Slice 1 (`bookings.integration.test.ts`, `8` tests), and new Slice 2 (`slice2.integration.test.ts`) all pass together:
     - Role & CSRF enforcement: Guest `401` and `BOOKER` `403` on all 5 endpoints (`GET /api/owner/courts`, `POST /api/owner/courts`, `PATCH /api/owner/courts/:id`, `GET /api/owner/settings`, `PATCH /api/owner/settings`); `OWNER` and `ADMIN` succeed; bad/missing `Origin` returns `403`.
     - Dynamic court count: Adding a 4th court via `POST /api/owner/courts` makes it appear immediately on `GET /api/courts` and `GET /api/availability` with no code change; duplicate name returns `409`.
     - Court edit, deactivate & reactivate: Updating `hourly_rate` keeps existing booking `total_price` unchanged; deactivating removes the court from public `GET /api/courts` and `GET /api/availability`, preserves existing bookings in DB, and returns active `futureBookings` for owner warning; reactivating brings the court back to public endpoints.
     - Real booking integration (Slice 1 service): Booking created via `createOnlineBooking` appears as `held` (when `proof_required = true`) or `booked` (when `proof_required = false`); `WALK_IN` shows `booked`; `BLOCK` shows `blocked`; overdue `PENDING`, `CANCELLED`, `EXPIRED`, and `NO_SHOW` show `open`; response JSON contains zero booker PII (`user_id`, `email`, `name`, `phone`, `guest_name`, `note`).
     - Timezone & settings rules: Updating `venue_settings.timezone` to a different whole-hour zone (e.g., `America/New_York`) shifts UTC slot boundaries accurately regardless of host TZ; invalid hours (`22:00`–`06:00`, `06:30`) and non-whole-hour timezone (`Asia/Kolkata`) return `422`; malformed or out-of-window `?date=` returns `422`.
4. **Manual / browser verification checklist (spot-check via `http://localhost:5173`):**
   - Guest visiting `/owner/courts` or `/owner/settings` shows loading state (no flash), redirects to `/login?next=/owner/courts`, and returns after OWNER/ADMIN login.
   - Logged-in `BOOKER` visiting `/owner/courts` sees the `"Not authorized"` page.
   - Public grid at `/` displays active courts dynamically, scrolls horizontally on mobile, and updates immediately after adding/deactivating a court.

## 6. Desired Codebase Structure

**Server (`server/`)**
- `[NEW]` `server/src/modules/courts/validation.ts` — Zod schemas for court create/patch and UUID param
- `[NEW]` `server/src/modules/courts/service.ts` — `listActiveCourts`, `listAllCourts` (with future active booking counts), `createCourt`, `updateCourt` (locks court row `FOR UPDATE`, returns `futureBookings` on deactivation, reactivate support)
- `[NEW]` `server/src/modules/settings/validation.ts` — Zod schema reusing Slice 1's `isValidWholeHourTimezone` and `parseTimeToHour`
- `[NEW]` `server/src/modules/settings/service.ts` — `getVenueSettings`, `updateVenueSettings` (singleton `id = 1`, validates merged `open_time < close_time`)
- `[NEW]` `server/src/modules/availability/service.ts` — `getAvailabilityForDate` (reads real Slice 1 `bookings`, `courts`, `venue_settings`, reuses `getEffectiveBookingStatus` and `time.ts`, zero booker PII)
- `[NEW]` `server/src/routes/public.ts` — `GET /api/courts`, `GET /api/availability`
- `[NEW]` `server/src/routes/owner.ts` — `GET /api/owner/ping`, `GET/POST /api/owner/courts`, `PATCH /api/owner/courts/:id`, `GET/PATCH /api/owner/settings` (all reusing Phase 1's `requireAuth(['OWNER', 'ADMIN'])`)
- `[MOD]` `server/src/app.ts` — Mount `createPublicRouter` and `createOwnerRouter`
- `[NEW]` `server/tests/unit/slice2.test.ts` — Unit tests for court/settings validation and slot-state mapping
- `[NEW]` `server/tests/integration/slice2/slice2.integration.test.ts` — Real-PostgreSQL integration tests against `pickle_test`

**Client (`client/`)**
- `[NEW]` `client/src/lib/venue-api.ts` — Typed API helpers built on Phase 1's `apiFetch` (public courts/availability + owner courts/settings)
- `[MOD]` `client/src/routes/ProtectedRoute.tsx` — Ensure clear `"Not authorized"` heading on wrong role, loading state with no flash, and `/login?next=...` redirect + return
- `[NEW]` `client/src/pages/public/AvailabilityPage.tsx` — Public availability grid with date picker, dynamic court columns, `open`/`held`/`booked`/`blocked` cells, mobile horizontal scroll, loading/empty/error states
- `[NEW]` `client/src/pages/owner/OwnerCourtsPage.tsx` — Owner/Admin courts CRUD, inline edit, deactivate (with future-bookings warning list) & reactivate
- `[NEW]` `client/src/pages/owner/OwnerSettingsPage.tsx` — Owner/Admin venue settings view & edit form
- `[MOD]` `client/src/App.tsx` — Wire `/`, `/owner/courts`, `/owner/settings`, and role-appropriate header navigation
- `[MOD]` `client/src/styles.css` — Responsive grid table (horizontal scroll on mobile), slot state badges, owner management forms & tables

**Docs**
- `[NEW]` `.agents/plans/slice-2.md` — Saved 6-section `/piv-slice` plan
- `[MOD]` `FILETREE.md`, `LOG.md` — Updated after Slice 2 verification passes

*(No changes to `server/db/migrations/0001_phase1_auth.sql` or `0002_slice1_bookings.sql`.)*
