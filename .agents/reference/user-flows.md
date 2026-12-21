# User Flows

## Visitor
1. Open grid, pick a date, see open / held / booked / blocked slots.
2. Select a slot, get sent to login or register (creates BOOKER), return to the same selection.

## Booker: book
1. Pick consecutive slots on one court.
2. Review time and server-calculated price, then confirm.
3. Proof off: CONFIRMED. Proof on: PENDING with 15-min countdown.
4. Upload proof (allowed once; second upload returns 409), see "awaiting review" (bookers see booking status only, never proof files).
5. Owner or Admin approves: CONFIRMED.

Failures:
- Slot just taken: message, refresh grid.
- Hold expired: upload rejected, return to grid.
- Pending-hold limit reached: link to My Bookings.
- Proof rejected: booking CANCELLED, reason shown, slot reopens.

## Booker: cancel
1. My Bookings, choose an upcoming booking, confirm.
2. PENDING: cancel anytime. CONFIRMED: only before the cutoff.

## Owner
Does not make online booker bookings (uses walk-ins or blocks).
- Review payment: queue, open proof, approve or reject with reason.
- All bookings: view and filter; cancel anytime.
- Walk-in: court, time (may book the current hour), guest name and phone, CONFIRMED.
- Block: court, time, reason.
- No-show: allowed after start + grace; frees the slot (walk-in may book the current hour).
- Courts: add, edit, rate, deactivate (show future bookings first).
- Settings: hours, cutoffs, hold and review windows.

## Admin
Does not make online booker bookings (uses walk-ins or blocks).
- All Owner flows above (courts, settings, bookings, walk-ins, blocks, payment review, cancel, no-show).
- Owner accounts: view, create, disable, and re-enable OWNER accounts (disabling revokes all active sessions; re-enabling does not restore old sessions).

## Every Screen
Loading, empty, error and unauthorized states; usable on mobile. React SPA routes use client-side role guards for UX while Express enforces auth, `is_active`, and allowed roles on every API request; on 401, the API client performs one single-flight refresh and retries once before redirecting to `/login`.