import type { Pool } from 'pg';
import { withTransaction } from '../../lib/db.js';
import type { Role } from '../auth/types.js';
import {
  BookingError,
  type BookingKind,
  type BookingStatus,
  type CourtRecord,
  type PublicCourtRecord,
} from '../bookings/types.js';
import { resolveActorVenueId } from '../venues/service.js';
import type { CreateCourtInput, PatchCourtInput } from './validation.js';

export interface OwnerCourtRecord extends CourtRecord {
  venue_name: string;
  owner_id: string;
  owner_name: string;
  owner_email: string;
  owner_is_active: boolean;
  future_bookings_count: number;
}

export interface FutureCourtBooking {
  id: string;
  kind: BookingKind;
  status: BookingStatus;
  start_at: Date;
  end_at: Date;
}

export interface UpdateCourtResult {
  court: CourtRecord;
  futureBookings: FutureCourtBooking[];
}

function getPgErrorCode(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

// Public listing: active courts belonging to ACTIVE owners only; zero owner_id/PII.
export async function listActiveCourts(
  pool: Pool,
  venueId?: string,
): Promise<PublicCourtRecord[]> {
  const params: unknown[] = [];
  let venueClause = '';
  if (venueId) {
    params.push(venueId);
    venueClause = `AND c.venue_id = $1`;
  }

  const res = await pool.query<PublicCourtRecord>(
    `SELECT
       c.id,
       c.venue_id,
       v.name AS venue_name,
       v.location AS venue_location,
       c.name,
       c.type,
       c.hourly_rate,
       c.is_active,
       c.sort_order,
       c.created_at
     FROM public.courts c
     JOIN public.venues v ON v.id = c.venue_id
     JOIN public.users u ON u.id = v.owner_id
     WHERE c.is_active = TRUE
       AND u.is_active = TRUE
       ${venueClause}
     ORDER BY v.created_at ASC, c.sort_order ASC, c.created_at ASC`,
    params,
  );
  return res.rows;
}

export async function listAllCourts(
  pool: Pool,
  actor: { id: string; role: Role },
  venueIdFilter?: string,
): Promise<OwnerCourtRecord[]> {
  const params: unknown[] = [];
  const conditions: string[] = [];

  if (actor.role === 'OWNER') {
    // Derive strictly from logged-in user; ignore any client-sent venueIdFilter.
    params.push(actor.id);
    conditions.push(`v.owner_id = $${params.length}`);
  } else if (venueIdFilter) {
    params.push(venueIdFilter);
    conditions.push(`c.venue_id = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const res = await pool.query<OwnerCourtRecord>(
    `SELECT
       c.id,
       c.venue_id,
       v.name AS venue_name,
       c.name,
       c.type,
       c.hourly_rate,
       c.is_active,
       c.sort_order,
       c.created_at,
       v.owner_id,
       u.name AS owner_name,
       u.email AS owner_email,
       u.is_active AS owner_is_active,
       COUNT(b.id)::int AS future_bookings_count
     FROM public.courts c
     JOIN public.venues v ON v.id = c.venue_id
     JOIN public.users u ON u.id = v.owner_id
     LEFT JOIN public.bookings b
       ON b.court_id = c.id
      AND b.end_at > now()
      AND (
        (b.status = 'PENDING' AND b.expires_at > now())
        OR b.status = 'CONFIRMED'
      )
     ${whereClause}
     GROUP BY c.id, v.name, v.created_at, v.owner_id, u.name, u.email, u.is_active
     ORDER BY v.created_at ASC, c.sort_order ASC, c.created_at ASC`,
    params,
  );
  return res.rows;
}

export async function createCourt(
  pool: Pool,
  actor: { id: string; role: Role },
  input: CreateCourtInput,
): Promise<CourtRecord> {
  // OWNER derives venue strictly from actor.id; ADMIN MUST explicitly provide venue_id (422 if missing).
  const venueId = await resolveActorVenueId(pool, actor, input.venue_id, {
    requiredForAdmin: true,
  });

  try {
    const res = await pool.query<CourtRecord>(
      `INSERT INTO public.courts (venue_id, name, type, hourly_rate, is_active, sort_order)
       VALUES ($1, $2, $3, $4, TRUE, $5)
       RETURNING id, venue_id, name, type, hourly_rate, is_active, sort_order, created_at`,
      [venueId, input.name, input.type, input.hourly_rate, input.sort_order],
    );
    return res.rows[0];
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      throw new BookingError(409, 'A court with this name already exists in this venue.');
    }
    throw err;
  }
}

export async function updateCourt(
  pool: Pool,
  courtId: string,
  actor: { id: string; role: Role },
  patch: PatchCourtInput,
): Promise<UpdateCourtResult> {
  try {
    return await withTransaction(pool, async (client) => {
      // Lock the court row (same lock as booking creation) before updating or deactivating.
      const existingRes = await client.query<CourtRecord & { owner_id: string }>(
        `SELECT c.id, c.venue_id, c.name, c.type, c.hourly_rate, c.is_active, c.sort_order, c.created_at, v.owner_id
         FROM public.courts c
         JOIN public.venues v ON v.id = c.venue_id
         WHERE c.id = $1
         FOR UPDATE OF c`,
        [courtId],
      );
      const existing = existingRes.rows[0];
      if (!existing || (actor.role === 'OWNER' && existing.owner_id !== actor.id)) {
        throw new BookingError(404, 'Court not found.');
      }

      const nextName = patch.name ?? existing.name;
      const nextType = patch.type ?? existing.type;
      const nextRate = patch.hourly_rate ?? existing.hourly_rate;
      const nextSortOrder = patch.sort_order ?? existing.sort_order;
      const nextIsActive = patch.is_active ?? existing.is_active;

      const updatedRes = await client.query<CourtRecord>(
        `UPDATE public.courts
         SET name = $2,
             type = $3,
             hourly_rate = $4,
             sort_order = $5,
             is_active = $6
         WHERE id = $1
         RETURNING id, venue_id, name, type, hourly_rate, is_active, sort_order, created_at`,
        [courtId, nextName, nextType, nextRate, nextSortOrder, nextIsActive],
      );
      const court = updatedRes.rows[0];

      let futureBookings: FutureCourtBooking[] = [];
      if (!court.is_active) {
        const fbRes = await client.query<FutureCourtBooking>(
          `SELECT id, kind, status, start_at, end_at
           FROM public.bookings
           WHERE court_id = $1
             AND end_at > now()
             AND (
               (status = 'PENDING' AND expires_at > now())
               OR status = 'CONFIRMED'
             )
           ORDER BY start_at ASC`,
          [courtId],
        );
        futureBookings = fbRes.rows;
      }

      return { court, futureBookings };
    });
  } catch (err) {
    if (err instanceof BookingError) {
      throw err;
    }
    if (getPgErrorCode(err) === '23505') {
      throw new BookingError(409, 'A court with this name already exists in this venue.');
    }
    throw err;
  }
}
