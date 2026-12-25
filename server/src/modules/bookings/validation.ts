import { z } from 'zod';
import { parseDateString } from '../../lib/time.js';

export const bookingIdParamSchema = z.string().uuid('Invalid booking ID.');

const isoTimestampSchema = z
  .string()
  .trim()
  .refine((value) => Number.isFinite(Date.parse(value)), 'Must be a valid ISO timestamp.');

export const bookingBlockSchema = z
  .object({
    start_at: isoTimestampSchema,
    end_at: isoTimestampSchema,
  })
  .strip();

export const createBookingSchema = z
  .object({
    court_id: z.string().uuid('Valid court_id is required.'),
    start_at: isoTimestampSchema.optional(),
    end_at: isoTimestampSchema.optional(),
    blocks: z.array(bookingBlockSchema).min(1, 'Select at least one time block.').max(24).optional(),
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
  })
  .strip()
  .superRefine((data, ctx) => {
    const hasBlocks = Array.isArray(data.blocks) && data.blocks.length > 0;
    const hasLegacyPair = Boolean(data.start_at && data.end_at);
    if (!hasBlocks && !hasLegacyPair) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['blocks'],
        message: 'Provide either start_at/end_at or a non-empty blocks list.',
      });
    }
    if (!hasBlocks && Boolean(data.start_at) !== Boolean(data.end_at)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end_at'],
        message: 'Both start_at and end_at are required.',
      });
    }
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

export const cancelBookingSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, 'Cancellation reason is required.')
    .max(500, 'Cancellation reason must be at most 500 characters.'),
});

const venueDateParamSchema = z
  .string()
  .trim()
  .refine((value) => parseDateString(value) !== null, 'Date must be a valid YYYY-MM-DD value.');

export const ownerBookingsQuerySchema = z
  .object({
    status: z
      .enum(['PENDING', 'CONFIRMED', 'COMPLETED', 'NO_SHOW', 'CANCELLED', 'EXPIRED'])
      .optional(),
    proof_submitted: z
      .enum(['true', 'false'])
      .transform((val) => val === 'true')
      .optional(),
    court_id: z.string().uuid('Invalid court_id.').optional(),
    venue_id: z.string().uuid('Invalid venue_id.').optional(),
    kind: z.enum(['ONLINE', 'WALK_IN', 'BLOCK']).optional(),
    date_from: venueDateParamSchema.optional(),
    date_to: venueDateParamSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((q) => !q.date_from || !q.date_to || q.date_from <= q.date_to, {
    message: 'date_to must be on or after date_from.',
  });

export const createWalkInSchema = z.object({
  court_id: z.string().uuid('Valid court_id is required.'),
  start_at: isoTimestampSchema,
  end_at: isoTimestampSchema,
  guest_name: z
    .string()
    .trim()
    .min(1, 'Guest name is required.')
    .max(120, 'Guest name must be at most 120 characters.'),
  guest_phone: z
    .string()
    .trim()
    .max(30, 'Guest phone must be at most 30 characters.')
    .optional()
    .nullable()
    .transform((val) => {
      if (!val) return null;
      return val;
    }),
});

export const createBlockSchema = z.object({
  court_id: z.string().uuid('Valid court_id is required.'),
  start_at: isoTimestampSchema,
  end_at: isoTimestampSchema,
  note: z
    .string()
    .trim()
    .min(1, 'Block reason is required.')
    .max(500, 'Block reason must be at most 500 characters.'),
});

export const ownerPaymentTabSchema = z.enum(['needs_review', 'approved', 'rejected', 'expired']);

export const ownerPaymentsQuerySchema = z.object({
  tab: ownerPaymentTabSchema.default('needs_review'),
  venue_id: z.string().uuid('Invalid venue_id.').optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type CreateBookingRequest = z.infer<typeof createBookingSchema>;
export type OwnerBookingsQuery = z.infer<typeof ownerBookingsQuerySchema>;
export type OwnerPaymentTab = z.infer<typeof ownerPaymentTabSchema>;
export type OwnerPaymentsQuery = z.infer<typeof ownerPaymentsQuerySchema>;
export type CreateWalkInRequest = z.infer<typeof createWalkInSchema>;
export type CreateBlockRequest = z.infer<typeof createBlockSchema>;
