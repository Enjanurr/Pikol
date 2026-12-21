import { describe, expect, it } from 'vitest';
import { computeSlotState } from '../../src/modules/availability/service.js';
import { createCourtSchema, patchCourtSchema } from '../../src/modules/courts/validation.js';
import { patchSettingsSchema } from '../../src/modules/settings/validation.js';

describe('courts validation', () => {
  it('validates court creation and patches', () => {
    expect(
      createCourtSchema.parse({ name: ' Court 4 ', type: ' Indoor ', hourly_rate: 650 }),
    ).toEqual({
      name: 'Court 4',
      type: 'Indoor',
      hourly_rate: 650,
      sort_order: 0,
    });

    expect(
      createCourtSchema.safeParse({ name: '', type: 'Indoor', hourly_rate: 500 }).success,
    ).toBe(false);
    expect(
      createCourtSchema.safeParse({ name: 'Court X', type: 'Indoor', hourly_rate: -1 }).success,
    ).toBe(false);
    expect(
      createCourtSchema.safeParse({ name: 'Court X', type: 'Indoor', hourly_rate: 100.5 }).success,
    ).toBe(false);

    expect(patchCourtSchema.safeParse({}).success).toBe(false);
    expect(patchCourtSchema.parse({ is_active: false })).toEqual({ is_active: false });
  });
});

describe('settings validation', () => {
  it('accepts whole-hour IANA timezones and valid whole-hour operating hours', () => {
    expect(
      patchSettingsSchema.parse({
        timezone: 'America/New_York',
        open_time: '07:00',
        close_time: '21:00:00',
      }),
    ).toEqual({
      timezone: 'America/New_York',
      open_time: '07:00:00',
      close_time: '21:00:00',
    });
  });

  it('rejects non-whole-hour timezones, invalid zones, bad hours, and empty patch', () => {
    expect(patchSettingsSchema.safeParse({}).success).toBe(false);
    expect(patchSettingsSchema.safeParse({ timezone: 'Asia/Kolkata' }).success).toBe(false);
    expect(patchSettingsSchema.safeParse({ timezone: 'Asia/Kathmandu' }).success).toBe(false);
    expect(patchSettingsSchema.safeParse({ timezone: 'Not/A_Zone' }).success).toBe(false);
    expect(patchSettingsSchema.safeParse({ open_time: '06:30' }).success).toBe(false);
    expect(
      patchSettingsSchema.safeParse({ open_time: '22:00', close_time: '06:00' }).success,
    ).toBe(false);
    expect(
      patchSettingsSchema.safeParse({ open_time: '10:00', close_time: '10:00' }).success,
    ).toBe(false);
  });
});

describe('availability slot state mapping', () => {
  const dbNow = new Date('2026-12-21T04:00:00Z');
  const past = new Date('2026-12-21T03:00:00Z');
  const future = new Date('2026-12-22T05:00:00Z');

  it('maps open, held, booked, blocked, and ignores overdue PENDING, CANCELLED, EXPIRED, NO_SHOW', () => {
    expect(computeSlotState([], dbNow)).toBe('open');
    expect(
      computeSlotState([{ kind: 'ONLINE', status: 'PENDING', expires_at: past, end_at: future }], dbNow),
    ).toBe('open');
    expect(
      computeSlotState([{ kind: 'ONLINE', status: 'CANCELLED', expires_at: null, end_at: future }], dbNow),
    ).toBe('open');
    expect(
      computeSlotState([{ kind: 'ONLINE', status: 'EXPIRED', expires_at: past, end_at: future }], dbNow),
    ).toBe('open');
    expect(
      computeSlotState([{ kind: 'ONLINE', status: 'NO_SHOW', expires_at: null, end_at: future }], dbNow),
    ).toBe('open');

    expect(
      computeSlotState([{ kind: 'ONLINE', status: 'PENDING', expires_at: future, end_at: future }], dbNow),
    ).toBe('held');
    expect(
      computeSlotState([{ kind: 'ONLINE', status: 'CONFIRMED', expires_at: null, end_at: future }], dbNow),
    ).toBe('booked');
    expect(
      computeSlotState([{ kind: 'WALK_IN', status: 'CONFIRMED', expires_at: null, end_at: future }], dbNow),
    ).toBe('booked');
    expect(
      computeSlotState([{ kind: 'BLOCK', status: 'CONFIRMED', expires_at: null, end_at: future }], dbNow),
    ).toBe('blocked');
    expect(
      computeSlotState([{ kind: 'BLOCK', status: 'COMPLETED', expires_at: null, end_at: past }], dbNow),
    ).toBe('blocked');
  });
});
