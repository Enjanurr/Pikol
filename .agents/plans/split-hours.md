# Split-Hour Booking (Non-Consecutive Hours on One Court & Date)
Status: Complete (verified and committed).
Branch: `feat/split-hour-booking` (branched from updated `develop` at `7bb6c7d`).

## Locked Design Decisions (`/grill-me`)
- **Branch base:** `fix/proof-upload-and-availability` committed (`7bb6c7d`), fast-forwarded locally into `develop` (unpushed), and `feat/split-hour-booking` created from updated `develop`.
- **Group idempotency & migration:** New additive migration `0005_split_hour_bookings.sql` adds nullable `booking_group_id UUID NULL` + partial index `bookings_group_id_idx` only (no separate `booking_groups` table). Store `idempotency_key` on the earliest (primary) block row of a group (`NULL` on sibling rows); replay compares the full sorted block list (`200` if identical, `422` if different).
- **Adjacent blocks on `POST /api/bookings`:** Accept both legacy `{ court_id, start_at, end_at }` and `{ court_id, blocks: [{ start_at, end_at }] }`. Sort chronologically, reject overlapping blocks (`422`), and merge touching blocks server-side. One resulting block inserts a single row with `booking_group_id = NULL`; two or more blocks share a `booking_group_id`.
- **Group vs per-row lifecycle:** Proof upload, approve, reject, and expiry apply atomically to the whole group (review deadline capped at the earliest block's `start_at`). `BOOKER` cancel cancels the whole group (cutoff checked against the earliest block's `start_at`). Once `CONFIRMED`, `OWNER`/`ADMIN` cancel, `no-show`, and auto-complete (`COMPLETED`) operate per individual block row so staff can manage one missed block without cancelling later blocks.
- **Owner views & dashboard:** Do **not** build `/owner/dashboard` in this slice (it stays a separate paused plan in `.agents/plans/dashboard.md`). Display grouped blocks together on `/bookings/:id`, `/my-bookings`, `/owner/payments` (one review item per group with combined total & single Approve/Reject), and `/owner/bookings` (grouped visually with per-row Cancel/No-show once `CONFIRMED`, preserving single-booking counts). Add a note on group counting in `.agents/plans/dashboard.md`.

## 1. Goal(s)
Enable **split-hour booking** (non-consecutive open hours on **one court** and **one date** in a single checkout session) as a core feature on `feat/split-hour-booking`:

- **Availability grid (`/`) & confirm screen (`/book`):**
  - Replace helper text `"Pick consecutive open hours on one court."` with `"Pick open hours on one court. They don't have to be back to back."`
  - Bookers can toggle any open, non-past hours on one court and date (including gaps). Reserved, Held, Blocked, and past hours remain non-selectable.
  - Adjacent selected hours merge into blocks; the sticky bottom summary bar shows merged ranges (e.g. `06:00–08:00, 10:00–12:00`), total hours, and total price in the venue's currency and timezone.
  - Clicking an open hour on a different court prompts the booker to either **Switch court & clear selection** or **Keep current selection**.
  - Confirm is disabled with a clear message when `max_hours_per_booking` (total across all blocks) is exceeded or any selected block becomes unavailable.
- **Transactional multi-block backend (`POST /api/bookings` + `0005_split_hour_bookings.sql`):**
  - Add nullable `booking_group_id UUID` + partial index via `0005_split_hour_bookings.sql` (existing rows stay `NULL`; migrations `0001`–`0004` untouched).
  - Accept both legacy `{ court_id, start_at, end_at, idempotency_key? }` and `{ court_id, blocks: [{ start_at, end_at }], idempotency_key? }`; sort blocks, reject overlaps (`422`), merge touching blocks server-side (1 resulting block → single row with `booking_group_id = NULL`; 2+ blocks → one `bookings` row per block sharing a `booking_group_id`).
  - Enforce all-or-nothing creation in one transaction (lock order: user row → court row; DB `bookings_no_overlap` stays final guard; any conflicting block rolls back all blocks and returns `409` naming the conflicting block).
  - Validate every block server-side (same court & venue-local date, active court/venue, booking window, opening hours, whole-hour alignment, lead cutoff, server price per block, total hours `<= max_hours_per_booking`, and the whole group counts as **1** active pending hold toward `max_pending_per_user`).
  - Store `idempotency_key` on the earliest (primary) block row (`NULL` on siblings); replaying the same key returns `200` for identical `(court_id, sorted blocks)` or `422` for different details.
- **Grouped lifecycle & views:**
  - One hold timer, one proof upload (`expires_at = LEAST(now() + review_window_hours, earliest_block.start_at)`), one owner Approve/Reject, and one `BOOKER` cancel (cutoff checked against earliest block's `start_at`) apply atomically to the whole group; expiry frees all blocks. Once `CONFIRMED`, `OWNER`/`ADMIN` cancel, `no-show`, and `COMPLETED` operate per individual block row.
  - Display grouped blocks together on `/bookings/:id`, `/my-bookings`, `/owner/payments` (single review item per group), and `/owner/bookings` (grouped visually with per-row actions once confirmed, leaving single-booking counts unchanged).

## 2. Success Criteria
All pass/fail criteria verified against the real `pickle_test` PostgreSQL database (zero booking/DB mocks) and in the UI:

1. **Backwards compatibility (single block):** Legacy `{ court_id, start_at, end_at }` and single-block `blocks[]` (including adjacent hours merged into 1 block) create 1 row with `booking_group_id = NULL` and behave identically to before.
2. **Split-hour creation & gap availability:** Two separate blocks on one court & date (e.g. `06:00–08:00` and `10:00–12:00`) succeed in one request, share one `booking_group_id`, count as **1** hold toward `max_pending_per_user`, and leave the gap hour (`08:00–10:00`) `open` and bookable by another booker.
3. **All-or-nothing atomicity on conflict:** If any block in a multi-block request overlaps an existing booking/hold/block, zero rows are inserted and `POST /api/bookings` returns `409` naming the conflicting block range.
4. **Concurrent overlap race:** Two simultaneous multi-block requests that overlap on at least one block result in exactly **1** success (`201`) and **1** conflict (`409`), with zero partial groups persisted (`bookings_no_overlap` remains final guard).
5. **Server-side validation failures:** Requests exceeding `max_hours_per_booking` (summed across blocks), containing past/within-cutoff hours, out-of-window dates, outside venue opening hours, non-whole-hour boundaries, overlapping blocks in the same payload, cross-date blocks, inactive court/owner, or spoofed client prices/IDs are rejected (`422`); cross-court selection in the UI prompts to clear or switch courts.
6. **Idempotency:** Repeating a multi-block request with the same `idempotency_key` and identical `(court_id, blocks)` returns `200` (`replayed: true`) with the original group; repeating with different blocks/court returns `422`.
7. **Group proof upload, approve, reject & availability update:** One proof upload attaches to the whole group (second upload returns `409`; review deadline capped at earliest block `start_at`). Owner **Approve** confirms every block in the group and the availability grid shows **`Reserved`** (API `'booked'`) without manual reload; **Reject** cancels every block and reopens all slots to **`Open`**.
8. **Cancel & expiry semantics:**
   - `BOOKER` cancel before `earliest_block.start_at - cancel_cutoff_hours` cancels all blocks in the group and frees all slots; after cutoff returns `422` and leaves blocks intact.
   - Once `CONFIRMED`, `OWNER`/`ADMIN` cancel, `no-show`, and auto-complete (`COMPLETED`) operate per individual block row (siblings keep their own status).
   - Overdue `PENDING` expiry (with or without sweep) frees all blocks in the group.
9. **RBAC & isolation:** Guest gets `401`, `BOOKER` gets `403` on owner/admin routes and `404` on another booker's group, and `OWNER` of another venue gets `404` on group proof/approve/reject/cancel/no-show.
10. **Timezone edge cases:** Blocks around UTC midnight (e.g., `06:00–07:00` + `08:00–09:00 Asia/Manila` where `06:00` is `22:00Z` of the previous UTC calendar day and `08:00` is `00:00Z` of the venue date) are accepted as the **same venue-local date**, rendered accurately in venue time, and reflected cleanly on `/api/availability`.
11. **UI summary, guards & group display:** Availability grid replaces helper text, merges adjacent selections (`06:00–08:00, 10:00–12:00`), disables past/held/reserved/blocked slots, prompts on court switch, disables Confirm when total hours exceed `max_hours_per_booking`, and displays groups cleanly on `/book`, `/bookings/:id`, `/my-bookings`, `/owner/payments`, and `/owner/bookings`.
12. **Quality & branch guard gates:** `npm run lint`, `npm run typecheck`, full `npm test` (real `pickle_test`), `npm run build`, `npm run check:no-ai`, and secrets scan all pass with zero errors.

## 3. Documentation to Reference
- `AGENTS.md` — lock order (`user -> court`), DB-time rules, RBAC/ownership, no-mock validation, `npm run check:no-ai`, and migration rules.
- `PRD.md` — MVP booking rules (updated to allow split hours on one court/date up to `max_hours_per_booking`).
- `WBS.md` — milestone breakdown (Split-Hour Booking slice).
- `FILETREE.md` — repo layout and migration list.
- `LOG.md` — active slice, completed slices, decisions, and verification history.
- `.agents/reference/schema.md` — `bookings` columns, `bookings_no_overlap` exclusion constraint, `bookings_user_idempotency_uidx`, hold expiry, and RLS rules.
- `.agents/reference/ui-api.md` — endpoints, response shapes, availability grid states, and booker/owner screens.
- `.agents/reference/user-flows.md` — booker slot selection, proof upload, cancel, and owner review/operations flows.
- `.agents/plans/dashboard.md` — paused dashboard plan (note grouped-booking counting rules for future dashboard work).
- `.agents/skills/frontend-design/SKILL.md` — visual polish, mobile responsiveness (`375px`+), `44×44px` tap targets, and viewport-safe modals.

## 4. Task List
1. **Migration (`server/db/migrations/0005_split_hour_bookings.sql`):**
   - Add nullable `booking_group_id UUID NULL` column to `public.bookings` and partial index `bookings_group_id_idx ON public.bookings (booking_group_id, start_at) WHERE booking_group_id IS NOT NULL`.
   - Leave existing rows `NULL`, leave `bookings_no_overlap`, RLS, and applied migrations `0001`–`0004` untouched.
2. **Backend validation & rules (`server/src/modules/bookings/types.ts`, `validation.ts`, `rules.ts`):**
   - Extend `createBookingSchema` to accept either legacy `{ court_id, start_at, end_at, idempotency_key? }` or `{ court_id, blocks: [{ start_at, end_at }], idempotency_key? }`, stripping spoofed fields.
   - Add pure helper `normalizeAndValidateOnlineBlocks({ blocks, dbNow, settings })`: sorts chronologically, rejects overlapping blocks (`422`), merges adjacent/touching blocks, validates every block (whole-hour boundaries, opening hours, same venue-local date, lead cutoff, booking window), and checks summed total hours `<= settings.max_hours_per_booking`.
3. **Transactional booking creation & group lifecycle (`server/src/modules/bookings/service.ts`, `payments/service.ts`, `routes/bookings.ts`, `modules/availability/service.ts`):**
   - Update `createOnlineBooking` (keeping lock order `user row -> court row`):
     - Idempotency check: look up by `(user_id, idempotency_key)`; if found, load the whole group (by `booking_group_id` or single row) and compare `(court_id, sorted blocks)` → return `200` (`replayed: true`) if identical, `422` if different.
     - Expire overdue `PENDING` holds on the locked court, then count active pending holds per venue as `COUNT(DISTINCT COALESCE(b.booking_group_id, b.id))` so a group counts as **1** hold toward `max_pending_per_user`.
     - If normalized blocks length is `1`, insert 1 row with `booking_group_id = NULL` (exact existing behavior). If `>= 2`, generate one `booking_group_id = randomUUID()`, store `idempotency_key` on the earliest (primary) row only (`NULL` on siblings), compute `total_price = court.hourly_rate * blockHours` per row, share one `expires_at`, and insert all blocks in the same transaction.
     - Pre-check conflicts after locking (and catch `23P01` as final guard) and return `409` naming the exact conflicting block in venue time (e.g., `"Selected time slot 10:00–12:00 is already taken."`), rolling back the whole transaction.
   - Return `booking` (primary/single row) plus `bookings` (all rows in group, sorted by `start_at`), `booking_group_id`, `group_total_price`, and `group_total_hours` in `POST /api/bookings` and `GET /api/bookings/:id` (plus `booking_group_id` on `SafeBookingView` / `OwnerBookingView`).
   - Update `submitPaymentProof` (`payments/service.ts`): when target booking has `booking_group_id`, atomically update **all** rows in that group with the same `proof_file_key`, `payment_reference`, `proof_submitted_at`, and `expires_at = LEAST(now() + review_window_hours, MIN(start_at))` (cleaning up the uploaded proof if the atomic update fails).
   - Update `approveBooking` and `rejectBooking`: when target booking has `booking_group_id`, atomically transition **all** rows in the group (verifying all are `PENDING`, proof submitted, and `expires_at > now()`).
   - Update `cancelBooking`:
     - For `BOOKER` (and `OWNER`/`ADMIN` on `PENDING` groups): check cutoff against earliest block `MIN(start_at)` and atomically cancel all rows in the group.
     - For `OWNER`/`ADMIN` on `CONFIRMED` rows: cancel only the requested row (siblings keep their own status).
   - Keep `markBookingNoShow` and `runSweep` (`COMPLETED` / `EXPIRED`) per row (shared `expires_at` frees all pending blocks together).
   - Expose `server_now` on `GET /api/availability` so the grid reliably disables past hours in venue time.
4. **Frontend split-hour selection & grouped views (`client/src/`):**
   - Add pure slot-merging/formatting helpers (`mergeSlotIndices`, `formatBlockRanges`, `groupBookingsByGroupId`).
   - `AvailabilityPage.tsx`: updated helper copy, non-consecutive hour toggling, past-hour disabling, cross-court clear/switch prompt, merged summary bar (`06:00–08:00, 10:00–12:00`), max-hours Confirm disabled + message, multi-block `/book` handoff (preserving legacy single-block links).
   - `BookingConfirmPage.tsx`: parse single or multi-block URL params, display merged ranges, total hours, and total price, pre-check every block against live availability, disable Confirm with clear message when limits exceeded or any block is taken, and submit `blocks[]` to `POST /api/bookings`.
   - `BookingDetailPage.tsx`: render all blocks in the group, combined total price/hours, single countdown timer, single preview+confirm proof upload, and single group cancel button.
   - `MyBookingsPage.tsx`: group bookings sharing `booking_group_id` into one card/row showing all split ranges and combined total while leaving single bookings unchanged.
   - `OwnerPaymentsPage.tsx`: group pending review rows sharing `booking_group_id` into one review item (single proof preview, single Approve/Reject for the whole group, combined total + all ranges).
   - `OwnerBookingsPage.tsx`: visually group rows sharing `booking_group_id` (shared header/badge showing combined ranges & total) while keeping individual Cancel/No-show actions per confirmed block and preserving single-booking counts.
5. **Unit & real-DB integration tests (`pickle_test`, zero mocks):**
   - Add `server/tests/unit/split-hours.test.ts` and `server/tests/integration/split-hours/split-hours.integration.test.ts` covering all Section 2 criteria.
6. **Docs sync & verification:**
   - Update `LOG.md`, `FILETREE.md`, `.agents/reference/schema.md`, `.agents/reference/ui-api.md`, `.agents/reference/user-flows.md`, `PRD.md`, `WBS.md`, and `.agents/plans/dashboard.md` (group counting note) based on the final diff.
   - Run `npm run lint`, `npm run typecheck`, full `npm test`, `npm run build`, `npm run check:no-ai`, and secrets scan.

### Out of Scope
- Building `/owner/dashboard` (paused separate plan).
- Multi-court or multi-date bookings in one checkout session.
- Owner walk-in or maintenance block multi-block grouping (owners still create individual walk-ins/blocks).
- Experimental branch features, packages, or docs.

## 5. Validation Strategy
1. **Migration & RLS check (`pickle_test`):** Apply `0001`–`0005`; verify `booking_group_id` is nullable `UUID`, `bookings_group_id_idx` exists, `bookings_no_overlap` is intact, RLS enabled with 0 public policies on all tables, and `0001`–`0004` are untouched.
2. **Unit tests (`npm --workspace server run test:unit`):** Block sorting, overlap rejection (`422`), adjacent-block merging, total-hour cap enforcement, cross-date rejection, and idempotency block-set comparison.
3. **Real-DB integration tests (`pickle_test`, zero mocks):** All cases in `server/tests/integration/split-hours/split-hours.integration.test.ts` (single booking, split blocks + gap bookable by another user, 1 conflicting block rolls back all with `409` naming the block, simultaneous overlapping race = 1×`201` + 1×`409`, max-hours/past/out-of-window/cross-date rejections, idempotency replay `200`/`422`, group proof + approve/reject + availability `'booked'`/`'open'`, cancel before/after cutoff, per-row owner cancel/no-show after approval, expiry freeing all blocks, RBAC `401`/`403`/`404`, and UTC-midnight timezone edge).
4. **Full repo gates:** `npm run lint`, `npm run typecheck`, full sequential `npm test` on `pickle_test`, `npm run build`, `npm run check:no-ai`, and secrets/`.env` tracking scan.
5. **Manual UI checklist:** Grid helper copy, non-consecutive selection & merged summary bar, past/taken slots disabled, cross-court prompt, max-hours Confirm disabled message, `/book` summary & submit, `/bookings/:id` grouped proof preview/confirm & cancel, `/my-bookings`, `/owner/payments` grouped approve/reject, `/owner/bookings` grouped display with per-row actions, and `375px` mobile layout.

## 6. Desired Codebase Structure
**New files:**
- `server/db/migrations/0005_split_hour_bookings.sql`
- `server/tests/unit/split-hours.test.ts`
- `server/tests/integration/split-hours/split-hours.integration.test.ts`
- `.agents/plans/split-hours.md`

**Modified server files:**
- `server/src/modules/bookings/types.ts`
- `server/src/modules/bookings/validation.ts`
- `server/src/modules/bookings/rules.ts`
- `server/src/modules/bookings/service.ts`
- `server/src/modules/payments/service.ts`
- `server/src/routes/bookings.ts`
- `server/src/modules/availability/service.ts`

**Modified client files:**
- `client/src/lib/booking-api.ts`
- `client/src/lib/venue-api.ts`
- `client/src/pages/public/AvailabilityPage.tsx`
- `client/src/pages/booker/BookingConfirmPage.tsx`
- `client/src/pages/booker/BookingDetailPage.tsx`
- `client/src/pages/booker/MyBookingsPage.tsx`
- `client/src/pages/owner/OwnerPaymentsPage.tsx`
- `client/src/pages/owner/OwnerBookingsPage.tsx`

**Docs synced in the same commit:**
- `LOG.md`, `FILETREE.md`, `PRD.md`, `WBS.md`, `.agents/reference/schema.md`, `.agents/reference/ui-api.md`, `.agents/reference/user-flows.md`, `.agents/plans/dashboard.md`
