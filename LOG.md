# Project Log

## Current
- Active slice: none
- Next action: /piv-slice for Slice 5 (.agents/plans/slice-5.md)

## Completed Slices
| Date | Slice | Checks run and result | Commit |
|---|---|---|---|
| 2026-12-21 | Phase 1: Authentication and role guards | `npm run lint` (0), `npm run typecheck` (0), `npm test` (22/22: 12 unit + 10 real-PG integration on `pickle_test`), `npm run build` (0), live Vite→Express auth smoke test (8/8), `0001_phase1_auth` applied on dev Supabase with RLS enabled and 0 policies | `000c9b4` |
| 2026-12-21 | Slice 1: Booking schema and integrity | `npm run lint` (0), `npm run typecheck` (0), `npm test` (35/35: 17 unit + 18 real-PG integration on `pickle_test`), `npm run build` (0), `0002_slice1_bookings` applied on dev Supabase (`btree_gist` enabled; all 6 tables RLS enabled, 0 policies) | `1e81ae6` |
| 2026-12-21 | Slice 2: Courts CRUD, venue settings, and availability grid | `npm run lint` (0), `npm run typecheck` (0), `npm test` (44/44: 21 unit + 23 real-PG integration on `pickle_test`), `npm run build` (0), client secret/storage scan clean, applied migrations untouched | `140f161` |
| 2026-12-21 | Slice 3: Booker booking, hold expiry, proof upload, and My Bookings | `npm run lint` (0), `npm run typecheck` (0), `npm test` (53/53: 26 unit + 27 real-PG integration on `pickle_test`, incl. 20-way race = 1x201 + 19x409), `npm run build` (0), client secret/storage scan clean, applied migrations untouched | `92137f4` |
| 2026-12-21 | Slice 4: Payment review, proof streaming, and cancellation | `npm run lint` (0), `npm run typecheck` (0), `npm test` (62/62: 31 unit + 31 real-PG integration on `pickle_test`, incl. approve/reject/cancel/sweep races & cutoff boundary), `npm run build` (0), client secret/storage scan clean, applied migrations untouched | committed |

## Decisions
| Date | Decision | Reason |
|---|---|---|
| 2026-12-21 | Single venue with three roles (BOOKER, OWNER, ADMIN); move auth to Phase 1; rename booking kind PLAYER to ONLINE; add users.is_active and ADMIN-only owner account management | Separates venue operations (OWNER) from account administration (ADMIN), replaces PLAYER with BOOKER (barring OWNER/ADMIN from online bookings), and establishes auth and role guards before Slice 1 booking work |
| 2026-12-21 | Adopt phase-1-auth.md auth blueprint: HttpOnly/SameSite=Lax/Secure cookies, Origin CSRF check on writes, refresh_tokens (family_id, replaced_by_id, revoke_reason incl. DISABLED), is_active check on every protected request/login/refresh + session revocation on disable; ADMIN can disable and re-enable OWNER (no session restore); atomic one-time proof upload (409 on retry); lock order user -> court; bookings.created_by (required for WALK_IN/BLOCK) & rejection_reason; insert-only seed; stack/scaffolding/Core Commands in Phase 1 | Closes auth storage/revocation, CSRF, proof-timer, cross-court hold limit, deadlock, auditability, and re-seed overwrite gaps before coding begins |
| 2026-12-21 | Replace Next.js assumption with React + Vite + TypeScript (client/), Express + TypeScript REST API (server/), Supabase PostgreSQL (Direct port 5432 on IPv6 / Supavisor Session Pooler port 5432 on IPv4; avoid Transaction Pooler port 6543; separate test DB), custom JWT cookie auth (no Supabase Auth), private Supabase Storage via Express only, no Supabase keys or DB URL in client/, RLS enabled with no public policies on all app tables, btree_gist overlap exclusion constraint in SQL migration, same-origin via Vite dev proxy and prod reverse proxy, sleep/restart-safe expiry sweep | Matches chosen architecture, keeps database and storage credentials strictly server-side, blocks Supabase public Data API exposure, and keeps cookies same-origin with resilient DB-driven expiry |
| 2026-12-21 | Tighten doc consistency: stream payment proofs strictly through Express (no signed Supabase Storage URLs to client/), make POST /api/auth/logout refresh-cookie-based and idempotent, enforce Origin check on all browser /api/* writes (exempting only server-to-server /api/jobs/sweep), and enforce DB-time sleep-safe preconditions on booking reads and cancel transitions | Resolves contradictions between ui-api.md, phase-1-auth.md, schema.md, and AGENTS.md before implementation begins |
| 2026-12-21 | Lock MVP product rules: NO_SHOW frees slot (walk-ins may book current hour); bookers see booking status only with no booker proof endpoint; idempotency_key with same court/times returns original booking (200) and different details returns 422; timezone defaults to Asia/Manila and settings accept only whole-hour UTC offset zones; accept all [ASSUMED] defaults as MVP defaults (proof upload stops 15-min timer and starts 12-h review window capped at slot start); keep slice-1.md as an outline to expand with /piv-slice before starting | Closes remaining product/API ambiguities and payment proof timing open question while keeping library and scheduler choices open for Phase 1 |
| 2026-12-21 | Phase 1 /grill-me decisions: strict immediate refresh-token reuse revocation (no grace window; Web Locks + BroadcastChannel across tabs); reject missing or "null" Origin with 403 (no Referer fallback); explicit TRUST_PROXY hop count + in-memory rate limiting with dual login keys (per-IP + IP/email); validate OWNER_*/ADMIN_* only in seed script and fail fast in prod if COOKIE_SECURE != true or APP_ORIGIN not https://; logout falls back to verified access cookie sid if refresh cookie is absent; users.phone nullable/optional on registration; confirm stack pg + node-pg-migrate + jose + @node-rs/argon2 + zod + Vitest + Supertest + Playwright | Resolves auth race, CSRF, proxy-IP rate-limiting, prod boot safety, logout revocation, schema nullability, and library stack decisions before Phase 1 scaffolding |

## Bugs and Fixes
| Date | Symptom | Root cause | Fix | Test added |
|---|---|---|---|---|

## Open Questions
- External scheduler trigger for /api/jobs/sweep (for Slice 3/5)