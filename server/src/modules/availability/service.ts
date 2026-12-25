import type { Pool } from 'pg';
import {
  addDaysToDateString,
  getVenueLocalParts,
  parseDateString,
  parseTimeToHour,
  venueDateHourToUtc,
} from '../../lib/time.js';
import { getEffectiveBookingStatus } from '../bookings/rules.js';
import {
  BookingError,
  type BookingKind,
  type BookingStatus,
  type VenueSettings,
} from '../bookings/types.js';
import { listActiveCourts } from '../courts/service.js';

export type SlotState = 'open' | 'held' | 'booked' | 'blocked';

export interface AvailabilityBookingRow {
  court_id: string;
  kind: BookingKind;
  status: BookingStatus;
  start_at: Date;
  end_at: Date;
  expires_at: Date | null;
}

export interface AvailabilitySlotHeader {
  hour: number;
  label: string;
  startAt: string;
  endAt: string;
}

export interface AvailabilityCourtSlot {
  startAt: string;
  endAt: string;
  state: SlotState;
}

export interface AvailabilityCourt {
  id: string;
  name: string;
  type: string;
  hourlyRate: number;
  sortOrder: number;
  slots: AvailabilityCourtSlot[];
}

export interface AvailabilityResponse {
  venue: {
    id: string;
    name: string;
    location: string;
  };
  date: string;
  timezone: string;
  currency: string;
  open_time: string;
  close_time: string;
  max_hours_per_booking: number;
  min_date: string;
  max_date: string;
  server_now: string;
  slots: AvailabilitySlotHeader[];
  courts: AvailabilityCourt[];
}

export function computeSlotState(
  overlappingBookings: ReadonlyArray<Pick<AvailabilityBookingRow, 'kind' | 'status' | 'expires_at' | 'end_at'>>,
  dbNow: Date,
): SlotState {
  let state: SlotState = 'open';

  for (const row of overlappingBookings) {
    const effective = getEffectiveBookingStatus(row, dbNow);
    if (effective === 'CANCELLED' || effective === 'EXPIRED' || effective === 'NO_SHOW') {
      continue;
    }
    if (effective === 'PENDING') {
      if (state === 'open') {
        state = 'held';
      }
      continue;
    }
    // CONFIRMED or COMPLETED
    if (row.kind === 'BLOCK') {
      return 'blocked';
    }
    state = 'booked';
  }

  return state;
}

export async function getAvailabilityForDate(
  pool: Pool,
  rawDate?: string,
  venueId?: string,
): Promise<AvailabilityResponse> {
  // Only active owners' venues are publicly visible.
  const params: unknown[] = [];
  let venueWhere = 'WHERE u.is_active = TRUE';
  if (venueId) {
    params.push(venueId);
    venueWhere += ' AND v.id = $1';
  }

  const settingsRes = await pool.query<
    VenueSettings & {
      venue_name: string;
      venue_location: string;
      db_now: Date;
    }
  >(
    `SELECT
       s.venue_id, s.timezone, s.open_time, s.close_time, s.currency,
       s.booking_window_days, s.lead_cutoff_min, s.cancel_cutoff_hours,
       s.hold_minutes, s.review_window_hours, s.no_show_grace_min,
       s.max_hours_per_booking, s.max_pending_per_user, s.proof_required,
       s.updated_at,
       v.name AS venue_name,
       v.location AS venue_location,
       now() AS db_now
     FROM public.venues v
     JOIN public.users u ON u.id = v.owner_id
     JOIN public.venue_settings s ON s.venue_id = v.id
     ${venueWhere}
     ORDER BY v.created_at ASC, v.name ASC
     LIMIT 1`,
    params,
  );
  const settings = settingsRes.rows[0];
  if (!settings) {
    throw new BookingError(404, 'Venue not found or currently unavailable.');
  }

  const venue = {
    id: settings.venue_id,
    name: settings.venue_name,
    location: settings.venue_location,
  };

  const minDate = getVenueLocalParts(settings.db_now, settings.timezone).date;
  const maxDate = addDaysToDateString(minDate, settings.booking_window_days);

  const targetDate =
    rawDate === undefined || rawDate.trim() === '' ? minDate : rawDate.trim();

  if (!parseDateString(targetDate)) {
    throw new BookingError(422, 'Date must be a valid YYYY-MM-DD value.');
  }
  if (targetDate < minDate || targetDate > maxDate) {
    throw new BookingError(
      422,
      `Date must be between ${minDate} and ${maxDate} (${settings.timezone}).`,
    );
  }

  const openHour = parseTimeToHour(settings.open_time);
  const closeHour = parseTimeToHour(settings.close_time);

  const slots: AvailabilitySlotHeader[] = [];
  for (let hour = openHour; hour < closeHour; hour += 1) {
    const startUtc = venueDateHourToUtc(targetDate, hour, settings.timezone);
    const endUtc = venueDateHourToUtc(targetDate, hour + 1, settings.timezone);
    slots.push({
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      startAt: startUtc.toISOString(),
      endAt: endUtc.toISOString(),
    });
  }

  const activeCourts = await listActiveCourts(pool, settings.venue_id);
  if (activeCourts.length === 0 || slots.length === 0) {
    return {
      venue,
      date: targetDate,
      timezone: settings.timezone,
      currency: settings.currency,
      open_time: settings.open_time,
      close_time: settings.close_time,
      max_hours_per_booking: settings.max_hours_per_booking,
      min_date: minDate,
      max_date: maxDate,
      server_now: settings.db_now.toISOString(),
      slots,
      courts: activeCourts.map((court) => ({
        id: court.id,
        name: court.name,
        type: court.type,
        hourlyRate: court.hourly_rate,
        sortOrder: court.sort_order,
        slots: slots.map((s) => ({ startAt: s.startAt, endAt: s.endAt, state: 'open' as const })),
      })),
    };
  }

  const dayStartUtc = new Date(slots[0].startAt);
  const dayEndUtc = new Date(slots[slots.length - 1].endAt);
  const courtIds = activeCourts.map((c) => c.id);

  // Zero PII columns selected: only scheduling fields needed to compute slot state.
  const bookingsRes = await pool.query<AvailabilityBookingRow>(
    `SELECT court_id, kind, status, start_at, end_at, expires_at
     FROM public.bookings
     WHERE court_id = ANY($1::uuid[])
       AND start_at < $3
       AND end_at > $2
       AND status IN ('PENDING', 'CONFIRMED', 'COMPLETED')`,
    [courtIds, dayStartUtc, dayEndUtc],
  );

  const byCourt = new Map<string, AvailabilityBookingRow[]>();
  for (const row of bookingsRes.rows) {
    const list = byCourt.get(row.court_id) ?? [];
    list.push(row);
    byCourt.set(row.court_id, list);
  }

  const courts: AvailabilityCourt[] = activeCourts.map((court) => {
    const courtRows = byCourt.get(court.id) ?? [];
    const courtSlots: AvailabilityCourtSlot[] = slots.map((slot) => {
      const slotStartMs = Date.parse(slot.startAt);
      const slotEndMs = Date.parse(slot.endAt);
      const overlapping = courtRows.filter(
        (b) => b.start_at.getTime() < slotEndMs && b.end_at.getTime() > slotStartMs,
      );
      return {
        startAt: slot.startAt,
        endAt: slot.endAt,
        state: computeSlotState(overlapping, settings.db_now),
      };
    });

    return {
      id: court.id,
      name: court.name,
      type: court.type,
      hourlyRate: court.hourly_rate,
      sortOrder: court.sort_order,
      slots: courtSlots,
    };
  });

  return {
    venue,
    date: targetDate,
    timezone: settings.timezone,
    currency: settings.currency,
    open_time: settings.open_time,
    close_time: settings.close_time,
    max_hours_per_booking: settings.max_hours_per_booking,
    min_date: minDate,
    max_date: maxDate,
    server_now: settings.db_now.toISOString(),
    slots,
    courts,
  };
}
