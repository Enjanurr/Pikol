# UI and API Spec

## Views
- **Grid** (public): date picker; one column per active court from data; slot states open / held / booked / blocked. No other bookers' details. Scrolls horizontally on mobile.
- **Booking confirm** (BOOKER): court, time, server price. Login as BOOKER required.
- **Hold/status** (BOOKER): countdown from server expires_at, proof upload, then "awaiting review". Bookers see booking status only and cannot view proof files (no booker proof endpoint).
- **My Bookings** (BOOKER): upcoming and past; cancel shown only when allowed.
- **Owner** (OWNER, ADMIN): courts (add, edit, rate, deactivate), settings, bookings with filters, payment review queue, walk-in form, block form, no-show action.
- **Admin** (ADMIN): all Owner views, plus owner account management (list, create, disable, and re-enable OWNER accounts).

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
| GET | /api/courts | Public | active only |
| GET | /api/availability?date= | Public | bad or out-of-window date; venue timezone |
| POST | /api/bookings | BOOKER | 409 overlap; 422 rule break; inactive court; repeat idempotency_key (same court/times returns original booking with 200; different details returns 422); OWNER/ADMIN get 403 |
| GET | /api/bookings/mine | BOOKER | own rows only |
| GET | /api/bookings/:id | BOOKER (own), OWNER, ADMIN | 404 for another booker's booking |
| POST | /api/bookings/:id/proof | BOOKER (own) | 410 expired; 409 already submitted (atomic, allowed once); file type and size; private Supabase Storage upload via Express only; 404 for another booker's booking |
| POST | /api/bookings/:id/cancel | BOOKER (own), OWNER, ADMIN | cutoff (BOOKER only); already final (including overdue PENDING or ended CONFIRMED via DB time) |
| GET, POST | /api/owner/courts | OWNER, ADMIN | duplicate name |
| PATCH | /api/owner/courts/:id | OWNER, ADMIN | rate change keeps old prices; deactivate lists future bookings |
| GET, PATCH | /api/owner/settings | OWNER, ADMIN | invalid hours; non-whole-hour UTC offset timezone rejected (422); existing bookings unaffected |
| GET | /api/owner/bookings | OWNER, ADMIN | pagination, filters |
| POST | /api/owner/walk-ins | OWNER, ADMIN | 409 overlap; may book current hour (including after NO_SHOW) |
| POST | /api/owner/blocks | OWNER, ADMIN | 409 overlap |
| GET | /api/owner/bookings/:id/proof | OWNER, ADMIN | streamed exclusively through Express from private Supabase Storage (`Cache-Control: private, no-store`; `X-Content-Type-Options: nosniff`); never expose direct or signed Supabase Storage URLs to `client/`; no booker proof endpoint (BOOKER gets 403) |
| POST | /api/owner/bookings/:id/approve | OWNER, ADMIN | 410 expired; not PENDING |
| POST | /api/owner/bookings/:id/reject | OWNER, ADMIN | reason required |
| POST | /api/owner/bookings/:id/no-show | OWNER, ADMIN | before grace; wrong status; frees slot (walk-in may book current hour) |
| GET, POST | /api/admin/owners | ADMIN | duplicate email; creates OWNER role only; OWNER/BOOKER get 403 |
| PATCH | /api/admin/owners/:id | ADMIN | disable/re-enable (is_active); disabling revokes all active sessions; re-enabling does not restore old sessions; target must be OWNER |
| POST | /api/jobs/sweep | Scheduler secret | safe to repeat; server-to-server (no cookies); idempotent catch-up safe across server sleep or restart |

Refunds are handled outside the app in MVP.