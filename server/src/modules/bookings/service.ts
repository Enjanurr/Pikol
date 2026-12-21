import type { Pool } from 'pg';
import { withTransaction } from '../../lib/db.js';
import type { Role } from '../auth/types.js';
import { getEffectiveBookingStatus, validateOnlineBookingRules } from './rules.js';
import {
  BookingError,
  type BookingKind,
  type BookingRecord,
  type BookingStatus,
  type CourtRecord,
  type CreateOnlineBookingInput,
  type CreateOnlineBookingResult,
  type VenueSettings,
} from './types.js';

export interface SafeBookingView {
  id: string;
  court_id: string;
  court_name: string;
  court_type: string;
  kind: BookingKind;
  status: BookingStatus;
  start_at: string;
  end_at: string;
  total_price: number;
  expires_at: string | null;
  proof_submitted: boolean;
  proof_submitted_at: string | null;
  payment_reference: string | null;
  rejection_reason: string | null;
  created_at: string;
}

interface JoinedBookingRow {
  id: string;
  court_id: string;
  court_name: string;
  court_type: string;
  user_id: string | null;
  kind: BookingKind;
  status: BookingStatus;
  start_at: Date;
  end_at: Date;
  total_price: number;
  expires_at: Date | null;
  proof_submitted: boolean;
  proof_submitted_at: Date | null;
  payment_reference: string | null;
  rejection_reason: string | null;
  created_at: Date;
  db_now: Date;
}

export function toSafeBookingView(row: JoinedBookingRow, dbNow: Date): SafeBookingView {
  const effectiveStatus = getEffectiveBookingStatus(row, dbNow);
  return {
    id: row.id,
    court_id: row.court_id,
    court_name: row.court_name,
    court_type: row.court_type,
    kind: row.kind,
    status: effectiveStatus,
    start_at: row.start_at.toISOString(),
    end_at: row.end_at.toISOString(),
    total_price: row.total_price,
    expires_at: row.expires_at ? row.expires_at.toISOString() : null,
    proof_submitted: row.proof_submitted,
    proof_submitted_at: row.proof_submitted_at ? row.proof_submitted_at.toISOString() : null,
    payment_reference: row.payment_reference,
    rejection_reason: row.rejection_reason,
    created_at: row.created_at.toISOString(),
  };
}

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

      const courtSettingsRes = await client.query<
        CourtRecord & {
          s_id: number | null;
          timezone: string;
          open_time: string;
          close_time: string;
          currency: string;
          booking_window_days: number;
          lead_cutoff_min: number;
          cancel_cutoff_hours: number;
          hold_minutes: number;
          review_window_hours: number;
          no_show_grace_min: number;
          max_hours_per_booking: number;
          max_pending_per_user: number;
          proof_required: boolean;
          s_updated_at: Date;
          db_now: Date;
        }
      >(
        `SELECT
           c.id, c.name, c.type, c.hourly_rate, c.is_active, c.sort_order, c.created_at,
           s.id AS s_id, s.timezone, s.open_time, s.close_time, s.currency,
           s.booking_window_days, s.lead_cutoff_min, s.cancel_cutoff_hours,
           s.hold_minutes, s.review_window_hours, s.no_show_grace_min,
           s.max_hours_per_booking, s.max_pending_per_user, s.proof_required,
           s.updated_at AS s_updated_at, now() AS db_now
         FROM public.courts c
         LEFT JOIN public.venue_settings s ON s.id = 1
         WHERE c.id = $1
         FOR UPDATE OF c`,
        [input.courtId],
      );
      const courtRow = courtSettingsRes.rows[0];
      if (!courtRow) {
        throw new BookingError(404, 'Court not found.');
      }
      if (!courtRow.is_active) {
        throw new BookingError(422, 'This court is inactive and cannot be booked.');
      }
      if (courtRow.s_id === null) {
        throw new Error('Venue settings row (id = 1) is missing.');
      }

      const court: CourtRecord = {
        id: courtRow.id,
        name: courtRow.name,
        type: courtRow.type,
        hourly_rate: courtRow.hourly_rate,
        is_active: courtRow.is_active,
        sort_order: courtRow.sort_order,
        created_at: courtRow.created_at,
      };
      const settings: VenueSettings = {
        id: courtRow.s_id,
        timezone: courtRow.timezone,
        open_time: courtRow.open_time,
        close_time: courtRow.close_time,
        currency: courtRow.currency,
        booking_window_days: courtRow.booking_window_days,
        lead_cutoff_min: courtRow.lead_cutoff_min,
        cancel_cutoff_hours: courtRow.cancel_cutoff_hours,
        hold_minutes: courtRow.hold_minutes,
        review_window_hours: courtRow.review_window_hours,
        no_show_grace_min: courtRow.no_show_grace_min,
        max_hours_per_booking: courtRow.max_hours_per_booking,
        max_pending_per_user: courtRow.max_pending_per_user,
        proof_required: courtRow.proof_required,
        updated_at: courtRow.s_updated_at,
      };

      const { hours } = validateOnlineBookingRules({
        startAt,
        endAt,
        dbNow: courtRow.db_now,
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

export async function listMyBookings(
  pool: Pool,
  userId: string,
): Promise<{
  bookings: SafeBookingView[];
  timezone: string;
  currency: string;
  server_now: string;
}> {
  const settingsRes = await pool.query<{ timezone: string; currency: string; db_now: Date }>(
    `SELECT timezone, currency, now() AS db_now FROM public.venue_settings WHERE id = 1`,
  );
  const meta = settingsRes.rows[0];
  if (!meta) {
    throw new BookingError(404, 'Venue settings not configured.');
  }

  // Never select proof_file_key or expose storage URLs to bookers.
  const rowsRes = await pool.query<JoinedBookingRow>(
    `SELECT
       b.id,
       b.court_id,
       c.name AS court_name,
       c.type AS court_type,
       b.user_id,
       b.kind,
       b.status,
       b.start_at,
       b.end_at,
       b.total_price,
       b.expires_at,
       (b.proof_submitted_at IS NOT NULL) AS proof_submitted,
       b.proof_submitted_at,
       b.payment_reference,
       b.rejection_reason,
       b.created_at,
       now() AS db_now
     FROM public.bookings b
     JOIN public.courts c ON c.id = b.court_id
     WHERE b.user_id = $1
     ORDER BY b.start_at DESC, b.created_at DESC`,
    [userId],
  );

  return {
    bookings: rowsRes.rows.map((row) => toSafeBookingView(row, meta.db_now)),
    timezone: meta.timezone,
    currency: meta.currency,
    server_now: meta.db_now.toISOString(),
  };
}

export async function getBookingById(
  pool: Pool,
  bookingId: string,
  actor: { id: string; role: Role },
): Promise<{
  booking: SafeBookingView;
  timezone: string;
  currency: string;
  server_now: string;
}> {
  const settingsRes = await pool.query<{ timezone: string; currency: string; db_now: Date }>(
    `SELECT timezone, currency, now() AS db_now FROM public.venue_settings WHERE id = 1`,
  );
  const meta = settingsRes.rows[0];
  if (!meta) {
    throw new BookingError(404, 'Venue settings not configured.');
  }

  const rowRes = await pool.query<JoinedBookingRow>(
    `SELECT
       b.id,
       b.court_id,
       c.name AS court_name,
       c.type AS court_type,
       b.user_id,
       b.kind,
       b.status,
       b.start_at,
       b.end_at,
       b.total_price,
       b.expires_at,
       (b.proof_submitted_at IS NOT NULL) AS proof_submitted,
       b.proof_submitted_at,
       b.payment_reference,
       b.rejection_reason,
       b.created_at,
       now() AS db_now
     FROM public.bookings b
     JOIN public.courts c ON c.id = b.court_id
     WHERE b.id = $1`,
    [bookingId],
  );

  const row = rowRes.rows[0];
  if (!row) {
    throw new BookingError(404, 'Booking not found.');
  }
  if (actor.role === 'BOOKER' && row.user_id !== actor.id) {
    throw new BookingError(404, 'Booking not found.');
  }

  return {
    booking: toSafeBookingView(row, meta.db_now),
    timezone: meta.timezone,
    currency: meta.currency,
    server_now: meta.db_now.toISOString(),
  };
}
