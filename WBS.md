# Work Breakdown

## Phase 1: Authentication and role guards
- Goal: scaffold client/ (React + Vite + TypeScript with /api dev proxy) and server/ (Express + TypeScript + Supabase PostgreSQL), fill Core Commands in AGENTS.md, and build custom JWT auth (no Supabase Auth) with three roles (BOOKER, OWNER, ADMIN), HttpOnly/SameSite=Lax/Secure cookies + Origin CSRF checks, refresh rotation with reuse revocation, register, login, refresh, logout, me, Express allowed-roles + is_active guard, RLS blocking public Data API access on auth tables, and insert-only env seed for first OWNER and ADMIN.
- Depends on: confirmed library stack (pg, node-pg-migrate, jose, @node-rs/argon2, zod, Vitest, Supertest, Playwright) and Phase 1 auth decisions.
- Done when:
  - Public registration always creates BOOKER and ignores any client role field.
  - First OWNER and ADMIN are seeded from env values (OWNER_EMAIL/OWNER_PASSWORD, ADMIN_EMAIL/ADMIN_PASSWORD) only if missing; re-seeding never overwrites password, role, or is_active.
  - Tokens live only in HttpOnly, SameSite=Lax cookies (Secure in production); writes from a foreign Origin return 403.
  - Login, refresh, logout, and me work; disabled users (is_active = false) cannot log in, refresh, or access protected routes, and disabling revokes all their active sessions.
  - Server-side role guard accepts a list of allowed roles: BOOKER gets 403 on owner/admin routes; OWNER gets 403 on ADMIN-only routes.
  - Public Supabase Data API access to users and refresh_tokens is blocked (RLS enabled with no public policies); client/ contains no Supabase keys or DB URL; browser and API operate same-origin via Vite dev proxy / prod reverse proxy.

## Slice 1: Booking schema and integrity
- Goal: venue_settings, courts, and bookings SQL migrations (including btree_gist overlap exclusion constraint and RLS blocking public Data API access), insert-only seed, and Express booking creation with non-overlap integrity.
- Depends on: Phase 1.
- Done when:
  - Separate real PostgreSQL test database migrates (with btree_gist, overlap exclusion constraint, and RLS enabled with no public policies on booking tables) and seeds (settings, 3 default courts if none exist, plus Phase 1 accounts); re-seeding changes nothing and never overwrites existing records.
  - Two parallel overlapping inserts: exactly one succeeds.
  - Back-to-back bookings both succeed.
  - Overdue PENDING holds expire and do not block (including across courts when checking pending-hold limits); inactive courts are rejected.
  - Only BOOKER can create online bookings (OWNER and ADMIN get 403).

## Slice 2: Courts, settings, availability grid
- Goal: owner/admin court CRUD and settings; public dynamic grid.
- Depends on: Slice 1.
- Done when:
  - Adding a 4th court shows it with no code change.
  - Deactivated court leaves the public grid; history remains.
  - Grid is correct when server and browser timezones differ from the venue.

## Slice 3: Booker booking and hold expiry
- Goal: create online booking, 15-min hold, proof upload, My Bookings.
- Depends on: Slice 2.
- Done when:
  - 20 simultaneous requests for one slot yield 1 success and 19 conflicts.
  - An expired hold is bookable even if the Express server slept, restarted, or the sweep job is off (booking/availability do not rely on the sweep timer; sweep catches up idempotently from DB time).
  - Payment proofs upload to a private Supabase Storage bucket exclusively through Express.
  - Proof upload is atomic and allowed once (second upload returns 409); upload after expiry is rejected (410).
  - Past, cutoff, out-of-window, and out-of-hours requests fail server-side.
  - OWNER and ADMIN cannot create online bookings.

## Slice 4: Payment review and cancellation
- Goal: owner/admin approve/reject; booker cancel.
- Depends on: Slice 3.
- Done when:
  - Approve racing with expiry or cancel leaves one valid final state.
  - Cancel works just before the cutoff and fails just after.
  - A booker cannot read or cancel another booker's booking, and cannot view any payment proof file (bookers see booking status only; proof files are OWNER/ADMIN only).
  - Payment proof review streams from private Supabase Storage exclusively through Express (no direct or signed Supabase Storage URLs exposed to client/).

## Slice 5: Owner operations and admin account management
- Goal: all-bookings view, walk-ins, blocks, no-show, auto-complete (OWNER and ADMIN); create, disable, and re-enable OWNER accounts (ADMIN only).
- Depends on: Slice 4.
- Done when:
  - Walk-in or block over an existing booking is rejected.
  - No-show fails before the grace period ends.
  - Ended confirmed bookings become COMPLETED; the sweep job is idempotent and safe across server sleep or restart.
  - ADMIN can create, disable, and re-enable OWNER accounts; disabling revokes all active sessions so disabled OWNER can no longer log in, refresh, or access protected routes; re-enabling does not restore old sessions.
  - OWNER gets 403 on ADMIN-only owner-account management routes.

## Slice 6: Per-owner court & booking scoping and Admin-only venue settings
- Goal: Add `courts.owner_id` (`0003_court_owner_scoping.sql`), isolate every `OWNER` strictly to their own courts and those courts' bookings/payments/operations, keep all active courts visible on `/`, and restrict `PATCH /api/owner/settings` to `ADMIN`.
- Depends on: Slice 5.
- Done when:
  - `OWNER` sees/manages only their own courts and bookings (`404` on another owner's court or booking); `ADMIN` manages all.
  - Public `/api/courts` and `/api/availability` show all active courts across all owners with zero PII.
  - `PATCH /api/owner/settings` returns `403` for `OWNER` and `200` for `ADMIN` (`GET` remains readable by both).

## Multi-Owner Venues (`.agents/plans/multi-owner.md` — blocks Dashboard & UI Redesign)
- Goal: Add `public.venues` (`owner_id` UNIQUE, `name`, `location`, `payment_instructions`; 1 venue per owner in MVP), move courts to `courts.venue_id`, make `venue_settings` per venue (`venue_id` PK), migrate existing courts & settings to the seeded owner's venue with zero data loss, keep per-court overlap constraint, seed 2 demo owners with their own venues, and allow `ADMIN` to create owner accounts with their venue.
- Depends on: Slice 6.
- Done when:
  - Migration `0004_multi_owner_venues.sql` moves existing courts and settings to the seeded owner's venue with zero data loss; `0001`–`0003` untouched; RLS enabled with 0 policies on all tables including `venues`.
  - Ownership is derived strictly from the logged-in user (never client `owner_id`/`venue_id`).
  - Every management endpoint is tested: `OWNER A` gets `404` on `OWNER B`'s record, `BOOKER` gets `403`, Guest gets `401`, and `ADMIN` succeeds on all venues.
  - Per-venue settings (timezone, hours, cutoffs, payment instructions) and duplicate court names across venues work independently.

## Split-Hour Booking (`.agents/plans/split-hours.md`)
- Goal: Allow bookers to pick non-consecutive open hours on one court and one date in a single checkout session (`0005_split_hour_bookings.sql` adding nullable `bookings.booking_group_id` + index), with adjacent hours merged server-side, transactional all-or-nothing creation, single-hold counting, group-level proof/approve/reject/expiry/`BOOKER` cancel, per-row `OWNER`/`ADMIN` cancel/no-show/`COMPLETED` once `CONFIRMED`, and grouped UI views.
- Depends on: Multi-Owner Venues.
- Done when:
  - Single consecutive booking works identically with `booking_group_id = NULL`.
  - Split blocks share one `booking_group_id`, count as 1 pending hold toward `max_pending_per_user`, and leave gap hours open and bookable by others.
  - One conflicting block rolls back all blocks (`409` naming the conflicting block); simultaneous overlapping requests yield 1×`201` + 1×`409`.
  - Over-max total hours, past/cutoff, out-of-window, cross-date, and overlapping payload blocks return `422`.
  - Idempotency key replays identical block sets (`200`) and rejects mismatches (`422`).
  - Proof upload, approve, reject, expiry, and `BOOKER` cancel (earliest-block cutoff) apply to the whole group; once `CONFIRMED`, `OWNER`/`ADMIN` cancel, no-show, and `COMPLETED` act per row.
  - Guest `401`, `BOOKER` `403`, other owner `404`, and UTC-midnight timezone edge pass on real `pickle_test` PostgreSQL.

## Booking & Payment Audit Trail (`.agents/plans/audit-trail.md` — Step (a))
- Goal: Append-only `public.booking_audit_logs` (`0006_booking_audit_trail.sql`) recording every booking/payment status transition, system expiry/auto-complete, and staff proof view in the same transaction, with DB-level immutability triggers (`42501`), RLS enabled with 0 policies, required cancellation reason for all roles, `GET /api/bookings/:id/history`, and a reusable **History** panel on `/bookings/:id` and `/owner/payments`.
- Depends on: Split-Hour Booking.
- Done when:
  - Every action (`CREATED`, `PROOF_UPLOADED`, `APPROVED`, `REJECTED`, `EXPIRED`, `CANCELLED`, `NO_SHOW`, `COMPLETED`, `PROOF_VIEWED`) writes exactly 1 entry per affected row (split-hour groups write 1 per block).
  - Failed/rolled-back actions and idempotency replays write zero entries; sweep expiry/completion record `actor_role = 'SYSTEM'` and `actor_user_id = NULL`.
  - `UPDATE`, `DELETE`, and `TRUNCATE` fail with `42501`; RLS enabled with 0 policies; test resets use a privileged setup transaction without weakening guards.
  - Role matrix on `GET /api/bookings/:id/history`: guest `401`, other booker/owner `404`, booker sees own history without `PROOF_VIEWED`, admin sees all; zero PII, `proof_file_key`, `actor_user_id`, or secrets in responses.
  - Pre-`0006` bookings show `"No history recorded"` (no backfill).
  - Full `pickle_test` suite passes (`18/18` files, `95/95` tests), with `0006` held off dev `postgres` until `DATABASE_URL` points at a clean core DB.

## Owner Payment Review Upgrade (`.agents/plans/audit-trail.md` — Step (b))
- Goal: Upgrade `/owner/payments` with `GET /api/owner/payments` (zero new DB columns), keyboard-accessible tabs with split-group counts (`Needs review`, `Approved`, `Rejected`, `Expired`), per-tab `"All caught up"` empty states, live review countdown, deduplicated proof thumbnails, mini Approve (confirm modal) / Reject (reason modal) / View proof buttons on `Needs review`, read-only other tabs (no `"Paid"` status), `410`/`409`/`404` refresh handling, and focus/visibility refresh.
- Depends on: Booking & Payment Audit Trail (Step (a)).
- Done when:
  - Each tab returns the exact matching items and split-group-deduplicated counts.
  - Explicit Rejected rule: cancelled proof-submitted bookings with a reason do NOT appear in the Rejected tab (`rejection_reason IS NOT NULL` only).
  - Double approve is safe (`1×200`, `1×409`, `1` `APPROVED` audit entry); reject requires a non-empty reason; expired returns `410`.
  - Role matrix: guest `401`, `BOOKER` `403`, other owner `404` (session-derived venue), `ADMIN` all venues + optional `?venue_id=`.
  - Zero `proof_file_key`, `proofs/`, email, or phone fields appear in list responses (`booker_name` present); `Cache-Control: no-store`.
  - Full `pickle_test` suite passes (`20/20` files, `99/99` tests), migrations `0001`–`0006` untouched.