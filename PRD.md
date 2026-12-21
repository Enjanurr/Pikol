# Pickle Court: PRD

## Goal
Online court booking for one pickleball venue, with no double-bookings.

## Roles
- Visitor: view availability.
- Booker (BOOKER): register publicly, book courts, submit payment proof, view and cancel own bookings.
- Owner (OWNER): courts, rates, hours, settings, all bookings, walk-ins, blocks, payment review, cancel, no-show. Does not make online booker bookings.
- Admin (ADMIN): everything OWNER can do, plus create, disable, and re-enable OWNER accounts (re-enabling does not restore old sessions). Does not make online booker bookings.

## MVP Scope
- Single venue; N courts.
- Email + password auth with three roles (BOOKER, OWNER, ADMIN). Public registration always creates BOOKER; first OWNER and ADMIN come from an insert-only seed using env values.
- Availability grid: date x active courts x 1-hour slots.
- Consecutive hours in one booking (max 4), one court per booking.
- Flat hourly rate per court.
- Manual payment: proof upload + owner/admin approve/reject.
- Walk-ins, maintenance blocks, no-show marking.
- Admin management of owner accounts (create, disable, and re-enable).

## Out of Scope (Phase 2)
- Online payment gateway and automated refunds
- Peak/off-peak pricing
- Atomic reschedule (MVP: cancel, then rebook)
- Email/SMS notifications
- Multi-venue, per-court hours, recurring bookings, waitlist, memberships
- Hours that cross midnight

## Court Rules
- Court count is data, never a constant.
- Seed 3 defaults only when no courts exist.
- Courts are deactivated (is_active = false), never deleted.
- Deactivation stops new bookings; existing ones stay and are listed for owner/admin action.

## Booking Rules (all configurable)
| Setting | Default |
|---|---|
| Timezone | Asia/Manila |
| Open / close | 06:00 / 22:00 |
| Booking window | 14 days |
| Last-minute cutoff | 60 min |
| Free cancel cutoff | 12 h before start |
| Payment hold | 15 min |
| Payment review window | 12 h |
| No-show grace | 15 min |
| Active pending holds per booker | 2 |
| Payment proof required | on |

- Timezone defaults to Asia/Manila; settings accept only IANA timezones with whole-hour UTC offsets.
- Window and cutoff rules apply to bookers. Owner/admin walk-ins may book the current hour.
- Only BOOKER accounts can create online bookings; OWNER and ADMIN use walk-ins or blocks.
- Price is calculated on the server and stored on the booking.

## Lifecycle
AVAILABLE is computed, never stored.

| From | To | Trigger |
|---|---|---|
| (none) | PENDING | booker books, proof required |
| (none) | CONFIRMED | proof off (booker), walk-in, or block |
| PENDING | CONFIRMED | owner/admin approves proof |
| PENDING | EXPIRED | no proof in 15 min, or review deadline passes |
| PENDING | CANCELLED | booker cancels or owner/admin rejects |
| CONFIRMED | CANCELLED | booker before cutoff, owner/admin anytime |
| CONFIRMED | COMPLETED | end time passes |
| CONFIRMED / COMPLETED | NO_SHOW | owner/admin, after start + grace |

- Submitting proof within 15 min is allowed once (second upload returns 409); it stops the 15-min timer and starts a 12-h review window, capped at slot start.
- Marking a booking NO_SHOW frees the slot (owner/admin walk-ins may book the current hour).
- Bookers see booking status only and cannot view uploaded payment proof files (proof files are OWNER/ADMIN only).