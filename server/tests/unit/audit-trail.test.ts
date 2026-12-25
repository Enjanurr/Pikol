import { describe, expect, it } from 'vitest';
import { sanitizeAuditReason } from '../../src/modules/bookings/audit.js';
import { BookingError } from '../../src/modules/bookings/types.js';
import { cancelBookingSchema } from '../../src/modules/bookings/validation.js';

describe('Audit trail validation & sanitization', () => {
  it('requires a trimmed non-empty cancellation reason within 500 chars', () => {
    expect(cancelBookingSchema.safeParse({}).success).toBe(false);
    expect(cancelBookingSchema.safeParse({ reason: '' }).success).toBe(false);
    expect(cancelBookingSchema.safeParse({ reason: '   \n\t  ' }).success).toBe(false);
    expect(cancelBookingSchema.safeParse({ reason: 'a'.repeat(501) }).success).toBe(false);

    const parsed = cancelBookingSchema.safeParse({ reason: '  Schedule changed  ' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.reason).toBe('Schedule changed');
    }

    expect(cancelBookingSchema.safeParse({ reason: 'a'.repeat(500) }).success).toBe(true);
  });

  it('sanitizes nullable audit reasons and rejects over-length values', () => {
    expect(sanitizeAuditReason(null)).toBeNull();
    expect(sanitizeAuditReason(undefined)).toBeNull();
    expect(sanitizeAuditReason('   ')).toBeNull();
    expect(sanitizeAuditReason('  Net repair  ')).toBe('Net repair');

    let caught: unknown;
    try {
      sanitizeAuditReason('x'.repeat(501));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(BookingError);
    expect((caught as BookingError).statusCode).toBe(422);
  });
});
