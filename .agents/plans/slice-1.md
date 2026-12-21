# Slice 1: Booking Schema and Integrity
Status: Outline — expand with /piv-slice before starting.
Depends on: Phase 1 (scaffolded `client/` and `server/`, Supabase PostgreSQL dev DB + separate real PostgreSQL test DB, Core Commands in AGENTS.md, custom JWT auth, `users` and `refresh_tokens` tables with RLS, Express guards, seeded OWNER and ADMIN).
Read: AGENTS.md, .agents/reference/schema.md

## Plan
1. Add SQL migrations in `server/db/migrations/`: enable `btree_gist` extension, create `courts`, `venue_settings`, `bookings` (`kind: ONLINE | WALK_IN | BLOCK`; `created_by` required for WALK_IN and BLOCK; `rejection_reason`; partial unique `idempotency_key`) with the overlap exclusion constraint and all other constraints; enable RLS with no public policies on all three tables.
2. Insert-only seed in `server/db/seed/`: `venue_settings` and 3 default courts if none exist (never overwrite existing records).
3. Express booking service in `server/src/modules/bookings/`: create only, with user-then-court lock order, DB-time stale-hold expiry (safe if server slept or restarted), active pending-hold check (`status = PENDING AND expires_at > now()`), and BOOKER-only check.
4. Integration tests in `server/tests/integration/` against the separate real PostgreSQL test database.
5. Update FILETREE.md and LOG.md.

## Out of Scope
Stack confirmation, scaffolding, Core Commands, and auth/role-guard setup (all Phase 1); grid, owner/admin screens, proof upload, cancellation.

## Verify
- Fresh SQL migrations apply cleanly on the separate test DB (`btree_gist`, overlap exclusion constraint, and RLS enabled with no public policies on `courts`, `venue_settings`, `bookings`).
- Seed succeeds; second seed changes nothing and never overwrites existing records.
- Parallel overlapping creates: exactly one succeeds.
- Back-to-back bookings both succeed.
- Overdue PENDING slot can be booked again with no background sweep running, and overdue holds on another court do not count against the pending-hold limit.
- CANCELLED and EXPIRED rows do not block.
- Inactive court is rejected.
- Only BOOKER can create online bookings (OWNER and ADMIN are rejected).
- WALK_IN and BLOCK require `created_by`.
- Repeat idempotency_key with same court and times returns the original booking (200); same key with different details returns 422.
- Lint, typecheck, tests and build pass.