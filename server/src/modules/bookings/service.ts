import type { Pool } from 'pg';
import { withTransaction } from '../../lib/db.js';
import type { Role } from '../auth/types.js';
import { validateOnlineBookingRules } from './rules.js';
import {
  BookingError,
  type BookingRecord,
  type CourtRecord,
  type CreateOnlineBookingInput,
  type CreateOnlineBookingResult,
  type VenueSettings,
} from './types.js';

const BOOKING_COLUMNS = `
  id, court_id, user_id, kind, status, start_at, end_at, total_price,
  expires_at, guest_name, guest_phone, note, proof_file_key, payment_reference,
  proof_submitted_at, rejection_reason, idempotency_key, created_by,
  created_at, updated_at, cancelled_at, cancelled_by
`;

function parseTimestamp(value: Date | string, label: string): Date {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new BookingError(422, `${label} must be a valid timestamp.`);
  }
  return date;
}

function getPgErrorCode(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

export async function createOnlineBooking(
  pool: Pool,
  actor: { id: string; role: Role },
  input: CreateOnlineBookingInput,
): Promise<CreateOnlineBookingResult> {
  if (actor.role !== 'BOOKER') {
    throw new BookingError(403, 'Only booker accounts can create online bookings.');
  }

  const startAt = parseTimestamp(input.startAt, 'Start time');
  const endAt = parseTimestamp(input.endAt, 'End time');
  const idempotencyKey =
    typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim().length > 0
      ? input.idempotencyKey.trim()
      : null;

  try {
    return await withTransaction(pool, async (client) => {
      // Lock order everywhere: 1) user row, 2) court row.
      const userRes = await client.query<{ id: string; role: Role; is_active: boolean }>(
        `SELECT id, role, is_active FROM public.users WHERE id = $1 FOR UPDATE`,
        [actor.id],
      );
      const user = userRes.rows[0];
      if (!user || !user.is_active) {
        throw new BookingError(401, 'Unauthorized');
      }
      if (user.role !== 'BOOKER') {
        throw new BookingError(403, 'Only booker accounts can create online bookings.');
      }

      if (idempotencyKey) {
        const existingRes = await client.query<BookingRecord>(
          `SELECT ${BOOKING_COLUMNS}
           FROM public.bookings
           WHERE user_id = $1 AND idempotency_key = $2`,
          [actor.id, idempotencyKey],
        );
        const existing = existingRes.rows[0];
        if (existing) {
          const sameDetails =
            existing.court_id === input.courtId &&
            existing.start_at.getTime() === startAt.getTime() &&
            existing.end_at.getTime() === endAt.getTime();
          if (sameDetails) {
            return { booking: existing, replayed: true };
          }
          throw new BookingError(
            422,
            'Idempotency key was already used with different booking details.',
          );
        }
      }

      const courtRes = await client.query<CourtRecord>(
        `SELECT id, name, type, hourly_rate, is_active, sort_order, created_at
         FROM public.courts
         WHERE id = $1
         FOR UPDATE`,
        [input.courtId],
      );
      const court = courtRes.rows[0];
      if (!court) {
        throw new BookingError(404, 'Court not found.');
      }
      if (!court.is_active) {
        throw new BookingError(422, 'This court is inactive and cannot be booked.');
      }

      const settingsRes = await client.query<VenueSettings & { db_now: Date }>(
        `SELECT
           id, timezone, open_time, close_time, currency,
           booking_window_days, lead_cutoff_min, cancel_cutoff_hours,
           hold_minutes, review_window_hours, no_show_grace_min,
           max_hours_per_booking, max_pending_per_user, proof_required,
           updated_at, now() AS db_now
         FROM public.venue_settings
         WHERE id = 1`,
      );
      const settings = settingsRes.rows[0];
      if (!settings) {
        throw new Error('Venue settings row (id = 1) is missing.');
      }

      const { hours } = validateOnlineBookingRules({
        startAt,
        endAt,
        dbNow: settings.db_now,
        settings,
      });

      // Expire overdue PENDING holds on this locked court (sleep/restart-safe; no sweep required).
      await client.query(
        `UPDATE public.bookings
         SET status = 'EXPIRED', updated_at = now()
         WHERE court_id = $1 AND status = 'PENDING' AND expires_at <= now()`,
        [court.id],
      );

      // Count active PENDING holds across ALL courts using DB time.
      if (settings.proof_required) {
        const pendingRes = await client.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count
           FROM public.bookings
           WHERE user_id = $1 AND status = 'PENDING' AND expires_at > now()`,
          [actor.id],
        );
        if (pendingRes.rows[0].count >= settings.max_pending_per_user) {
          throw new BookingError(
            422,
            `You already have ${settings.max_pending_per_user} active pending holds.`,
          );
        }
      }

      const totalPrice = court.hourly_rate * hours;
      const status = settings.proof_required ? 'PENDING' : 'CONFIRMED';

      const insertRes = await client.query<BookingRecord>(
        `INSERT INTO public.bookings (
           court_id, user_id, kind, status, start_at, end_at,
           total_price, expires_at, idempotency_key, created_by
         )
         VALUES (
           $1, $2, 'ONLINE', $3, $4, $5,
           $6,
           CASE WHEN $3 = 'PENDING' THEN now() + ($7 * interval '1 minute') ELSE NULL END,
           $8, $2
         )
         RETURNING ${BOOKING_COLUMNS}`,
        [
          court.id,
          actor.id,
          status,
          startAt,
          endAt,
          totalPrice,
          settings.hold_minutes,
          idempotencyKey,
        ],
      );

      return { booking: insertRes.rows[0], replayed: false };
    });
  } catch (err) {
    if (err instanceof BookingError) {
      throw err;
    }
    const code = getPgErrorCode(err);
    if (code === '23P01') {
      throw new BookingError(409, 'Selected time slot is already taken.');
    }
    if (code === '23505') {
      throw new BookingError(409, 'Duplicate booking request conflict.');
    }
    throw err;
  }
}
