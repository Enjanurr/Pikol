import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../lib/db.js';
import { addDaysToDateString, venueDateHourToUtc } from '../../lib/time.js';
import type { Role } from '../auth/types.js';
import {
  canCancelBooking,
  canMarkNoShow,
  getEffectiveBookingStatus,
  validateOnlineBookingRules,
  validateStaffSlotRules,
} from './rules.js';
import type { OwnerBookingsQuery } from './validation.js';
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
  can_cancel: boolean;
  created_at: string;
}

export interface OwnerBookingView extends SafeBookingView {
  user_id: string | null;
  booker_name: string | null;
  booker_email: string | null;
  booker_phone: string | null;
  guest_name: string | null;
  guest_phone: string | null;
  note: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  can_mark_no_show: boolean;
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

interface OwnerJoinedBookingRow extends JoinedBookingRow {
  booker_name: string | null;
  booker_email: string | null;
  booker_phone: string | null;
  guest_name: string | null;
  guest_phone: string | null;
  note: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
}

export function toSafeBookingView(
  row: JoinedBookingRow,
  dbNow: Date,
  actorRole: Role,
  cancelCutoffHours: number,
): SafeBookingView {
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
    can_cancel: canCancelBooking(row, actorRole, dbNow, cancelCutoffHours),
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

export interface BookingDetailResult {
  booking: SafeBookingView;
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  server_now: string;
}

export async function listMyBookings(
  pool: Pool,
  userId: string,
): Promise<{
  bookings: SafeBookingView[];
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  server_now: string;
}> {
  const settingsRes = await pool.query<{
    timezone: string;
    currency: string;
    cancel_cutoff_hours: number;
    db_now: Date;
  }>(
    `SELECT timezone, currency, cancel_cutoff_hours, now() AS db_now FROM public.venue_settings WHERE id = 1`,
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
    bookings: rowsRes.rows.map((row) =>
      toSafeBookingView(row, meta.db_now, 'BOOKER', meta.cancel_cutoff_hours),
    ),
    timezone: meta.timezone,
    currency: meta.currency,
    cancel_cutoff_hours: meta.cancel_cutoff_hours,
    server_now: meta.db_now.toISOString(),
  };
}

export async function getBookingById(
  pool: Pool,
  bookingId: string,
  actor: { id: string; role: Role },
): Promise<BookingDetailResult> {
  const settingsRes = await pool.query<{
    timezone: string;
    currency: string;
    cancel_cutoff_hours: number;
    db_now: Date;
  }>(
    `SELECT timezone, currency, cancel_cutoff_hours, now() AS db_now FROM public.venue_settings WHERE id = 1`,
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
    booking: toSafeBookingView(row, meta.db_now, actor.role, meta.cancel_cutoff_hours),
    timezone: meta.timezone,
    currency: meta.currency,
    cancel_cutoff_hours: meta.cancel_cutoff_hours,
    server_now: meta.db_now.toISOString(),
  };
}

export async function listOwnerBookings(
  pool: Pool,
  filters: OwnerBookingsQuery,
  actorRole: Role = 'OWNER',
): Promise<{
  bookings: OwnerBookingView[];
  total: number;
  page: number;
  limit: number;
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  no_show_grace_min: number;
  server_now: string;
}> {
  const settingsRes = await pool.query<{
    timezone: string;
    currency: string;
    cancel_cutoff_hours: number;
    no_show_grace_min: number;
    db_now: Date;
  }>(
    `SELECT timezone, currency, cancel_cutoff_hours, no_show_grace_min, now() AS db_now
     FROM public.venue_settings
     WHERE id = 1`,
  );
  const meta = settingsRes.rows[0];
  if (!meta) {
    throw new BookingError(404, 'Venue settings not configured.');
  }

  const conditions: string[] = [];
  const params: unknown[] = [];
  const dbNowParamIdx = 1;
  params.push(meta.db_now);

  if (filters.status === 'PENDING') {
    conditions.push(`b.status = 'PENDING' AND b.expires_at > $${dbNowParamIdx}`);
  } else if (filters.status === 'EXPIRED') {
    conditions.push(`(b.status = 'EXPIRED' OR (b.status = 'PENDING' AND b.expires_at <= $${dbNowParamIdx}))`);
  } else if (filters.status === 'CONFIRMED') {
    conditions.push(`b.status = 'CONFIRMED' AND b.end_at > $${dbNowParamIdx}`);
  } else if (filters.status === 'COMPLETED') {
    conditions.push(`(b.status = 'COMPLETED' OR (b.status = 'CONFIRMED' AND b.end_at <= $${dbNowParamIdx}))`);
  } else if (filters.status === 'CANCELLED') {
    conditions.push(`b.status = 'CANCELLED'`);
  } else if (filters.status === 'NO_SHOW') {
    conditions.push(`b.status = 'NO_SHOW'`);
  }

  if (filters.proof_submitted === true) {
    conditions.push(`b.proof_submitted_at IS NOT NULL`);
  } else if (filters.proof_submitted === false) {
    conditions.push(`b.proof_submitted_at IS NULL`);
  }

  if (filters.court_id) {
    params.push(filters.court_id);
    conditions.push(`b.court_id = $${params.length}`);
  }

  if (filters.kind) {
    params.push(filters.kind);
    conditions.push(`b.kind = $${params.length}`);
  }

  if (filters.date_from) {
    params.push(venueDateHourToUtc(filters.date_from, 0, meta.timezone));
    conditions.push(`b.start_at >= $${params.length}`);
  }

  if (filters.date_to) {
    params.push(venueDateHourToUtc(addDaysToDateString(filters.date_to, 1), 0, meta.timezone));
    conditions.push(`b.start_at < $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const orderBy =
    filters.status === 'PENDING' && filters.proof_submitted === true
      ? `ORDER BY b.expires_at ASC, b.proof_submitted_at ASC`
      : `ORDER BY b.start_at DESC, b.created_at DESC`;

  const countRes = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM public.bookings b
     ${whereClause}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const page = filters.page;
  const limit = filters.limit;
  const offset = (page - 1) * limit;
  const listParams = [...params, limit, offset];

  // Never select proof_file_key or expose storage URLs.
  const rowsRes = await pool.query<OwnerJoinedBookingRow>(
    `SELECT
       b.id,
       b.court_id,
       c.name AS court_name,
       c.type AS court_type,
       b.user_id,
       u.name AS booker_name,
       u.email AS booker_email,
       u.phone AS booker_phone,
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
       b.guest_name,
       b.guest_phone,
       b.note,
       b.cancelled_at,
       b.cancelled_by,
       b.created_at,
       $${dbNowParamIdx}::timestamptz AS db_now
     FROM public.bookings b
     JOIN public.courts c ON c.id = b.court_id
     LEFT JOIN public.users u ON u.id = b.user_id
     ${whereClause}
     ${orderBy}
     LIMIT $${listParams.length - 1}
     OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    bookings: rowsRes.rows.map((row) => ({
      ...toSafeBookingView(row, meta.db_now, actorRole, meta.cancel_cutoff_hours),
      user_id: row.user_id,
      booker_name: row.booker_name,
      booker_email: row.booker_email,
      booker_phone: row.booker_phone,
      guest_name: row.guest_name,
      guest_phone: row.guest_phone,
      note: row.note,
      cancelled_at: row.cancelled_at ? row.cancelled_at.toISOString() : null,
      cancelled_by: row.cancelled_by,
      can_mark_no_show: canMarkNoShow(row, meta.db_now, meta.no_show_grace_min),
    })),
    total,
    page,
    limit,
    timezone: meta.timezone,
    currency: meta.currency,
    cancel_cutoff_hours: meta.cancel_cutoff_hours,
    no_show_grace_min: meta.no_show_grace_min,
    server_now: meta.db_now.toISOString(),
  };
}

export async function approveBooking(
  pool: Pool,
  bookingId: string,
  actor: { id: string; role: Role },
): Promise<BookingDetailResult> {
  if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
    throw new BookingError(403, 'Only owner or admin accounts can approve bookings.');
  }

  const updateRes = await pool.query<{ id: string }>(
    `UPDATE public.bookings
     SET status = 'CONFIRMED',
         expires_at = NULL,
         updated_at = now()
     WHERE id = $1
       AND status = 'PENDING'
       AND proof_submitted_at IS NOT NULL
       AND expires_at > now()
     RETURNING id`,
    [bookingId],
  );

  if ((updateRes.rowCount ?? 0) !== 1) {
    const checkRes = await pool.query<{
      status: BookingStatus;
      proof_submitted_at: Date | null;
      expires_at: Date | null;
      end_at: Date;
      db_now: Date;
    }>(
      `SELECT status, proof_submitted_at, expires_at, end_at, now() AS db_now
       FROM public.bookings
       WHERE id = $1`,
      [bookingId],
    );
    const current = checkRes.rows[0];
    if (!current) {
      throw new BookingError(404, 'Booking not found.');
    }
    const effective = getEffectiveBookingStatus(current, current.db_now);
    if (effective === 'EXPIRED') {
      throw new BookingError(410, 'This booking hold or review window has expired.');
    }
    if (effective === 'PENDING' && current.proof_submitted_at === null) {
      throw new BookingError(409, 'Payment proof has not been submitted yet.');
    }
    throw new BookingError(409, `Booking cannot be approved while in status ${effective}.`);
  }

  return await getBookingById(pool, bookingId, actor);
}

export async function rejectBooking(
  pool: Pool,
  bookingId: string,
  actor: { id: string; role: Role },
  reason: string,
): Promise<BookingDetailResult> {
  if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
    throw new BookingError(403, 'Only owner or admin accounts can reject bookings.');
  }

  const trimmedReason = reason.trim();
  if (trimmedReason.length === 0) {
    throw new BookingError(422, 'Rejection reason is required.');
  }

  const updateRes = await pool.query<{ id: string }>(
    `UPDATE public.bookings
     SET status = 'CANCELLED',
         expires_at = NULL,
         rejection_reason = $2,
         cancelled_at = now(),
         cancelled_by = $3,
         updated_at = now()
     WHERE id = $1
       AND status = 'PENDING'
       AND proof_submitted_at IS NOT NULL
       AND expires_at > now()
     RETURNING id`,
    [bookingId, trimmedReason, actor.id],
  );

  if ((updateRes.rowCount ?? 0) !== 1) {
    const checkRes = await pool.query<{
      status: BookingStatus;
      proof_submitted_at: Date | null;
      expires_at: Date | null;
      end_at: Date;
      db_now: Date;
    }>(
      `SELECT status, proof_submitted_at, expires_at, end_at, now() AS db_now
       FROM public.bookings
       WHERE id = $1`,
      [bookingId],
    );
    const current = checkRes.rows[0];
    if (!current) {
      throw new BookingError(404, 'Booking not found.');
    }
    const effective = getEffectiveBookingStatus(current, current.db_now);
    if (effective === 'EXPIRED') {
      throw new BookingError(410, 'This booking hold or review window has expired.');
    }
    if (effective === 'PENDING' && current.proof_submitted_at === null) {
      throw new BookingError(409, 'Payment proof has not been submitted yet.');
    }
    throw new BookingError(409, `Booking cannot be rejected while in status ${effective}.`);
  }

  return await getBookingById(pool, bookingId, actor);
}

export async function cancelBooking(
  pool: Pool,
  bookingId: string,
  actor: { id: string; role: Role },
): Promise<BookingDetailResult> {
  const updateRes =
    actor.role === 'BOOKER'
      ? await pool.query<{ id: string }>(
          `UPDATE public.bookings b
           SET status = 'CANCELLED',
               expires_at = NULL,
               cancelled_at = now(),
               cancelled_by = $2,
               updated_at = now()
           WHERE b.id = $1
             AND b.user_id = $2
             AND (
               (b.status = 'PENDING' AND b.expires_at > now())
               OR (
                 b.status = 'CONFIRMED'
                 AND b.end_at > now()
                 AND now() <= b.start_at - ((SELECT cancel_cutoff_hours FROM public.venue_settings WHERE id = 1) * interval '1 hour')
               )
             )
           RETURNING b.id`,
          [bookingId, actor.id],
        )
      : await pool.query<{ id: string }>(
          `UPDATE public.bookings b
           SET status = 'CANCELLED',
               expires_at = NULL,
               cancelled_at = now(),
               cancelled_by = $2,
               updated_at = now()
           WHERE b.id = $1
             AND (
               (b.status = 'PENDING' AND b.expires_at > now())
               OR (b.status = 'CONFIRMED' AND b.end_at > now())
             )
           RETURNING b.id`,
          [bookingId, actor.id],
        );

  if ((updateRes.rowCount ?? 0) !== 1) {
    const checkRes = await pool.query<{
      user_id: string | null;
      status: BookingStatus;
      start_at: Date;
      end_at: Date;
      expires_at: Date | null;
      cancel_cutoff_hours: number;
      db_now: Date;
    }>(
      `SELECT
         b.user_id,
         b.status,
         b.start_at,
         b.end_at,
         b.expires_at,
         s.cancel_cutoff_hours,
         now() AS db_now
       FROM public.bookings b
       JOIN public.venue_settings s ON s.id = 1
       WHERE b.id = $1`,
      [bookingId],
    );
    const current = checkRes.rows[0];
    if (!current || (actor.role === 'BOOKER' && current.user_id !== actor.id)) {
      throw new BookingError(404, 'Booking not found.');
    }
    const effective = getEffectiveBookingStatus(current, current.db_now);
    if (effective === 'CONFIRMED' && actor.role === 'BOOKER') {
      throw new BookingError(
        422,
        `Bookings can only be cancelled at least ${current.cancel_cutoff_hours} hours before start time.`,
      );
    }
    throw new BookingError(
      409,
      `Booking is already ${effective.toLowerCase()} and cannot be cancelled.`,
    );
  }

  return await getBookingById(pool, bookingId, actor);
}

async function lockActiveCourtAndSettings(
  client: PoolClient,
  courtId: string,
): Promise<{ court: CourtRecord; settings: VenueSettings; dbNow: Date }> {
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
    [courtId],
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

  // Expire overdue PENDING holds on this locked court (sleep/restart-safe; no sweep required).
  await client.query(
    `UPDATE public.bookings
     SET status = 'EXPIRED', updated_at = now()
     WHERE court_id = $1 AND status = 'PENDING' AND expires_at <= now()`,
    [courtRow.id],
  );

  return {
    court: {
      id: courtRow.id,
      name: courtRow.name,
      type: courtRow.type,
      hourly_rate: courtRow.hourly_rate,
      is_active: courtRow.is_active,
      sort_order: courtRow.sort_order,
      created_at: courtRow.created_at,
    },
    settings: {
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
    },
    dbNow: courtRow.db_now,
  };
}

export async function createWalkInBooking(
  pool: Pool,
  actor: { id: string; role: Role },
  input: {
    courtId: string;
    startAt: Date | string;
    endAt: Date | string;
    guestName: string;
    guestPhone?: string | null;
  },
): Promise<BookingDetailResult> {
  if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
    throw new BookingError(403, 'Only owner or admin accounts can create walk-in bookings.');
  }

  const startAt = parseTimestamp(input.startAt, 'Start time');
  const endAt = parseTimestamp(input.endAt, 'End time');
  const guestName = input.guestName.trim();
  if (!guestName) {
    throw new BookingError(422, 'Guest name is required.');
  }
  const guestPhone = input.guestPhone?.trim() || null;

  let insertedId: string;
  try {
    insertedId = await withTransaction(pool, async (client) => {
      const { court, settings, dbNow } = await lockActiveCourtAndSettings(client, input.courtId);
      const { hours } = validateStaffSlotRules({
        startAt,
        endAt,
        dbNow,
        settings,
        maxHours: settings.max_hours_per_booking,
      });

      const totalPrice = court.hourly_rate * hours;
      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO public.bookings (
           court_id, user_id, kind, status, start_at, end_at,
           total_price, guest_name, guest_phone, created_by
         )
         VALUES ($1, NULL, 'WALK_IN', 'CONFIRMED', $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [court.id, startAt, endAt, totalPrice, guestName, guestPhone, actor.id],
      );
      return insertRes.rows[0].id;
    });
  } catch (err) {
    if (err instanceof BookingError) throw err;
    if (getPgErrorCode(err) === '23P01') {
      throw new BookingError(409, 'Selected time slot is already taken.');
    }
    throw err;
  }

  return await getBookingById(pool, insertedId, actor);
}

export async function createBlockBooking(
  pool: Pool,
  actor: { id: string; role: Role },
  input: {
    courtId: string;
    startAt: Date | string;
    endAt: Date | string;
    note: string;
  },
): Promise<BookingDetailResult> {
  if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
    throw new BookingError(403, 'Only owner or admin accounts can create maintenance blocks.');
  }

  const startAt = parseTimestamp(input.startAt, 'Start time');
  const endAt = parseTimestamp(input.endAt, 'End time');
  const note = input.note.trim();
  if (!note) {
    throw new BookingError(422, 'Block reason is required.');
  }

  let insertedId: string;
  try {
    insertedId = await withTransaction(pool, async (client) => {
      const { court, settings, dbNow } = await lockActiveCourtAndSettings(client, input.courtId);
      validateStaffSlotRules({
        startAt,
        endAt,
        dbNow,
        settings,
      });

      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO public.bookings (
           court_id, user_id, kind, status, start_at, end_at,
           total_price, note, created_by
         )
         VALUES ($1, NULL, 'BLOCK', 'CONFIRMED', $2, $3, 0, $4, $5)
         RETURNING id`,
        [court.id, startAt, endAt, note, actor.id],
      );
      return insertRes.rows[0].id;
    });
  } catch (err) {
    if (err instanceof BookingError) throw err;
    if (getPgErrorCode(err) === '23P01') {
      throw new BookingError(409, 'Selected time slot is already taken.');
    }
    throw err;
  }

  return await getBookingById(pool, insertedId, actor);
}

export async function markBookingNoShow(
  pool: Pool,
  bookingId: string,
  actor: { id: string; role: Role },
): Promise<BookingDetailResult> {
  if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
    throw new BookingError(403, 'Only owner or admin accounts can mark no-shows.');
  }

  const updateRes = await pool.query<{ id: string }>(
    `UPDATE public.bookings b
     SET status = 'NO_SHOW',
         updated_at = now()
     WHERE b.id = $1
       AND b.kind IN ('ONLINE', 'WALK_IN')
       AND b.status IN ('CONFIRMED', 'COMPLETED')
       AND now() >= b.start_at + ((SELECT no_show_grace_min FROM public.venue_settings WHERE id = 1) * interval '1 minute')
     RETURNING b.id`,
    [bookingId],
  );

  if ((updateRes.rowCount ?? 0) !== 1) {
    const checkRes = await pool.query<{
      kind: BookingKind;
      status: BookingStatus;
      start_at: Date;
      end_at: Date;
      expires_at: Date | null;
      no_show_grace_min: number;
      db_now: Date;
    }>(
      `SELECT
         b.kind,
         b.status,
         b.start_at,
         b.end_at,
         b.expires_at,
         s.no_show_grace_min,
         now() AS db_now
       FROM public.bookings b
       JOIN public.venue_settings s ON s.id = 1
       WHERE b.id = $1`,
      [bookingId],
    );
    const current = checkRes.rows[0];
    if (!current) {
      throw new BookingError(404, 'Booking not found.');
    }
    if (current.kind === 'BLOCK') {
      throw new BookingError(409, 'Maintenance blocks cannot be marked as no-show.');
    }
    const effective = getEffectiveBookingStatus(current, current.db_now);
    if (effective !== 'CONFIRMED' && effective !== 'COMPLETED') {
      throw new BookingError(409, `Booking cannot be marked as no-show from status ${effective}.`);
    }
    throw new BookingError(
      422,
      `No-show can only be marked at least ${current.no_show_grace_min} minutes after booking start.`,
    );
  }

  return await getBookingById(pool, bookingId, actor);
}
