import { z } from 'zod';
import { normalizeEmail } from '../auth/validation.js';

export const ownerIdParamSchema = z.string().uuid('Invalid owner account ID.');

export const createOwnerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required.')
    .max(120, 'Name must be at most 120 characters.'),
  email: z
    .string()
    .trim()
    .email('Please enter a valid email address.')
    .max(254, 'Email is too long.')
    .transform(normalizeEmail),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters.')
    .max(128, 'Password must be at most 128 characters.'),
  phone: z
    .string()
    .trim()
    .max(30, 'Phone number must be at most 30 characters.')
    .optional()
    .nullable()
    .transform((val) => {
      if (val === undefined || val === null || val === '') return null;
      return val;
    }),
  venue_name: z
    .string()
    .trim()
    .min(1, 'Venue name is required.')
    .max(120, 'Venue name must be at most 120 characters.'),
  venue_location: z
    .string()
    .trim()
    .max(200, 'Venue location must be at most 200 characters.')
    .optional()
    .default(''),
  payment_instructions: z
    .string()
    .trim()
    .max(1000, 'Payment instructions must be at most 1000 characters.')
    .optional()
    .nullable()
    .transform((val) => {
      if (val === undefined || val === null || val === '') return null;
      return val;
    }),
});

export const patchOwnerSchema = z.object({
  is_active: z.boolean({ required_error: 'is_active boolean is required.' }),
});

export type CreateOwnerInput = z.infer<typeof createOwnerSchema>;
export type PatchOwnerInput = z.infer<typeof patchOwnerSchema>;
