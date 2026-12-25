# Booking & Payment Audit Trail + Owner Payment Review Upgrade
Status: Step (a) committed on `develop` (`c94a6d2`); Step (b) Owner Payment Review (`/owner/payments`) upgrade complete and verified on `pickle_test` (committed on `develop`; **no new DB migration/columns**; `0006` still held off dev `postgres` until `DATABASE_URL` points at a clean core DB).
Branch: `develop` (no new branch created; base commit `87ee9f8`).

## Approved Conditions
1. **Dev DB hold:** `DATABASE_URL` (`postgres`) was inspected before migration and contained experimental-branch migration history and extra tables not on `develop`. `0006_booking_audit_trail.sql` was run **only** on `TEST_DATABASE_URL` (`pickle_test`). Do not run `0006` on `postgres` until `DATABASE_URL` points at a clean core database.
2. **Two-step delivery with checkpoint:** Step (a) (Audit Trail + cancel reason modal + History panel) is verified and paused here for review before commit or Step (b) (`/owner/payments` tabs/counts upgrade).
3. **Privileged test cleanup:** Production guards (`BEFORE UPDATE OR DELETE`, `BEFORE TRUNCATE`, `REVOKE UPDATE, DELETE, TRUNCATE ... FROM PUBLIC`, RLS 0 policies) remain unweakened. Test resets use `resetTestDatabase(pool)` in `server/tests/helpers/reset-db.ts`, which temporarily disables `booking_audit_logs_no_truncate` inside a single transaction, truncates test tables, and immediately re-enables the trigger before `COMMIT`.
4. **Explicit rejected-payment rule (for Step (b)):** Only `CANCELLED` rows with `rejection_reason IS NOT NULL` appear in the **Rejected** tab; normal cancellations with a reason leave `bookings.rejection_reason = NULL` and will be regression-tested in Step (b).
5. **Friendly cancel reason modal:** Cancellation reason remains required for `BOOKER`, `OWNER`, and `ADMIN` with short example placeholder and helper text in `CancelBookingModal.tsx`.

## Target Databases for Migration `0006_booking_audit_trail.sql`
Before running any migration, confirm targets explicitly:
- **Test DB (`TEST_DATABASE_URL`):** `postgresql://aws-1-eu-west-1.pooler.supabase.com:5432/pickle_test`
- **Dev DB (`DATABASE_URL`):** `postgresql://aws-1-eu-west-1.pooler.supabase.com:5432/postgres` (apply transactionally and record `0006_booking_audit_trail` in `public.pgmigrations`; never touch any other database)

Migrations `0001`–`0005_split_hour_bookings.sql` remain untouched.

## Locked Design Decisions (`/grill-me`)
- **Coordinated delivery on `develop`:** Ship the Booking & Payment Audit Trail and the Owner Payment Review (`/owner/payments`) upgrade together so the payment review modal gains the History panel, proof-view auditing, tabs, counts, thumbnails, and inline Approve/Reject/View actions in one clean pass.
- **Cancel reason required for all roles:** `POST /api/bookings/:id/cancel` requires a trimmed non-empty `reason` (1–500 chars, `422` if missing or blank) via `cancelBookingSchema` for `BOOKER`, `OWNER`, and `ADMIN`. Existing cancel controls on `/bookings/:id`, `/my-bookings`, and `/owner/bookings` open a confirmation modal with a required reason textarea.
- **Append-only enforcement at DB level:** `public.booking_audit_logs` has a `BEFORE UPDATE OR DELETE` trigger raising `ERRCODE = '42501'` (`insufficient_privilege`), blocking row modification/deletion even for the app DB role / table owner, plus `REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.booking_audit_logs FROM PUBLIC;` and RLS enabled with zero public policies (+ conditional `REVOKE ALL` from `anon`/`authenticated`). Using row-level `UPDATE`/`DELETE` triggers preserves `TRUNCATE ... CASCADE` resets in `pickle_test` fixtures.
- **`PROOF_VIEWED` visibility:** `OWNER` and `ADMIN` see `PROOF_VIEWED` entries in `GET /api/bookings/:id/history`. `BOOKER` responses omit `PROOF_VIEWED` entries so bookers see booking/payment status history only (consistent with PRD).
- **Zero PII / secrets in audit logs and API responses:** Never store proof images, `proof_file_key`, payment references, guest names/phones, emails, tokens, or secrets in `booking_audit_logs`. `actor_user_id` stays in the database for internal auditability and is omitted from the History API response. All `reason` values are length-limited (`<= 500` chars) and rendered strictly as plain text.
- **No backfill for existing bookings:** Pre-`0006` bookings return `entries: []`; the UI displays `"No history recorded"`.
- **Owner Payments endpoint without new DB columns:** `GET /api/owner/payments` uses existing columns (`kind = 'ONLINE' AND proof_submitted_at IS NOT NULL`, with `rejection_reason IS NOT NULL` distinguishing rejected payments from normal cancellations). Tab counts use `COUNT(DISTINCT COALESCE(b.booking_group_id, b.id))` so split-hour groups count as one review item matching the displayed list. List responses include `booker_name` and omit `booker_email`, `booker_phone`, `guest_phone`, and `proof_file_key`.
- **Time formatting & status labels:** Display all times in the venue's timezone using 12-hour AM/PM formatting (matching `87ee9f8`), with split-hour groups rendered as merged ranges (e.g., `6:00 AM–8:00 AM, 10:00 AM–12:00 PM`). Approved means `CONFIRMED`; never introduce a `"Paid"` status.

---

## Part 1: Booking & Payment Audit Trail (`/piv-slice`)

### 1.1 Goals & Schema (`0006_booking_audit_trail.sql`)
Create append-only table `public.booking_audit_logs`:

| Column | Type / Constraints | Notes |
|---|---|---|
| `id` | `UUID PRIMARY KEY DEFAULT gen_random_uuid()` | Entry identifier |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | Stored in UTC; displayed in venue timezone |
| `booking_id` | `UUID NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT` | Affected booking row |
| `booking_group_id` | `UUID NULL` | Copied from `bookings.booking_group_id` |
| `venue_id` | `UUID NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT` | Derived from the court's venue |
| `actor_user_id` | `UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT` | `NULL` iff `actor_role = 'SYSTEM'` |
| `actor_role` | `TEXT NOT NULL` CHECK IN `('BOOKER', 'OWNER', 'ADMIN', 'SYSTEM')` | Matches acting role |
| `action` | `TEXT NOT NULL` CHECK IN `('CREATED', 'PROOF_UPLOADED', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'NO_SHOW', 'COMPLETED', 'PROOF_VIEWED')` | Event name |
| `from_status` | `TEXT NULL` CHECK (`NULL` or valid booking status) | `NULL` iff `action = 'CREATED'` |
| `to_status` | `TEXT NOT NULL` CHECK (valid booking status) | Resulting (or viewed) status |
| `reason` | `TEXT NULL` CHECK (`char_length(reason) <= 500`) | Required non-empty for `REJECTED` and `CANCELLED`; block note stored on block `CREATED`; `NULL` otherwise |

Indexes:
- `booking_audit_logs_booking_created_idx (booking_id, created_at ASC, id ASC)`
- `booking_audit_logs_group_created_idx (booking_group_id, created_at ASC, id ASC) WHERE booking_group_id IS NOT NULL`
- `booking_audit_logs_venue_created_idx (venue_id, created_at DESC)`

Security & immutability:
- `CREATE FUNCTION public.prevent_booking_audit_logs_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'booking_audit_logs is append-only' USING ERRCODE = '42501'; END; $$;`
- `CREATE TRIGGER booking_audit_logs_no_update_delete BEFORE UPDATE OR DELETE ON public.booking_audit_logs FOR EACH ROW EXECUTE FUNCTION public.prevent_booking_audit_logs_mutation();`
- `CREATE TRIGGER booking_audit_logs_no_truncate BEFORE TRUNCATE ON public.booking_audit_logs FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_booking_audit_logs_mutation();`
- `REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.booking_audit_logs FROM PUBLIC;`
- `ALTER TABLE public.booking_audit_logs ENABLE ROW LEVEL SECURITY;` with zero public policies (+ conditional `REVOKE ALL` from `anon` and `authenticated`).
- Table-level check constraints use unique names (`booking_audit_logs_actor_role_user_check`, `booking_audit_logs_from_status_action_check`, `booking_audit_logs_reason_action_check`).

### 1.2 Transactional Recording (10 Write Paths)
Add shared helper `insertBookingAuditLogs(client, entries)` in `server/src/modules/bookings/audit.ts` and invoke it inside the same `withTransaction` as every status mutation (or proof read):

1. `createOnlineBooking` — logs court-level lazy `EXPIRED` (`SYSTEM`, `PENDING -> EXPIRED`) for rows expired during the lock + `CREATED` (`BOOKER`, `null -> PENDING|CONFIRMED`, `reason: null`) per inserted block. Idempotency replays write zero entries.
2. `createWalkInBooking` — logs court-level lazy `EXPIRED` (`SYSTEM`) + `CREATED` (`OWNER|ADMIN`, `null -> CONFIRMED`, `reason: null`; never stores guest name/phone).
3. `createBlockBooking` — logs court-level lazy `EXPIRED` (`SYSTEM`) + `CREATED` (`OWNER|ADMIN`, `null -> CONFIRMED`, `reason: note`).
4. `submitPaymentProof` — logs `PROOF_UPLOADED` (`BOOKER`, `PENDING -> PENDING`, `reason: null`; never stores file keys, bytes, or payment reference) per affected row in group.
5. `approveBooking` — logs `APPROVED` (`OWNER|ADMIN`, `PENDING -> CONFIRMED`, `reason: null`) per affected row in group.
6. `rejectBooking` — logs `REJECTED` (`OWNER|ADMIN`, `PENDING -> CANCELLED`, `reason: trimmedReason`) per affected row in group.
7. `cancelBooking` — requires non-empty `reason` (1–500 chars, `422` if missing/blank); logs `CANCELLED` (`BOOKER|OWNER|ADMIN`, `PENDING|CONFIRMED -> CANCELLED`, `reason: trimmedReason`) per affected row.
8. `markBookingNoShow` — refactored into `withTransaction`; logs `NO_SHOW` (`OWNER|ADMIN`, `CONFIRMED|COMPLETED -> NO_SHOW`, `reason: null`).
9. `runSweep` (`modules/jobs/sweep.ts` delegating to `runBookingMaintenanceSweep` in `bookings/service.ts`) — single transaction logging `EXPIRED` (`SYSTEM`, `PENDING -> EXPIRED`) and `COMPLETED` (`SYSTEM`, `CONFIRMED -> COMPLETED`) for every transitioned row.
10. `getPaymentProofStream` (`GET /api/owner/bookings/:id/proof`) — after auth/ownership check and storage stream succeeds, logs `PROOF_VIEWED` (`OWNER|ADMIN`, `effectiveStatus -> effectiveStatus`, `reason: null`) for the booking (and siblings if grouped).

### 1.3 History API (`GET /api/bookings/:id/history`)
- Access: Guest `401`, `BOOKER` own booking only (`404` otherwise; omits `PROOF_VIEWED`), `OWNER` own venue only (`venues.owner_id = actor.id`, `404` otherwise), `ADMIN` all.
- Headers: `Cache-Control: no-store`.
- Response:
  ```json
  {
    "booking_id": "uuid",
    "booking_group_id": "uuid | null",
    "timezone": "Asia/Manila",
    "entries": [
      {
        "id": "uuid",
        "created_at": "2026-12-25T12:00:00.000Z",
        "booking_id": "uuid",
        "booking_group_id": "uuid | null",
        "venue_id": "uuid",
        "actor_role": "BOOKER | OWNER | ADMIN | SYSTEM",
        "action": "CREATED | PROOF_UPLOADED | APPROVED | REJECTED | EXPIRED | CANCELLED | NO_SHOW | COMPLETED | PROOF_VIEWED",
        "from_status": "PENDING | null",
        "to_status": "CONFIRMED",
        "reason": "string | null"
      }
    ]
  }
  ```
- When `booking_group_id` is set, returns history rows for all blocks in the group ordered by `created_at ASC, id ASC`.

### 1.4 History UI (`BookingHistoryPanel.tsx`)
- Reusable component rendered on `/bookings/:id` and inside the `/owner/payments` review modal.
- Shows action label, actor role badge (`Booker`, `Owner`, `Admin`, `System`), status transition (`Pending → Confirmed`), plain-text `reason` (when present), and timestamp formatted in the venue's timezone (12-hour AM/PM).
- Shows loading, error (with Retry), and empty (`"No history recorded"`) states.

---

## Part 2: Owner Payment Review Upgrade (`/owner/payments`) — Brief Plan

### 2.1 Backend (`GET /api/owner/payments`)
- Auth: `OWNER` (own venue derived from session; `404` on another owner's booking actions), `ADMIN` (all venues + optional `?venue_id=`), `BOOKER` `403`, Guest `401`.
- Headers: `Cache-Control: no-store`.
- Query params: `tab` (`needs_review` default | `approved` | `rejected` | `expired`), `venue_id` (ignored for `OWNER`, optional for `ADMIN`), `page` (default `1`), `limit` (default `25`, max `100`).
- Base scope: `b.kind = 'ONLINE' AND b.proof_submitted_at IS NOT NULL`.
- Tab definitions:
  - `needs_review`: `b.status = 'PENDING' AND b.expires_at > now()`, ordered by `b.expires_at ASC, b.proof_submitted_at ASC`.
  - `approved`: `b.status IN ('CONFIRMED', 'COMPLETED', 'NO_SHOW')`, ordered by `b.updated_at DESC`. (No `"Paid"` status; approved means `CONFIRMED`.)
  - `rejected`: `b.status = 'CANCELLED' AND b.rejection_reason IS NOT NULL`, ordered by `b.cancelled_at DESC`.
  - `expired`: `b.status = 'EXPIRED' OR (b.status = 'PENDING' AND b.expires_at <= now())`, ordered by `b.expires_at DESC`.
- Counts returned in one response using `COUNT(DISTINCT COALESCE(b.booking_group_id, b.id))` per tab.
- List item payload includes: `id`, `booking_group_id`, `venue_id`, `venue_name`, `court_id`, `court_name`, `court_type`, `booker_name`, `status` (effective), `start_at`, `end_at`, `total_price`, `expires_at`, `proof_submitted_at`, `payment_reference`, `rejection_reason`, `timezone`, `currency`. Omits `booker_email`, `booker_phone`, `guest_phone`, and `proof_file_key`.

### 2.2 Frontend (`OwnerPaymentsPage.tsx`)
- Keeps existing Pickle Court portal layout and Tailwind styling.
- 4 keyboard-accessible `role="tablist"` tabs with counts: **Needs review** (default), **Approved**, **Rejected**, **Expired**; tab-specific `"All caught up"` empty states.
- Each item (card on mobile, table row on desktop) shows: booker name, court (and venue for `ADMIN`), date & time in venue timezone (12-hour AM/PM; split-hour groups as merged ranges), total price, payment reference, uploaded time, live time left to review (Needs review only), status badge, rejection reason (where present), and a proof thumbnail (deduplicated in-memory object-URL cache while mounted, revoked on unmount) opening the large proof + **History** modal.
- Mini action buttons on **Needs review** only: **Approve** (opens confirmation modal), **Reject** (opens modal with required reason `<= 500` chars), **View proof** (large proof + History modal). All buttons disable while a request is running.
- **Approved**, **Rejected**, and **Expired** items are strictly read-only.
- Clear handling for `410` (expired), `409` (already decided), and `404` (not found / unavailable) with an inline alert and immediate refresh of the list and counts.
- Refreshes after each action and on window `focus` / `visibilitychange`; continues dispatching `notifyAvailabilityChanged()` on approve/reject.

---

## File Plan
### New Files
- `server/db/migrations/0006_booking_audit_trail.sql`
- `server/src/modules/bookings/audit.ts`
- `client/src/components/BookingHistoryPanel.tsx`
- `server/tests/unit/audit-trail.test.ts`
- `server/tests/integration/audit-trail/audit-trail.integration.test.ts`
- `server/tests/integration/owner-payments/owner-payments.integration.test.ts`

### Modified Files
- Server: `server/src/modules/bookings/{types,validation,service}.ts`, `server/src/modules/payments/service.ts`, `server/src/modules/jobs/sweep.ts`, `server/src/routes/{bookings,owner}.ts`
- Client: `client/src/lib/booking-api.ts`, `client/src/pages/booker/{BookingDetailPage,MyBookingsPage}.tsx`, `client/src/pages/owner/{OwnerPaymentsPage,OwnerBookingsPage}.tsx`
- Existing tests: update `beforeAll` schema loaders to include `0006_booking_audit_trail.sql` and pass `{ reason }` on cancel requests.
- Docs sync (in the same commit after implementation and verification): `LOG.md`, `FILETREE.md`, `.agents/reference/{schema,ui-api,user-flows}.md`, `PRD.md`, `WBS.md`.

## Verification Plan (real `pickle_test` PostgreSQL, zero mocks)
1. **Audit trail tests:**
   - Every action (`CREATED` online/walk-in/block, `PROOF_UPLOADED`, `APPROVED`, `REJECTED` with required reason, `EXPIRED`, `CANCELLED` with required reason, `NO_SHOW`, `COMPLETED`, `PROOF_VIEWED`) writes exactly one accurate entry per affected booking row (split-hour groups write one per block).
   - Failed or rolled-back transactions write zero entries; idempotency replay writes zero entries.
   - `UPDATE` and `DELETE` against `booking_audit_logs` fail with DB error (`42501`); RLS enabled with zero policies.
   - Sweep expiry and auto-complete entries record `actor_role = 'SYSTEM'` and `actor_user_id = NULL`.
   - Role matrix on `GET /api/bookings/:id/history`: other owner `404`, booker limited to own booking (no `PROOF_VIEWED`), guest `401`, admin `200`.
   - Zero proof file keys, personal data, tokens, or secrets in DB entries or API responses.
2. **Owner payments tests:**
   - Each tab returns the exact matching items and split-hour-deduplicated counts.
   - Approve (`CONFIRMED`) and reject (reason required, `CANCELLED`) update status and audit entries cleanly.
   - Double submission returns `409`/`410` safely without corrupting state.
   - Role matrix: other owner `404`, `BOOKER` `403`, guest `401`, `ADMIN` all venues.
   - Zero `proof_file_key`, `booker_email`, `booker_phone`, or `guest_phone` in list responses.
3. **Full checks:**
   - `npm run lint`
   - `npm run typecheck`
   - Full real-DB Vitest suite on `pickle_test`
   - `npm run build`
   - Core-branch guard script (verifies zero experimental branch files, deps, or terms)
