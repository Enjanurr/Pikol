import type { Pool, PoolClient } from 'pg';
import type { Role } from '../auth/types.js';
import { BookingError, type BookingStatus } from './types.js';

export type AuditActorRole = 'BOOKER' | 'OWNER' | 'ADMIN' | 'SYSTEM';

export type BookingAuditAction =
  | 'CREATED'
  | 'PROOF_UPLOADED'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'NO_SHOW'
  | 'COMPLETED'
  | 'PROOF_VIEWED';

export interface AuditLogInsertInput {
  bookingId: string;
  bookingGroupId: string | null;
  venueId: string;
  actorUserId: string | null;
  actorRole: AuditActorRole;
  action: BookingAuditAction;
  fromStatus: BookingStatus | null;
  toStatus: BookingStatus;
  reason?: string | null;
}

export interface SafeBookingAuditEntry {
  id: string;
  created_at: string;
  booking_id: string;
  booking_group_id: string | null;
  venue_id: string;
  actor_role: AuditActorRole;
  action: BookingAuditAction;
  from_status: BookingStatus | null;
  to_status: BookingStatus;
  reason: string | null;
}

export interface BookingHistoryResponse {
  booking_id: string;
  booking_group_id: string | null;
  timezone: string;
  entries: SafeBookingAuditEntry[];
}

export const MAX_AUDIT_REASON_LENGTH = 500;

export function sanitizeAuditReason(reason: string | null | undefined): string | null {
  if (reason === null || reason === undefined) return null;
  const trimmed = reason.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MAX_AUDIT_REASON_LENGTH) {
    throw new BookingError(422, `Reason must be at most ${MAX_AUDIT_REASON_LENGTH} characters.`);
  }
  return trimmed;
}

export async function insertBookingAuditLogs(
  client: PoolClient,
  entries: ReadonlyArray<AuditLogInsertInput>,
): Promise<void> {
  if (entries.length === 0) return;

  const valuesSql: string[] = [];
  const params: unknown[] = [];

  for (const entry of entries) {
    const cleanReason = sanitizeAuditReason(entry.reason);
    const base = params.length;
    valuesSql.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9})`,
    );
    params.push(
      entry.bookingId,
      entry.bookingGroupId,
      entry.venueId,
      entry.actorUserId,
      entry.actorRole,
      entry.action,
      entry.fromStatus,
      entry.toStatus,
      cleanReason,
    );
  }

  await client.query(
    `INSERT INTO public.booking_audit_logs (
       booking_id, booking_group_id, venue_id, actor_user_id, actor_role,
       action, from_status, to_status, reason
     )
     VALUES ${valuesSql.join(', ')}`,
    params,
  );
}

export async function getBookingHistory(
  pool: Pool,
  bookingId: string,
  actor: { id: string; role: Role },
): Promise<BookingHistoryResponse> {
  const targetRes = await pool.query<{
    id: string;
    booking_group_id: string | null;
    user_id: string | null;
    venue_owner_id: string;
    timezone: string;
  }>(
    `SELECT
       b.id,
       b.booking_group_id,
       b.user_id,
       v.owner_id AS venue_owner_id,
       s.timezone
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

  const hideProofViews = actor.role === 'BOOKER';
  const whereClause = target.booking_group_id
    ? `booking_group_id = $1`
    : `booking_id = $1`;
  const scopeId = target.booking_group_id ?? target.id;
  const visibilityClause = hideProofViews ? `AND action <> 'PROOF_VIEWED'` : '';

  const rowsRes = await pool.query<{
    id: string;
    created_at: Date;
    booking_id: string;
    booking_group_id: string | null;
    venue_id: string;
    actor_role: AuditActorRole;
    action: BookingAuditAction;
    from_status: BookingStatus | null;
    to_status: BookingStatus;
    reason: string | null;
  }>(
    `SELECT
       id,
       created_at,
       booking_id,
       booking_group_id,
       venue_id,
       actor_role,
       action,
       from_status,
       to_status,
       reason
     FROM public.booking_audit_logs
     WHERE ${whereClause}
       ${visibilityClause}
     ORDER BY created_at ASC, id ASC`,
    [scopeId],
  );

  return {
    booking_id: target.id,
    booking_group_id: target.booking_group_id,
    timezone: target.timezone,
    entries: rowsRes.rows.map((row) => ({
      id: row.id,
      created_at: row.created_at.toISOString(),
      booking_id: row.booking_id,
      booking_group_id: row.booking_group_id,
      venue_id: row.venue_id,
      actor_role: row.actor_role,
      action: row.action,
      from_status: row.from_status,
      to_status: row.to_status,
      reason: row.reason,
    })),
  };
}
