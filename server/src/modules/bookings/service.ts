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
import type { OwnerBookingsQuery } from './validation.js';

export interface SafeBookingView {
  id: string;
  venue_id: string;
  venue_name: string;
  venue_location: string;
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
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  payment_instructions?: string | null;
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
  venue_id: string;
  venue_name: string;
  venue_location: string;
  venue_owner_id: string;
  payment_instructions: string | null;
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
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  no_show_grace_min: number;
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
  includePaymentInstructions = false,
): SafeBookingView {
  const effectiveStatus = getEffectiveBookingStatus(row, dbNow);
  return {
    id: row.id,
    venue_id: row.venue_id,
    venue_name: row.venue_name,
    venue_location: row.venue_location,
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
    timezone: row.timezone,
    currency: row.currency,
    cancel_cutoff_hours: row.cancel_cutoff_hours,
    ...(includePaymentInstructions ? { payment_instructions: row.payment_instructions } : {}),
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

interface LockedCourtContext {
  court: CourtRecord;
  venueOwnerId: string;
  ownerIsActive: boolean;
  settings: VenueSettings;
  dbNow: Date;
}

async function lockCourtVenueAndSettings(
  client: PoolClient,
  courtId: string,
): Promise<LockedCourtContext> {
  const res = await client.query<{
    id: string;
    venue_id: string;
    name: string;
    type: string;
    hourly_rate: number;
    is_active: boolean;
    sort_order: number;
    created_at: Date;
    venue_owner_id: string;
    owner_is_active: boolean;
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
  }>(
    `SELECT
       c.id, c.venue_id, c.name, c.type, c.hourly_rate, c.is_active, c.sort_order, c.created_at,
       v.owner_id AS venue_owner_id,
       u.is_active AS owner_is_active,
       s.timezone, s.open_time, s.close_time, s.currency,
       s.booking_window_days, s.lead_cutoff_min, s.cancel_cutoff_hours,
       s.hold_minutes, s.review_window_hours, s.no_show_grace_min,
       s.max_hours_per_booking, s.max_pending_per_user, s.proof_required,
       s.updated_at AS s_updated_at, now() AS db_now
     FROM public.courts c
     JOIN public.venues v ON v.id = c.venue_id
     JOIN public.users u ON u.id = v.owner_id
     JOIN public.venue_settings s ON s.venue_id = c.venue_id
     WHERE c.id = $1
     FOR UPDATE OF c`,
    [courtId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new BookingError(404, 'Court not found.');
  }

  return {
    court: {
      id: row.id,
      venue_id: row.venue_id,
      name: row.name,
      type: row.type,
      hourly_rate: row.hourly_rate,
      is_active: row.is_active,
      sort_order: row.sort_order,
      created_at: row.created_at,
    },
    venueOwnerId: row.venue_owner_id,
    ownerIsActive: row.owner_is_active,
    settings: {
      venue_id: row.venue_id,
      timezone: row.timezone,
      open_time: row.open_time,
      close_time: row.close_time,
      currency: row.currency,
      booking_window_days: row.booking_window_days,
      lead_cutoff_min: row.lead_cutoff_min,
      cancel_cutoff_hours: row.cancel_cutoff_hours,
      hold_minutes: row.hold_minutes,
      review_window_hours: row.review_window_hours,
      no_show_grace_min: row.no_show_grace_min,
      max_hours_per_booking: row.max_hours_per_booking,
      max_pending_per_user: row.max_pending_per_user,
      proof_required: row.proof_required,
      updated_at: row.s_updated_at,
    },
    dbNow: row.db_now,
  };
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

      const { court, ownerIsActive, settings, dbNow } = await lockCourtVenueAndSettings(
        client,
        input.courtId,
      );
      if (!court.is_active) {
        throw new BookingError(422, 'This court is inactive and cannot be booked.');
      }
      if (!ownerIsActive) {
        throw new BookingError(422, 'This venue is currently unavailable for booking.');
      }

      const { hours } = validateOnlineBookingRules({
        startAt,
        endAt,
        dbNow,
        settings,
      });

      // Expire overdue PENDING holds on this locked court (sleep/restart-safe; no sweep required).
      await client.query(
        `UPDATE public.bookings
         SET status = 'EXPIRED', updated_at = now()
         WHERE court_id = $1 AND status = 'PENDING' AND expires_at <= now()`,
        [court.id],
      );

      // Count active PENDING holds PER VENUE using DB time and that venue's max_pending_per_user.
      if (settings.proof_required) {
        const pendingRes = await client.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count
           FROM public.bookings b
           JOIN public.courts c ON c.id = b.court_id
           WHERE b.user_id = $1
             AND c.venue_id = $2
             AND b.status = 'PENDING'
             AND b.expires_at > now()`,
          [actor.id, court.venue_id],
        );
        if (pendingRes.rows[0].count >= settings.max_pending_per_user) {
          throw new BookingError(
            422,
            `You already have ${settings.max_pending_per_user} active pending holds at this venue.`,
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
  // Never select proof_file_key or expose storage URLs to bookers.
  const rowsRes = await pool.query<JoinedBookingRow>(
    `SELECT
       b.id,
       c.venue_id,
       v.name AS venue_name,
       v.location AS venue_location,
       v.owner_id AS venue_owner_id,
       v.payment_instructions,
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
       s.timezone,
       s.currency,
       s.cancel_cutoff_hours,
       s.no_show_grace_min,
       now() AS db_now
     FROM public.bookings b
     JOIN public.courts c ON c.id = b.court_id
     JOIN public.venues v ON v.id = c.venue_id
     JOIN public.venue_settings s ON s.venue_id = c.venue_id
     WHERE b.user_id = $1
     ORDER BY b.start_at DESC, b.created_at DESC`,
    [userId],
  );

  const dbNow = rowsRes.rows[0]?.db_now ?? new Date();
  const first = rowsRes.rows[0];

  return {
    bookings: rowsRes.rows.map((row) =>
      toSafeBookingView(row, row.db_now, 'BOOKER', row.cancel_cutoff_hours, false),
    ),
    timezone: first?.timezone ?? 'Asia/Manila',
    currency: first?.currency ?? 'PHP',
    cancel_cutoff_hours: first?.cancel_cutoff_hours ?? 12,
    server_now: dbNow.toISOString(),
  };
}

export async function getBookingById(
  pool: Pool,
  bookingId: string,
  actor: { id: string; role: Role },
): Promise<BookingDetailResult> {
  const rowRes = await pool.query<JoinedBookingRow>(
    `SELECT
       b.id,
       c.venue_id,
       v.name AS venue_name,
       v.location AS venue_location,
       v.owner_id AS venue_owner_id,
       v.payment_instructions,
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
       s.timezone,
       s.currency,
       s.cancel_cutoff_hours,
       s.no_show_grace_min,
       now() AS db_now
     FROM public.bookings b
     JOIN public.courts c ON c.id = b.court_id
     JOIN public.venues v ON v.id = c.venue_id
     JOIN public.venue_settings s ON s.venue_id = c.venue_id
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
  if (actor.role === 'OWNER' && row.venue_owner_id !== actor.id) {
    throw new BookingError(404, 'Booking not found.');
  }

  return {
    booking: toSafeBookingView(row, row.db_now, actor.role, row.cancel_cutoff_hours, true),
    timezone: row.timezone,
    currency: row.currency,
    cancel_cutoff_hours: row.cancel_cutoff_hours,
    server_now: row.db_now.toISOString(),
  };
}

export async function listOwnerBookings(
  pool: Pool,
  filters: OwnerBookingsQuery,
  actor: { id: string; role: Role },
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
  // Determine reference timezone for date_from / date_to filter boundaries.
  const metaRes =
    actor.role === 'OWNER'
      ? await pool.query<{
          timezone: string;
          currency: string;
          cancel_cutoff_hours: number;
          no_show_grace_min: number;
          db_now: Date;
        }>(
          `SELECT s.timezone, s.currency, s.cancel_cutoff_hours, s.no_show_grace_min, now() AS db_now
           FROM public.venues v
           JOIN public.venue_settings s ON s.venue_id = v.id
           WHERE v.owner_id = $1
           LIMIT 1`,
          [actor.id],
        )
      : filters.venue_id
        ? await pool.query<{
            timezone: string;
            currency: string;
            cancel_cutoff_hours: number;
            no_show_grace_min: number;
            db_now: Date;
          }>(
            `SELECT s.timezone, s.currency, s.cancel_cutoff_hours, s.no_show_grace_min, now() AS db_now
             FROM public.venue_settings s
             WHERE s.venue_id = $1`,
            [filters.venue_id],
          )
        : await pool.query<{
            timezone: string;
            currency: string;
            cancel_cutoff_hours: number;
            no_show_grace_min: number;
            db_now: Date;
          }>(
            `SELECT s.timezone, s.currency, s.cancel_cutoff_hours, s.no_show_grace_min, now() AS db_now
             FROM public.venues v
             JOIN public.venue_settings s ON s.venue_id = v.id
             ORDER BY v.created_at ASC, v.name ASC
             LIMIT 1`,
          );

  const meta = metaRes.rows[0] ?? {
    timezone: 'Asia/Manila',
    currency: 'PHP',
    cancel_cutoff_hours: 12,
    no_show_grace_min: 15,
    db_now: new Date(),
  };

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.status === 'PENDING') {
    params.push(meta.db_now);
    conditions.push(`b.status = 'PENDING' AND b.expires_at > $${params.length}`);
  } else if (filters.status === 'EXPIRED') {
    params.push(meta.db_now);
    conditions.push(`(b.status = 'EXPIRED' OR (b.status = 'PENDING' AND b.expires_at <= $${params.length}))`);
  } else if (filters.status === 'CONFIRMED') {
    params.push(meta.db_now);
    conditions.push(`b.status = 'CONFIRMED' AND b.end_at > $${params.length}`);
  } else if (filters.status === 'COMPLETED') {
    params.push(meta.db_now);
    conditions.push(`(b.status = 'COMPLETED' OR (b.status = 'CONFIRMED' AND b.end_at <= $${params.length}))`);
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

  if (actor.role === 'OWNER') {
    // Strictly derived from logged-in user; ignore any client-sent venue_id.
    params.push(actor.id);
    conditions.push(`v.owner_id = $${params.length}`);
  } else if (filters.venue_id) {
    params.push(filters.venue_id);
    conditions.push(`c.venue_id = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const orderBy =
    filters.status === 'PENDING' && filters.proof_submitted === true
      ? `ORDER BY b.expires_at ASC, b.proof_submitted_at ASC`
      : `ORDER BY b.start_at DESC, b.created_at DESC`;

  const countRes = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM public.bookings b
     JOIN public.courts c ON c.id = b.court_id
     JOIN public.venues v ON v.id = c.venue_id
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
       c.venue_id,
       v.name AS venue_name,
       v.location AS venue_location,
       v.owner_id AS venue_owner_id,
       v.payment_instructions,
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
       s.timezone,
       s.currency,
       s.cancel_cutoff_hours,
       s.no_show_grace_min,
       now() AS db_now
     FROM public.bookings b
     JOIN public.courts c ON c.id = b.court_id
     JOIN public.venues v ON v.id = c.venue_id
     JOIN public.venue_settings s ON s.venue_id = c.venue_id
     LEFT JOIN public.users u ON u.id = b.user_id
     ${whereClause}
     ${orderBy}
     LIMIT $${listParams.length - 1}
     OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    bookings: rowsRes.rows.map((row) => ({
      ...toSafeBookingView(row, row.db_now, actor.role, row.cancel_cutoff_hours, false),
      user_id: row.user_id,
      booker_name: row.booker_name,
      booker_email: row.booker_email,
      booker_phone: row.booker_phone,
      guest_name: row.guest_name,
      guest_phone: row.guest_phone,
      note: row.note,
      cancelled_at: row.cancelled_at ? row.cancelled_at.toISOString() : null,
      cancelled_by: row.cancelled_by,
      can_mark_no_show: canMarkNoShow(row, row.db_now, row.no_show_grace_min),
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

  const updateRes =
    actor.role === 'OWNER'
      ? await pool.query<{ id: string }>(
          `UPDATE public.bookings b
           SET status = 'CONFIRMED',
               expires_at = NULL,
               updated_at = now()
           FROM public.courts c
           JOIN public.venues v ON v.id = c.venue_id
           WHERE b.id = $1
             AND b.court_id = c.id
             AND v.owner_id = $2
             AND b.status = 'PENDING'
             AND b.proof_submitted_at IS NOT NULL
             AND b.expires_at > now()
           RETURNING b.id`,
          [bookingId, actor.id],
        )
      : await pool.query<{ id: string }>(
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
      venue_owner_id: string;
      db_now: Date;
    }>(
      `SELECT b.status, b.proof_submitted_at, b.expires_at, b.end_at, v.owner_id AS venue_owner_id, now() AS db_now
       FROM public.bookings b
       JOIN public.courts c ON c.id = b.court_id
       JOIN public.venues v ON v.id = c.venue_id
       WHERE b.id = $1`,
      [bookingId],
    );
    const current = checkRes.rows[0];
    if (!current || (actor.role === 'OWNER' && current.venue_owner_id !== actor.id)) {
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

  const updateRes =
    actor.role === 'OWNER'
      ? await pool.query<{ id: string }>(
          `UPDATE public.bookings b
           SET status = 'CANCELLED',
               expires_at = NULL,
               rejection_reason = $2,
               cancelled_at = now(),
               cancelled_by = $3,
               updated_at = now()
           FROM public.courts c
           JOIN public.venues v ON v.id = c.venue_id
           WHERE b.id = $1
             AND b.court_id = c.id
             AND v.owner_id = $3
             AND b.status = 'PENDING'
             AND b.proof_submitted_at IS NOT NULL
             AND b.expires_at > now()
           RETURNING b.id`,
          [bookingId, trimmedReason, actor.id],
        )
      : await pool.query<{ id: string }>(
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
      venue_owner_id: string;
      db_now: Date;
    }>(
      `SELECT b.status, b.proof_submitted_at, b.expires_at, b.end_at, v.owner_id AS venue_owner_id, now() AS db_now
       FROM public.bookings b
       JOIN public.courts c ON c.id = b.court_id
       JOIN public.venues v ON v.id = c.venue_id
       WHERE b.id = $1`,
      [bookingId],
    );
    const current = checkRes.rows[0];
    if (!current || (actor.role === 'OWNER' && current.venue_owner_id !== actor.id)) {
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
                 AND now() <= b.start_at - (
                   (SELECT s.cancel_cutoff_hours
                    FROM public.courts c
                    JOIN public.venue_settings s ON s.venue_id = c.venue_id
                    WHERE c.id = b.court_id) * interval '1 hour'
                 )
               )
             )
           RETURNING b.id`,
          [bookingId, actor.id],
        )
      : actor.role === 'OWNER'
        ? await pool.query<{ id: string }>(
            `UPDATE public.bookings b
             SET status = 'CANCELLED',
                 expires_at = NULL,
                 cancelled_at = now(),
                 cancelled_by = $2,
                 updated_at = now()
             FROM public.courts c
             JOIN public.venues v ON v.id = c.venue_id
             WHERE b.id = $1
               AND b.court_id = c.id
               AND v.owner_id = $2
               AND (
                 (b.status = 'PENDING' AND b.expires_at > now())
                 OR (b.status = 'CONFIRMED' AND b.end_at > now())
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
      venue_owner_id: string;
      status: BookingStatus;
      start_at: Date;
      end_at: Date;
      expires_at: Date | null;
      cancel_cutoff_hours: number;
      db_now: Date;
    }>(
      `SELECT
         b.user_id,
         v.owner_id AS venue_owner_id,
         b.status,
         b.start_at,
         b.end_at,
         b.expires_at,
         s.cancel_cutoff_hours,
         now() AS db_now
       FROM public.bookings b
       JOIN public.courts c ON c.id = b.court_id
       JOIN public.venues v ON v.id = c.venue_id
       JOIN public.venue_settings s ON s.venue_id = c.venue_id
       WHERE b.id = $1`,
      [bookingId],
    );
    const current = checkRes.rows[0];
    if (
      !current ||
      (actor.role === 'BOOKER' && current.user_id !== actor.id) ||
      (actor.role === 'OWNER' && current.venue_owner_id !== actor.id)
    ) {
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
      const { court, venueOwnerId, settings, dbNow } = await lockCourtVenueAndSettings(
        client,
        input.courtId,
      );
      if (actor.role === 'OWNER' && venueOwnerId !== actor.id) {
        throw new BookingError(404, 'Court not found.');
      }
      if (!court.is_active) {
        throw new BookingError(422, 'This court is inactive and cannot be booked.');
      }

      // Expire overdue PENDING holds on this locked court (sleep/restart-safe; no sweep required).
      await client.query(
        `UPDATE public.bookings
         SET status = 'EXPIRED', updated_at = now()
         WHERE court_id = $1 AND status = 'PENDING' AND expires_at <= now()`,
        [court.id],
      );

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
      const { court, venueOwnerId, settings, dbNow } = await lockCourtVenueAndSettings(
        client,
        input.courtId,
      );
      if (actor.role === 'OWNER' && venueOwnerId !== actor.id) {
        throw new BookingError(404, 'Court not found.');
      }
      if (!court.is_active) {
        throw new BookingError(422, 'This court is inactive and cannot be booked.');
      }

      // Expire overdue PENDING holds on this locked court (sleep/restart-safe; no sweep required).
      await client.query(
        `UPDATE public.bookings
         SET status = 'EXPIRED', updated_at = now()
         WHERE court_id = $1 AND status = 'PENDING' AND expires_at <= now()`,
        [court.id],
      );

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

  const updateRes =
    actor.role === 'OWNER'
      ? await pool.query<{ id: string }>(
          `UPDATE public.bookings b
           SET status = 'NO_SHOW',
               updated_at = now()
           FROM public.courts c
           JOIN public.venues v ON v.id = c.venue_id
           WHERE b.id = $1
             AND b.court_id = c.id
             AND v.owner_id = $2
             AND b.kind IN ('ONLINE', 'WALK_IN')
             AND b.status IN ('CONFIRMED', 'COMPLETED')
             AND now() >= b.start_at + (
               (SELECT s.no_show_grace_min
                FROM public.venue_settings s
                WHERE s.venue_id = c.venue_id) * interval '1 minute'
             )
           RETURNING b.id`,
          [bookingId, actor.id],
        )
      : await pool.query<{ id: string }>(
          `UPDATE public.bookings b
           SET status = 'NO_SHOW',
               updated_at = now()
           WHERE b.id = $1
             AND b.kind IN ('ONLINE', 'WALK_IN')
             AND b.status IN ('CONFIRMED', 'COMPLETED')
             AND now() >= b.start_at + (
               (SELECT s.no_show_grace_min
                FROM public.courts c
                JOIN public.venue_settings s ON s.venue_id = c.venue_id
                WHERE c.id = b.court_id) * interval '1 minute'
             )
           RETURNING b.id`,
          [bookingId],
        );

  if ((updateRes.rowCount ?? 0) !== 1) {
    const checkRes = await pool.query<{
      kind: BookingKind;
      venue_owner_id: string;
      status: BookingStatus;
      start_at: Date;
      end_at: Date;
      expires_at: Date | null;
      no_show_grace_min: number;
      db_now: Date;
    }>(
      `SELECT
         b.kind,
         v.owner_id AS venue_owner_id,
         b.status,
         b.start_at,
         b.end_at,
         b.expires_at,
         s.no_show_grace_min,
         now() AS db_now
       FROM public.bookings b
       JOIN public.courts c ON c.id = b.court_id
       JOIN public.venues v ON v.id = c.venue_id
       JOIN public.venue_settings s ON s.venue_id = c.venue_id
       WHERE b.id = $1`,
      [bookingId],
    );
    const current = checkRes.rows[0];
    if (!current || (actor.role === 'OWNER' && current.venue_owner_id !== actor.id)) {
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
