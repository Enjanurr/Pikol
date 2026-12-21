import { z } from 'zod';

export const courtIdParamSchema = z.string().uuid('Invalid court ID.');

export const createCourtSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Court name is required.')
    .max(100, 'Court name must be at most 100 characters.'),
  type: z
    .string()
    .trim()
    .min(1, 'Court type is required.')
    .max(60, 'Court type must be at most 60 characters.'),
  hourly_rate: z
    .number()
    .int('Hourly rate must be a whole number.')
    .min(0, 'Hourly rate cannot be negative.'),
  sort_order: z.number().int('Sort order must be a whole number.').default(0),
  venue_id: z.string().uuid('Invalid venue_id.').optional(),
});

export const patchCourtSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Court name cannot be empty.')
      .max(100, 'Court name must be at most 100 characters.')
      .optional(),
    type: z
      .string()
      .trim()
      .min(1, 'Court type cannot be empty.')
      .max(60, 'Court type must be at most 60 characters.')
      .optional(),
    hourly_rate: z
      .number()
      .int('Hourly rate must be a whole number.')
      .min(0, 'Hourly rate cannot be negative.')
      .optional(),
    sort_order: z.number().int('Sort order must be a whole number.').optional(),
    is_active: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided.',
  });

export type CreateCourtInput = z.infer<typeof createCourtSchema>;
export type PatchCourtInput = z.infer<typeof patchCourtSchema>;
