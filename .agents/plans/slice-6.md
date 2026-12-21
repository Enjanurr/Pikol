# Slice 6: Per-Owner Court & Booking Scoping and Admin-Only Venue Settings
Status: Complete (pending commit approval).
Depends on: Phase 1 (`000c9b4`), Slice 1 (`1e81ae6`), Slice 2 (`140f161`), Slice 3 (`92137f4`), Slice 4 (`58fbafc`), and Slice 5 (`f2c4712`).

## 1. Goal(s)

Enforce strict per-owner ownership isolation across courts, bookings, payment reviews, walk-ins, blocks, cancellations, and no-shows while keeping all active courts visible to visitors and bookers on the public availability grid (`/`) and restricting shared venue settings edits to `ADMIN`:

- **Database schema (`server/db/migrations/0003_court_owner_scoping.sql`):**
  - Add `owner_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT` and index `courts_owner_id_idx` to `public.courts` (backfilling any existing rows to the earliest `OWNER`/`ADMIN` before setting `NOT NULL`; never editing `0001_phase1_auth.sql` or `0002_slice1_bookings.sql`).
  - Update `seedVenueAndCourts` in `server/db/seed/index.ts` to populate `owner_id` using the seeded `OWNER` (or passed `ownerId`).
- **Per-owner court isolation (`OWNER` sees/manages only own courts; `ADMIN` manages all):**
  - `GET /api/courts` and `GET /api/availability`: unchanged public behavior — all active courts from all owners display on `/` with zero owner/booker PII.
  - `GET /api/owner/courts`: `OWNER` receives only courts where `owner_id = actor.id`; `ADMIN` receives all courts with `owner_id`, `owner_name`, and `owner_email`.
  - `POST /api/owner/courts`: `OWNER` always creates with `owner_id = actor.id` (ignoring any client `owner_id`); `ADMIN` accepts optional `owner_id` (validated as existing `OWNER`/`ADMIN`, `422` otherwise) defaulting to `actor.id`.
  - `PATCH /api/owner/courts/:id`: `OWNER` can edit/deactivate/reactivate only their own courts (`404` for another owner's court); `ADMIN` can update any court.
- **Per-owner booking & payment isolation (`OWNER` sees/acts only on own courts' bookings; `ADMIN` manages all):**
  - `GET /api/owner/bookings`, `GET /api/bookings/:id`, `GET /api/owner/bookings/:id/proof`, `POST /api/owner/bookings/:id/approve`, `POST /api/owner/bookings/:id/reject`, `POST /api/bookings/:id/cancel`, `POST /api/owner/walk-ins`, `POST /api/owner/blocks`, and `POST /api/owner/bookings/:id/no-show` all enforce `courts.owner_id = actor.id` when `actor.role === 'OWNER'` (returning `404` on single-resource attempts against another owner's court or booking), while `ADMIN` retains full cross-owner access.
- **Admin-only venue settings editing:**
  - `GET /api/owner/settings` remains accessible to `OWNER` and `ADMIN` (read-only for `OWNER`).
  - `PATCH /api/owner/settings` is restricted strictly to `ADMIN` (`OWNER` gets `403`, `BOOKER` gets `403`, guest gets `401`).
- **React UI (`client/`):**
  - `OwnerCourtsPage.tsx`: shows `"My Courts"` for `OWNER` (only their own courts, with empty state when 0 courts) and `"All Courts"` for `ADMIN` (showing Owner column + optional owner assignment dropdown when adding a court).
  - `OwnerSettingsPage.tsx`: read-only view with clear notice for `OWNER`; full editable form for `ADMIN`.
- **Dev Supabase data alignment (`postgres`):**
  - Apply `0003_court_owner_scoping.sql` on dev Supabase (`npm run migrate`) and assign `Court 1`–`Court 5` to `owner@example.com`, `Court 6`–`Court 10` to `owner2@example.com`, leaving `owner3@example.com` with `0` courts.

## 2. Success Criteria

- [x] **New migration `0003_court_owner_scoping.sql` applied cleanly (applied migrations `0001` & `0002` untouched):**
  - `public.courts.owner_id` is `NOT NULL`, references `public.users(id) ON DELETE RESTRICT`, and is indexed (`courts_owner_id_idx`).
  - RLS remains enabled with zero public policies on all tables.
- [x] **Court isolation:**
  - `OWNER A` creating a court assigns `owner_id = OWNER A` (ignoring any client `owner_id`).
  - `GET /api/owner/courts` returns only `OWNER A`'s courts to `OWNER A`, only `OWNER B`'s courts to `OWNER B`, `[]` to `OWNER C` (0 courts), and all courts to `ADMIN`.
  - `PATCH /api/owner/courts/:id` by `OWNER B` targeting `OWNER A`'s court returns `404`; `ADMIN` succeeds (`200`).
  - `GET /api/courts` and `GET /api/availability` still display all active courts across all owners to visitors and bookers with zero PII.
- [x] **Booking, payment, walk-in, block, cancel & no-show isolation:**
  - `GET /api/owner/bookings` returns only bookings on `OWNER`'s own courts; `ADMIN` sees all bookings.
  - `OWNER B` gets `404` on `GET /api/bookings/:id`, `GET /api/owner/bookings/:id/proof`, `POST /api/owner/bookings/:id/approve`, `POST /api/owner/bookings/:id/reject`, `POST /api/bookings/:id/cancel`, `POST /api/owner/bookings/:id/no-show`, `POST /api/owner/walk-ins`, and `POST /api/owner/blocks` targeting `OWNER A`'s court or booking.
  - `OWNER A` and `ADMIN` succeed on all those actions for `OWNER A`'s court/booking.
- [x] **Admin-only venue settings editing:**
  - `GET /api/owner/settings` returns `200` for both `OWNER` and `ADMIN`.
  - `PATCH /api/owner/settings` returns `403` for `OWNER` (and `BOOKER`), `401` for guest, and `200` for `ADMIN`.
- [x] **Dev Supabase database (`postgres`) aligned:**
  - `0003_court_owner_scoping.sql` applied; `Court 1`–`Court 5` owned by `owner@example.com`, `Court 6`–`Court 10` owned by `owner2@example.com`, `owner3@example.com` has `0` courts; all 10 active courts visible on `/`.
- [x] **Docs & checks:**
  - `PRD.md`, `WBS.md`, `.agents/reference/schema.md`, `.agents/reference/ui-api.md`, `.agents/reference/user-flows.md`, `FILETREE.md`, and `LOG.md` updated to reflect per-owner court/booking scoping and Admin-only venue settings editing.
  - `npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1–6 on `pickle_test`), and `npm run build` all pass, with zero client secret/storage leaks.

## 3. Documentation to Reference

- [AGENTS.md](../../AGENTS.md) — Never edit applied migrations (`0001`, `0002`), add new migration `0003`, check role + `is_active` + ownership server-side on every protected request, no-mock DB testing
- [PRD.md](../../PRD.md) — Role privileges (updating OWNER scope to own courts & own courts' bookings, ADMIN full scope + venue settings editing)
- [schema.md](../reference/schema.md) — `courts.owner_id` FK and ownership rules
- [ui-api.md](../reference/ui-api.md) — Per-owner scoping on `/api/owner/*` and `/api/bookings/:id*`, ADMIN-only `PATCH /api/owner/settings`
- [user-flows.md](../reference/user-flows.md) — Updated Owner vs Admin flows

## 4. Task List

1. **Migration & seed (`server/db/`):**
   - Create `server/db/migrations/0003_court_owner_scoping.sql` adding `owner_id UUID REFERENCES public.users(id) ON DELETE RESTRICT`, backfilling existing courts to earliest `OWNER`/`ADMIN`, setting `NOT NULL`, and creating `courts_owner_id_idx`.
   - Update `seedVenueAndCourts(pool, ownerId?)` in `server/db/seed/index.ts` to resolve `owner_id` (using passed `ownerId` or earliest `OWNER`/`ADMIN` user in `public.users`) when inserting default courts.
2. **Courts module (`server/src/modules/courts/`, `server/src/modules/bookings/types.ts`):**
   - Add `owner_id: string` to `CourtRecord` in `server/src/modules/bookings/types.ts`.
   - Extend `createCourtSchema` in `server/src/modules/courts/validation.ts` with optional `owner_id: z.string().uuid().optional()` (only honored when `actor.role === 'ADMIN'`).
   - Update `listAllCourts(pool, actor)` (`OWNER` filters `WHERE c.owner_id = $1`; `ADMIN` sees all + joins `users` for `owner_name`, `owner_email`), `createCourt(pool, actor, input)` (`OWNER` -> `actor.id`; `ADMIN` -> validated `input.owner_id` or `actor.id`), and `updateCourt(pool, courtId, actor, patch)` (`OWNER` -> `404` if `existing.owner_id !== actor.id`).
3. **Bookings & payments module (`server/src/modules/bookings/service.ts`, `server/src/modules/payments/service.ts`):**
   - Scope `getBookingById`, `listOwnerBookings`, `approveBooking`, `rejectBooking`, `cancelBooking`, `createWalkInBooking`, `createBlockBooking`, `markBookingNoShow`, and `getPaymentProofStream` so `OWNER` can only access/mutate courts and bookings where `courts.owner_id = actor.id` (`404` otherwise), while `ADMIN` accesses all.
4. **Routes (`server/src/routes/owner.ts`):**
   - Pass `{ id: req.authUser!.id, role: req.authUser!.role }` into court, booking, and payment handlers.
   - Change `PATCH /settings` to enforce `requireAuth(['ADMIN'], ...)` (or explicit `role !== 'ADMIN'` -> `403`), keeping `GET /settings` open to `['OWNER', 'ADMIN']`.
5. **Client UI (`client/`):**
   - Update `OwnerCourt` / `createOwnerCourt` in `client/src/lib/venue-api.ts` (`owner_id`, `owner_name`, `owner_email`).
   - Update `OwnerCourtsPage.tsx` (`"My Courts"` for `OWNER`, `"All Courts"` + Owner column + optional Owner selector for `ADMIN` using `fetchAdminOwners()`).
   - Update `OwnerSettingsPage.tsx` (read-only for `OWNER` with info banner; editable for `ADMIN`).
6. **Tests (`server/tests/`):**
   - Update existing Slice 1–5 integration test `beforeAll` / `beforeEach` to apply `0003_court_owner_scoping.sql` and run `seedInitialAccounts` before `seedVenueAndCourts`; update Slice 2's `PATCH /api/owner/settings` test to use `ADMIN` and explicitly verify `OWNER` gets `403`.
   - Create `server/tests/integration/slice6/slice6.integration.test.ts` on `pickle_test` verifying full `OWNER A` vs `OWNER B` vs `OWNER C` (0 courts) vs `ADMIN` vs `BOOKER` isolation across courts, availability grid, bookings list/detail, proof stream, approve, reject, cancel, walk-ins, blocks, no-show, and venue settings.
7. **Apply on dev Supabase (`postgres`) & align demo courts:**
   - Run `npm run migrate` to apply `0003_court_owner_scoping.sql` on dev Supabase (`postgres`).
   - Assign `Court 1`–`Court 5` to `owner@example.com`, `Court 6`–`Court 10` to `owner2@example.com`, leaving `owner3@example.com` with `0` courts.
8. **Docs & verification:**
   - Update `PRD.md`, `WBS.md`, `.agents/reference/schema.md`, `.agents/reference/ui-api.md`, `.agents/reference/user-flows.md`, `FILETREE.md`, `LOG.md`, and `.agents/plans/slice-6.md`.
   - Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, client secret scan, and migration immutability check on `0001` & `0002` (do not commit until approved).

### Out of Scope
- Multi-venue separate venue settings per owner (hours, timezone, currency, and cutoffs remain shared venue-wide and managed by `ADMIN`).

## 5. Validation Strategy

1. `npm run lint`, `npm run typecheck`, `npm run build` — exit `0`.
2. `npm test` on real PostgreSQL `pickle_test` — all Phase 1 + Slice 1–6 tests pass (proving `OWNER` isolation on every endpoint, `ADMIN` global access, `PATCH /api/owner/settings` `403` for `OWNER` / `200` for `ADMIN`, and public grid showing all active courts across all owners).
3. `git diff HEAD -- server/db/migrations/0001_phase1_auth.sql server/db/migrations/0002_slice1_bookings.sql` — empty; `0003_court_owner_scoping.sql` applied on dev Supabase (`postgres`) with `Court 1`–`5` owned by `owner@example.com`, `Court 6`–`10` by `owner2@example.com`, `0` courts for `owner3@example.com`.
4. Client secret/storage scan on `client/src` + `client/dist` — 0 matches.

## 6. Desired Codebase Structure

**Database (`server/db/`)**
- `[NEW]` `server/db/migrations/0003_court_owner_scoping.sql`
- `[MOD]` `server/db/seed/index.ts`

**Server (`server/`)**
- `[MOD]` `server/src/modules/bookings/types.ts`, `server/src/modules/bookings/service.ts`
- `[MOD]` `server/src/modules/courts/validation.ts`, `server/src/modules/courts/service.ts`
- `[MOD]` `server/src/modules/payments/service.ts`
- `[MOD]` `server/src/routes/owner.ts`
- `[MOD]` `server/tests/integration/{bookings,slice2,slice3,slice4,slice5}/*.integration.test.ts` (apply `0003`, seed accounts before courts; `slice2` tests `ADMIN` `200` + `OWNER` `403` on `PATCH /api/owner/settings`)
- `[NEW]` `server/tests/integration/slice6/slice6.integration.test.ts`

**Client (`client/`)**
- `[MOD]` `client/src/lib/venue-api.ts`
- `[MOD]` `client/src/pages/owner/OwnerCourtsPage.tsx`
- `[MOD]` `client/src/pages/owner/OwnerSettingsPage.tsx`

**Docs**
- `[NEW]` `.agents/plans/slice-6.md`
- `[MOD]` `PRD.md`, `WBS.md`, `.agents/reference/schema.md`, `.agents/reference/ui-api.md`, `.agents/reference/user-flows.md`, `FILETREE.md`, `LOG.md`
