# Slice 3: Booker Booking, Hold Expiry, Proof Upload, and My Bookings
Status: Complete.
Depends on: Phase 1 (`000c9b4`), Slice 1 (`1e81ae6`), and Slice 2 (`140f161`).

## 1. Goal(s)

Enable end-to-end online booking for `BOOKER` accounts — from selecting consecutive open slots on the public grid through confirmation, 15-minute payment hold countdown, atomic one-time payment proof upload to a private Supabase Storage bucket via Express, and viewing My Bookings — while keeping hold expiry completely safe across server sleep or restarts:

- **Online booking & read endpoints (Express):**
  - `POST /api/bookings` (`BOOKER` only; `OWNER`/`ADMIN` get `403`, guest gets `401`) reusing Slice 1's `createOnlineBooking` service verbatim (`201` new, `200` replayed `idempotency_key` with same court/times, `422` mismatched key / rule break / inactive court / hold limit, `409` overlap), plus rate-limiting on booking creation per `AGENTS.md`.
  - `GET /api/bookings/mine` (`BOOKER` only — own bookings only, deriving effective status from DB `now()` so overdue `PENDING` displays `EXPIRED` and ended `CONFIRMED` displays `COMPLETED` even if the sweep hasn't run).
  - `GET /api/bookings/:id` (`BOOKER` own only — returns `404` for another booker's booking; `OWNER`/`ADMIN` can view any booking; returns booking status/metadata only, never exposing `proof_file_key` or storage URLs).
- **Atomic one-time payment proof upload (Express -> Private Supabase Storage):**
  - `POST /api/bookings/:id/proof` (`BOOKER` own only; `404` for another booker's booking; `multipart/form-data` via `multer` memory storage with size limit & magic-byte validation for JPEG/PNG/WebP images only — never trusting filename or client MIME).
  - Random object key uploaded strictly server-side through Express to a private Supabase Storage bucket (`server/src/lib/storage.ts`, zero Supabase keys in `client/`).
  - One atomic DB update setting `proof_submitted_at = now()`, `proof_file_key`, `payment_reference`, and `expires_at = LEAST(now() + review_window_hours, start_at)` only when `status = 'PENDING'`, `proof_submitted_at IS NULL`, and `expires_at > now()`: second upload returns `409`, expired hold returns `410` (cleaning up any uploaded orphan object on rejection).
- **Sleep/restart-safe expiry sweep:**
  - `POST /api/jobs/sweep` (server-to-server `X-Sweep-Secret` / secret header, no cookies, exempt from CSRF Origin) idempotently expires overdue `PENDING` holds and completes ended `CONFIRMED` bookings using DB `now()`, while booking creation, availability, proof upload, and read endpoints never depend on the sweep timer.
- **React Booker UI (`client/`):**
  - Interactive slot selection on `AvailabilityPage.tsx` (pick consecutive open hours on one court; visitors sent to `/login?next=...` and returned to their selection; `OWNER`/`ADMIN` cannot book online).
  - Booking Confirm page (`/book`), Hold/Status page (`/bookings/:id` with live server-`expires_at` countdown, one-time image proof + reference upload, `"Awaiting review"` status — never showing proof files to bookers), and My Bookings page (`/my-bookings`, upcoming & past).

## 2. Success Criteria

- [x] **Role & auth enforcement (reusing Phase 1 `requireAuth`):**
  - Guest gets `401` on `POST /api/bookings`, `GET /api/bookings/mine`, `GET /api/bookings/:id`, and `POST /api/bookings/:id/proof`.
  - `OWNER` and `ADMIN` get `403` on `POST /api/bookings`, `GET /api/bookings/mine`, and `POST /api/bookings/:id/proof` (cannot make online booker bookings).
  - Foreign, missing, or `"null"` `Origin` gets `403` on `POST /api/bookings` and `POST /api/bookings/:id/proof`; `POST /api/jobs/sweep` requires the scheduler secret (no cookies, exempt from Origin check, rejects missing/wrong secret with `401`).
- [x] **Concurrency (`WBS.md` Slice 3):** 20 simultaneous `POST /api/bookings` requests for the same court and slot yield exact 1 success (`201`) and 19 conflicts (`409`).
- [x] **Rule & idempotency enforcement on `POST /api/bookings`:**
  - Past slots, last-minute cutoff (`lead_cutoff_min`), out-of-window dates, out-of-hours, exceeding `max_hours_per_booking`, inactive courts, and active hold cap (`max_pending_per_user`) all fail server-side with `422` (client price/status/role/user_id ignored).
  - Repeat `idempotency_key` with same court/times returns `200` with the original booking; same key with different court or times returns `422`.
  - Rate limiting (`429`) protects `POST /api/bookings` per IP.
- [x] **Sleep/restart-safe expiry:**
  - An overdue `PENDING` hold (`expires_at <= now()`) is immediately bookable again via `POST /api/bookings` and shows `open` on `GET /api/availability` even when the Express server slept, restarted, or `/api/jobs/sweep` is off.
  - `POST /api/jobs/sweep` idempotently marks overdue `PENDING` rows `EXPIRED` and ended `CONFIRMED` rows `COMPLETED` from DB `now()`; running it repeatedly is safe and produces zero extra changes.
- [x] **Ownership & zero proof-key leakage on read endpoints:**
  - `GET /api/bookings/mine` returns only the logged-in `BOOKER`'s own bookings with DB-time effective status (`EXPIRED` for overdue `PENDING`, `COMPLETED` for ended `CONFIRMED`), ordered cleanly into upcoming/past.
  - `GET /api/bookings/:id` returns `404` when a `BOOKER` requests another booker's booking; `OWNER` and `ADMIN` can read any booking; response never exposes `proof_file_key` or any Supabase Storage URL (bookers see status/metadata only).
- [x] **Atomic one-time proof upload (`POST /api/bookings/:id/proof`):**
  - Accepts only real JPEG, PNG, or WebP images validated by magic bytes (rejects spoofed `.jpg`/MIME text files, SVG, PDF, and oversized files `> 5 MB` with `422`/`413`).
  - Uploads with a random object key to the private Supabase Storage bucket strictly through Express (never exposing Supabase keys or URLs to `client/`; never logging proof bytes).
  - One atomic DB update sets `proof_submitted_at = now()`, `proof_file_key`, `payment_reference`, and `expires_at = LEAST(now() + review_window_hours, start_at)` only when `status = 'PENDING'`, `proof_submitted_at IS NULL`, and `expires_at > now()`.
  - A second upload (or parallel duplicate upload) returns `409`; upload after expiry (`expires_at <= now()`) returns `410`; uploading for another booker's booking returns `404` (and cleans up any orphan uploaded object on DB rejection).
- [x] **React Booker UI (`client/`):**
  - Visitors and `BOOKER`s can pick consecutive open hours on one court in `AvailabilityPage.tsx`; guests clicking Continue are sent to `/login?next=...` and returned to their selected court/slots; `OWNER`/`ADMIN` see a notice that online booking is for bookers only.
  - Booking Confirm page (`/book`) shows court, venue time range, and server-previewed rate/total, handles `409` ("slot just taken" + return/refresh grid) and pending-hold limit (`422` + link to `/my-bookings`), and sends a fresh client `idempotency_key`.
  - Hold/Status page (`/bookings/:id`) displays a live countdown from server `expires_at`, proof upload form (image file + payment reference), then `"Awaiting review"` status once submitted (never displaying proof files).
  - My Bookings page (`/my-bookings`) lists upcoming and past bookings with effective status, proof-upload link for pending holds, and loading/empty/error states.
- [x] **Applied migrations (`0001_phase1_auth.sql`, `0002_slice1_bookings.sql`) are untouched.**
- [x] **`npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1 + Slice 2 + Slice 3 on `pickle_test`), and `npm run build` all pass**, and `client/src` + `client/dist` contain zero Supabase keys, DB URLs, `localStorage`/`sessionStorage`, or `Authorization` headers.

## 3. Documentation to Reference

- [AGENTS.md](../../AGENTS.md) — Upload security rules (images only, size-limited, content-checked, private Supabase Storage bucket, random names, Express-only, no proof bytes in logs), rate-limit on booking creation, sleep/restart-safe expiry, no-mock DB rule
- [PRD.md](../../PRD.md) — Booking rules, hold/review window rules (`LEAST(now() + 12h, start_at)`), booker-only online bookings, no booker proof file viewing
- [WBS.md](../../WBS.md) — Slice 3 scope and done-when criteria (20 simultaneous requests -> 1 success / 19 conflicts, sweep-independent expiry, atomic one-time proof upload)
- [LOG.md](../../LOG.md) — Locked decisions (proof timing, idempotency `200`/`422`, bookers see status only, strict Origin check except `/api/jobs/sweep`)
- [FILETREE.md](../../FILETREE.md) — Target locations for `payments/`, `jobs/`, `lib/storage.ts`, `routes/bookings.ts`, `routes/jobs.ts`, and `client/src/pages/booker/`
- [schema.md](../reference/schema.md) — Atomic proof upload SQL condition, `expires_at = LEAST(now() + review_window_hours, start_at)`, DB-time effective status on reads, sweep contract
- [ui-api.md](../reference/ui-api.md) — `POST /api/bookings`, `GET /api/bookings/mine`, `GET /api/bookings/:id`, `POST /api/bookings/:id/proof`, `POST /api/jobs/sweep`, and booker views
- [user-flows.md](../reference/user-flows.md) — Visitor slot pick -> login return -> confirm -> hold countdown -> proof upload -> awaiting review + conflict/expiry/limit failure flows
- [slice-1.md](slice-1.md) & [slice-2.md](slice-2.md) — Existing `createOnlineBooking`, `getEffectiveBookingStatus`, `time.ts`, `AvailabilityPage`, and `requireAuth` to reuse without duplication

## 4. Task List

1. **Install `multer` & wire server storage/env config (`server/`):**
   - Add `multer` and `@types/multer` to `server/package.json`.
   - Extend `server/src/lib/env.ts` with optional server-only fields: `supabaseUrl`, `supabaseServiceRoleKey`, `supabaseStorageBucket` (default `'payment-proofs'`), and `sweepJobSecret` (optional at dev/test startup; endpoints fail cleanly with `503` if unconfigured when invoked).
   - Create `server/src/lib/storage.ts`:
     - `detectImageType(buffer)` checking exact magic bytes for JPEG (`FF D8 FF`), PNG (`89 50 4E 47 0D 0A 1A 0A`), and WebP (`RIFF....WEBP`) — never trusting filename or client MIME.
     - `ProofStorage` interface (`uploadProof`, `deleteProof`, `getProofStream`) + `createSupabaseProofStorage` using Node 22 native `fetch` directly against the private Supabase Storage REST API (`/storage/v1/object/<bucket>/<randomKey>`, `x-upsert: false`, `service_role` key server-side only; zero Supabase SDK/Auth dependency).
2. **Booking routes, rate limit & read queries (`server/src/modules/bookings/`, `server/src/routes/bookings.ts`):**
   - Add `server/src/modules/bookings/validation.ts` (`createBookingSchema` with UUID `court_id`, ISO `start_at`/`end_at`, optional `idempotency_key`; strips client price/status/role/user_id; `bookingIdParamSchema` UUID).
   - Add `listMyBookings(pool, userId)` and `getBookingById(pool, bookingId, actor)` in `server/src/modules/bookings/service.ts`: join `courts` + `venue_settings`, derive DB-time effective status (`getEffectiveBookingStatus`), return `404` when a `BOOKER` requests another booker's booking, and never expose `proof_file_key` or storage URLs.
   - Add `bookingCreateLimiter` in `server/src/modules/auth/rate-limit.ts` (per-IP, respects `disableRateLimit` in tests).
   - Create `server/src/routes/bookings.ts`:
     - `POST /api/bookings` (`bookingCreateLimiter`, `requireAuth(['BOOKER'])`) reusing Slice 1's `createOnlineBooking` (`201` new, `200` replayed `idempotency_key`).
     - `GET /api/bookings/mine` (`requireAuth(['BOOKER'])`).
     - `GET /api/bookings/:id` (`requireAuth(['BOOKER', 'OWNER', 'ADMIN'])`).
     - `POST /api/bookings/:id/proof` (`requireAuth(['BOOKER'])`, `multer` memory storage with 5 MB single-file limit returning `413` on oversize).
3. **Atomic one-time proof upload (`server/src/modules/payments/service.ts`):**
   - Validate image magic bytes (`422` on non-image/spoofed file) and optional `payment_reference` (trimmed max 120 chars).
   - Pre-check booking ownership & state (`404` if missing or another booker's; `409` if already submitted or non-`PENDING`; `410` if expired).
   - Upload to private Supabase Storage with random UUID key (`proofs/<uuid>.<ext>`).
   - Execute one atomic conditional `UPDATE` setting `proof_file_key`, `payment_reference`, `proof_submitted_at = now()`, and `expires_at = LEAST(now() + review_window_hours, start_at)` only when `status = 'PENDING' AND proof_submitted_at IS NULL AND expires_at > now()`.
   - If `rowCount === 0` (lost race to duplicate upload or expired mid-upload), delete the orphan uploaded object and return exact `409` or `410`.
4. **Sleep/restart-safe sweep job (`server/src/modules/jobs/sweep.ts`, `server/src/routes/jobs.ts`, `server/src/app.ts`):**
   - `runSweep(pool)` idempotently expires overdue `PENDING` holds (`expires_at <= now()`) and completes ended `CONFIRMED` bookings (`end_at <= now()`) using DB `now()`.
   - `POST /api/jobs/sweep`: timing-safe `x-sweep-secret` check (`401` on invalid/missing, no cookies, already CSRF-exempt in `csrf.ts`).
   - Mount `/api/bookings` and `/api/jobs` in `server/src/app.ts` (accepting optional `proofStorage` override for integration testing).
5. **React Booker UI (`client/`):**
   - Update `apiFetch` in `client/src/lib/api-client.ts` to skip forcing `Content-Type: application/json` when `body instanceof FormData`.
   - Create `client/src/lib/booking-api.ts` (`createBooking`, `fetchMyBookings`, `fetchBookingById`, `uploadBookingProof`).
   - Update `AvailabilityPage.tsx` so visitors/bookers can pick consecutive open slots on one court (respecting `max_hours_per_booking` from availability response), sending guests through `/login?next=/book?...` and `BOOKER`s to `/book?...` (while preventing `OWNER`/`ADMIN` online booking).
   - Build `client/src/pages/booker/BookingConfirmPage.tsx` (`/book` — `BOOKER` guard, server rate/total preview, `idempotency_key`, handles `409` slot taken + `422` hold limit with link to `/my-bookings`).
   - Build `client/src/pages/booker/BookingDetailPage.tsx` (`/bookings/:id` — server-`expires_at` live countdown, one-time image proof + reference upload, `"Awaiting review"` state; bookers never see proof files).
   - Build `client/src/pages/booker/MyBookingsPage.tsx` (`/my-bookings` — `BOOKER` guard, Upcoming & Past lists with effective status badges).
   - Update `client/src/App.tsx` & `client/src/styles.css` with `/book`, `/bookings/:id`, `/my-bookings`, and `My Bookings` nav link for `BOOKER`.
6. **Unit & real-PostgreSQL integration tests (`server/tests/`):**
   - Unit tests (`server/tests/unit/slice3.test.ts`): magic-byte image detection (real JPEG/PNG/WebP accepted; spoofed text/SVG/PDF rejected), booking create validation schema, timing-safe sweep secret check.
   - Integration tests (`server/tests/integration/slice3/slice3.integration.test.ts` on `pickle_test` — real DB, real Express routes):
     - 20 simultaneous `POST /api/bookings` requests for one slot -> exact `1` `201` + `19` `409`.
     - Past, cutoff, out-of-window, out-of-hours, inactive court, > max hours, and hold-limit requests fail with `422`; `OWNER`/`ADMIN` get `403`; guest gets `401`; `idempotency_key` `200`/`422`; booking rate-limit `429`.
     - Overdue `PENDING` hold is rebookable via `POST /api/bookings` and shows `EXPIRED` in `GET /api/bookings/mine` with sweep off; `POST /api/jobs/sweep` idempotently expires overdue holds and completes ended bookings (`401` on wrong secret, works with no Origin/cookies).
     - Ownership isolation: `GET /api/bookings/mine` returns only own rows; `GET /api/bookings/:id` and `POST /api/bookings/:id/proof` return `404` for another booker's booking; zero `proof_file_key` leaked in responses.
     - Proof upload: valid PNG/JPEG/WebP succeeds, sets `proof_submitted_at` and `expires_at = LEAST(now() + review_window_hours, start_at)`, stores random object key in private storage; spoofed file returns `422`; oversize file returns `413`; second (and parallel duplicate) upload returns `409` with orphan cleanup; upload after expiry returns `410` with orphan cleanup.
7. **Verification & docs:** Run `npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1 + Slice 2 + Slice 3 on `pickle_test`), `npm run build`, scan `client/src` + `client/dist`, confirm migrations untouched, update `FILETREE.md`, `LOG.md`, and `.agents/plans/slice-3.md` (do not commit until approved).

### Out of Scope
- Owner/Admin proof streaming (`GET /api/owner/bookings/:id/proof`), payment approve/reject, and booking cancellation (**Slice 4**).
- Owner all-bookings view, walk-ins, blocks, no-show, and Admin owner-account management (**Slice 5**).
- New SQL migrations (all booking/proof columns already exist in `0002_slice1_bookings.sql`).

## 5. Validation Strategy

1. **Static & migration-immutability checks:**
   - `npm run lint` — exits `0` with zero errors/warnings across `client/` and `server/`.
   - `npm run typecheck` — exits `0` across `server` (`src`, `db`, `tests`) and `client`.
   - `npm run build` — exits `0` for `server/` (`tsc`) and `client/` (`vite build`).
   - `Select-String` scan on `client/src` and `client/dist` confirms zero matches for `supabase|DATABASE_URL|service_role|postgresql://|localStorage|sessionStorage|Authorization`.
   - `git diff HEAD -- server/db/migrations/` is empty (`0001_phase1_auth.sql` and `0002_slice1_bookings.sql` untouched).
2. **Unit tests (`npm --workspace server run test:unit`):**
   - Existing Phase 1 (`12`), Slice 1 (`5`), and Slice 2 (`4`) unit tests pass.
   - New `server/tests/unit/slice3.test.ts` proves magic-byte image detection (real JPEG/PNG/WebP accepted; spoofed `.jpg` text, SVG, PDF, empty buffer rejected), `createBookingSchema` strips client price/status/role/user_id, and sweep-secret comparison rejects bad/missing/different-length secrets.
3. **Real-PostgreSQL integration tests (`npm test` against `TEST_DATABASE_URL` = `pickle_test`):**
   - Phase 1 (`10`), Slice 1 (`8`), Slice 2 (`5`), and new Slice 3 (`slice3.integration.test.ts`) all pass together:
     - 20-way concurrency: 20 simultaneous `POST /api/bookings` HTTP requests from distinct bookers for the same slot -> exact `1` returns `201`, `19` return `409`.
     - Role, rule, idempotency, CSRF, and rate limits: guest `401`; `OWNER`/`ADMIN` `403` on online booking, `/mine`, and `/proof`; past, lead cutoff, out-of-window, out-of-hours, > `max_hours_per_booking`, inactive court, and active hold cap return `422`; repeat `idempotency_key` returns `200` on same court/times and `422` on different details; bad/missing `Origin` returns `403`; booking-create rate limit triggers `429`.
     - Sleep/restart-safe expiry & sweep: overdue `PENDING` hold is immediately bookable via `POST /api/bookings` and displays `EXPIRED` in `GET /api/bookings/mine` with sweep off; `POST /api/jobs/sweep` rejects bad/missing secret (`401`), works without cookies or `Origin` header, expires overdue `PENDING` and completes ended `CONFIRMED` bookings, and repeating it is idempotent (`0` extra changes).
     - Ownership & zero proof-key leakage: `GET /api/bookings/mine` returns only own rows; `GET /api/bookings/:id` and `POST /api/bookings/:id/proof` return `404` for another booker's booking; `OWNER`/`ADMIN` can view `GET /api/bookings/:id`; no response contains `proof_file_key` or storage URLs.
     - Atomic one-time proof upload: valid PNG/JPEG/WebP succeeds (`200`), sets `proof_submitted_at` and `expires_at = LEAST(now() + review_window_hours, start_at)`, stores random UUID object key; spoofed file returns `422`, file `> 5 MB` returns `413`; second upload and parallel duplicate upload return `409` (cleaning up orphan object); upload after hold expiry returns `410` (cleaning up orphan object).
4. **Real Supabase Storage note (for live dev/prod verification):**
   - Once `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_STORAGE_BUCKET` (private bucket) are added to `server/.env`, uploading proof through `http://localhost:5173` stores the image in the private Supabase Storage bucket exclusively through Express (never exposing Supabase keys or URLs to `client/`).

## 6. Desired Codebase Structure

**Server (`server/`)**
- `[MOD]` `server/package.json` — Add `multer` and `@types/multer`
- `[MOD]` `server/src/lib/env.ts` — Add optional server-only `supabaseUrl`, `supabaseServiceRoleKey`, `supabaseStorageBucket`, and `sweepJobSecret`
- `[NEW]` `server/src/lib/storage.ts` — Magic-byte image detector (JPEG/PNG/WebP), `ProofStorage` interface, and private Supabase Storage REST client (Express-only, random object keys)
- `[MOD]` `server/src/modules/auth/rate-limit.ts` — Add `bookingCreateLimiter`
- `[NEW]` `server/src/modules/bookings/validation.ts` — Zod schemas for `POST /api/bookings` and `:id` param
- `[MOD]` `server/src/modules/bookings/service.ts` — Add `listMyBookings`, `getBookingById` (DB-time effective status, ownership `404`, zero `proof_file_key` leakage)
- `[MOD]` `server/src/modules/availability/service.ts` — Include `max_hours_per_booking` in availability response for client selection UX
- `[NEW]` `server/src/modules/payments/service.ts` — `submitPaymentProof` (magic-byte check, random key upload, atomic conditional DB update, `409`/`410`/`404` + orphan cleanup)
- `[NEW]` `server/src/modules/jobs/sweep.ts` — Idempotent DB-time `runSweep(pool)`
- `[NEW]` `server/src/routes/bookings.ts` — `POST /api/bookings`, `GET /api/bookings/mine`, `GET /api/bookings/:id`, `POST /api/bookings/:id/proof`
- `[NEW]` `server/src/routes/jobs.ts` — `POST /api/jobs/sweep` (timing-safe secret check, no cookies)
- `[MOD]` `server/src/app.ts` — Mount `/api/bookings` and `/api/jobs` routers (with optional `proofStorage` option for tests)
- `[NEW]` `server/tests/unit/slice3.test.ts` — Unit tests for magic-byte detection, booking validation, and sweep secret verification
- `[NEW]` `server/tests/integration/slice3/slice3.integration.test.ts` — Real-PostgreSQL integration tests on `pickle_test`

**Client (`client/`)**
- `[MOD]` `client/src/lib/api-client.ts` — Preserve browser-generated `multipart/form-data` boundary when `body instanceof FormData`
- `[MOD]` `client/src/lib/venue-api.ts` — Add `max_hours_per_booking` to `AvailabilityResponse`
- `[NEW]` `client/src/lib/booking-api.ts` — Typed helpers for create booking, My Bookings, booking detail, and proof upload (`FormData`)
- `[MOD]` `client/src/pages/public/AvailabilityPage.tsx` — Interactive consecutive open-slot selection on one court -> `/login?next=/book?...` (guest) or `/book?...` (`BOOKER`)
- `[NEW]` `client/src/pages/booker/BookingConfirmPage.tsx` — `/book` confirmation & server-price summary (`BOOKER` guard)
- `[NEW]` `client/src/pages/booker/BookingDetailPage.tsx` — `/bookings/:id` hold countdown, one-time proof upload, `"Awaiting review"` status (no proof file view)
- `[NEW]` `client/src/pages/booker/MyBookingsPage.tsx` — `/my-bookings` upcoming & past list (`BOOKER` guard)
- `[MOD]` `client/src/App.tsx` & `client/src/styles.css` — Wire booker routes, `My Bookings` nav link, slot-selection & booking page styles

**Docs**
- `[NEW]` `.agents/plans/slice-3.md` — Saved 6-section `/piv-slice` plan
- `[MOD]` `FILETREE.md`, `LOG.md` — Updated after Slice 3 verification passes

*(No changes to `server/db/migrations/0001_phase1_auth.sql` or `0002_slice1_bookings.sql`.)*
