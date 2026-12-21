import { describe, expect, it } from 'vitest';
import { detectImageType } from '../../src/lib/storage.js';
import { createBookingSchema, proofUploadFieldsSchema } from '../../src/modules/bookings/validation.js';
import { verifySweepSecret } from '../../src/modules/jobs/sweep.js';

describe('detectImageType (magic bytes)', () => {
  it('accepts real JPEG, PNG, and WebP signatures', () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(16),
    ]);
    const webp = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([0x24, 0x00, 0x00, 0x00]),
      Buffer.from('WEBP', 'ascii'),
      Buffer.alloc(16),
    ]);

    expect(detectImageType(jpeg)).toEqual({ mime: 'image/jpeg', ext: 'jpg' });
    expect(detectImageType(png)).toEqual({ mime: 'image/png', ext: 'png' });
    expect(detectImageType(webp)).toEqual({ mime: 'image/webp', ext: 'webp' });
  });

  it('rejects spoofed text, SVG, PDF, and empty buffers', () => {
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
    expect(detectImageType(Buffer.from('not really a jpeg file'))).toBeNull();
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectImageType(Buffer.from('%PDF-1.7 fake document'))).toBeNull();
  });
});

describe('booking request validation', () => {
  it('strips client price/status/role/user_id and trims idempotency_key', () => {
    const parsed = createBookingSchema.parse({
      court_id: '11111111-1111-4111-8111-111111111111',
      start_at: '2026-12-22T02:00:00.000Z',
      end_at: '2026-12-22T03:00:00.000Z',
      idempotency_key: '  key-abc  ',
      total_price: 0,
      status: 'CONFIRMED',
      role: 'ADMIN',
      user_id: '22222222-2222-4222-8222-222222222222',
    });

    expect(parsed).toEqual({
      court_id: '11111111-1111-4111-8111-111111111111',
      start_at: '2026-12-22T02:00:00.000Z',
      end_at: '2026-12-22T03:00:00.000Z',
      idempotency_key: 'key-abc',
    });
    expect('total_price' in parsed).toBe(false);
    expect('status' in parsed).toBe(false);
    expect('user_id' in parsed).toBe(false);
  });

  it('rejects invalid UUID and timestamps and normalizes blank payment reference', () => {
    expect(
      createBookingSchema.safeParse({
        court_id: 'not-a-uuid',
        start_at: '2026-12-22T02:00:00.000Z',
        end_at: '2026-12-22T03:00:00.000Z',
      }).success,
    ).toBe(false);
    expect(
      createBookingSchema.safeParse({
        court_id: '11111111-1111-4111-8111-111111111111',
        start_at: 'not-a-date',
        end_at: '2026-12-22T03:00:00.000Z',
      }).success,
    ).toBe(false);
    expect(proofUploadFieldsSchema.parse({ payment_reference: '   ' })).toEqual({
      payment_reference: null,
    });
  });
});

describe('verifySweepSecret', () => {
  it('matches only exact non-empty secret', () => {
    expect(verifySweepSecret('super-secret-value', 'super-secret-value')).toBe(true);
    expect(verifySweepSecret('super-secret-value', 'wrong-secret-value')).toBe(false);
    expect(verifySweepSecret('super-secret-value', 'short')).toBe(false);
    expect(verifySweepSecret('super-secret-value', undefined)).toBe(false);
    expect(verifySweepSecret(undefined, 'super-secret-value')).toBe(false);
  });
});
