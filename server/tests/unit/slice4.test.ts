import { describe, expect, it } from 'vitest';
import { canCancelBooking } from '../../src/modules/bookings/rules.js';
import {
  ownerBookingsQuerySchema,
  rejectBookingSchema,
} from '../../src/modules/bookings/validation.js';

describe('Slice 4 booking rules & validation', () => {
  const baseStart = new Date('2026-12-22T10:00:00.000Z');
  const baseEnd = new Date('2026-12-22T11:00:00.000Z');
  const cutoffHours = 12;
  const exactCutoffMs = baseStart.getTime() - cutoffHours * 60 * 60 * 1000;

  it('enforces cancel cutoff boundary for BOOKER on CONFIRMED bookings', () => {
    const confirmed = { status: 'CONFIRMED' as const, start_at: baseStart, end_at: baseEnd, expires_at: null };

    // 1 ms before cutoff: allowed
    expect(canCancelBooking(confirmed, 'BOOKER', new Date(exactCutoffMs - 1), cutoffHours)).toBe(true);
    // Exact cutoff: allowed
    expect(canCancelBooking(confirmed, 'BOOKER', new Date(exactCutoffMs), cutoffHours)).toBe(true);
    // 1 ms after cutoff: blocked
    expect(canCancelBooking(confirmed, 'BOOKER', new Date(exactCutoffMs + 1), cutoffHours)).toBe(false);
  });

  it('allows BOOKER to cancel active PENDING even inside the cancel cutoff, blocks overdue PENDING', () => {
    const insideCutoffNow = new Date(baseStart.getTime() - 60_000);
    const activePending = {
      status: 'PENDING' as const,
      start_at: baseStart,
      end_at: baseEnd,
      expires_at: new Date(insideCutoffNow.getTime() + 60_000),
    };
    const overduePending = {
      status: 'PENDING' as const,
      start_at: baseStart,
      end_at: baseEnd,
      expires_at: new Date(insideCutoffNow.getTime()),
    };

    expect(canCancelBooking(activePending, 'BOOKER', insideCutoffNow, cutoffHours)).toBe(true);
    expect(canCancelBooking(overduePending, 'BOOKER', insideCutoffNow, cutoffHours)).toBe(false);
  });

  it('allows OWNER and ADMIN to cancel CONFIRMED inside cutoff, blocks ended or final statuses', () => {
    const insideCutoffNow = new Date(baseStart.getTime() - 60_000);
    const confirmed = { status: 'CONFIRMED' as const, start_at: baseStart, end_at: baseEnd, expires_at: null };

    expect(canCancelBooking(confirmed, 'OWNER', insideCutoffNow, cutoffHours)).toBe(true);
    expect(canCancelBooking(confirmed, 'ADMIN', insideCutoffNow, cutoffHours)).toBe(true);
    // Ended CONFIRMED -> effective COMPLETED -> false
    expect(canCancelBooking(confirmed, 'OWNER', baseEnd, cutoffHours)).toBe(false);
    expect(canCancelBooking(confirmed, 'ADMIN', new Date(baseEnd.getTime() + 1000), cutoffHours)).toBe(false);

    for (const status of ['CANCELLED', 'EXPIRED', 'COMPLETED', 'NO_SHOW'] as const) {
      const finalBooking = { status, start_at: baseStart, end_at: baseEnd, expires_at: null };
      expect(canCancelBooking(finalBooking, 'OWNER', insideCutoffNow, cutoffHours)).toBe(false);
      expect(canCancelBooking(finalBooking, 'BOOKER', new Date(exactCutoffMs - 10_000), cutoffHours)).toBe(false);
    }
  });

  it('validates rejectBookingSchema', () => {
    expect(rejectBookingSchema.safeParse({ reason: '  Amount mismatch  ' }).data).toEqual({
      reason: 'Amount mismatch',
    });
    expect(rejectBookingSchema.safeParse({}).success).toBe(false);
    expect(rejectBookingSchema.safeParse({ reason: '' }).success).toBe(false);
    expect(rejectBookingSchema.safeParse({ reason: '   \n\t ' }).success).toBe(false);
    expect(rejectBookingSchema.safeParse({ reason: 'a'.repeat(501) }).success).toBe(false);
  });

  it('validates ownerBookingsQuerySchema defaults and filters', () => {
    const defaults = ownerBookingsQuerySchema.parse({});
    expect(defaults.page).toBe(1);
    expect(defaults.limit).toBe(25);

    const parsed = ownerBookingsQuerySchema.parse({
      status: 'PENDING',
      proof_submitted: 'true',
      kind: 'ONLINE',
      page: '2',
      limit: '50',
    });
    expect(parsed).toEqual({
      status: 'PENDING',
      proof_submitted: true,
      kind: 'ONLINE',
      page: 2,
      limit: 50,
    });

    expect(ownerBookingsQuerySchema.safeParse({ status: 'BAD' }).success).toBe(false);
    expect(ownerBookingsQuerySchema.safeParse({ proof_submitted: 'yes' }).success).toBe(false);
    expect(ownerBookingsQuerySchema.safeParse({ court_id: 'not-a-uuid' }).success).toBe(false);
    expect(ownerBookingsQuerySchema.safeParse({ limit: '500' }).success).toBe(false);
  });
});
