import { describe, expect, it } from 'vitest';
import {
  addDaysToDateString,
  getVenueLocalParts,
  isValidWholeHourTimezone,
  isWholeHourInstant,
  parseTimeToHour,
  venueDateHourToUtc,
} from '../../src/lib/time.js';
import {
  getEffectiveBookingStatus,
  isBookingBlockingSlot,
  validateOnlineBookingRules,
} from '../../src/modules/bookings/rules.js';
import type { VenueSettings } from '../../src/modules/bookings/types.js';

function defaultSettings(overrides: Partial<VenueSettings> = {}): VenueSettings {
  return {
    venue_id: '00000000-0000-4000-8000-000000000001',
    timezone: 'Asia/Manila',
    open_time: '06:00:00',
    close_time: '22:00:00',
    currency: 'PHP',
    booking_window_days: 14,
    lead_cutoff_min: 60,
    cancel_cutoff_hours: 12,
    hold_minutes: 15,
    review_window_hours: 12,
    no_show_grace_min: 15,
    max_hours_per_booking: 4,
    max_pending_per_user: 2,
    proof_required: true,
    updated_at: new Date('2026-12-21T00:00:00Z'),
    ...overrides,
  };
}

describe('time helpers', () => {
  it('accepts whole-hour IANA timezones and rejects half-hour, 45-min, and invalid zones', () => {
    expect(isValidWholeHourTimezone('Asia/Manila')).toBe(true);
    expect(isValidWholeHourTimezone('UTC')).toBe(true);
    expect(isValidWholeHourTimezone('America/New_York')).toBe(true);

    expect(isValidWholeHourTimezone('Asia/Kolkata')).toBe(false);
    expect(isValidWholeHourTimezone('Asia/Kathmandu')).toBe(false);
    expect(isValidWholeHourTimezone('Not/A_Zone')).toBe(false);
    expect(isValidWholeHourTimezone('')).toBe(false);
  });

  it('converts venue date/hour to UTC and back consistently regardless of host timezone', () => {
    const startUtc = venueDateHourToUtc('2026-12-22', 6, 'Asia/Manila');
    expect(startUtc.toISOString()).toBe('2026-12-21T22:00:00.000Z');
    expect(isWholeHourInstant(startUtc)).toBe(true);

    const parts = getVenueLocalParts(startUtc, 'Asia/Manila');
    expect(parts.date).toBe('2026-12-22');
    expect(parts.hour).toBe(6);
    expect(parts.minute).toBe(0);

    expect(addDaysToDateString('2026-12-30', 3)).toBe('2027-01-02');
    expect(parseTimeToHour('22:00:00')).toBe(22);
    expect(() => parseTimeToHour('22:30:00')).toThrow();
  });
});

describe('booking rules', () => {
  const dbNow = venueDateHourToUtc('2026-12-21', 10, 'Asia/Manila');

  it('accepts valid consecutive multi-hour booking within venue hours and window', () => {
    const startAt = venueDateHourToUtc('2026-12-22', 14, 'Asia/Manila');
    const endAt = venueDateHourToUtc('2026-12-22', 17, 'Asia/Manila');
    expect(validateOnlineBookingRules({ startAt, endAt, dbNow, settings: defaultSettings() })).toEqual({
      hours: 3,
    });
  });

  it('rejects past slots, cutoff violations, out-of-window dates, out-of-hours, non-whole-hour, and > max hours', () => {
    const settings = defaultSettings();

    // Cutoff violation (same hour as now)
    expect(() =>
      validateOnlineBookingRules({
        startAt: venueDateHourToUtc('2026-12-21', 10, 'Asia/Manila'),
        endAt: venueDateHourToUtc('2026-12-21', 11, 'Asia/Manila'),
        dbNow,
        settings,
      }),
    ).toThrow(/at least 60 minutes/);

    // Out of window (15 days out when window = 14)
    expect(() =>
      validateOnlineBookingRules({
        startAt: venueDateHourToUtc('2027-01-05', 10, 'Asia/Manila'),
        endAt: venueDateHourToUtc('2027-01-05', 11, 'Asia/Manila'),
        dbNow,
        settings,
      }),
    ).toThrow(/next 14 days/);

    // Before open_time (05:00 when open = 06:00)
    expect(() =>
      validateOnlineBookingRules({
        startAt: venueDateHourToUtc('2026-12-22', 5, 'Asia/Manila'),
        endAt: venueDateHourToUtc('2026-12-22', 6, 'Asia/Manila'),
        dbNow,
        settings,
      }),
    ).toThrow(/venue hours/);

    // Exceeds max_hours_per_booking (5 > 4)
    expect(() =>
      validateOnlineBookingRules({
        startAt: venueDateHourToUtc('2026-12-22', 10, 'Asia/Manila'),
        endAt: venueDateHourToUtc('2026-12-22', 15, 'Asia/Manila'),
        dbNow,
        settings,
      }),
    ).toThrow(/between 1 and 4/);

    // Crosses midnight
    expect(() =>
      validateOnlineBookingRules({
        startAt: venueDateHourToUtc('2026-12-22', 23, 'Asia/Manila'),
        endAt: venueDateHourToUtc('2026-12-23', 1, 'Asia/Manila'),
        dbNow,
        settings,
      }),
    ).toThrow(/cross midnight/);

    // Non-whole-hour boundary
    expect(() =>
      validateOnlineBookingRules({
        startAt: new Date('2026-12-22T02:30:00Z'),
        endAt: new Date('2026-12-22T03:30:00Z'),
        dbNow,
        settings,
      }),
    ).toThrow(/whole-hour/);
  });

  it('derives effective booking status from DB time without relying on sweep', () => {
    const past = new Date('2026-12-21T01:00:00Z');
    const future = new Date('2026-12-22T05:00:00Z');

    expect(getEffectiveBookingStatus({ status: 'PENDING', expires_at: past, end_at: future }, dbNow)).toBe('EXPIRED');
    expect(isBookingBlockingSlot({ status: 'PENDING', expires_at: past, end_at: future }, dbNow)).toBe(false);

    expect(getEffectiveBookingStatus({ status: 'PENDING', expires_at: future, end_at: future }, dbNow)).toBe('PENDING');
    expect(isBookingBlockingSlot({ status: 'PENDING', expires_at: future, end_at: future }, dbNow)).toBe(true);

    expect(getEffectiveBookingStatus({ status: 'CONFIRMED', expires_at: null, end_at: past }, dbNow)).toBe('COMPLETED');
    expect(isBookingBlockingSlot({ status: 'CONFIRMED', expires_at: null, end_at: past }, dbNow)).toBe(true);

    expect(isBookingBlockingSlot({ status: 'NO_SHOW', expires_at: null, end_at: future }, dbNow)).toBe(false);
    expect(isBookingBlockingSlot({ status: 'CANCELLED', expires_at: null, end_at: future }, dbNow)).toBe(false);
    expect(isBookingBlockingSlot({ status: 'EXPIRED', expires_at: past, end_at: future }, dbNow)).toBe(false);
  });
});
