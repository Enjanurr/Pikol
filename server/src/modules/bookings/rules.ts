import {
  addDaysToDateString,
  getVenueLocalParts,
  isValidWholeHourTimezone,
  isWholeHourInstant,
  parseTimeToHour,
} from '../../lib/time.js';
import type { Role } from '../auth/types.js';
import { BookingError, type BookingKind, type BookingStatus, type VenueSettings } from './types.js';

const HOUR_MS = 60 * 60 * 1000;

export function getEffectiveBookingStatus(
  booking: { status: BookingStatus; expires_at: Date | null; end_at: Date },
  dbNow: Date,
): BookingStatus {
  if (
    booking.status === 'PENDING' &&
    booking.expires_at !== null &&
    booking.expires_at.getTime() <= dbNow.getTime()
  ) {
    return 'EXPIRED';
  }
  if (booking.status === 'CONFIRMED' && booking.end_at.getTime() <= dbNow.getTime()) {
    return 'COMPLETED';
  }
  return booking.status;
}

export function isBookingBlockingSlot(
  booking: { status: BookingStatus; expires_at: Date | null; end_at: Date },
  dbNow: Date,
): boolean {
  const effective = getEffectiveBookingStatus(booking, dbNow);
  return effective === 'PENDING' || effective === 'CONFIRMED' || effective === 'COMPLETED';
}

export function canCancelBooking(
  booking: { status: BookingStatus; start_at: Date; end_at: Date; expires_at: Date | null },
  actorRole: Role,
  dbNow: Date,
  cancelCutoffHours: number,
): boolean {
  const effective = getEffectiveBookingStatus(booking, dbNow);
  if (effective === 'PENDING') {
    return true;
  }
  if (effective === 'CONFIRMED') {
    if (actorRole === 'OWNER' || actorRole === 'ADMIN') {
      return true;
    }
    return dbNow.getTime() <= booking.start_at.getTime() - cancelCutoffHours * HOUR_MS;
  }
  return false;
}

export function canCancelBookingGroup(
  earliestStartAt: Date,
  rows: ReadonlyArray<{ status: BookingStatus; start_at: Date; end_at: Date; expires_at: Date | null }>,
  actorRole: Role,
  dbNow: Date,
  cancelCutoffHours: number,
): boolean {
  if (rows.length === 0) return false;
  let hasActive = false;
  for (const row of rows) {
    const effective = getEffectiveBookingStatus(row, dbNow);
    if (effective !== 'PENDING' && effective !== 'CONFIRMED') {
      return false;
    }
    hasActive = true;
    if (effective === 'CONFIRMED' && actorRole === 'BOOKER') {
      if (dbNow.getTime() > earliestStartAt.getTime() - cancelCutoffHours * HOUR_MS) {
        return false;
      }
    }
  }
  return hasActive;
}

export interface NormalizedBookingBlock {
  startAt: Date;
  endAt: Date;
  hours: number;
}

function formatHour12(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  const period = normalized >= 12 ? 'PM' : 'AM';
  const hour12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${hour12}:00 ${period}`;
}

export function formatBlockRangeInVenueTz(
  startAt: Date,
  endAt: Date,
  timeZone: string,
): string {
  const s = getVenueLocalParts(startAt, timeZone);
  const e = getVenueLocalParts(endAt, timeZone);
  const endHour = e.date > s.date && e.hour === 0 ? 24 : e.hour;
  return `${formatHour12(s.hour)}–${formatHour12(endHour)}`;
}

export function normalizeAndValidateOnlineBlocks(input: {
  blocks: ReadonlyArray<{ startAt: Date; endAt: Date }>;
  dbNow: Date;
  settings: VenueSettings;
}): { blocks: NormalizedBookingBlock[]; totalHours: number; venueDate: string } {
  const { blocks, dbNow, settings } = input;
  if (blocks.length === 0) {
    throw new BookingError(422, 'Select at least one time block.');
  }

  if (!isValidWholeHourTimezone(settings.timezone)) {
    throw new BookingError(422, 'Venue timezone configuration is invalid.');
  }

  const openHour = parseTimeToHour(settings.open_time);
  const closeHour = parseTimeToHour(settings.close_time);
  const todayLocal = getVenueLocalParts(dbNow, settings.timezone);
  const maxDate = addDaysToDateString(todayLocal.date, settings.booking_window_days);
  const earliestStartMs = dbNow.getTime() + settings.lead_cutoff_min * 60_000;

  let commonDate: string | null = null;
  const validated: NormalizedBookingBlock[] = [];

  for (const raw of blocks) {
    const { startAt, endAt } = raw;
    if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime())) {
      throw new BookingError(422, 'Start and end times must be valid timestamps.');
    }
    if (endAt.getTime() <= startAt.getTime()) {
      throw new BookingError(422, 'End time must be after start time.');
    }
    if (!isWholeHourInstant(startAt) || !isWholeHourInstant(endAt)) {
      throw new BookingError(422, 'Booking start and end times must be on whole-hour boundaries.');
    }
    const diffMs = endAt.getTime() - startAt.getTime();
    if (diffMs % HOUR_MS !== 0) {
      throw new BookingError(422, 'Booking duration must be a whole number of hours.');
    }
    const hours = diffMs / HOUR_MS;
    if (hours < 1) {
      throw new BookingError(422, 'Each booking block must be at least 1 hour.');
    }

    const startLocal = getVenueLocalParts(startAt, settings.timezone);
    const endLocal = getVenueLocalParts(endAt, settings.timezone);
    if (startLocal.date !== endLocal.date) {
      throw new BookingError(422, 'Bookings cannot cross midnight in the venue timezone.');
    }

    if (commonDate === null) {
      commonDate = startLocal.date;
    } else if (startLocal.date !== commonDate) {
      throw new BookingError(
        422,
        'All selected hours must be on the same date in the venue timezone.',
      );
    }

    if (startLocal.hour < openHour || endLocal.hour > closeHour) {
      throw new BookingError(
        422,
        `Bookings must be within venue hours (${formatHour12(openHour)}–${formatHour12(closeHour)}).`,
      );
    }
    if (startAt.getTime() < earliestStartMs) {
      throw new BookingError(
        422,
        `Bookings must be made at least ${settings.lead_cutoff_min} minutes before start time.`,
      );
    }
    if (startLocal.date < todayLocal.date || startLocal.date > maxDate) {
      throw new BookingError(
        422,
        `Bookings must be within the next ${settings.booking_window_days} days.`,
      );
    }

    validated.push({ startAt, endAt, hours });
  }

  validated.sort((a, b) => a.startAt.getTime() - b.startAt.getTime());

  const merged: NormalizedBookingBlock[] = [];
  for (const block of validated) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ ...block });
      continue;
    }
    if (block.startAt.getTime() < prev.endAt.getTime()) {
      throw new BookingError(422, 'Selected time blocks cannot overlap.');
    }
    if (block.startAt.getTime() === prev.endAt.getTime()) {
      prev.endAt = block.endAt;
      prev.hours += block.hours;
      continue;
    }
    merged.push({ ...block });
  }

  const totalHours = merged.reduce((sum, b) => sum + b.hours, 0);
  if (totalHours > settings.max_hours_per_booking) {
    throw new BookingError(
      422,
      `You can book at most ${settings.max_hours_per_booking} total hours per booking.`,
    );
  }

  return {
    blocks: merged,
    totalHours,
    venueDate: commonDate!,
  };
}

export function canMarkNoShow(
  booking: {
    kind: BookingKind;
    status: BookingStatus;
    start_at: Date;
    end_at: Date;
    expires_at: Date | null;
  },
  dbNow: Date,
  noShowGraceMin: number,
): boolean {
  if (booking.kind !== 'ONLINE' && booking.kind !== 'WALK_IN') {
    return false;
  }
  const effective = getEffectiveBookingStatus(booking, dbNow);
  if (effective !== 'CONFIRMED' && effective !== 'COMPLETED') {
    return false;
  }
  return dbNow.getTime() >= booking.start_at.getTime() + noShowGraceMin * 60_000;
}

export function validateStaffSlotRules(input: {
  startAt: Date;
  endAt: Date;
  dbNow: Date;
  settings: VenueSettings;
  maxHours?: number;
}): { hours: number } {
  const { startAt, endAt, dbNow, settings, maxHours } = input;

  if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime())) {
    throw new BookingError(422, 'Start and end times must be valid timestamps.');
  }
  if (endAt.getTime() <= startAt.getTime()) {
    throw new BookingError(422, 'End time must be after start time.');
  }
  if (!isWholeHourInstant(startAt) || !isWholeHourInstant(endAt)) {
    throw new BookingError(422, 'Start and end times must be on whole-hour boundaries.');
  }

  const diffMs = endAt.getTime() - startAt.getTime();
  if (diffMs % HOUR_MS !== 0) {
    throw new BookingError(422, 'Duration must be a whole number of hours.');
  }
  const hours = diffMs / HOUR_MS;
  if (hours < 1) {
    throw new BookingError(422, 'Duration must be at least 1 hour.');
  }
  if (maxHours !== undefined && hours > maxHours) {
    throw new BookingError(
      422,
      `Duration must be between 1 and ${maxHours} consecutive hours.`,
    );
  }

  if (!isValidWholeHourTimezone(settings.timezone)) {
    throw new BookingError(422, 'Venue timezone configuration is invalid.');
  }

  const startLocal = getVenueLocalParts(startAt, settings.timezone);
  const endLocal = getVenueLocalParts(endAt, settings.timezone);

  if (startLocal.date !== endLocal.date) {
    throw new BookingError(422, 'Walk-ins and blocks cannot cross midnight in the venue timezone.');
  }

  const openHour = parseTimeToHour(settings.open_time);
  const closeHour = parseTimeToHour(settings.close_time);
  if (startLocal.hour < openHour || endLocal.hour > closeHour) {
    throw new BookingError(
      422,
      `Slots must be within venue hours (${formatHour12(openHour)}–${formatHour12(closeHour)}).`,
    );
  }

  // Staff may book or block the current hour (e.g. walk-in after NO_SHOW), never already-ended hours.
  const currentHourFloorMs = Math.floor(dbNow.getTime() / HOUR_MS) * HOUR_MS;
  if (startAt.getTime() < currentHourFloorMs) {
    throw new BookingError(422, 'Cannot book or block a past time slot.');
  }

  return { hours };
}

export function validateOnlineBookingRules(input: {
  startAt: Date;
  endAt: Date;
  dbNow: Date;
  settings: VenueSettings;
}): { hours: number } {
  const { startAt, endAt, dbNow, settings } = input;

  if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime())) {
    throw new BookingError(422, 'Start and end times must be valid timestamps.');
  }
  if (endAt.getTime() <= startAt.getTime()) {
    throw new BookingError(422, 'End time must be after start time.');
  }
  if (!isWholeHourInstant(startAt) || !isWholeHourInstant(endAt)) {
    throw new BookingError(422, 'Booking start and end times must be on whole-hour boundaries.');
  }

  const diffMs = endAt.getTime() - startAt.getTime();
  if (diffMs % HOUR_MS !== 0) {
    throw new BookingError(422, 'Booking duration must be a whole number of hours.');
  }
  const hours = diffMs / HOUR_MS;
  if (hours < 1 || hours > settings.max_hours_per_booking) {
    throw new BookingError(
      422,
      `Booking duration must be between 1 and ${settings.max_hours_per_booking} consecutive hours.`,
    );
  }

  if (!isValidWholeHourTimezone(settings.timezone)) {
    throw new BookingError(422, 'Venue timezone configuration is invalid.');
  }

  const startLocal = getVenueLocalParts(startAt, settings.timezone);
  const endLocal = getVenueLocalParts(endAt, settings.timezone);
  const todayLocal = getVenueLocalParts(dbNow, settings.timezone);

  if (startLocal.date !== endLocal.date) {
    throw new BookingError(422, 'Bookings cannot cross midnight in the venue timezone.');
  }

  const openHour = parseTimeToHour(settings.open_time);
  const closeHour = parseTimeToHour(settings.close_time);
  if (startLocal.hour < openHour || endLocal.hour > closeHour) {
    throw new BookingError(
      422,
      `Bookings must be within venue hours (${formatHour12(openHour)}–${formatHour12(closeHour)}).`,
    );
  }

  const earliestStartMs = dbNow.getTime() + settings.lead_cutoff_min * 60_000;
  if (startAt.getTime() < earliestStartMs) {
    throw new BookingError(
      422,
      `Bookings must be made at least ${settings.lead_cutoff_min} minutes before start time.`,
    );
  }

  const maxDate = addDaysToDateString(todayLocal.date, settings.booking_window_days);
  if (startLocal.date < todayLocal.date || startLocal.date > maxDate) {
    throw new BookingError(
      422,
      `Bookings must be within the next ${settings.booking_window_days} days.`,
    );
  }

  return { hours };
}
