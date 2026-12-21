# Multi-Owner Venues Plan
Status: Applied & verified on dev Supabase and pickle_test (awaiting user approval to commit).
Depends on: Phase 1 (`000c9b4`), Slices 1–5 (`1e81ae6`..`f2c4712`), and Slice 6 (`0003_court_owner_scoping.sql`).
Blocks: `.agents/plans/dashboard.md` and `.agents/plans/ui-redesign.md` (paused until multi-owner venues are complete).

## 1. Goal(s)

Upgrade Pickle Court from a single shared venue into a **multi-owner, one-venue-per-owner** architecture enforced strictly by Express and PostgreSQL, with zero data loss for existing courts, bookings, and settings:

- **Venues & per-venue data model (new migration `0004_multi_owner_venues.sql` only — `0001`–`0003` untouched):**
  - Add `public.venues` (`id`, `owner_id` UNIQUE FK -> `users.id`, `name`, `location`, `payment_instructions`, `created_at`, `updated_at`) — one venue per `OWNER` in the MVP, with RLS enabled and zero public policies.
  - Link `public.courts` to `public.venues` via `venue_id UUID NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT` (indexed `courts_venue_id_idx`), migrating existing courts to their owner's venue without data loss, replacing global `UNIQUE(name)` with `UNIQUE(venue_id, name)` so different venues may each have `"Court 1"`, and removing redundant `courts.owner_id` once migrated so `courts.venue_id -> venues.owner_id` is the single source of truth (zero ownership drift).
  - Convert `public.venue_settings` from singleton (`id = 1`) to per-venue (`venue_id UUID PRIMARY KEY REFERENCES public.venues(id) ON DELETE RESTRICT`), moving the existing settings row to the seeded owner's venue without data loss and creating default settings rows for any other existing venues.
  - Keep the per-court overlap exclusion constraint (`bookings_no_overlap`) intact.
- **Strict Express-enforced permissions (never trusting client-sent `owner_id` or `venue_id`):**
  - **`OWNER`:** Ownership is always derived from the logged-in user (`req.authUser.id -> venues.owner_id`). Any client-sent `owner_id` or `venue_id` on owner endpoints is ignored. `OWNER` can view and manage **only** their own venue, own venue settings, own courts, and own venue's bookings, proofs, approvals, rejections, cancellations, walk-ins, blocks, and no-shows. Attempting to access or mutate another owner's venue, court, settings, booking, or proof returns **`404`**.
  - **`ADMIN`:** Can view and manage all venues, courts, settings, bookings, proofs, walk-ins, blocks, and no-shows (selecting a venue via `?venue_id=` or `/api/owner/venues/:id`), and creates `OWNER` accounts **together with their venue and default venue settings** atomically in one transaction (`POST /api/admin/owners`).
  - **`BOOKER`:** Can browse venues and active courts, book active courts (evaluated against that court's venue's `venue_settings`), see that venue's `payment_instructions` on their booking detail page, and view/cancel only their own bookings (`404` on another booker's booking). Zero management access (`403` on every `/api/owner/*` and `/api/admin/*` route).
- **Demo seed (`server/db/seed/index.ts`):**
  - Insert-only seed creates **two owners, each with their own venue, per-venue settings, and courts** (plus the seeded `ADMIN`), without overwriting existing records.

### Approved Implementation Guardrails (5 Changes)
1. **Migration safety (`0004_multi_owner_venues.sql`):** Runs atomically in one transaction and aborts (`RAISE EXCEPTION`) if existing courts or `venue_settings` exist with zero `OWNER` users. Any court with `owner_id IS NULL` or owned by a non-`OWNER` user (e.g., `ADMIN` or `BOOKER`) moves to the seeded owner's venue. Tested explicitly on `pickle_test`.
2. **Dev Supabase rollout safety:** Do **not** run `npm run migrate` against dev Supabase (`postgres`) automatically. After all tests pass on `pickle_test`, export a read-only backup of dev data, display exact pre-migration row counts, and wait for user approval (then compare counts afterwards).
3. **Strict `ADMIN` writes:** Every `ADMIN` write targeting a venue (`PATCH /api/owner/venue`, `PATCH /api/owner/settings`, `POST /api/owner/courts`) must explicitly name a venue (`venue_id` or `/api/owner/venues/:id*`). Never default to the first venue; return `422` if missing.
4. **Disabled owner visibility & booking block:** A disabled owner's (`users.is_active = false`) venue and courts are hidden from public `GET /api/venues`, `GET /api/courts`, and `GET /api/availability` (`404` on disabled venue) and reject new online bookings (`422`), while preserving existing bookings for `ADMIN` to handle. Tested explicitly.
5. **Per-venue `max_pending_per_user`:** `createOnlineBooking` counts active `PENDING` holds **per venue** against that venue's `venue_settings.max_pending_per_user`. Tested explicitly.

## 2. Success Criteria

- [x] **Zero-data-loss migration (`0004_multi_owner_venues.sql`; `0001`–`0003` untouched):**
  - Existing courts and existing `venue_settings` move cleanly to the seeded owner's venue with zero lost bookings, courts, or settings (NULL/non-`OWNER` courts move to seeded owner's venue; atomic abort if zero `OWNER` users exist — tested on `pickle_test`).
  - `venues.owner_id` has a `UNIQUE` constraint (1 venue per owner in MVP); `courts.venue_id` is `NOT NULL` with `UNIQUE(venue_id, name)`; `venue_settings.venue_id` is `PRIMARY KEY`.
  - Per-court exclusion constraint `bookings_no_overlap` remains intact and enforced.
  - RLS is enabled with `0` public policies on all app tables including `public.venues` (non-bypass role denied).
  - Applied cleanly on dev Supabase (`npm run migrate` -> `0004_multi_owner_venues.sql`) after exporting read-only backup `dev-backup-pre-0004.json`; post-migration counts match (`users` 7→7, `refresh_tokens` 10→10, `venues` 0→3, `venue_settings` 1→3, `courts` 10→10, `bookings` 0→0, `pgmigrations` 3→4), `bookings_no_overlap` intact, `courts.owner_id` dropped, `courts.venue_id` NOT NULL, all 7 tables RLS enabled with `0` policies.
- [x] **Ownership derived strictly from logged-in user (never client `owner_id`/`venue_id`):**
  - `OWNER A` sending `owner_id: ownerB.id` or `venue_id: venueB.id` in query or body on `GET/PATCH /api/owner/venue`, `GET/PATCH /api/owner/settings`, `GET/POST /api/owner/courts`, `GET /api/owner/bookings`, `POST /api/owner/walk-ins`, or `POST /api/owner/blocks` cannot view or modify `OWNER B`'s venue — Express ignores client overrides and returns `404` for any foreign resource ID.
- [x] **Every management endpoint tested across `OWNER A`, `OWNER B`, `BOOKER`, `ADMIN`, and Guest on real PostgreSQL (`pickle_test`):**
  - `GET /api/owner/venue`, `PATCH /api/owner/venue`, `GET /api/owner/venues`, `PATCH /api/owner/venues/:id`
  - `GET /api/owner/settings`, `PATCH /api/owner/settings`, `GET/PATCH /api/owner/venues/:id/settings`
  - `GET /api/owner/courts`, `POST /api/owner/courts`, `PATCH /api/owner/courts/:id`
  - `GET /api/owner/bookings`, `GET /api/bookings/:id`, `POST /api/bookings/:id/cancel`
  - `GET /api/owner/bookings/:id/proof`, `POST /api/owner/bookings/:id/approve`, `POST /api/owner/bookings/:id/reject`
  - `POST /api/owner/walk-ins`, `POST /api/owner/blocks`, `POST /api/owner/bookings/:id/no-show`
  - `GET /api/admin/owners`, `POST /api/admin/owners` (creates owner + venue + settings), `PATCH /api/admin/owners/:id`
  - Verified matrix: Guest -> `401`, `BOOKER` -> `403`, `OWNER A` on `OWNER B`'s record -> `404` (and `403` on `/api/admin/*`), `OWNER A` on own record -> `200`/`201`, `ADMIN` writes without `venue_id` -> `422`, `ADMIN` with explicit `venue_id` on both venues -> `200`/`201`.
- [x] **Per-venue rules & public booker browsing:**
  - Venue A and Venue B can have different `timezone`, `open_time`/`close_time`, `currency`, `hold_minutes`, `cancel_cutoff_hours`, `no_show_grace_min`, `proof_required`, `max_pending_per_user`, and `payment_instructions`, and both can each have a `"Court 1"`.
  - Booking, proof upload, cancellation cutoff, no-show grace, hold limit (`max_pending_per_user` per venue), and availability grid all evaluate against the **court's own venue's** `venue_settings`.
  - Disabled owners' (`users.is_active = false`) venues and courts are hidden from public `GET /api/venues`, `GET /api/courts`, and `GET /api/availability` (`404` on disabled venue), reject new online bookings (`422`), and preserve existing bookings for `ADMIN`.
  - `GET /api/venues`, `GET /api/courts`, and `GET /api/availability?venue_id=&date=` expose active venues/courts cleanly with zero owner/booker PII.
- [x] **Demo seed creates two owners with their own venues (insert-only, idempotent):**
  - Re-seeding never overwrites passwords, roles, active status, venues, settings, or courts.
- [x] **Checks pass:**
  - `npm run lint`, `npm run typecheck`, `npm test` (77/77 across 14 files: Phase 1 + Slices 1–6 + Multi-Owner tests on `pickle_test`), and `npm run build` all pass; client secret/storage scan clean; `0001`–`0003` untouched.

## 3. Documentation to Reference

- [AGENTS.md](../../AGENTS.md) — Server-derived ownership, RLS on all tables, no-mock PG tests, migration immutability
- [PRD.md](../../PRD.md) — Multi-owner 1-venue-per-owner scope, role privileges, per-venue booking rules
- [WBS.md](../../WBS.md) — Multi-owner milestone & dependency order before Dashboard
- [schema.md](../reference/schema.md) — `venues`, `courts.venue_id`, per-venue `venue_settings`, exclusion constraint, RLS
- [ui-api.md](../reference/ui-api.md) — Public venue/court/availability APIs, `/api/owner/*` venue-scoped endpoints, `/api/admin/owners`
- [user-flows.md](../reference/user-flows.md) — Booker multi-venue browse/book, Owner own-venue management, Admin owner+venue creation
- [LOG.md](../../LOG.md) & [FILETREE.md](../../FILETREE.md)

## 4. Task List

1. **Migration (`server/db/migrations/0004_multi_owner_venues.sql`):**
   - Create `public.venues` (`id`, `owner_id` UNIQUE FK -> `users.id`, `name`, `location`, `payment_instructions`, `created_at`, `updated_at`), enable RLS with 0 policies, conditionally revoke `anon`/`authenticated`.
   - Backfill one venue per existing court owner / `OWNER` user (earliest/seeded owner receives `'Pickle Court'`).
   - Add `courts.venue_id`, backfill from `venues.owner_id = courts.owner_id`, set `NOT NULL`, replace `UNIQUE(name)` with `UNIQUE(venue_id, name)`, add `courts_venue_id_idx`, drop redundant `courts.owner_id` (lossless — ownership lives strictly on `venues.owner_id`).
   - Add `venue_settings.venue_id`, assign existing `id = 1` row to the seeded owner's venue (zero data loss), drop old `id` PK/check, backfill defaults for any other venues, set `venue_id NOT NULL PRIMARY KEY`.
   - Keep `bookings_no_overlap` exclusion constraint untouched.
2. **Seed (`server/db/seed/index.ts`):**
   - Update seed to create two demo owners (`OWNER_EMAIL` + second demo owner `OWNER2_EMAIL` / default) with their own venues, per-venue `venue_settings`, and default courts (insert-only, never overwriting existing data), while keeping `seedInitialAccounts` + `seedVenueAndCourts` clean and backwards-compatible for existing tests.
3. **Venues module (`server/src/modules/venues/`):**
   - `validation.ts`: `venueIdParamSchema`, `patchVenueSchema` (`name`, `location`, `payment_instructions`).
   - `service.ts`: `listPublicVenues(pool)`, `listManagedVenues(pool, actor)`, `getOwnerVenue(pool, actor, venueId?)` (`OWNER` always ignores `venueId` and queries `WHERE owner_id = actor.id`; `ADMIN` resolves by `venueId` or first venue), `updateVenue(pool, actor, venueId, patch)` (`OWNER` returns `404` if `venue.owner_id !== actor.id`).
4. **Update Settings, Courts, Availability, Bookings, Payments, Owners modules (`server/src/modules/`):**
   - `settings/`: `getVenueSettings(pool, actor, venueId?)`, `updateVenueSettings(pool, actor, patch, venueId?)` — `OWNER` always edits own venue (`404` on foreign `venueId`); `ADMIN` edits any venue.
   - `courts/`: derive `venue_id` strictly from `req.authUser.id` for `OWNER` (ignore any client `venue_id`/`owner_id`); `ADMIN` accepts optional `venue_id`; `updateCourt` checks `v.owner_id === actor.id` for `OWNER` (`404` otherwise); public `listActiveCourts(pool, venueId?)` includes `venue_id`, `venue_name`, `venue_location` (zero `owner_id`/PII).
   - `availability/`: `getVenueAvailability(pool, dateStr, venueId?)` uses that venue's `venue_settings` and active courts; defaults to first venue if `venueId` omitted.
   - `bookings/` & `payments/`: replace every `venue_settings WHERE id = 1` join/subquery with `venue_settings s ON s.venue_id = c.venue_id`, and scope every `OWNER` read/write strictly through `JOIN public.courts c ... JOIN public.venues v ON v.id = c.venue_id WHERE v.owner_id = actor.id` (`404` otherwise). Include `venue_id`, `venue_name`, `venue_location`, `payment_instructions` (on booking detail) and per-booking `timezone`/`currency`.
   - `owners/`: `createOwnerAccount` atomically inserts `users` (`OWNER`) + `venues` (`owner_id`, `name`, `location`, `payment_instructions`) + default `venue_settings` in one transaction; `listOwnerAccounts` includes venue metadata.
5. **Routes (`server/src/routes/`):**
   - `public.ts`: add `GET /api/venues`; pass optional `venue_id` query param on `GET /api/courts` and `GET /api/availability`.
   - `owner.ts`: add `GET /venue`, `PATCH /venue`, `GET /venues`, `PATCH /venues/:id`, `GET /venues/:id/settings`, `PATCH /venues/:id/settings`; allow `OWNER` to `PATCH /settings` for their own venue (and `ADMIN` for any venue via `?venue_id=` or `/venues/:id/settings`).
   - `admin.ts`: extend `POST /owners` to accept & validate venue fields (`venue_name`, `venue_location`, `payment_instructions`) and return `{ owner, venue }`.
6. **Client UI updates (`client/`):**
   - `AvailabilityPage.tsx`: venue picker (when >1 venue) + displays active courts for selected venue in that venue's timezone/hours/currency.
   - `BookingDetailPage.tsx`: displays venue name, location, and `payment_instructions` when booking is `PENDING`.
   - `OwnerSettingsPage.tsx`: editable by `OWNER` (for their own venue!) and by `ADMIN` (with venue selector).
   - `OwnerCourtsPage.tsx` & `OwnerBookingsPage.tsx`: venue selector for `ADMIN`; `OWNER` automatically manages only their own venue.
   - `AdminOwnersPage.tsx`: includes venue fields (`Venue name`, `Location`, `Payment instructions`) when creating a new `OWNER` account, and shows each owner's venue in the table.
7. **Comprehensive Real-PostgreSQL Tests (`server/tests/`):**
   - Update existing Slice 1–6 integration test helpers to apply `0004_multi_owner_venues.sql`.
   - Add `server/tests/integration/multi-owner/multi-owner.integration.test.ts` on `pickle_test` testing:
     - Zero-data-loss migration of pre-existing courts & settings to the seeded owner's venue.
     - Demo seed with two owners + two venues (idempotent).
     - Every management endpoint matrix: Guest (`401`), `BOOKER` (`403`), `OWNER A` on `OWNER B`'s venue/settings/court/booking/proof/walk-in/block/no-show (`404`, including when spoofing `owner_id` or `venue_id` in query/body), `OWNER A` on own resources (`200`/`201`), `ADMIN` on both venues (`200`/`201`, plus creating a 3rd owner + venue).
     - Per-venue distinct `venue_settings` (different timezones/hours/cutoffs/payment instructions, duplicate `"Court 1"` across different venues) and intact per-court overlap exclusion constraint.
8. **Apply on dev Supabase (`postgres`), verify & update docs:**
   - Apply `0004_multi_owner_venues.sql` on dev Supabase (`npm run migrate`), verify zero data loss on existing 10 courts & users, run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, client secret scan, and update `LOG.md` & `FILETREE.md` (do not commit until approved).

### Out of Scope
- Multiple venues owned by a single `OWNER` (Phase 2; MVP enforces `UNIQUE(owner_id)` = 1 venue per owner).
- Owner Dashboard implementation (`.agents/plans/dashboard.md` resumes after multi-owner venues are approved and built).

## 5. Validation Strategy

1. `npm run lint`, `npm run typecheck`, `npm run build` — exit `0`.
2. `npm test` on real PostgreSQL `pickle_test` — all Phase 1 + Slices 1–6 + Multi-Owner tests pass, explicitly asserting `Owner A` blocked (`404`) from `Owner B`, `BOOKER` blocked (`403`), Guest blocked (`401`), and `ADMIN` succeeding (`200`/`201`) on **every** management endpoint, plus spoofed `owner_id`/`venue_id` rejection.
3. `0001`–`0003` untouched (`git diff`); `0004_multi_owner_venues.sql` applied cleanly on dev Supabase (`postgres`) with zero data loss and RLS enabled (`0` policies) on all tables including `public.venues`.
4. Client secret/storage scan clean (`0` matches).

## 6. Desired Codebase Structure

**Database (`server/db/`)**
- `[NEW]` `server/db/migrations/0004_multi_owner_venues.sql`
- `[MOD]` `server/db/seed/index.ts`

**Server (`server/src/`)**
- `[NEW]` `server/src/modules/venues/validation.ts`, `server/src/modules/venues/service.ts`
- `[MOD]` `server/src/modules/settings/{validation,service}.ts`
- `[MOD]` `server/src/modules/courts/{validation,service}.ts`
- `[MOD]` `server/src/modules/availability/service.ts`
- `[MOD]` `server/src/modules/bookings/{types,service,validation}.ts`
- `[MOD]` `server/src/modules/payments/service.ts`
- `[MOD]` `server/src/modules/owners/{validation,service}.ts`
- `[MOD]` `server/src/routes/{public,owner,bookings,admin}.ts`
- `[NEW]` `server/tests/integration/multi-owner/multi-owner.integration.test.ts`

**Client (`client/src/`)**
- `[MOD]` `client/src/lib/{venue-api,booking-api,admin-api}.ts`
- `[MOD]` `client/src/pages/public/AvailabilityPage.tsx`
- `[MOD]` `client/src/pages/booker/{BookingConfirmPage,BookingDetailPage,MyBookingsPage}.tsx`
- `[MOD]` `client/src/pages/owner/{OwnerCourtsPage,OwnerSettingsPage,OwnerBookingsPage,OwnerPaymentsPage}.tsx`
- `[MOD]` `client/src/pages/admin/AdminOwnersPage.tsx`

**Docs**
- `[NEW]` `.agents/plans/multi-owner.md`
- `[MOD]` `AGENTS.md`, `PRD.md`, `WBS.md`, `.agents/reference/{schema,ui-api,user-flows}.md`, `FILETREE.md`, `LOG.md`, `.agents/plans/{dashboard,ui-redesign}.md`
