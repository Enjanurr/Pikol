import { z } from 'zod';

export const bookingIdParamSchema = z.string().uuid('Invalid booking ID.');

const isoTimestampSchema = z
  .string()
  .trim()
  .refine((value) => Number.isFinite(Date.parse(value)), 'Must be a valid ISO timestamp.');

export const createBookingSchema = z.object({
  court_id: z.string().uuid('Valid court_id is required.'),
  start_at: isoTimestampSchema,
  end_at: isoTimestampSchema,
  idempotency_key: z
    .string()
    .trim()
    .max(128, 'Idempotency key must be at most 128 characters.')
    .optional()
    .nullable()
    .transform((val) => {
      if (!val) return null;
      return val;
    }),
});

export const proofUploadFieldsSchema = z.object({
  payment_reference: z
    .string()
    .trim()
    .max(120, 'Payment reference must be at most 120 characters.')
    .optional()
    .nullable()
    .transform((val) => {
      if (!val) return null;
      return val;
    }),
});

export const rejectBookingSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, 'Rejection reason is required.')
    .max(500, 'Rejection reason must be at most 500 characters.'),
});

export const ownerBookingsQuerySchema = z.object({
  status: z
    .enum(['PENDING', 'CONFIRMED', 'COMPLETED', 'NO_SHOW', 'CANCELLED', 'EXPIRED'])
    .optional(),
  proof_submitted: z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
  court_id: z.string().uuid('Invalid court_id.').optional(),
  kind: z.enum(['ONLINE', 'WALK_IN', 'BLOCK']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type CreateBookingRequest = z.infer<typeof createBookingSchema>;
export type OwnerBookingsQuery = z.infer<typeof ownerBookingsQuerySchema>;
