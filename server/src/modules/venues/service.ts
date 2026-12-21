import type { Pool } from 'pg';
import { withTransaction } from '../../lib/db.js';
import type { Role } from '../auth/types.js';
import { BookingError, type VenueRecord } from '../bookings/types.js';
import type { PatchVenueInput } from './validation.js';

export interface PublicVenueView {
  id: string;
  name: string;
  location: string;
  active_courts_count: number;
  min_hourly_rate: number | null;
  max_hourly_rate: number | null;
  timezone: string;
  open_time: string;
  close_time: string;
  currency: string;
}

export interface ManagedVenueView {
  id: string;
  owner_id: string;
  owner_name: string;
  owner_email: string;
  owner_is_active: boolean;
  name: string;
  location: string;
  payment_instructions: string | null;
  active_courts_count: number;
  total_courts_count: number;
  min_hourly_rate: number | null;
  max_hourly_rate: number | null;
  created_at: string;
  updated_at: string;
}

export async function resolveActorVenueId(
  pool: Pool,
  actor: { id: string; role: Role },
  requestedVenueId: string | undefined,
  options: { requiredForAdmin: boolean; strictPathParam?: boolean },
): Promise<string> {
  if (actor.role === 'OWNER') {
    const ownRes = await pool.query<{ id: string }>(
      `SELECT id FROM public.venues WHERE owner_id = $1`,
      [actor.id],
    );
    const ownVenueId = ownRes.rows[0]?.id;
    if (!ownVenueId) {
      throw new BookingError(404, 'Venue not found.');
    }
    if (options.strictPathParam && requestedVenueId && requestedVenueId !== ownVenueId) {
      throw new BookingError(404, 'Venue not found.');
    }
    return ownVenueId;
  }

  // ADMIN must explicitly specify a venue on every write — never default to the first venue.
  if (!requestedVenueId) {
    if (options.requiredForAdmin) {
      throw new BookingError(422, 'venue_id is required for admin writes.');
    }
    const firstRes = await pool.query<{ id: string }>(
      `SELECT id FROM public.venues ORDER BY created_at ASC, id ASC LIMIT 1`,
    );
    const firstId = firstRes.rows[0]?.id;
    if (!firstId) {
      throw new BookingError(404, 'No venues found.');
    }
    return firstId;
  }

  const checkRes = await pool.query<{ id: string }>(
    `SELECT id FROM public.venues WHERE id = $1`,
    [requestedVenueId],
  );
  if (!checkRes.rows[0]) {
    throw new BookingError(404, 'Venue not found.');
  }
  return checkRes.rows[0].id;
}

// Public listing: hides disabled owners' venues and exposes zero owner_id/PII.
export async function listPublicVenues(pool: Pool): Promise<PublicVenueView[]> {
  const res = await pool.query<{
    id: string;
    name: string;
    location: string;
    active_courts_count: number;
    min_hourly_rate: number | null;
    max_hourly_rate: number | null;
    timezone: string;
    open_time: string;
    close_time: string;
    currency: string;
  }>(
    `SELECT
       v.id,
       v.name,
       v.location,
       COUNT(c.id) FILTER (WHERE c.is_active = TRUE)::int AS active_courts_count,
       MIN(c.hourly_rate) FILTER (WHERE c.is_active = TRUE)::int AS min_hourly_rate,
       MAX(c.hourly_rate) FILTER (WHERE c.is_active = TRUE)::int AS max_hourly_rate,
       s.timezone,
       s.open_time,
       s.close_time,
       s.currency
     FROM public.venues v
     JOIN public.users u ON u.id = v.owner_id
     JOIN public.venue_settings s ON s.venue_id = v.id
     LEFT JOIN public.courts c ON c.venue_id = v.id
     WHERE u.is_active = TRUE
     GROUP BY v.id, s.timezone, s.open_time, s.close_time, s.currency
     ORDER BY v.created_at ASC, v.name ASC`,
  );
  return res.rows;
}

export async function listManagedVenues(
  pool: Pool,
  actor: { id: string; role: Role },
): Promise<ManagedVenueView[]> {
  const params: unknown[] = [];
  const whereClause = actor.role === 'OWNER' ? 'WHERE v.owner_id = $1' : '';
  if (actor.role === 'OWNER') {
    params.push(actor.id);
  }

  const res = await pool.query<{
    id: string;
    owner_id: string;
    owner_name: string;
    owner_email: string;
    owner_is_active: boolean;
    name: string;
    location: string;
    payment_instructions: string | null;
    active_courts_count: number;
    total_courts_count: number;
    min_hourly_rate: number | null;
    max_hourly_rate: number | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
       v.id,
       v.owner_id,
       u.name AS owner_name,
       u.email AS owner_email,
       u.is_active AS owner_is_active,
       v.name,
       v.location,
       v.payment_instructions,
       COUNT(c.id) FILTER (WHERE c.is_active = TRUE)::int AS active_courts_count,
       COUNT(c.id)::int AS total_courts_count,
       MIN(c.hourly_rate) FILTER (WHERE c.is_active = TRUE)::int AS min_hourly_rate,
       MAX(c.hourly_rate) FILTER (WHERE c.is_active = TRUE)::int AS max_hourly_rate,
       v.created_at,
       v.updated_at
     FROM public.venues v
     JOIN public.users u ON u.id = v.owner_id
     LEFT JOIN public.courts c ON c.venue_id = v.id
     ${whereClause}
     GROUP BY v.id, u.name, u.email, u.is_active
     ORDER BY v.created_at ASC, v.name ASC`,
    params,
  );

  return res.rows.map((row) => ({
    ...row,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  }));
}

export async function getManagedVenue(
  pool: Pool,
  actor: { id: string; role: Role },
  requestedVenueId?: string,
  strictPathParam = false,
): Promise<ManagedVenueView> {
  const venueId = await resolveActorVenueId(pool, actor, requestedVenueId, {
    requiredForAdmin: false,
    strictPathParam,
  });

  const res = await pool.query<{
    id: string;
    owner_id: string;
    owner_name: string;
    owner_email: string;
    owner_is_active: boolean;
    name: string;
    location: string;
    payment_instructions: string | null;
    active_courts_count: number;
    total_courts_count: number;
    min_hourly_rate: number | null;
    max_hourly_rate: number | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
       v.id,
       v.owner_id,
       u.name AS owner_name,
       u.email AS owner_email,
       u.is_active AS owner_is_active,
       v.name,
       v.location,
       v.payment_instructions,
       COUNT(c.id) FILTER (WHERE c.is_active = TRUE)::int AS active_courts_count,
       COUNT(c.id)::int AS total_courts_count,
       MIN(c.hourly_rate) FILTER (WHERE c.is_active = TRUE)::int AS min_hourly_rate,
       MAX(c.hourly_rate) FILTER (WHERE c.is_active = TRUE)::int AS max_hourly_rate,
       v.created_at,
       v.updated_at
     FROM public.venues v
     JOIN public.users u ON u.id = v.owner_id
     LEFT JOIN public.courts c ON c.venue_id = v.id
     WHERE v.id = $1
     GROUP BY v.id, u.name, u.email, u.is_active`,
    [venueId],
  );

  const row = res.rows[0];
  if (!row) {
    throw new BookingError(404, 'Venue not found.');
  }
  return {
    ...row,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function updateManagedVenue(
  pool: Pool,
  actor: { id: string; role: Role },
  patch: PatchVenueInput,
  requestedVenueId?: string,
  strictPathParam = false,
): Promise<ManagedVenueView> {
  const venueId = await resolveActorVenueId(pool, actor, requestedVenueId, {
    requiredForAdmin: true,
    strictPathParam,
  });

  await withTransaction(pool, async (client) => {
    const existingRes = await client.query<VenueRecord>(
      `SELECT id, owner_id, name, location, payment_instructions, created_at, updated_at
       FROM public.venues
       WHERE id = $1
       FOR UPDATE`,
      [venueId],
    );
    const existing = existingRes.rows[0];
    if (!existing || (actor.role === 'OWNER' && existing.owner_id !== actor.id)) {
      throw new BookingError(404, 'Venue not found.');
    }

    const nextName = patch.name ?? existing.name;
    const nextLocation = patch.location ?? existing.location;
    const nextInstructions =
      patch.payment_instructions !== undefined
        ? patch.payment_instructions
        : existing.payment_instructions;

    await client.query(
      `UPDATE public.venues
       SET name = $2,
           location = $3,
           payment_instructions = $4,
           updated_at = now()
       WHERE id = $1`,
      [venueId, nextName, nextLocation, nextInstructions],
    );
  });

  return await getManagedVenue(pool, actor, venueId, strictPathParam);
}
