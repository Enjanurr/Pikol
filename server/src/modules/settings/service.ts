import type { Pool } from 'pg';
import { withTransaction } from '../../lib/db.js';
import { parseTimeToHour } from '../../lib/time.js';
import type { Role } from '../auth/types.js';
import { BookingError, type VenueSettings } from '../bookings/types.js';
import { resolveActorVenueId } from '../venues/service.js';
import type { PatchSettingsInput } from './validation.js';

const SETTINGS_COLUMNS = `
  venue_id, timezone, open_time, close_time, currency,
  booking_window_days, lead_cutoff_min, cancel_cutoff_hours,
  hold_minutes, review_window_hours, no_show_grace_min,
  max_hours_per_booking, max_pending_per_user, proof_required,
  updated_at
`;

export async function getVenueSettings(
  pool: Pool,
  actor: { id: string; role: Role },
  requestedVenueId?: string,
  strictPathParam = false,
): Promise<VenueSettings> {
  const venueId = await resolveActorVenueId(pool, actor, requestedVenueId, {
    requiredForAdmin: false,
    strictPathParam,
  });

  const res = await pool.query<VenueSettings>(
    `SELECT ${SETTINGS_COLUMNS} FROM public.venue_settings WHERE venue_id = $1`,
    [venueId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new BookingError(404, 'Venue settings not configured.');
  }
  return row;
}

export async function updateVenueSettings(
  pool: Pool,
  actor: { id: string; role: Role },
  patch: PatchSettingsInput,
  requestedVenueId?: string,
  strictPathParam = false,
): Promise<VenueSettings> {
  const venueId = await resolveActorVenueId(pool, actor, requestedVenueId, {
    requiredForAdmin: true,
    strictPathParam,
  });

  return withTransaction(pool, async (client) => {
    const existingRes = await client.query<VenueSettings>(
      `SELECT ${SETTINGS_COLUMNS} FROM public.venue_settings WHERE venue_id = $1 FOR UPDATE`,
      [venueId],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new BookingError(404, 'Venue settings not configured.');
    }

    const nextOpenTime = patch.open_time ?? existing.open_time;
    const nextCloseTime = patch.close_time ?? existing.close_time;
    if (parseTimeToHour(nextCloseTime) <= parseTimeToHour(nextOpenTime)) {
      throw new BookingError(422, 'Close time must be after open time.');
    }

    const res = await client.query<VenueSettings>(
      `UPDATE public.venue_settings
       SET timezone = $1,
           open_time = $2,
           close_time = $3,
           currency = $4,
           booking_window_days = $5,
           lead_cutoff_min = $6,
           cancel_cutoff_hours = $7,
           hold_minutes = $8,
           review_window_hours = $9,
           no_show_grace_min = $10,
           max_hours_per_booking = $11,
           max_pending_per_user = $12,
           proof_required = $13,
           updated_at = now()
       WHERE venue_id = $14
       RETURNING ${SETTINGS_COLUMNS}`,
      [
        patch.timezone ?? existing.timezone,
        nextOpenTime,
        nextCloseTime,
        patch.currency ?? existing.currency,
        patch.booking_window_days ?? existing.booking_window_days,
        patch.lead_cutoff_min ?? existing.lead_cutoff_min,
        patch.cancel_cutoff_hours ?? existing.cancel_cutoff_hours,
        patch.hold_minutes ?? existing.hold_minutes,
        patch.review_window_hours ?? existing.review_window_hours,
        patch.no_show_grace_min ?? existing.no_show_grace_min,
        patch.max_hours_per_booking ?? existing.max_hours_per_booking,
        patch.max_pending_per_user ?? existing.max_pending_per_user,
        patch.proof_required ?? existing.proof_required,
        venueId,
      ],
    );

    return res.rows[0];
  });
}
