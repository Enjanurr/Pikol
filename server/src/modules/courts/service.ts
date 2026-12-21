import type { Pool } from 'pg';
import { withTransaction } from '../../lib/db.js';
import {
  BookingError,
  type BookingKind,
  type BookingStatus,
  type CourtRecord,
} from '../bookings/types.js';
import type { CreateCourtInput, PatchCourtInput } from './validation.js';

export interface OwnerCourtRecord extends CourtRecord {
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

export async function listActiveCourts(pool: Pool): Promise<CourtRecord[]> {
  const res = await pool.query<CourtRecord>(
    `SELECT id, name, type, hourly_rate, is_active, sort_order, created_at
     FROM public.courts
     WHERE is_active = TRUE
     ORDER BY sort_order ASC, created_at ASC`,
  );
  return res.rows;
}

export async function listAllCourts(pool: Pool): Promise<OwnerCourtRecord[]> {
  const res = await pool.query<OwnerCourtRecord>(
    `SELECT
       c.id,
       c.name,
       c.type,
       c.hourly_rate,
       c.is_active,
       c.sort_order,
       c.created_at,
       COUNT(b.id)::int AS future_bookings_count
     FROM public.courts c
     LEFT JOIN public.bookings b
       ON b.court_id = c.id
      AND b.end_at > now()
      AND (
        (b.status = 'PENDING' AND b.expires_at > now())
        OR b.status = 'CONFIRMED'
      )
     GROUP BY c.id
     ORDER BY c.sort_order ASC, c.created_at ASC`,
  );
  return res.rows;
}

export async function createCourt(pool: Pool, input: CreateCourtInput): Promise<CourtRecord> {
  try {
    const res = await pool.query<CourtRecord>(
      `INSERT INTO public.courts (name, type, hourly_rate, is_active, sort_order)
       VALUES ($1, $2, $3, TRUE, $4)
       RETURNING id, name, type, hourly_rate, is_active, sort_order, created_at`,
      [input.name, input.type, input.hourly_rate, input.sort_order],
    );
    return res.rows[0];
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      throw new BookingError(409, 'A court with this name already exists.');
    }
    throw err;
  }
}

export async function updateCourt(
  pool: Pool,
  courtId: string,
  patch: PatchCourtInput,
): Promise<UpdateCourtResult> {
  try {
    return await withTransaction(pool, async (client) => {
      // Lock the court row (same lock as booking creation) before updating or deactivating.
      const existingRes = await client.query<CourtRecord>(
        `SELECT id, name, type, hourly_rate, is_active, sort_order, created_at
         FROM public.courts
         WHERE id = $1
         FOR UPDATE`,
        [courtId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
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
         RETURNING id, name, type, hourly_rate, is_active, sort_order, created_at`,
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
      throw new BookingError(409, 'A court with this name already exists.');
    }
    throw err;
  }
}
