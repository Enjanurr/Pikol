import { describe, expect, it } from 'vitest';
import { venueDateHourToUtc } from '../../src/lib/time.js';
import {
  formatBlockRangeInVenueTz,
  normalizeAndValidateOnlineBlocks,
} from '../../src/modules/bookings/rules.js';
import { BookingError, type VenueSettings } from '../../src/modules/bookings/types.js';
import { createBookingSchema } from '../../src/modules/bookings/validation.js';

const BASE_SETTINGS: VenueSettings = {
  venue_id: '11111111-1111-4111-8111-111111111111',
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
  updated_at: new Date('2026-12-25T00:00:00.000Z'),
};

const DB_NOW = new Date('2026-12-25T02:00:00.000Z'); // 2026-12-25 10:00 Asia/Manila

describe('split-hour booking validation & normalization (unit)', () => {
  it('accepts legacy single-range and blocks[] payloads and strips spoofed fields', () => {
    const legacy = createBookingSchema.parse({
      court_id: '22222222-2222-4222-8222-222222222222',
      start_at: '2026-12-27T02:00:00.000Z',
      end_at: '2026-12-27T03:00:00.000Z',
      total_price: 0,
      booking_group_id: '33333333-3333-4333-8333-333333333333',
    });
    expect('total_price' in legacy).toBe(false);
    expect('booking_group_id' in legacy).toBe(false);
    expect(legacy.start_at).toBe('2026-12-27T02:00:00.000Z');

    const multi = createBookingSchema.parse({
      court_id: '22222222-2222-4222-8222-222222222222',
      blocks: [
        { start_at: '2026-12-27T02:00:00.000Z', end_at: '2026-12-27T03:00:00.000Z', price: 0 },
        { start_at: '2026-12-27T05:00:00.000Z', end_at: '2026-12-27T06:00:00.000Z' },
      ],
    });
    expect(multi.blocks).toHaveLength(2);
    expect('price' in multi.blocks![0]).toBe(false);

    expect(
      createBookingSchema.safeParse({
        court_id: '22222222-2222-4222-8222-222222222222',
      }).success,
    ).toBe(false);
    expect(
      createBookingSchema.safeParse({
        court_id: '22222222-2222-4222-8222-222222222222',
        blocks: [],
      }).success,
    ).toBe(false);
  });

  it('sorts blocks, merges adjacent touching blocks, and keeps split gaps separate', () => {
    const res = normalizeAndValidateOnlineBlocks({
      blocks: [
        {
          startAt: venueDateHourToUtc('2026-12-27', 11, 'Asia/Manila'),
          endAt: venueDateHourToUtc('2026-12-27', 12, 'Asia/Manila'),
        },
        {
          startAt: venueDateHourToUtc('2026-12-27', 6, 'Asia/Manila'),
          endAt: venueDateHourToUtc('2026-12-27', 7, 'Asia/Manila'),
        },
        {
          startAt: venueDateHourToUtc('2026-12-27', 10, 'Asia/Manila'),
          endAt: venueDateHourToUtc('2026-12-27', 11, 'Asia/Manila'),
        },
        {
          startAt: venueDateHourToUtc('2026-12-27', 7, 'Asia/Manila'),
          endAt: venueDateHourToUtc('2026-12-27', 8, 'Asia/Manila'),
        },
      ],
      dbNow: DB_NOW,
      settings: BASE_SETTINGS,
    });

    expect(res.venueDate).toBe('2026-12-27');
    expect(res.totalHours).toBe(4);
    expect(res.blocks).toHaveLength(2);
    expect(formatBlockRangeInVenueTz(res.blocks[0].startAt, res.blocks[0].endAt, 'Asia/Manila')).toBe(
      '6:00 AM–8:00 AM',
    );
    expect(formatBlockRangeInVenueTz(res.blocks[1].startAt, res.blocks[1].endAt, 'Asia/Manila')).toBe(
      '10:00 AM–12:00 PM',
    );
    expect(
      formatBlockRangeInVenueTz(
        venueDateHourToUtc('2026-12-27', 14, 'Asia/Manila'),
        venueDateHourToUtc('2026-12-27', 16, 'Asia/Manila'),
        'Asia/Manila',
      ),
    ).toBe('2:00 PM–4:00 PM');
  });

  it('accepts blocks spanning UTC midnight on the same venue-local date', () => {
    const res = normalizeAndValidateOnlineBlocks({
      blocks: [
        // 06:00–07:00 Asia/Manila = 2026-12-26T22:00Z–23:00Z
        {
          startAt: venueDateHourToUtc('2026-12-27', 6, 'Asia/Manila'),
          endAt: venueDateHourToUtc('2026-12-27', 7, 'Asia/Manila'),
        },
        // 08:00–09:00 Asia/Manila = 2026-12-27T00:00Z–01:00Z
        {
          startAt: venueDateHourToUtc('2026-12-27', 8, 'Asia/Manila'),
          endAt: venueDateHourToUtc('2026-12-27', 9, 'Asia/Manila'),
        },
      ],
      dbNow: DB_NOW,
      settings: BASE_SETTINGS,
    });
    expect(res.venueDate).toBe('2026-12-27');
    expect(res.totalHours).toBe(2);
    expect(res.blocks).toHaveLength(2);
  });

  it('rejects overlapping payload blocks, cross-date blocks, and summed hours exceeding max_hours_per_booking', () => {
    const expectErr = (fn: () => unknown, pattern: RegExp) => {
      let caught: unknown;
      try {
        fn();
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(BookingError);
      expect((caught as BookingError).statusCode).toBe(422);
      expect((caught as BookingError).message).toMatch(pattern);
    };

    expectErr(
      () =>
        normalizeAndValidateOnlineBlocks({
          blocks: [
            {
              startAt: venueDateHourToUtc('2026-12-27', 9, 'Asia/Manila'),
              endAt: venueDateHourToUtc('2026-12-27', 11, 'Asia/Manila'),
            },
            {
              startAt: venueDateHourToUtc('2026-12-27', 10, 'Asia/Manila'),
              endAt: venueDateHourToUtc('2026-12-27', 12, 'Asia/Manila'),
            },
          ],
          dbNow: DB_NOW,
          settings: BASE_SETTINGS,
        }),
      /overlap/i,
    );

    expectErr(
      () =>
        normalizeAndValidateOnlineBlocks({
          blocks: [
            {
              startAt: venueDateHourToUtc('2026-12-27', 9, 'Asia/Manila'),
              endAt: venueDateHourToUtc('2026-12-27', 10, 'Asia/Manila'),
            },
            {
              startAt: venueDateHourToUtc('2026-12-28', 9, 'Asia/Manila'),
              endAt: venueDateHourToUtc('2026-12-28', 10, 'Asia/Manila'),
            },
          ],
          dbNow: DB_NOW,
          settings: BASE_SETTINGS,
        }),
      /same date/i,
    );

    expectErr(
      () =>
        normalizeAndValidateOnlineBlocks({
          blocks: [
            {
              startAt: venueDateHourToUtc('2026-12-27', 6, 'Asia/Manila'),
              endAt: venueDateHourToUtc('2026-12-27', 8, 'Asia/Manila'),
            },
            {
              startAt: venueDateHourToUtc('2026-12-27', 10, 'Asia/Manila'),
              endAt: venueDateHourToUtc('2026-12-27', 13, 'Asia/Manila'),
            },
          ],
          dbNow: DB_NOW,
          settings: BASE_SETTINGS,
        }),
      /at most 4 total hours/i,
    );
  });
});
