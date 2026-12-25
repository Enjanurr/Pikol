# UI and API Spec

## Views
All views share the Tailwind CSS v4 Pickle Court portal shell: sticky forest-green top bar (`#0b3d2b`) with a notification-free profile chip (initials avatar, name, email), evergreen left sidebar (`#0f4733`) with inline SVG icons, highlighted active item, and bottom-pinned `Sign out` for authenticated users. Below `md:` (`768px`), the sidebar collapses into a slide-over drawer. All interactive controls meet `44×44px` minimum tap targets, listing views switch from mobile cards (`md:hidden`) to horizontally scrollable desktop tables (`hidden md:block`), and secondary forms/review panels use viewport-safe modals (`max-h-[90dvh] overflow-y-auto`). Only pages backed by existing Express endpoints are shown (no fake data, no dead buttons).

- **Visitor** (public — top bar only, no sidebar): `Availability` (`/`), `Sign in` (`/login`), `Register` (`/register`). Date picker; one column per active court across all owners; slot states open (`Open`) / held (`Held`) / booked (displayed as `Reserved`) / blocked (`Blocked`); syncs `?venueId=&date=` (preserving date across venue switches with automatic fallback if out of window); auto-refreshes silently on focus, visibility change, booking/staff mutations (`BroadcastChannel` + in-tab event), and 30s visible polling; zero booker/owner PII; scrolls horizontally on mobile.
- **Booker** (`BOOKER` — sidebar: `Book a Court`, `My Bookings`, `Logout`):
  - **Book a Court** (`/`): pick any open, non-past hours on one court and date (non-consecutive split hours allowed); adjacent selections merge into blocks (`06:00–08:00, 10:00–12:00`); clicking another court prompts to switch & clear.
  - **Booking confirm** (`/book`): court, venue time (merged split ranges), total hours, server price, pre-submit availability and max-hours check.
  - **Hold/status** (`/bookings/:id`): all blocks in a group (if split), combined total, countdown from server `expires_at`, image preview + explicit confirmation step before one-time proof upload (JPEG/PNG/WebP, max 5 MB), then `"awaiting review"` (status only; no proof file endpoint), cancel modal with required reason and friendly example text, and append-only **History** panel (times in venue timezone, `"No history recorded"` if none).
  - **My Bookings** (`/my-bookings`): upcoming and past (grouped by `booking_group_id` showing split ranges & combined total); cancel shown only when `can_cancel` is true (checked against earliest block).
- **Owner** (`OWNER` — sidebar: `Dashboard`, `Bookings`, `My Venue`, `Courts`, `Payments`, `Settings`, `Logout`):
  - **Dashboard** (`/owner/dashboard`): 4 real-data cards (`today's bookings`, `pending payment reviews`, `today's court occupancy`, `this month's booking value` labeled `"Booking value"`), `today's schedule`, `payment reviews waiting` (oldest first with link to review), and quick actions (`Add walk-in`, `Block slot`, `Manage courts`) — own venue only for `OWNER`, all venues for `ADMIN`.
  - **Bookings** (`/owner/bookings`): filters, pagination, walk-in form, maintenance block form, cancel, no-show (own venue only; grouped visually when sharing `booking_group_id` with per-row Cancel/No-show once `CONFIRMED`).
  - **My Venue** (`/owner/venue`): owner's single venue card (`name`, `location`, `payment_instructions`, court count, hourly rate range) with working buttons `Edit` (`/owner/settings`), `Courts` (`/owner/courts`), `Availability` (`/`), and `Bookings` (`/owner/bookings`). One venue per owner in MVP — no `Add Venue` or `Delete Venue`.
  - **Courts** (`/owner/courts`): add, edit, rate, deactivate, reactivate (own venue only).
  - **Payments** (`/owner/payments`): keyboard-accessible filter tabs with split-group counts (`Needs review` default, `Approved`, `Rejected`, `Expired`) and per-tab `"All caught up"` empty states; admin venue selector; proof thumbnails (cached per mount) opening the large Express-streamed proof + embedded **History** panel; live review countdown and mini **Approve** (confirm modal) / **Reject** (required reason modal) / **View proof** buttons on `Needs review` only; read-only other tabs (no `"Paid"` status; approved means `CONFIRMED`); rejection reason shown where present; `410`/`409`/`404` refresh handling; focus/visibility silent refresh (own venue only for `OWNER`).
  - **Settings** (`/owner/settings`): edit own venue's hours, timezone, currency, cutoffs, hold/review timers, and proof-required toggle.
- **Admin** (`ADMIN` — same 6 Owner sidebar pages across all venues with venue selector, plus `Users`, `Logout`):
  - **Users** (`/admin/owners`): list, create (`OWNER` + venue + default settings), disable, and re-enable `OWNER` accounts.

## Architecture, Auth Transport & CSRF
- Frontend is React + Vite + TypeScript (`client/`); backend is Express + TypeScript REST API (`server/`).
- Browser and API appear same-origin: Vite dev proxy (`/api` -> Express) in development; reverse proxy or rewrite in production. No CORS needed.
- No Supabase keys, storage credentials, or DB URLs in `client/`. Payment proofs are stored in a private Supabase Storage bucket accessed only through Express.
- Tokens live only in HttpOnly, SameSite=Lax cookies (Secure in production; access path `/`, refresh path `/api/auth`). No tokens in response bodies or Web Storage. Auth responses set `Cache-Control: no-store`.
- All browser state-changing `/api/*` requests (including register, login, refresh, logout, and cookie-authenticated writes) require an exact Origin match against `APP_ORIGIN` (and JSON content type on JSON writes); missing, `"null"`, or foreign Origin returns 403 (no Referer fallback). Only server-to-server `POST /api/jobs/sweep` (scheduler secret, no cookies) is exempt.

## Flow
Pick slots > log in (BOOKER) > confirm > hold created > upload proof > owner/admin reviews > confirmed.
On conflict: show "slot just taken" and refresh the grid.

## Endpoints
| Method | Path | Access | Main edge cases |
|---|---|---|---|
| POST | /api/auth/register | Public | duplicate email (409); optional phone; role field ignored; always creates BOOKER; sets HttpOnly cookies |
| POST | /api/auth/login | Public | rate limit (per-IP + IP/email); generic 401 (dummy hash on unknown email); disabled user (is_active = false) rejected; sets HttpOnly cookies |
| POST | /api/auth/refresh | Refresh cookie | rotates token; strict immediate reuse revocation with no grace window (401 + clear cookies); disabled user revokes sessions (401 + clear cookies) |
| POST | /api/auth/logout | Refresh cookie (optional; Origin-checked) | revokes refresh family from refresh cookie (or falls back to verified access cookie `sid` if refresh cookie is absent), clears both cookies, always returns 204 (idempotent) |
| GET | /api/auth/me | BOOKER, OWNER, ADMIN | returns only id, name, email, role; checks active session family and is_active |
| GET | /api/venues | Public | active venues (id, name, location); zero owner PII |
| GET | /api/courts?venue_id= | Public | active only (optional venue_id filter); includes venue name/location, zero owner PII |
| GET | /api/availability?venue_id=&date= | Public | bad or out-of-window date; evaluated in the selected venue's timezone and hours; sets `Cache-Control: no-store`; includes `server_now`; API slot state `'booked'` is displayed as `"Reserved"` in the UI |
| POST | /api/bookings | BOOKER | accepts legacy `{ court_id, start_at, end_at }` or `{ court_id, blocks: [{ start_at, end_at }] }`; merges touching blocks; 1 block leaves `booking_group_id = NULL`, 2+ blocks share one `booking_group_id` (all-or-nothing transaction; `409` names conflicting block); group counts as 1 pending hold; total hours `<= max_hours_per_booking`; 422 rule/overlap/cross-date break; repeat idempotency_key (same court/sorted blocks returns 200; different returns 422); returns `{ booking, bookings, booking_group_id, group_total_price, group_total_hours, replayed, ... }`; OWNER/ADMIN get 403 |
| GET | /api/bookings/mine | BOOKER | own rows only (includes `booking_group_id`; grouped `can_cancel` uses earliest block) |
| GET | /api/bookings/:id | BOOKER (own), OWNER (own venue), ADMIN | 404 for another booker's booking or another owner's venue; includes venue payment instructions and all sibling `bookings` when grouped |
| POST | /api/bookings/:id/proof | BOOKER (own) | 410 expired; 409 already submitted (atomic, allowed once; updates whole group with review deadline capped at earliest block start); file type and size; private Supabase Storage upload via Express only; 404 for another booker's booking |
| POST | /api/bookings/:id/cancel | BOOKER (own), OWNER (own venue), ADMIN | requires trimmed `reason` (1–500 chars, 422 if missing/blank); leaves `rejection_reason` untouched (`NULL`); `BOOKER` (and staff on `PENDING`) cancels whole group using earliest block cutoff; once `CONFIRMED`, `OWNER`/`ADMIN` cancel acts per row; already final returns 409; 404 for another owner's venue |
| GET | /api/bookings/:id/history | BOOKER (own), OWNER (own venue), ADMIN | `Cache-Control: no-store`; returns append-only audit entries (all blocks when grouped) with zero PII/secrets and no `actor_user_id`; omits `PROOF_VIEWED` for `BOOKER`; 404 for another booker's booking or another owner's venue; empty array for pre-`0006` bookings |
| GET, PATCH | /api/owner/venue | OWNER (own venue), ADMIN (?venue_id=) | ownership derived from logged-in user (never client owner_id/venue_id); updates name, location, payment_instructions |
| GET | /api/owner/venues | OWNER (own venue only), ADMIN (all) | lists managed venues |
| PATCH | /api/owner/venues/:id | OWNER (own only), ADMIN (all) | 404 on another owner's venue |
| GET, POST | /api/owner/courts | OWNER (own venue), ADMIN (all / ?venue_id=) | duplicate name per venue (409); OWNER always derives venue from logged-in user |
| PATCH | /api/owner/courts/:id | OWNER (own venue), ADMIN (all) | rate change keeps old prices; deactivate lists future bookings; 404 for another owner's court |
| GET, PATCH | /api/owner/settings | OWNER (own venue), ADMIN (all / ?venue_id=) | per-venue settings; invalid hours or non-whole-hour timezone rejected (422); existing bookings unaffected |
| GET, PATCH | /api/owner/venues/:id/settings | OWNER (own only), ADMIN (all) | 404 on another owner's venue |
| GET | /api/owner/dashboard | OWNER (own venue), ADMIN (all / ?venue_id=) | DB-calculated in venue timezone; today's bookings (excl. blocks/overdue), pending reviews (oldest first), occupancy (0% if 0 available), monthly booking value (CONFIRMED+COMPLETED), today's schedule; BOOKER gets 403, guest gets 401 |
| GET | /api/owner/payments | OWNER (own venue), ADMIN (all / ?venue_id=) | `Cache-Control: no-store`; `?tab=needs_review\|approved\|rejected\|expired&page=&limit=`; returns `{ tab, counts, bookings, total, page, limit, timezone, currency, server_now }` with split-group-deduplicated counts; explicit Rejected rule (`status = 'CANCELLED' AND rejection_reason IS NOT NULL`, excluding normal cancellations with a reason); Approved keeps real status (`CONFIRMED`/`COMPLETED`/`NO_SHOW`, never `"Paid"`); includes `booker_name` only and omits email, phone, and `proof_file_key`; `OWNER` ignores client `venue_id`; `BOOKER` 403, guest 401 |
| GET | /api/owner/bookings | OWNER (own venue), ADMIN (all / ?venue_id=) | pagination, filters (status, kind, court_id, date_from, date_to) |
| POST | /api/owner/walk-ins | OWNER (own venue), ADMIN (all) | 409 overlap; may book current hour (including after NO_SHOW); 404 for another owner's court |
| POST | /api/owner/blocks | OWNER (own venue), ADMIN (all) | 409 overlap; 404 for another owner's court |
| GET | /api/owner/bookings/:id/proof | OWNER (own venue), ADMIN (all) | streamed exclusively through Express from private Supabase Storage (`Cache-Control: private, no-store`; `X-Content-Type-Options: nosniff`); never expose direct or signed Supabase Storage URLs to `client/`; no booker proof endpoint (BOOKER gets 403); 404 for another owner's venue |
| POST | /api/owner/bookings/:id/approve | OWNER (own venue), ADMIN (all) | 410 expired; not PENDING; 404 for another owner's venue |
| POST | /api/owner/bookings/:id/reject | OWNER (own venue), ADMIN (all) | reason required; 404 for another owner's venue |
| POST | /api/owner/bookings/:id/no-show | OWNER (own venue), ADMIN (all) | before grace (per venue); wrong status; frees slot (walk-in may book current hour); 404 for another owner's venue |
| GET, POST | /api/admin/owners | ADMIN | duplicate email; creates OWNER role **together with their venue and default venue_settings** atomically; OWNER/BOOKER get 403 |
| PATCH | /api/admin/owners/:id | ADMIN | disable/re-enable (is_active); disabling revokes all active sessions; re-enabling does not restore old sessions; target must be OWNER |
| POST | /api/jobs/sweep | Scheduler secret | safe to repeat; server-to-server (no cookies); idempotent catch-up safe across server sleep or restart |

Refunds are handled outside the app in MVP.