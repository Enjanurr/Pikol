import { describe, expect, it } from 'vitest';
import { canMarkNoShow, validateStaffSlotRules } from '../../src/modules/bookings/rules.js';
import type { VenueSettings } from '../../src/modules/bookings/types.js';
import {
  createBlockSchema,
  createWalkInSchema,
  ownerBookingsQuerySchema,
} from '../../src/modules/bookings/validation.js';
import { createOwnerSchema, patchOwnerSchema } from '../../src/modules/owners/validation.js';

const BASE_SETTINGS: VenueSettings = {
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
};

describe('Slice 5 staff slot rules, no-show grace & schemas', () => {
  it('allows current hour and rejects past ended hours, out-of-hours, cross-midnight, and over-max walk-in', () => {
    // 2026-12-21 10:25 Asia/Manila == 02:25 UTC
    const dbNow = new Date('2026-12-21T02:25:00.000Z');
    const curStart = new Date('2026-12-21T02:00:00.000Z'); // 10:00 Manila
    const curEnd = new Date('2026-12-21T03:00:00.000Z'); // 11:00 Manila
    expect(
      validateStaffSlotRules({
        startAt: curStart,
        endAt: curEnd,
        dbNow,
        settings: BASE_SETTINGS,
        maxHours: BASE_SETTINGS.max_hours_per_booking,
      }),
    ).toEqual({ hours: 1 });

    // Past ended hour 09:00-10:00 Manila rejected
    expect(() =>
      validateStaffSlotRules({
        startAt: new Date('2026-12-21T01:00:00.000Z'),
        endAt: new Date('2026-12-21T02:00:00.000Z'),
        dbNow,
        settings: BASE_SETTINGS,
      }),
    ).toThrow(/past/i);

    // Out-of-hours (05:00 Manila) rejected
    expect(() =>
      validateStaffSlotRules({
        startAt: new Date('2026-12-21T21:00:00.000Z'), // 05:00 next day Manila
        endAt: new Date('2026-12-21T22:00:00.000Z'),
        dbNow,
        settings: BASE_SETTINGS,
      }),
    ).toThrow(/venue hours/i);

    // Cross-midnight (23:00-01:00 Manila) rejected
    expect(() =>
      validateStaffSlotRules({
        startAt: new Date('2026-12-21T15:00:00.000Z'),
        endAt: new Date('2026-12-21T17:00:00.000Z'),
        dbNow,
        settings: BASE_SETTINGS,
      }),
    ).toThrow(/midnight/i);

    // 5-hour walk-in rejected when maxHours = 4
    expect(() =>
      validateStaffSlotRules({
        startAt: new Date('2026-12-21T03:00:00.000Z'),
        endAt: new Date('2026-12-21T08:00:00.000Z'),
        dbNow,
        settings: BASE_SETTINGS,
        maxHours: 4,
      }),
    ).toThrow(/between 1 and 4/i);

    // 5-hour block allowed (no maxHours cap beyond open..close)
    expect(
      validateStaffSlotRules({
        startAt: new Date('2026-12-21T03:00:00.000Z'),
        endAt: new Date('2026-12-21T08:00:00.000Z'),
        dbNow,
        settings: BASE_SETTINGS,
      }),
    ).toEqual({ hours: 5 });
  });

  it('enforces canMarkNoShow grace period, kind, and status rules', () => {
    const startAt = new Date('2026-12-21T02:00:00.000Z');
    const endAt = new Date('2026-12-21T03:00:00.000Z');
    const graceMs = 15 * 60_000;
    const confirmedOnline = {
      kind: 'ONLINE' as const,
      status: 'CONFIRMED' as const,
      start_at: startAt,
      end_at: endAt,
      expires_at: null,
    };

    expect(canMarkNoShow(confirmedOnline, new Date(startAt.getTime() + graceMs - 1), 15)).toBe(false);
    expect(canMarkNoShow(confirmedOnline, new Date(startAt.getTime() + graceMs), 15)).toBe(true);
    expect(canMarkNoShow(confirmedOnline, new Date(endAt.getTime() + 60_000), 15)).toBe(true);
    expect(
      canMarkNoShow({ ...confirmedOnline, kind: 'WALK_IN' }, new Date(startAt.getTime() + graceMs), 15),
    ).toBe(true);
    expect(
      canMarkNoShow({ ...confirmedOnline, kind: 'BLOCK' }, new Date(startAt.getTime() + graceMs), 15),
    ).toBe(false);

    for (const status of ['PENDING', 'CANCELLED', 'EXPIRED', 'NO_SHOW'] as const) {
      expect(
        canMarkNoShow(
          { ...confirmedOnline, status, expires_at: new Date(endAt.getTime()) },
          new Date(startAt.getTime() + graceMs),
          15,
        ),
      ).toBe(false);
    }
  });

  it('validates walk-in, block, date-range query, and admin-owner schemas', () => {
    const courtId = '11111111-1111-4111-8111-111111111111';
    const start_at = '2026-12-22T02:00:00.000Z';
    const end_at = '2026-12-22T03:00:00.000Z';

    expect(
      createWalkInSchema.safeParse({
        court_id: courtId,
        start_at,
        end_at,
        guest_name: '  Juan  ',
        guest_phone: '',
      }).data,
    ).toEqual({
      court_id: courtId,
      start_at,
      end_at,
      guest_name: 'Juan',
      guest_phone: null,
    });
    expect(createWalkInSchema.safeParse({ court_id: courtId, start_at, end_at, guest_name: '   ' }).success).toBe(false);

    expect(createBlockSchema.safeParse({ court_id: courtId, start_at, end_at, note: '   ' }).success).toBe(false);
    expect(createBlockSchema.safeParse({ court_id: courtId, start_at, end_at, note: 'Net repair' }).success).toBe(true);

    expect(ownerBookingsQuerySchema.safeParse({ date_from: '2026-12-25', date_to: '2026-12-20' }).success).toBe(false);
    expect(ownerBookingsQuerySchema.safeParse({ date_from: '2026-02-30' }).success).toBe(false);
    expect(ownerBookingsQuerySchema.safeParse({ date_from: '2026-12-20', date_to: '2026-12-25' }).success).toBe(true);

    const parsedOwner = createOwnerSchema.parse({
      name: '  Co Owner  ',
      email: '  CoOwner@Example.COM ',
      password: 'strong-password-1',
      phone: '',
      venue_name: '  Eastside Courts  ',
      venue_location: '  Makati  ',
      role: 'ADMIN',
      is_active: false,
    });
    expect(parsedOwner).toEqual({
      name: 'Co Owner',
      email: 'coowner@example.com',
      password: 'strong-password-1',
      phone: null,
      venue_name: 'Eastside Courts',
      venue_location: 'Makati',
      payment_instructions: null,
    });
    expect(patchOwnerSchema.safeParse({ is_active: false }).success).toBe(true);
    expect(patchOwnerSchema.safeParse({ is_active: 'false' }).success).toBe(false);
  });
});
