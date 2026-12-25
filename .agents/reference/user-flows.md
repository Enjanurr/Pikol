# User Flows

## Visitor
1. Open grid, choose a venue (if multiple exist) and date, see `Open` / `Held` / `Reserved` (API `'booked'`) / `Blocked` slots evaluated in that venue's timezone. Switching venues preserves the selected date (falling back if outside the new venue's window), and URL `?venueId=&date=` stays in sync. The grid silently refreshes on focus, visibility change, booking/approval/walk-in/block/cancel/no-show mutations, and 30s visible polling; if a selected slot is no longer open, it is cleared with a notice.
2. Select a slot, get sent to login or register (creates BOOKER), return to the same selection.

## Booker: book
1. Pick any open, non-past hours on one court and one date (non-consecutive split hours allowed). Adjacent hours merge into blocks in the summary bar (`06:00–08:00, 10:00–12:00`). Clicking another court prompts to switch and clear the current selection.
2. Review merged ranges, total hours, and server-calculated total price, then confirm (disabled if total hours exceed `max_hours_per_booking` or any block is taken).
3. Proof off: CONFIRMED. Proof on: PENDING with 15-min countdown (one hold per group).
4. Follow the venue's `payment_instructions`, pick a JPEG/PNG/WebP proof image (max 5 MB), review the preview, and confirm upload (one upload per group, allowed once; second upload returns 409; review window capped at earliest block start), see "awaiting review" (bookers see booking status only, never proof files).
5. Owner or Admin approves or rejects the whole group (`CONFIRMED` shows `Reserved`, `CANCELLED` reopens all blocks to `Open`).

Failures:
- Slot just taken: message, refresh grid.
- Hold expired: upload rejected, return to grid.
- Pending-hold limit reached: link to My Bookings.
- Proof rejected: booking CANCELLED, reason shown, slot reopens.

## Booker: cancel
1. My Bookings or Booking Detail, choose an upcoming booking (or split-hour group), open the cancel modal, enter a short required reason (example placeholder shown), and confirm.
2. PENDING: cancel anytime (whole group). CONFIRMED: only before the cutoff evaluated against the earliest block's start time (cancels whole group).
3. All lifecycle actions (except internal proof views) appear in the **History** panel on `/bookings/:id` in the venue's timezone (showing `"No history recorded"` for pre-`0006` bookings).

## Owner
Does not make online booker bookings (uses walk-ins or blocks). Manages **only their own venue** (1 venue per owner in MVP), own courts, own venue settings, and own venue's bookings, proofs, walk-ins, blocks, cancels, and no-shows. Ownership is always derived from the logged-in user; another owner's record returns `404`. Logs in to **Dashboard** (`/owner/dashboard`) by default (unless `?next=` is present) inside the Pickle Court portal shell (notification-free top bar, collapsible sidebar with `Dashboard`, `Bookings`, `My Venue`, `Courts`, `Payments`, `Settings`, and bottom `Logout`).
- Dashboard: review today's bookings, pending payment reviews (oldest first), today's court occupancy, this month's booking value (own venue).
- My Venue: view/edit own venue card (name, location, payment instructions, court count, rate range) and jump directly to `Edit`, `Courts`, `Availability`, or `Bookings` (no Add/Delete Venue).
- Payments: filter tabs with counts (`Needs review`, `Approved`, `Rejected`, `Expired`), live countdown, cached proof thumbnails, open large proof + **History** panel (proof views audited), confirm Approve or Reject with required reason on `Needs review` only (read-only other tabs; no `"Paid"` status; refreshes on focus and after actions).
- Bookings: view and filter (own venue); cancel anytime with required reason; walk-in (may book the current hour); block; no-show after start + grace (per venue; frees the slot).
- Courts: add, edit, rate, deactivate (own venue only; show future bookings first).
- Settings: edit own venue's hours, timezone, currency, cutoffs, hold/review windows, and proof-required toggle.

## Admin
Does not make online booker bookings (uses walk-ins or blocks). Uses the same portal sidebar as `OWNER`, plus `Users` (`/admin/owners`).
- All Owner flows above **across all venues** (with venue selector where applicable).
- Users (`/admin/owners`): view, create (`OWNER` account together with their venue and default venue settings), disable, and re-enable OWNER accounts (disabling revokes all active sessions; re-enabling does not restore old sessions).

## Every Screen
Top bar displays Pickle Court branding and a notification-free profile area (initials avatar, name, email); authenticated users get a role-scoped collapsible left sidebar (`BOOKER`: `Book a Court`, `My Bookings`, `Logout`; `OWNER`: `Dashboard`, `Bookings`, `My Venue`, `Courts`, `Payments`, `Settings`, `Logout`; `ADMIN`: same plus `Users`). Loading, empty, error and unauthorized states on every screen; usable on mobile with a collapsible drawer. React SPA routes use client-side role guards for UX while Express enforces auth, `is_active`, allowed roles, and server-derived venue ownership (`venues.owner_id = req.authUser.id`) on every API request; on 401, the API client performs one single-flight refresh and retries once before redirecting to `/login`.