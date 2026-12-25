import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../lib/db.js';
import { addDaysToDateString, venueDateHourToUtc } from '../../lib/time.js';
import type { Role } from '../auth/types.js';
import { insertBookingAuditLogs, sanitizeAuditReason } from './audit.js';
import {
  canCancelBooking,
  canCancelBookingGroup,
  canMarkNoShow,
  formatBlockRangeInVenueTz,
  getEffectiveBookingStatus,
  normalizeAndValidateOnlineBlocks,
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
  booking_group_id: string | null;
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
  booking_group_id: string | null;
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
    booking_group_id: row.booking_group_id,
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
  id, booking_group_id, court_id, user_id, kind, status, start_at, end_at, total_price,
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

  const rawBlocks =
    Array.isArray(input.blocks) && input.blocks.length > 0
      ? input.blocks.map((b, idx) => ({
          startAt: parseTimestamp(b.startAt, `Block ${idx + 1} start time`),
          endAt: parseTimestamp(b.endAt, `Block ${idx + 1} end time`),
        }))
      : input.startAt !== undefined && input.endAt !== undefined
        ? [
            {
              startAt: parseTimestamp(input.startAt, 'Start time'),
              endAt: parseTimestamp(input.endAt, 'End time'),
            },
          ]
        : [];
  if (rawBlocks.length === 0) {
    throw new BookingError(422, 'Provide at least one booking time block.');
  }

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

      const { court, ownerIsActive, settings, dbNow } = await lockCourtVenueAndSettings(
        client,
        input.courtId,
      );

      // Normalize (sort, reject overlaps, merge touching blocks) BEFORE checking idempotency replay.
      const normalized = normalizeAndValidateOnlineBlocks({
        blocks: rawBlocks,
        dbNow,
        settings,
      });

      if (idempotencyKey) {
        const existingRes = await client.query<BookingRecord>(
          `SELECT ${BOOKING_COLUMNS}
           FROM public.bookings
           WHERE user_id = $1 AND idempotency_key = $2`,
          [actor.id, idempotencyKey],
        );
        const existing = existingRes.rows[0];
        if (existing) {
          const groupRows = existing.booking_group_id
            ? (
                await client.query<BookingRecord>(
                  `SELECT ${BOOKING_COLUMNS}
                   FROM public.bookings
                   WHERE booking_group_id = $1
                   ORDER BY start_at ASC`,
                  [existing.booking_group_id],
                )
              ).rows
            : [existing];

          const sameDetails =
            groupRows.length === normalized.blocks.length &&
            groupRows.every(
              (row, idx) =>
                row.court_id === input.courtId &&
                row.start_at.getTime() === normalized.blocks[idx].startAt.getTime() &&
                row.end_at.getTime() === normalized.blocks[idx].endAt.getTime(),
            );
          if (sameDetails) {
            return {
              booking: groupRows[0],
              bookings: groupRows,
              bookingGroupId: existing.booking_group_id,
              replayed: true,
            };
          }
          throw new BookingError(
            422,
            'Idempotency key was already used with different booking details.',
          );
        }
      }

      if (!court.is_active) {
        throw new BookingError(422, 'This court is inactive and cannot be booked.');
      }
      if (!ownerIsActive) {
        throw new BookingError(422, 'This venue is currently unavailable for booking.');
      }

      // Expire overdue PENDING holds on this locked court (sleep/restart-safe; no sweep required).
      await expireCourtOverdueHolds(client, court.id, court.venue_id);

      // Count active PENDING holds PER VENUE; a split-hour group counts as ONE hold.
      if (settings.proof_required) {
        const pendingRes = await client.query<{ count: number }>(
          `SELECT COUNT(DISTINCT COALESCE(b.booking_group_id, b.id))::int AS count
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

      // Pre-check each block while holding the court lock so the 409 names the conflicting block.
      for (const block of normalized.blocks) {
        const conflictRes = await client.query<{ id: string }>(
          `SELECT id
           FROM public.bookings
           WHERE court_id = $1
             AND status IN ('PENDING', 'CONFIRMED', 'COMPLETED')
             AND start_at < $3
             AND end_at > $2
           LIMIT 1`,
          [court.id, block.startAt, block.endAt],
        );
        if (conflictRes.rows.length > 0) {
          throw new BookingError(
            409,
            `Selected time slot ${formatBlockRangeInVenueTz(block.startAt, block.endAt, settings.timezone)} is already taken.`,
          );
        }
      }

      const status = settings.proof_required ? 'PENDING' : 'CONFIRMED';
      const bookingGroupId = normalized.blocks.length > 1 ? randomUUID() : null;
      const expiryRes =
        status === 'PENDING'
          ? await client.query<{ expires_at: Date }>(
              `SELECT now() + ($1 * interval '1 minute') AS expires_at`,
              [settings.hold_minutes],
            )
          : null;
      const sharedExpiresAt = expiryRes?.rows[0]?.expires_at ?? null;

      const insertedRows: BookingRecord[] = [];
      for (let i = 0; i < normalized.blocks.length; i += 1) {
        const block = normalized.blocks[i];
        const totalPrice = court.hourly_rate * block.hours;
        const rowIdempotencyKey = i === 0 ? idempotencyKey : null;
        const insertRes = await client.query<BookingRecord>(
          `INSERT INTO public.bookings (
             booking_group_id, court_id, user_id, kind, status, start_at, end_at,
             total_price, expires_at, idempotency_key, created_by
           )
           VALUES ($1, $2, $3, 'ONLINE', $4, $5, $6, $7, $8, $9, $3)
           RETURNING ${BOOKING_COLUMNS}`,
          [
            bookingGroupId,
            court.id,
            actor.id,
            status,
            block.startAt,
            block.endAt,
            totalPrice,
            sharedExpiresAt,
            rowIdempotencyKey,
          ],
        );
        insertedRows.push(insertRes.rows[0]);
      }

      await insertBookingAuditLogs(
        client,
        insertedRows.map((row) => ({
          bookingId: row.id,
          bookingGroupId: row.booking_group_id,
          venueId: court.venue_id,
          actorUserId: actor.id,
          actorRole: 'BOOKER',
          action: 'CREATED',
          fromStatus: null,
          toStatus: row.status,
          reason: null,
        })),
      );

      return {
        booking: insertedRows[0],
        bookings: insertedRows,
        bookingGroupId,
        replayed: false,
      };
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
  bookings: SafeBookingView[];
  booking_group_id: string | null;
  group_total_price: number;
  group_total_hours: number;
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  server_now: string;
}

const JOINED_BOOKING_SELECT = `
  b.id,
  b.booking_group_id,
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
`;

function computeHoursBetween(startIso: string, endIso: string): number {
  return Math.max(0, (Date.parse(endIso) - Date.parse(startIso)) / 3_600_000);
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
    `SELECT ${JOINED_BOOKING_SELECT}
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

  // For grouped bookings, compute booker can_cancel against the earliest block's start_at.
  const groupMap = new Map<string, JoinedBookingRow[]>();
  for (const row of rowsRes.rows) {
    if (row.booking_group_id) {
      const list = groupMap.get(row.booking_group_id) ?? [];
      list.push(row);
      groupMap.set(row.booking_group_id, list);
    }
  }
  const groupCanCancel = new Map<string, boolean>();
  for (const [groupId, items] of groupMap.entries()) {
    const sorted = [...items].sort((a, b) => a.start_at.getTime() - b.start_at.getTime());
    groupCanCancel.set(
      groupId,
      canCancelBookingGroup(
        sorted[0].start_at,
        sorted,
        'BOOKER',
        sorted[0].db_now,
        sorted[0].cancel_cutoff_hours,
      ),
    );
  }

  return {
    bookings: rowsRes.rows.map((row) => {
      const view = toSafeBookingView(row, row.db_now, 'BOOKER', row.cancel_cutoff_hours, false);
      if (row.booking_group_id && groupCanCancel.has(row.booking_group_id)) {
        view.can_cancel = groupCanCancel.get(row.booking_group_id)!;
      }
      return view;
    }),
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
    `SELECT ${JOINED_BOOKING_SELECT}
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

  const groupRows = row.booking_group_id
    ? (
        await pool.query<JoinedBookingRow>(
          `SELECT ${JOINED_BOOKING_SELECT}
           FROM public.bookings b
           JOIN public.courts c ON c.id = b.court_id
           JOIN public.venues v ON v.id = c.venue_id
           JOIN public.venue_settings s ON s.venue_id = c.venue_id
           WHERE b.booking_group_id = $1
           ORDER BY b.start_at ASC`,
          [row.booking_group_id],
        )
      ).rows
    : [row];

  const groupCanCancel =
    row.booking_group_id && actor.role === 'BOOKER'
      ? canCancelBookingGroup(
          groupRows[0].start_at,
          groupRows,
          actor.role,
          row.db_now,
          row.cancel_cutoff_hours,
        )
      : null;

  const bookingViews = groupRows.map((gRow) => {
    const view = toSafeBookingView(gRow, row.db_now, actor.role, gRow.cancel_cutoff_hours, true);
    if (groupCanCancel !== null) {
      view.can_cancel = groupCanCancel;
    }
    return view;
  });

  const primaryView = bookingViews.find((v) => v.id === row.id) ?? bookingViews[0];
  const groupTotalPrice = bookingViews.reduce((sum, v) => sum + v.total_price, 0);
  const groupTotalHours = bookingViews.reduce(
    (sum, v) => sum + computeHoursBetween(v.start_at, v.end_at),
    0,
  );

  return {
    booking: primaryView,
    bookings: bookingViews,
    booking_group_id: row.booking_group_id,
    group_total_price: groupTotalPrice,
    group_total_hours: groupTotalHours,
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
       b.booking_group_id,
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

  await withTransaction(pool, async (client) => {
    const targetRes = await client.query<{
      id: string;
      booking_group_id: string | null;
      venue_id: string;
      venue_owner_id: string;
    }>(
      `SELECT b.id, b.booking_group_id, c.venue_id, v.owner_id AS venue_owner_id
       FROM public.bookings b
       JOIN public.courts c ON c.id = b.court_id
       JOIN public.venues v ON v.id = c.venue_id
       WHERE b.id = $1`,
      [bookingId],
    );
    const target = targetRes.rows[0];
    if (!target || (actor.role === 'OWNER' && target.venue_owner_id !== actor.id)) {
      throw new BookingError(404, 'Booking not found.');
    }

    const lockedRes = target.booking_group_id
      ? await client.query<{
          id: string;
          status: BookingStatus;
          proof_submitted_at: Date | null;
          expires_at: Date | null;
          end_at: Date;
          db_now: Date;
        }>(
          `SELECT id, status, proof_submitted_at, expires_at, end_at, now() AS db_now
           FROM public.bookings
           WHERE booking_group_id = $1
           ORDER BY start_at ASC
           FOR UPDATE`,
          [target.booking_group_id],
        )
      : await client.query<{
          id: string;
          status: BookingStatus;
          proof_submitted_at: Date | null;
          expires_at: Date | null;
          end_at: Date;
          db_now: Date;
        }>(
          `SELECT id, status, proof_submitted_at, expires_at, end_at, now() AS db_now
           FROM public.bookings
           WHERE id = $1
           FOR UPDATE`,
          [target.id],
        );

    const rows = lockedRes.rows;
    if (rows.length === 0) {
      throw new BookingError(404, 'Booking not found.');
    }

    for (const current of rows) {
      const effective = getEffectiveBookingStatus(current, current.db_now);
      if (effective === 'EXPIRED') {
        throw new BookingError(410, 'This booking hold or review window has expired.');
      }
      if (effective === 'PENDING' && current.proof_submitted_at === null) {
        throw new BookingError(409, 'Payment proof has not been submitted yet.');
      }
      if (effective !== 'PENDING') {
        throw new BookingError(409, `Booking cannot be approved while in status ${effective}.`);
      }
    }

    const ids = rows.map((r) => r.id);
    await client.query(
      `UPDATE public.bookings
       SET status = 'CONFIRMED',
           expires_at = NULL,
           updated_at = now()
       WHERE id = ANY($1::uuid[])`,
      [ids],
    );

    await insertBookingAuditLogs(
      client,
      rows.map((r) => ({
        bookingId: r.id,
        bookingGroupId: target.booking_group_id,
        venueId: target.venue_id,
        actorUserId: actor.id,
        actorRole: actor.role,
        action: 'APPROVED',
        fromStatus: 'PENDING',
        toStatus: 'CONFIRMED',
        reason: null,
      })),
    );
  });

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

  const trimmedReason = sanitizeAuditReason(reason);
  if (!trimmedReason) {
    throw new BookingError(422, 'Rejection reason is required.');
  }

  await withTransaction(pool, async (client) => {
    const targetRes = await client.query<{
      id: string;
      booking_group_id: string | null;
      venue_id: string;
      venue_owner_id: string;
    }>(
      `SELECT b.id, b.booking_group_id, c.venue_id, v.owner_id AS venue_owner_id
       FROM public.bookings b
       JOIN public.courts c ON c.id = b.court_id
       JOIN public.venues v ON v.id = c.venue_id
       WHERE b.id = $1`,
      [bookingId],
    );
    const target = targetRes.rows[0];
    if (!target || (actor.role === 'OWNER' && target.venue_owner_id !== actor.id)) {
      throw new BookingError(404, 'Booking not found.');
    }

    const lockedRes = target.booking_group_id
      ? await client.query<{
          id: string;
          status: BookingStatus;
          proof_submitted_at: Date | null;
          expires_at: Date | null;
          end_at: Date;
          db_now: Date;
        }>(
          `SELECT id, status, proof_submitted_at, expires_at, end_at, now() AS db_now
           FROM public.bookings
           WHERE booking_group_id = $1
           ORDER BY start_at ASC
           FOR UPDATE`,
          [target.booking_group_id],
        )
      : await client.query<{
          id: string;
          status: BookingStatus;
          proof_submitted_at: Date | null;
          expires_at: Date | null;
          end_at: Date;
          db_now: Date;
        }>(
          `SELECT id, status, proof_submitted_at, expires_at, end_at, now() AS db_now
           FROM public.bookings
           WHERE id = $1
           FOR UPDATE`,
          [target.id],
        );

    const rows = lockedRes.rows;
    if (rows.length === 0) {
      throw new BookingError(404, 'Booking not found.');
    }

    for (const current of rows) {
      const effective = getEffectiveBookingStatus(current, current.db_now);
      if (effective === 'EXPIRED') {
        throw new BookingError(410, 'This booking hold or review window has expired.');
      }
      if (effective === 'PENDING' && current.proof_submitted_at === null) {
        throw new BookingError(409, 'Payment proof has not been submitted yet.');
      }
      if (effective !== 'PENDING') {
        throw new BookingError(409, `Booking cannot be rejected while in status ${effective}.`);
      }
    }

    const ids = rows.map((r) => r.id);
    await client.query(
      `UPDATE public.bookings
       SET status = 'CANCELLED',
           expires_at = NULL,
           rejection_reason = $2,
           cancelled_at = now(),
           cancelled_by = $3,
           updated_at = now()
       WHERE id = ANY($1::uuid[])`,
      [ids, trimmedReason, actor.id],
    );

    await insertBookingAuditLogs(
      client,
      rows.map((r) => ({
        bookingId: r.id,
        bookingGroupId: target.booking_group_id,
        venueId: target.venue_id,
        actorUserId: actor.id,
        actorRole: actor.role,
        action: 'REJECTED',
        fromStatus: 'PENDING',
        toStatus: 'CANCELLED',
        reason: trimmedReason,
      })),
    );
  });

  return await getBookingById(pool, bookingId, actor);
}

export async function cancelBooking(
  pool: Pool,
  bookingId: string,
  actor: { id: string; role: Role },
  reason: string,
): Promise<BookingDetailResult> {
  const trimmedReason = sanitizeAuditReason(reason);
  if (!trimmedReason) {
    throw new BookingError(422, 'Cancellation reason is required.');
  }

  await withTransaction(pool, async (client) => {
    const targetRes = await client.query<{
      id: string;
      booking_group_id: string | null;
      venue_id: string;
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
         b.id,
         b.booking_group_id,
         c.venue_id,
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
    const target = targetRes.rows[0];
    if (
      !target ||
      (actor.role === 'BOOKER' && target.user_id !== actor.id) ||
      (actor.role === 'OWNER' && target.venue_owner_id !== actor.id)
    ) {
      throw new BookingError(404, 'Booking not found.');
    }

    const effectiveTarget = getEffectiveBookingStatus(target, target.db_now);
    const cancelWholeGroup =
      target.booking_group_id !== null &&
      (actor.role === 'BOOKER' || effectiveTarget === 'PENDING');

    const lockedRes = cancelWholeGroup
      ? await client.query<{
          id: string;
          status: BookingStatus;
          start_at: Date;
          end_at: Date;
          expires_at: Date | null;
          db_now: Date;
        }>(
          `SELECT id, status, start_at, end_at, expires_at, now() AS db_now
           FROM public.bookings
           WHERE booking_group_id = $1
           ORDER BY start_at ASC
           FOR UPDATE`,
          [target.booking_group_id],
        )
      : await client.query<{
          id: string;
          status: BookingStatus;
          start_at: Date;
          end_at: Date;
          expires_at: Date | null;
          db_now: Date;
        }>(
          `SELECT id, status, start_at, end_at, expires_at, now() AS db_now
           FROM public.bookings
           WHERE id = $1
           FOR UPDATE`,
          [target.id],
        );

    const rows = lockedRes.rows;
    if (rows.length === 0) {
      throw new BookingError(404, 'Booking not found.');
    }

    const earliestStartAt = rows[0].start_at;
    const dbNow = rows[0].db_now;
    const priorStatuses = new Map<string, BookingStatus>();

    for (const current of rows) {
      const effective = getEffectiveBookingStatus(current, dbNow);
      if (effective === 'PENDING') {
        priorStatuses.set(current.id, 'PENDING');
        continue;
      }
      if (effective === 'CONFIRMED') {
        if (
          actor.role === 'BOOKER' &&
          dbNow.getTime() >
            earliestStartAt.getTime() - target.cancel_cutoff_hours * 60 * 60 * 1000
        ) {
          throw new BookingError(
            422,
            `Bookings can only be cancelled at least ${target.cancel_cutoff_hours} hours before start time.`,
          );
        }
        priorStatuses.set(current.id, 'CONFIRMED');
        continue;
      }
      throw new BookingError(
        409,
        `Booking is already ${effective.toLowerCase()} and cannot be cancelled.`,
      );
    }

    const ids = rows.map((r) => r.id);
    await client.query(
      `UPDATE public.bookings
       SET status = 'CANCELLED',
           expires_at = NULL,
           cancelled_at = now(),
           cancelled_by = $2,
           updated_at = now()
       WHERE id = ANY($1::uuid[])`,
      [ids, actor.id],
    );

    await insertBookingAuditLogs(
      client,
      rows.map((r) => ({
        bookingId: r.id,
        bookingGroupId: target.booking_group_id,
        venueId: target.venue_id,
        actorUserId: actor.id,
        actorRole: actor.role,
        action: 'CANCELLED',
        fromStatus: priorStatuses.get(r.id) ?? r.status,
        toStatus: 'CANCELLED',
        reason: trimmedReason,
      })),
    );
  });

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
      await expireCourtOverdueHolds(client, court.id, court.venue_id);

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
      const createdId = insertRes.rows[0].id;
      await insertBookingAuditLogs(client, [
        {
          bookingId: createdId,
          bookingGroupId: null,
          venueId: court.venue_id,
          actorUserId: actor.id,
          actorRole: actor.role,
          action: 'CREATED',
          fromStatus: null,
          toStatus: 'CONFIRMED',
          reason: null,
        },
      ]);
      return createdId;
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
      await expireCourtOverdueHolds(client, court.id, court.venue_id);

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
      const createdId = insertRes.rows[0].id;
      await insertBookingAuditLogs(client, [
        {
          bookingId: createdId,
          bookingGroupId: null,
          venueId: court.venue_id,
          actorUserId: actor.id,
          actorRole: actor.role,
          action: 'CREATED',
          fromStatus: null,
          toStatus: 'CONFIRMED',
          reason: note,
        },
      ]);
      return createdId;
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

  await withTransaction(pool, async (client) => {
    const checkRes = await client.query<{
      id: string;
      booking_group_id: string | null;
      venue_id: string;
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
         b.id,
         b.booking_group_id,
         c.venue_id,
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
       WHERE b.id = $1
       FOR UPDATE OF b`,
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
    const graceCutoffMs = current.start_at.getTime() + current.no_show_grace_min * 60_000;
    if (current.db_now.getTime() < graceCutoffMs) {
      throw new BookingError(
        422,
        `No-show can only be marked at least ${current.no_show_grace_min} minutes after booking start.`,
      );
    }

    await client.query(
      `UPDATE public.bookings
       SET status = 'NO_SHOW',
           updated_at = now()
       WHERE id = $1`,
      [current.id],
    );

    await insertBookingAuditLogs(client, [
      {
        bookingId: current.id,
        bookingGroupId: current.booking_group_id,
        venueId: current.venue_id,
        actorUserId: actor.id,
        actorRole: actor.role,
        action: 'NO_SHOW',
        fromStatus: effective,
        toStatus: 'NO_SHOW',
        reason: null,
      },
    ]);
  });

  return await getBookingById(pool, bookingId, actor);
}

async function expireCourtOverdueHolds(
  client: PoolClient,
  courtId: string,
  venueId: string,
): Promise<void> {
  const expiredRes = await client.query<{ id: string; booking_group_id: string | null }>(
    `UPDATE public.bookings
     SET status = 'EXPIRED', updated_at = now()
     WHERE court_id = $1 AND status = 'PENDING' AND expires_at <= now()
     RETURNING id, booking_group_id`,
    [courtId],
  );
  if (expiredRes.rows.length === 0) return;

  await insertBookingAuditLogs(
    client,
    expiredRes.rows.map((row) => ({
      bookingId: row.id,
      bookingGroupId: row.booking_group_id,
      venueId,
      actorUserId: null,
      actorRole: 'SYSTEM',
      action: 'EXPIRED',
      fromStatus: 'PENDING',
      toStatus: 'EXPIRED',
      reason: null,
    })),
  );
}

export async function runBookingMaintenanceSweep(
  pool: Pool,
): Promise<{ expiredCount: number; completedCount: number }> {
  return await withTransaction(pool, async (client) => {
    const expiredRes = await client.query<{
      id: string;
      booking_group_id: string | null;
      venue_id: string;
    }>(
      `UPDATE public.bookings b
       SET status = 'EXPIRED', updated_at = now()
       FROM public.courts c
       WHERE b.court_id = c.id
         AND b.status = 'PENDING'
         AND b.expires_at <= now()
       RETURNING b.id, b.booking_group_id, c.venue_id`,
    );

    if (expiredRes.rows.length > 0) {
      await insertBookingAuditLogs(
        client,
        expiredRes.rows.map((row) => ({
          bookingId: row.id,
          bookingGroupId: row.booking_group_id,
          venueId: row.venue_id,
          actorUserId: null,
          actorRole: 'SYSTEM',
          action: 'EXPIRED',
          fromStatus: 'PENDING',
          toStatus: 'EXPIRED',
          reason: null,
        })),
      );
    }

    const completedRes = await client.query<{
      id: string;
      booking_group_id: string | null;
      venue_id: string;
    }>(
      `UPDATE public.bookings b
       SET status = 'COMPLETED', updated_at = now()
       FROM public.courts c
       WHERE b.court_id = c.id
         AND b.status = 'CONFIRMED'
         AND b.end_at <= now()
       RETURNING b.id, b.booking_group_id, c.venue_id`,
    );

    if (completedRes.rows.length > 0) {
      await insertBookingAuditLogs(
        client,
        completedRes.rows.map((row) => ({
          bookingId: row.id,
          bookingGroupId: row.booking_group_id,
          venueId: row.venue_id,
          actorUserId: null,
          actorRole: 'SYSTEM',
          action: 'COMPLETED',
          fromStatus: 'CONFIRMED',
          toStatus: 'COMPLETED',
          reason: null,
        })),
      );
    }

    return {
      expiredCount: expiredRes.rows.length,
      completedCount: completedRes.rows.length,
    };
  });
}
