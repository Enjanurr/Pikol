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

export type CreateBookingRequest = z.infer<typeof createBookingSchema>;
