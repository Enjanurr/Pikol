import { z } from 'zod';

export const venueIdParamSchema = z.string().uuid('Invalid venue ID.');

export const patchVenueSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Venue name cannot be empty.')
      .max(120, 'Venue name must be at most 120 characters.')
      .optional(),
    location: z
      .string()
      .trim()
      .max(200, 'Location must be at most 200 characters.')
      .optional(),
    payment_instructions: z
      .string()
      .trim()
      .max(1000, 'Payment instructions must be at most 1000 characters.')
      .nullable()
      .optional()
      .transform((val) => {
        if (val === undefined) return undefined;
        if (val === null || val === '') return null;
        return val;
      }),
    venue_id: z.string().uuid('Invalid venue_id.').optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.location !== undefined ||
      data.payment_instructions !== undefined,
    { message: 'At least one venue field must be provided.' },
  );

export type PatchVenueInput = z.infer<typeof patchVenueSchema>;
