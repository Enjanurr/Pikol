# Slice 4: Payment Review, Proof Streaming, and Cancellation
Status: Complete.
Depends on: Phase 1 (`000c9b4`), Slice 1 (`1e81ae6`), Slice 2 (`140f161`), and Slice 3 (`92137f4`).

## 1. Goal(s)

Enable staff (`OWNER` and `ADMIN`) to review submitted payment proofs streamed exclusively through Express and approve or reject them atomically, and enable both `BOOKER` (subject to ownership and free-cancel cutoff) and `OWNER`/`ADMIN` (anytime before end) to cancel active bookings safely across concurrency and server sleep:

- **Payment proof review & streaming (Express, `OWNER` and `ADMIN` only):**
  - `GET /api/owner/bookings` (paginated, filterable by DB-time effective `status`, `proof_submitted`, `court_id`, `kind`) so the Owner/Admin Payment Review Queue loads pending proofs (`?status=PENDING&proof_submitted=true`) with booker details, payment reference, and review deadline, without ever exposing `proof_file_key` or storage URLs.
  - `GET /api/owner/bookings/:id/proof` streams the uploaded image strictly through Express from private Supabase Storage (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, strict image MIME allowlist). Never exposes direct or signed Supabase Storage URLs to `client/`. `BOOKER` gets `403`, guest gets `401`; no booker proof endpoint exists.
  - `POST /api/owner/bookings/:id/approve` atomically transitions `PENDING -> CONFIRMED` (clearing `expires_at`) only when `status = 'PENDING'`, `proof_submitted_at IS NOT NULL`, and `expires_at > now()`. Returns `410` if expired, `409` if no proof submitted or already in another status, `404` if missing.
  - `POST /api/owner/bookings/:id/reject` requires a non-empty `reason` (`422` if blank/missing) and atomically transitions `PENDING -> CANCELLED` (storing `rejection_reason`, `cancelled_at = now()`, `cancelled_by = actor.id`, clearing `expires_at`) only when `status = 'PENDING'`, `proof_submitted_at IS NOT NULL`, and `expires_at > now()`, immediately reopening the slot.
- **Cancellation (`POST /api/bookings/:id/cancel` — `BOOKER` own, `OWNER`, `ADMIN`):**
  - `BOOKER` can cancel only their own bookings (`404` for another booker's booking): `PENDING` anytime while `expires_at > now()`, and `CONFIRMED` only before `start_at - cancel_cutoff_hours` (`422` just after cutoff).
  - `OWNER` and `ADMIN` can cancel any `PENDING` (`expires_at > now()`) or `CONFIRMED` (`end_at > now()`) booking anytime without cutoff restriction.
  - DB-time preconditions block cancelling un-swept overdue `PENDING` (`expires_at <= now()`) or ended `CONFIRMED` (`end_at <= now()`) bookings (`409` already final), so cancellation never relies on the sweep timer.
  - All status transitions (`approveBooking`, `rejectBooking`, `cancelBooking`) go through `server/src/modules/bookings/service.ts`.
- **React UI (`client/`):**
  - Owner/Admin Payment Review Queue page (`/owner/payments`, guarded by `ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}`) with `Payments` nav link, proof image preview fetched via same-origin `apiFetch` (Blob URL revoked on close/unmount so single-flight token refresh works cleanly), Approve action, and Reject form requiring a reason.
  - Booker cancellation UI in `MyBookingsPage.tsx` and `BookingDetailPage.tsx` showing the Cancel button only when `can_cancel` is true (computed server-side from DB `now()` and `cancel_cutoff_hours`), with inline confirmation, error handling, and prominent rejection-reason display on rejected bookings.

## 2. Success Criteria

- [x] **Role, auth, CSRF & ownership enforcement (reusing Phase 1 `requireAuth`):**
  - Guest gets `401` on `GET /api/owner/bookings`, `GET /api/owner/bookings/:id/proof`, `POST /api/owner/bookings/:id/approve`, `POST /api/owner/bookings/:id/reject`, and `POST /api/bookings/:id/cancel`.
  - `BOOKER` gets `403` on all `/api/owner/*` review/proof endpoints (no booker proof endpoint exists; bookers see booking status only).
  - `BOOKER` gets `404` when attempting to read or cancel another booker's booking (`GET /api/bookings/:id`, `POST /api/bookings/:id/cancel`).
  - Missing, `"null"`, or foreign `Origin` gets `403` on `POST /api/owner/bookings/:id/approve`, `POST /api/owner/bookings/:id/reject`, and `POST /api/bookings/:id/cancel`.
- [x] **Proof streaming security (`GET /api/owner/bookings/:id/proof`):**
  - Streams exact image bytes from private `ProofStorage` through Express with `Content-Type` in `{image/jpeg, image/png, image/webp}`, `Cache-Control: private, no-store`, and `X-Content-Type-Options: nosniff`.
  - Returns `404` if booking does not exist, has no uploaded proof, or object is missing in storage.
  - Zero responses across `/api/bookings/*` and `/api/owner/bookings*` leak `proof_file_key` or any Supabase Storage URL.
- [x] **Approve & reject transitions + race safety (`WBS.md` Slice 4):**
  - Approving a `PENDING` booking with submitted proof and future `expires_at` transitions it to `CONFIRMED` (`expires_at = NULL`); approving an expired hold/review window returns `410`; approving a booking without proof or not `PENDING` returns `409`.
  - Rejecting requires a non-empty `reason` (`422` when missing/blank), transitions `PENDING -> CANCELLED` with `rejection_reason`, `cancelled_at`, and `cancelled_by`, frees the slot immediately for rebooking, and displays `rejection_reason` to the booker.
  - Parallel races — `approve` vs `cancel`, `approve` vs `reject`, and `approve` vs `sweep`/expiry — leave exactly one valid final state in PostgreSQL with consistent HTTP responses (never corrupted or double-transitioned).
- [x] **Cancellation cutoff & DB-time sleep safety (`WBS.md` Slice 4):**
  - `BOOKER` cancelling `CONFIRMED` just before `start_at - cancel_cutoff_hours` succeeds (`200`, `CANCELLED`, slot immediately rebookable); cancelling just after the cutoff fails with `422`.
  - `BOOKER` cancelling active `PENDING` (`expires_at > now()`) succeeds anytime even within the cancel cutoff.
  - `OWNER` and `ADMIN` can cancel `CONFIRMED` bookings inside the cutoff window (anytime while `end_at > now()`).
  - Cancelling an already `CANCELLED`, `EXPIRED`, `COMPLETED`, `NO_SHOW`, un-swept overdue `PENDING` (`expires_at <= now()`), or un-swept ended `CONFIRMED` (`end_at <= now()`) booking fails with `409` even when the sweep job has not run.
- [x] **React UI (`client/`):**
  - `OWNER` and `ADMIN` can open `/owner/payments`, view the pending proof queue, open the Express-streamed proof preview, approve, or reject with a required reason; `BOOKER` sees "Not authorized" and guests redirect to `/login?next=/owner/payments`.
  - `MyBookingsPage` and `BookingDetailPage` show Cancel only when `can_cancel` is true, confirm before cancelling, and show rejection reasons on rejected bookings.
- [x] **Applied migrations (`0001_phase1_auth.sql`, `0002_slice1_bookings.sql`) are untouched.**
- [x] **`npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1 + Slice 2 + Slice 3 + Slice 4 on `pickle_test`), and `npm run build` all pass**, and `client/src` + `client/dist` contain zero Supabase keys, DB URLs, `localStorage`/`sessionStorage`, or `Authorization` headers.

## 3. Documentation to Reference

- [AGENTS.md](../../AGENTS.md) — Centralized booking service for status transitions, proof streaming exclusively through Express (never signed/direct Supabase URLs), DB-time sleep/restart safety, no-mock PostgreSQL rule, no proof bytes in logs
- [PRD.md](../../PRD.md) — Lifecycle transitions (`PENDING -> CONFIRMED`, `PENDING -> CANCELLED`, `CONFIRMED -> CANCELLED`), cancel cutoff (booker only; owner/admin anytime), bookers cannot view proof files
- [WBS.md](../../WBS.md) — Slice 4 scope and done-when criteria (approve vs expiry/cancel race, cancel cutoff boundary, ownership isolation, Express proof streaming)
- [LOG.md](../../LOG.md) — Locked decisions (Express-only proof streaming, DB-time preconditions on reads/cancel, bookers see status only)
- [FILETREE.md](../../FILETREE.md) — Target locations for `payments/`, `bookings/`, `routes/owner.ts`, `routes/bookings.ts`, and `client/src/pages/owner/`
- [schema.md](../reference/schema.md) — Approval condition (`status = PENDING` and `expires_at > now()`), cancel DB-time preconditions (`PENDING` requires `expires_at > now()`; `CONFIRMED` requires `end_at > now()`), `rejection_reason`, `cancelled_at`, `cancelled_by`
- [ui-api.md](../reference/ui-api.md) — `POST /api/bookings/:id/cancel`, `GET /api/owner/bookings`, `GET /api/owner/bookings/:id/proof`, `POST /api/owner/bookings/:id/approve`, `POST /api/owner/bookings/:id/reject`
- [user-flows.md](../reference/user-flows.md) — Booker cancel flow, Owner/Admin payment review queue flow, rejected-proof display
- [slice-3.md](slice-3.md) — Existing `ProofStorage.getProofStream`, `SafeBookingView`, `createBookingsRouter`, `createOwnerRouter`, and booker pages to extend without duplication

## 4. Task List

1. **Booking transition rules & validation (`server/src/modules/bookings/`):**
   - Add pure `canCancelBooking(booking, actorRole, dbNow, cancelCutoffHours)` helper in `server/src/modules/bookings/rules.ts`.
   - Extend `server/src/modules/bookings/validation.ts` with `rejectBookingSchema` (`reason` trimmed 1..500 chars) and `ownerBookingsQuerySchema` (`status`, `proof_submitted`, `court_id`, `kind`, `page`, `limit`).
2. **Centralized booking transitions & owner listing (`server/src/modules/bookings/service.ts`):**
   - Add `can_cancel: boolean` (computed from DB `now()` and `venue_settings.cancel_cutoff_hours`) to `SafeBookingView` and `cancel_cutoff_hours` to `listMyBookings` / `getBookingById` responses.
   - Add `OwnerBookingView` and `listOwnerBookings(pool, filters)` querying bookings with DB-time effective status filters, booker info (`name`, `email`, `phone`), pagination, and zero `proof_file_key` leakage (ordering payment review queue by `expires_at ASC` when filtering pending proofs).
   - Add `approveBooking(pool, bookingId, actor)`: atomic conditional `UPDATE` (`status = 'PENDING' AND proof_submitted_at IS NOT NULL AND expires_at > now()`) -> `CONFIRMED` (`expires_at = NULL`), mapping `0` rows accurately to `404`, `410`, or `409`.
   - Add `rejectBooking(pool, bookingId, actor, reason)`: atomic conditional `UPDATE` (`status = 'PENDING' AND proof_submitted_at IS NOT NULL AND expires_at > now()`) -> `CANCELLED` with `rejection_reason`, `cancelled_at = now()`, `cancelled_by = actor.id`, `expires_at = NULL`, mapping `0` rows to `404`, `410`, or `409`.
   - Add `cancelBooking(pool, bookingId, actor)`: atomic conditional `UPDATE` enforcing role/ownership (`BOOKER` `user_id = actor.id`), DB-time preconditions (`PENDING` + `expires_at > now()`, or `CONFIRMED` + `end_at > now()` + booker cutoff `now() <= start_at - cancel_cutoff_hours`), setting `CANCELLED`, `expires_at = NULL`, `cancelled_at = now()`, `cancelled_by = actor.id`, and mapping `0` rows accurately to `404`, `422` (booker cutoff), or `409` (already final).
3. **Express proof streaming (`server/src/modules/payments/service.ts`):**
   - Add `getPaymentProofStream(pool, storage, bookingId, actor)` (`OWNER`/`ADMIN` only): fetches `proof_file_key` (`404` if missing or null), calls `storage.getProofStream(key)`, normalizes `contentType` against strict image allowlist (`image/jpeg`, `image/png`, `image/webp`), and returns `{ contentType, body }` for streaming directly to the HTTP response without logging proof bytes or exposing storage URLs.
4. **Wire Express routes (`server/src/routes/bookings.ts`, `server/src/routes/owner.ts`, `server/src/app.ts`):**
   - Add `POST /api/bookings/:id/cancel` (`requireAuth(['BOOKER', 'OWNER', 'ADMIN'])`) to `createBookingsRouter`.
   - Pass `proofStorage` into `createOwnerRouter` from `server/src/app.ts`.
   - Add `GET /api/owner/bookings`, `GET /api/owner/bookings/:id/proof` (streaming Web `ReadableStream` via Node `Readable.fromWeb` with `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`), `POST /api/owner/bookings/:id/approve`, and `POST /api/owner/bookings/:id/reject` to `createOwnerRouter` (already protected by Phase 1 `requireAuth(['OWNER', 'ADMIN'])`).
5. **React UI (`client/`):**
   - Extend `client/src/lib/booking-api.ts` with `can_cancel`, `cancel_cutoff_hours`, `cancelBooking`, `OwnerBookingView`, `fetchOwnerBookings`, `fetchOwnerProofBlob`, `approveOwnerBooking`, and `rejectOwnerBooking`.
   - Update `MyBookingsPage.tsx` and `BookingDetailPage.tsx` to render Cancel only when `can_cancel` is true (with inline confirm + status refresh) and highlight `rejection_reason` on rejected bookings.
   - Create `client/src/pages/owner/OwnerPaymentsPage.tsx` (`/owner/payments` — queue of pending proofs, Express-streamed image preview via Blob URL cleaned up on unmount/close, Approve button, Reject form with required reason, loading/empty/error states).
   - Wire `/owner/payments` (`ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}`) and `Payments` nav link in `client/src/App.tsx`, and add responsive styles in `client/src/styles.css`.
6. **Unit & real-PostgreSQL integration tests (`server/tests/`):**
   - Unit tests (`server/tests/unit/slice4.test.ts`): `canCancelBooking` boundary tests (booker before/at/after cutoff, booker pending, owner/admin inside cutoff, overdue pending, ended confirmed), `rejectBookingSchema`, `ownerBookingsQuerySchema`.
   - Integration tests (`server/tests/integration/slice4/slice4.integration.test.ts` on `pickle_test` — real DB, real Express routes, real in-memory `ProofStorage`):
     - Access & CSRF: guest `401`, `BOOKER` `403` on all `/api/owner/*` review/proof endpoints, `BOOKER` `404` on another booker's booking read/cancel, missing/foreign `Origin` `403`.
     - Proof streaming: `OWNER` and `ADMIN` stream exact PNG/JPEG bytes with `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, valid image `Content-Type`; `404` when no proof; zero `proof_file_key` or storage URL in JSON responses.
     - Approve & reject: approve transitions `PENDING -> CONFIRMED` (`expires_at = NULL`); approve without proof returns `409`; approve after expiry returns `410`; reject without reason returns `422`; reject with reason transitions `PENDING -> CANCELLED`, stores `rejection_reason`, frees slot immediately for rebooking, and booker sees reason.
     - Races: parallel `approve` vs `cancel` (both booker inside cutoff and owner), parallel `approve` vs `reject`, and parallel `approve` vs `sweep`/expiry each leave exactly one valid final state in DB.
     - Cancel cutoff & DB-time sleep safety: booker cancel 1 min before cutoff succeeds (`200`, slot rebookable); booker cancel 1 min after cutoff fails (`422`); booker cancel active `PENDING` inside cutoff succeeds (`200`); owner/admin cancel `CONFIRMED` inside cutoff succeeds (`200`); cancelling un-swept overdue `PENDING`, un-swept ended `CONFIRMED`, or already `CANCELLED` fails (`409`).
7. **Verification & docs:** Run `npm run lint`, `npm run typecheck`, `npm test` (Phase 1 + Slice 1–4 on `pickle_test`), `npm run build`, scan `client/src` + `client/dist`, confirm applied migrations untouched, update `FILETREE.md`, `LOG.md`, and `.agents/plans/slice-4.md` (do not commit until approved).

### Out of Scope
- Owner All-Bookings management screen UI, walk-in creation (`POST /api/owner/walk-ins`), maintenance blocks (`POST /api/owner/blocks`), no-show marking (`POST /api/owner/bookings/:id/no-show`), and Admin owner-account management (`/api/admin/owners`) (**Slice 5**).
- New SQL migrations (all required columns already exist in `0002_slice1_bookings.sql`).

## 5. Validation Strategy

1. **Static & migration-immutability checks:**
   - `npm run lint` — exits `0` with zero errors/warnings across `client/` and `server/`.
   - `npm run typecheck` — exits `0` across `server` (`src`, `db`, `tests`) and `client`.
   - `npm run build` — exits `0` for `server/` (`tsc`) and `client/` (`vite build`).
   - `Select-String` scan on `client/src` and `client/dist` confirms zero matches for `supabase|DATABASE_URL|service_role|postgresql://|localStorage|sessionStorage|Authorization`.
   - `git diff HEAD -- server/db/migrations/` is empty (`0001_phase1_auth.sql` and `0002_slice1_bookings.sql` untouched).
2. **Unit tests (`npm --workspace server run test:unit`):**
   - Existing Phase 1 + Slice 1–3 unit tests pass.
   - New `server/tests/unit/slice4.test.ts` proves `canCancelBooking` boundary math, `rejectBookingSchema` validation, and `ownerBookingsQuerySchema` parsing.
3. **Real-PostgreSQL integration tests (`npm test` against `TEST_DATABASE_URL` = `pickle_test`):**
   - Existing Phase 1 + Slice 1–3 tests and new `server/tests/integration/slice4/slice4.integration.test.ts` all pass together, proving every Slice 4 role, ownership, streaming-header, cutoff-boundary, DB-time sleep-safety, and concurrency-race criterion against real PostgreSQL.

## 6. Desired Codebase Structure

**Server (`server/`)**
- `[MOD]` `server/src/modules/bookings/rules.ts` — Add `canCancelBooking` pure helper
- `[MOD]` `server/src/modules/bookings/validation.ts` — Add `rejectBookingSchema` and `ownerBookingsQuerySchema`
- `[MOD]` `server/src/modules/bookings/service.ts` — Add `can_cancel` / `cancel_cutoff_hours` to booker views; add `listOwnerBookings`, `approveBooking`, `rejectBooking`, and `cancelBooking`
- `[MOD]` `server/src/modules/payments/service.ts` — Add `getPaymentProofStream` (Express-only streaming with image MIME validation)
- `[MOD]` `server/src/routes/bookings.ts` — Add `POST /api/bookings/:id/cancel`
- `[MOD]` `server/src/routes/owner.ts` — Accept `proofStorage`; add `GET /api/owner/bookings`, `GET /api/owner/bookings/:id/proof`, `POST /api/owner/bookings/:id/approve`, `POST /api/owner/bookings/:id/reject`
- `[MOD]` `server/src/app.ts` — Pass `proofStorage` to `createOwnerRouter`
- `[NEW]` `server/tests/unit/slice4.test.ts` — Unit tests for cancellation cutoff helper and Slice 4 validation schemas
- `[NEW]` `server/tests/integration/slice4/slice4.integration.test.ts` — Real-PostgreSQL integration tests on `pickle_test`

**Client (`client/`)**
- `[MOD]` `client/src/lib/booking-api.ts` — Add `can_cancel`, `cancel_cutoff_hours`, `cancelBooking`, and owner payment-review/proof-blob API helpers
- `[MOD]` `client/src/pages/booker/MyBookingsPage.tsx` — Show Cancel action only when `can_cancel` is true with inline confirmation
- `[MOD]` `client/src/pages/booker/BookingDetailPage.tsx` — Add Cancel action when `can_cancel` is true and clear rejection-reason banner
- `[NEW]` `client/src/pages/owner/OwnerPaymentsPage.tsx` — `/owner/payments` payment review queue, Express-streamed proof preview, Approve, and Reject with required reason
- `[MOD]` `client/src/App.tsx` & `client/src/styles.css` — Wire `/owner/payments`, `Payments` nav link for `OWNER`/`ADMIN`, and payment-review/cancel-confirm styles

**Docs**
- `[NEW]` `.agents/plans/slice-4.md` — Saved 6-section `/piv-slice` plan
- `[MOD]` `FILETREE.md`, `LOG.md` — Updated after Slice 4 verification passes

*(No changes to `server/db/migrations/0001_phase1_auth.sql` or `0002_slice1_bookings.sql`.)*