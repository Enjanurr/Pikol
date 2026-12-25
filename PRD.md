# Pickle Court: PRD

## Goal
Online court booking for multi-owner pickleball venues (1 venue per owner in MVP), with no double-bookings.

## Roles
- Visitor: view availability.
- Booker (BOOKER): register publicly, browse venues and active courts, book courts, submit payment proof, view and cancel own bookings only. No management access.
- Owner (OWNER): dashboard (own venue), view and manage only their own venue, courts, per-venue settings, bookings, proofs, walk-ins, blocks, cancel, and no-show. Ownership is always derived from the logged-in user; another owner's record returns 404. Does not make online booker bookings.
- Admin (ADMIN): view and manage everything across all venues, courts, settings, bookings, proofs, walk-ins, blocks, cancel, and no-show, plus create owner accounts together with their venue, and disable/re-enable OWNER accounts (re-enabling does not restore old sessions). Does not make online booker bookings.

## MVP Scope
- Multi-owner venues (1 venue per `OWNER` in MVP): each venue has `owner_id`, `name`, `location`, `payment_instructions`, its own courts, and its own `venue_settings`.
- Email + password auth with three roles (BOOKER, OWNER, ADMIN). Public registration always creates BOOKER; first OWNER and ADMIN come from an insert-only seed using env values.
- Availability grid: date x active courts x 1-hour slots.
- Open hours on one court and one date in a single booking session (non-consecutive split hours allowed; adjacent hours merge into blocks; total hours across blocks up to `max_hours_per_booking`, default 4).
- Flat hourly rate per court.
- Manual payment: proof upload + owner/admin approve/reject.
- Append-only booking and payment audit trail (`CREATED`, `PROOF_UPLOADED`, `APPROVED`, `REJECTED`, `EXPIRED`, `CANCELLED` with required reason for all roles, `NO_SHOW`, `COMPLETED`, and staff `PROOF_VIEWED`), visible as a History panel on booking detail and owner payment review (with proof-view entries hidden from bookers and zero PII/secrets stored).
- Walk-ins, maintenance blocks, no-show marking.
- Admin management of owner accounts (create, disable, and re-enable).
- Owner/Admin dashboard: today's bookings, pending payment reviews (oldest first), today's court occupancy, this month's booking value (labeled "Booking value", not revenue), today's schedule, and quick actions.

## Out of Scope (Phase 2)
- Online payment gateway and automated refunds
- Peak/off-peak pricing
- Atomic reschedule (MVP: cancel, then rebook)
- Email/SMS notifications
- Multiple venues per single owner (MVP: 1 venue per owner)
- Hours that cross midnight

## Court Rules
- Court count is data, never a constant.
- Seed 3 defaults only when no courts exist.
- Courts are deactivated (is_active = false), never deleted.
- Each court belongs to one venue (`courts.venue_id`), and each venue belongs to one owner (`venues.owner_id`, unique in MVP). Court names are unique per venue.
- `venue_settings` is stored per venue (`venue_settings.venue_id`). Ownership is always derived server-side from the logged-in user; `OWNER` gets `404` on another owner's venue, court, settings, booking, or proof.
- Existing courts and settings migrate to the seeded owner's venue without data loss via new migrations only.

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