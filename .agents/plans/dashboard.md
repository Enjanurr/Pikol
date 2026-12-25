# Owner Dashboard Plan
Status: Paused (waiting for `.agents/plans/multi-owner.md` to be approved and implemented first; metrics and `venue_settings` queries will evaluate per venue).
Depends on: Phase 1 (`000c9b4`), Slices 1–5 (`1e81ae6`..`f2c4712`), and Slice 6 (per-owner scoping, verified `72/72` tests passing).

## 1. Goal(s)

Deliver the `OWNER` and `ADMIN` Dashboard page (`/owner/dashboard`) backed by a single real-data PostgreSQL endpoint (`GET /api/owner/dashboard`), presented inside the Pickle Court portal shell inspired by `.agents/reference/owner-portal.png` (Pickle Court name, emblem, forest-green/emerald/pickle-lime palette, zero FREAC branding):

- **Pre-coding baseline confirmed:**
  - Courts (`server/src/modules/courts/`, `OwnerCourtsPage.tsx`) and bookings (`server/src/modules/bookings/`, `OwnerBookingsPage.tsx`, `OwnerPaymentsPage.tsx`) exist and are verified (`npm run lint` 0, `npm run typecheck` 0, `npm run build` 0, `npm test` `13/13` files / `72/72` tests passing on `pickle_test`).
- **Single Dashboard API (`GET /api/owner/dashboard` — `OWNER` and `ADMIN` only):**
  - Reuses Phase 1 `requireAuth(['OWNER', 'ADMIN'])` via `createOwnerRouter` (guests `401`, `BOOKER` `403`).
  - Respects Slice 6 ownership scoping: `OWNER` sees metrics, schedule, and pending reviews strictly for courts where `courts.owner_id = actor.id`; `ADMIN` sees venue-wide totals across all courts.
  - All date boundaries (`today` and `this month`) are computed directly in PostgreSQL using `venue_settings.timezone` and DB `now()` (`AT TIME ZONE s.timezone`), never client or server local time:
    - **Today's bookings:** count of non-block (`ONLINE`, `WALK_IN`) bookings starting today in the venue timezone with effective status `PENDING` (not overdue: `expires_at > now()`), `CONFIRMED`, or `COMPLETED`. *(Split-hour note: when built, keep single-booking counts unchanged and decide explicitly whether to count distinct `COALESCE(booking_group_id, id)` for grouped bookings vs individual blocks; group pending reviews by `COALESCE(booking_group_id, id)` ordered oldest first.)*
    - **Pending payment reviews:** count of `PENDING` bookings with `proof_submitted_at IS NOT NULL` and `expires_at > now()`.
    - **Today's court occupancy:** `booked_hours ÷ (active_courts × open_hours − blocked_hours)` calculated over active courts for today in the venue timezone (excluding `BLOCK` from `booked_hours`; subtracting `BLOCK` hours from capacity; returning `0` when available hours `<= 0`).
    - **This month's booking value:** `SUM(total_price)` of `CONFIRMED` and `COMPLETED` bookings starting this calendar month in the venue timezone. Always labeled **"Booking value"** (never "revenue").
  - **Today's schedule:** ordered list (`start_at ASC, court.sort_order ASC`) of today's non-block bookings (`PENDING` non-overdue, `CONFIRMED`, `COMPLETED`) showing time range, court name, customer or walk-in name, and effective DB-time status.
  - **Payment reviews waiting:** ordered **oldest first** (`proof_submitted_at ASC, created_at ASC`) for `PENDING` bookings with `proof_submitted_at IS NOT NULL` and `expires_at > now()`, with no `proof_file_key` or storage URL leaked, and a direct review link (`/owner/payments?booking=<id>`).
- **Dashboard UI (`/owner/dashboard` — `OwnerDashboardPage.tsx`) & Pickle Court Portal Shell (`PortalLayout.tsx`, `Icons.tsx`):**
  - Shared Pickle Court layout matching `.agents/reference/owner-portal.png` structure with Pickle Court branding (dark-forest `#0b3d2b` top bar with notification-free profile chip, collapsible evergreen `#0f4733` left sidebar with icons, highlighted active item, bottom `Logout`, mobile drawer `< 900px`, light sage canvas, white cards).
  - Protected via existing `<ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}>` (UX only; Express remains the real check).
  - Displays:
    - **4 KPI Cards:** `Today's bookings`, `Pending payment reviews`, `Today's court occupancy` (`%` + hours detail), and `This month's booking value` (labeled **"Booking value"**).
    - **Quick actions** (only already-built flows): `Add walk-in` (`/owner/bookings?action=walk-in`), `Block slot` (`/owner/bookings?action=block`), and `Manage courts` (`/owner/courts`).
    - **Today's schedule** table (time, court, customer or walk-in name, status) with empty state.
    - **Payment reviews waiting** list (oldest first) with `Review` link opening that booking in `/owner/payments?booking=<id>`, with empty state.
    - Clear loading, empty, and error states; mobile responsive.

## 2. Success Criteria

- [ ] **Access control (reusing Phase 1 guard & `ProtectedRoute`):**
  - Guest gets `401`, `BOOKER` gets `403`, and `OWNER`/`ADMIN` get `200` on `GET /api/owner/dashboard`.
  - `OWNER` metrics/lists include only their own courts (`courts.owner_id = actor.id`); `ADMIN` sees venue-wide totals across all courts.
  - Zero `proof_file_key` or Supabase Storage URLs appear in the response.
- [ ] **Exact DB-calculated metrics verified on real PostgreSQL (`pickle_test`):**
  - Numbers match seeded demo data (`today's bookings` excludes blocks, overdue `PENDING`, `CANCELLED`, `EXPIRED`, `NO_SHOW`; `pending reviews` counts only `PENDING` with proof & open review window; `occupancy` computes `booked ÷ (active_courts × open_hours − blocked_hours)` and returns `0` when available capacity `<= 0`; `booking value` sums `total_price` of `CONFIRMED` + `COMPLETED` starting this month).
  - `pending_reviews` list is ordered oldest `proof_submitted_at` first.
  - `todays_schedule` includes time, court, customer or walk-in name, and effective status (excluding blocks).
- [ ] **Timezone day & month boundaries tested on real PostgreSQL (`pickle_test`):**
  - Switching `venue_settings.timezone` (e.g., `Asia/Manila` `UTC+8` vs `America/New_York` `UTC-5`) shifts which bookings count as "today" and "this month" accurately at day-start (`day_start - 1h` excluded, `day_start` included, `day_end - 1h` included, `day_end` excluded).
- [ ] **UI & Branding:**
  - `/owner/dashboard` renders inside the Pickle Court portal layout matching `.agents/reference/owner-portal.png` structure with Pickle Court branding (zero `FREAC` references, zero notification bell, collapsible mobile sidebar, loading/empty/error states).
  - Metric card is labeled **"Booking value"** (never "revenue").
  - Quick actions link to existing flows (`Add walk-in`, `Block slot`, `Manage courts`) and review links deep-link into `/owner/payments?booking=<id>`.
- [ ] **No schema/migration changes and all checks pass:**
  - No SQL migrations edited or added; `npm run lint`, `npm run typecheck`, `npm test` (including new dashboard tests on `pickle_test`), and `npm run build` all pass; client secret & FREAC scans clean.

## 3. Documentation to Reference

- [PRD.md](../../PRD.md) — Owner/Admin dashboard scope, single-venue & per-owner rules
- [ui-api.md](../reference/ui-api.md) — `GET /api/owner/dashboard` contract and Dashboard view
- [user-flows.md](../reference/user-flows.md) — Owner/Admin dashboard & payment review flows
- [.agents/reference/owner-portal.png](../reference/owner-portal.png) — Layout & navigation reference
- [schema.md](../reference/schema.md) — `bookings`, `courts`, `venue_settings` columns and DB-time rules
- [AGENTS.md](../../AGENTS.md) — No-mock PostgreSQL testing, RBAC, security rules

## 4. Task List

1. **Dashboard backend service (`server/src/modules/dashboard/service.ts`):**
   - Implement `getOwnerDashboard(pool, actor: { id: string; role: Role })`:
     - Execute DB-time SQL queries using `public.venue_settings` (`timezone`, `open_time`, `close_time`, `currency`) and `now()` with `AT TIME ZONE s.timezone` to compute `day_start`, `day_end`, `month_start`, `month_end`, `today_date`, `month_label`, `open_hours`, `active_courts_count`, `todays_bookings_count`, `pending_reviews_count`, `booked_hours`, `blocked_hours`, `available_hours`, `occupancy_percent` (`0` if `available_hours <= 0`), and `monthly_booking_value`.
     - Query `todays_schedule` (time, court, `COALESCE(u.name, b.guest_name)` as `customer_name`, effective DB-time `status`, `kind`, `total_price`) ordered by `b.start_at ASC, c.sort_order ASC`.
     - Query `pending_reviews` (`PENDING`, `proof_submitted_at IS NOT NULL`, `expires_at > now()`) ordered **oldest first** (`b.proof_submitted_at ASC, b.created_at ASC`) with zero `proof_file_key` leakage.
     - Apply `c.owner_id = $ownerId` when `actor.role === 'OWNER'`; venue-wide when `actor.role === 'ADMIN'`.
2. **Dashboard route (`server/src/routes/owner.ts`):**
   - Add `GET /dashboard` inside `createOwnerRouter` (reusing existing `requireAuth(['OWNER', 'ADMIN'])`).
3. **Portal shell & Dashboard React UI (`client/src/`):**
   - Add `client/src/components/Icons.tsx` and `client/src/components/PortalLayout.tsx` (Pickle Court forest-green top bar with notification-free profile chip, collapsible evergreen left sidebar with icons/active highlight and bottom Logout, mobile drawer `< 900px`).
   - Add `fetchOwnerDashboard()` and types in `client/src/lib/booking-api.ts`.
   - Create `client/src/pages/owner/OwnerDashboardPage.tsx` (`/owner/dashboard`):
     - 4 KPI white cards (`Today's bookings`, `Pending payment reviews`, `Today's court occupancy`, `This month's booking value` labeled `"Booking value"`).
     - Quick actions: `Add walk-in` (`/owner/bookings?action=walk-in`), `Block slot` (`/owner/bookings?action=block`), `Manage courts` (`/owner/courts`).
     - `Today's schedule` white card (time, court, customer or walk-in name, status) with empty state.
     - `Payment reviews waiting` white card (oldest first) with `Review` link to `/owner/payments?booking=<id>` and empty state.
     - Loading, empty, and error states + Refresh button.
   - Update `OwnerPaymentsPage.tsx` to auto-select `?booking=<id>` if present in the URL query string, and update `OwnerBookingsPage.tsx` to focus/highlight the walk-in or block section when `?action=walk-in` or `?action=block` is passed.
   - Wire `/owner/dashboard` (`ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}`), `/owner` -> `/owner/dashboard`, `PortalLayout` in `client/src/App.tsx`, default staff post-login redirect to `/owner/dashboard` in `LoginPage.tsx`, and responsive Pickle Court portal styles in `client/src/styles.css`.
4. **Real-PostgreSQL integration tests (`server/tests/integration/dashboard/dashboard.integration.test.ts`):**
   - Access control: guest `401`, `BOOKER` `403`, `OWNER` & `ADMIN` `200`, per-owner isolation (`OWNER A` vs `OWNER B` vs `ADMIN`).
   - Exact demo-seed & business-rule math:
     - Today's bookings counts non-overdue `PENDING` + `CONFIRMED` + `COMPLETED` (`ONLINE` & `WALK_IN`), excludes `BLOCK`, overdue `PENDING`, `CANCELLED`, `EXPIRED`, `NO_SHOW`.
     - Pending reviews counts only `PENDING` with proof & `expires_at > now()` and orders oldest `proof_submitted_at` first (never leaking `proof_file_key`).
     - Occupancy formula verified with active courts, booked hours, and blocked hours; returns `0` when all hours are blocked or `0` active courts exist.
     - Booking value sums `total_price` of `CONFIRMED` + `COMPLETED` starting this month (excludes `PENDING`, `CANCELLED`, `EXPIRED`, `NO_SHOW`, and prior/next month).
   - Timezone day boundary test: tests real DB boundaries under both `Asia/Manila` (`UTC+8`) and `America/New_York` (`UTC-5`), confirming slots at `day_start - 1h` and `day_end` are excluded while `day_start` and `day_end - 1h` are included.
5. **Verification & docs:**
   - Run `npm run lint`, `npm run typecheck`, `npm test` (on `pickle_test`), `npm run build`, client secret + FREAC scan, and verify applied migrations untouched.
   - Update `FILETREE.md`, `LOG.md`, and `.agents/plans/dashboard.md` (do not commit until approved).

### Out of Scope
- New SQL migrations or schema changes.
- Multi-venue features (`Add Venue`, `Delete Venue`), revenue/financial reports, payouts, CRM, or notification bells.

## 5. Validation Strategy

1. `npm run lint`, `npm run typecheck`, `npm run build` — exit `0`.
2. `npm test` on real PostgreSQL `pickle_test` — all existing Phase 1 + Slices 1–6 tests plus new `dashboard.integration.test.ts` pass (verifying demo-seed numbers, occupancy `0%` edge case, oldest-first review queue, per-owner scoping, and timezone day boundaries).
3. `Select-String` scans on `client/src` + `client/dist` — zero `FREAC` strings and zero secret/storage matches.
4. Applied migrations `0001`–`0003` untouched.

## 6. Desired Codebase Structure

**Server (`server/src/`)**
- `[NEW]` `server/src/modules/dashboard/service.ts` — `getOwnerDashboard(pool, actor)` (DB-time SQL aggregations & timezone boundaries)
- `[MOD]` `server/src/routes/owner.ts` — Add `GET /dashboard`
- `[NEW]` `server/tests/integration/dashboard/dashboard.integration.test.ts` — Real-PG tests on `pickle_test`

**Client (`client/src/`)**
- `[NEW]` `client/src/components/Icons.tsx` — Pickle Court emblem & crisp inline SVG icons
- `[NEW]` `client/src/components/PortalLayout.tsx` — Shared Pickle Court top bar (no notifications), collapsible role-scoped left sidebar, bottom Logout
- `[NEW]` `client/src/pages/owner/OwnerDashboardPage.tsx` — `/owner/dashboard` 4 KPI cards, Today's schedule, Payment reviews waiting, Quick actions
- `[MOD]` `client/src/lib/booking-api.ts` — Add `OwnerDashboardResponse` & `fetchOwnerDashboard()`
- `[MOD]` `client/src/pages/owner/OwnerPaymentsPage.tsx` — Support `?booking=<id>` deep-link preselection
- `[MOD]` `client/src/pages/owner/OwnerBookingsPage.tsx` — Support `?action=walk-in` / `?action=block` quick-action jump
- `[MOD]` `client/src/pages/public/LoginPage.tsx` — Default staff redirect to `/owner/dashboard` when `?next=` is absent
- `[MOD]` `client/src/App.tsx`, `client/src/styles.css` — Wire `PortalLayout`, `/owner/dashboard`, and responsive Pickle Court portal styles

**Docs**
- `[NEW]` `.agents/plans/dashboard.md`
- `[MOD]` `PRD.md`, `.agents/reference/ui-api.md`, `FILETREE.md`, `LOG.md`
