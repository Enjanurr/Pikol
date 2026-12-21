import { z } from 'zod';
import { isValidWholeHourTimezone, parseTimeToHour } from '../../lib/time.js';

const wholeHourTimeSchema = z.string().transform((value, ctx) => {
  try {
    const hour = parseTimeToHour(value);
    return `${String(hour).padStart(2, '0')}:00:00`;
  } catch (err) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: err instanceof Error ? err.message : 'Time must be on a whole-hour boundary.',
    });
    return z.NEVER;
  }
});

export const patchSettingsSchema = z
  .object({
    timezone: z
      .string()
      .trim()
      .refine(
        isValidWholeHourTimezone,
        'Timezone must be a valid IANA timezone with a whole-hour UTC offset.',
      )
      .optional(),
    open_time: wholeHourTimeSchema.optional(),
    close_time: wholeHourTimeSchema.optional(),
    currency: z
      .string()
      .trim()
      .min(1, 'Currency is required.')
      .max(10, 'Currency must be at most 10 characters.')
      .optional(),
    booking_window_days: z.number().int().min(1, 'Booking window must be at least 1 day.').optional(),
    lead_cutoff_min: z.number().int().min(0, 'Lead cutoff cannot be negative.').optional(),
    cancel_cutoff_hours: z.number().int().min(0, 'Cancel cutoff cannot be negative.').optional(),
    hold_minutes: z.number().int().min(1, 'Payment hold must be at least 1 minute.').optional(),
    review_window_hours: z
      .number()
      .int()
      .min(1, 'Review window must be at least 1 hour.')
      .optional(),
    no_show_grace_min: z.number().int().min(0, 'No-show grace cannot be negative.').optional(),
    max_hours_per_booking: z
      .number()
      .int()
      .min(1, 'Max hours per booking must be at least 1.')
      .optional(),
    max_pending_per_user: z
      .number()
      .int()
      .min(1, 'Max active pending holds must be at least 1.')
      .optional(),
    proof_required: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (Object.keys(data).length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At least one setting must be provided.',
      });
      return;
    }
    if (data.open_time !== undefined && data.close_time !== undefined) {
      const openHour = parseTimeToHour(data.open_time);
      const closeHour = parseTimeToHour(data.close_time);
      if (closeHour <= openHour) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['close_time'],
          message: 'Close time must be after open time.',
        });
      }
    }
  });

export type PatchSettingsInput = z.infer<typeof patchSettingsSchema>;
