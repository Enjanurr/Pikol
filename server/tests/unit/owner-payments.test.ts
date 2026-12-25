import { describe, expect, it } from 'vitest';
import { ownerPaymentsQuerySchema } from '../../src/modules/bookings/validation.js';

describe('Owner payments query validation', () => {
  it('applies defaults and accepts all four valid tabs', () => {
    const def = ownerPaymentsQuerySchema.safeParse({});
    expect(def.success).toBe(true);
    if (def.success) {
      expect(def.data).toEqual({ tab: 'needs_review', page: 1, limit: 50 });
    }

    for (const tab of ['needs_review', 'approved', 'rejected', 'expired']) {
      const parsed = ownerPaymentsQuerySchema.safeParse({ tab, page: '2', limit: '25' });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.tab).toBe(tab);
        expect(parsed.data.page).toBe(2);
        expect(parsed.data.limit).toBe(25);
      }
    }
  });

  it('rejects invalid tabs, invalid venue UUIDs, and out-of-range pagination', () => {
    expect(ownerPaymentsQuerySchema.safeParse({ tab: 'paid' }).success).toBe(false);
    expect(ownerPaymentsQuerySchema.safeParse({ tab: 'unknown' }).success).toBe(false);
    expect(ownerPaymentsQuerySchema.safeParse({ venue_id: 'not-a-uuid' }).success).toBe(false);
    expect(ownerPaymentsQuerySchema.safeParse({ page: 0 }).success).toBe(false);
    expect(ownerPaymentsQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  });
});
