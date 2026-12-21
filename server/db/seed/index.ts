import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createPool, withTransaction } from '../../src/lib/db.js';
import { hashPassword } from '../../src/modules/auth/password.js';
import { normalizeEmail } from '../../src/modules/auth/validation.js';

const seedEnvSchema = z
  .object({
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    OWNER_EMAIL: z
      .string()
      .email('OWNER_EMAIL must be a valid email')
      .transform(normalizeEmail),
    OWNER_PASSWORD: z
      .string()
      .min(8, 'OWNER_PASSWORD must be at least 8 characters')
      .max(128, 'OWNER_PASSWORD must be at most 128 characters'),
    ADMIN_EMAIL: z
      .string()
      .email('ADMIN_EMAIL must be a valid email')
      .transform(normalizeEmail),
    ADMIN_PASSWORD: z
      .string()
      .min(8, 'ADMIN_PASSWORD must be at least 8 characters')
      .max(128, 'ADMIN_PASSWORD must be at most 128 characters'),
  })
  .superRefine((data, ctx) => {
    if (data.OWNER_EMAIL === data.ADMIN_EMAIL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ADMIN_EMAIL'],
        message: 'OWNER_EMAIL and ADMIN_EMAIL must be distinct',
      });
    }
  });

export type SeedEnv = z.infer<typeof seedEnvSchema>;

export function loadSeedEnv(rawEnv: NodeJS.ProcessEnv = process.env): SeedEnv {
  const parsed = seedEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid seed environment: ${details}`);
  }
  return parsed.data;
}

export interface SeedResult {
  ownerInserted: boolean;
  adminInserted: boolean;
}

export async function seedInitialAccounts(pool: Pool, seedEnv: SeedEnv): Promise<SeedResult> {
  const [ownerHash, adminHash] = await Promise.all([
    hashPassword(seedEnv.OWNER_PASSWORD),
    hashPassword(seedEnv.ADMIN_PASSWORD),
  ]);

  const ownerRes = await pool.query(
    `INSERT INTO public.users (name, email, phone, password_hash, role, is_active)
     VALUES ($1, $2, NULL, $3, 'OWNER', TRUE)
     ON CONFLICT ((LOWER(email))) DO NOTHING`,
    ['Venue Owner', seedEnv.OWNER_EMAIL, ownerHash],
  );

  const adminRes = await pool.query(
    `INSERT INTO public.users (name, email, phone, password_hash, role, is_active)
     VALUES ($1, $2, NULL, $3, 'ADMIN', TRUE)
     ON CONFLICT ((LOWER(email))) DO NOTHING`,
    ['System Admin', seedEnv.ADMIN_EMAIL, adminHash],
  );

  return {
    ownerInserted: (ownerRes.rowCount ?? 0) > 0,
    adminInserted: (adminRes.rowCount ?? 0) > 0,
  };
}

export interface VenueSeedResult {
  settingsInserted: boolean;
  courtsInserted: number;
}

const DEFAULT_COURTS: ReadonlyArray<{
  name: string;
  type: string;
  hourlyRate: number;
  sortOrder: number;
}> = [
  { name: 'Court 1', type: 'Outdoor', hourlyRate: 500, sortOrder: 1 },
  { name: 'Court 2', type: 'Outdoor', hourlyRate: 500, sortOrder: 2 },
  { name: 'Court 3', type: 'Outdoor', hourlyRate: 500, sortOrder: 3 },
];

export async function seedVenueAndCourts(pool: Pool): Promise<VenueSeedResult> {
  return withTransaction(pool, async (client) => {
    const settingsRes = await client.query(
      `INSERT INTO public.venue_settings (
         id, timezone, open_time, close_time, currency,
         booking_window_days, lead_cutoff_min, cancel_cutoff_hours,
         hold_minutes, review_window_hours, no_show_grace_min,
         max_hours_per_booking, max_pending_per_user, proof_required
       )
       VALUES (1, 'Asia/Manila', '06:00:00', '22:00:00', 'PHP', 14, 60, 12, 15, 12, 15, 4, 2, TRUE)
       ON CONFLICT (id) DO NOTHING`,
    );

    const countRes = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM public.courts`,
    );
    let courtsInserted = 0;

    if (countRes.rows[0].count === 0) {
      for (const court of DEFAULT_COURTS) {
        const res = await client.query(
          `INSERT INTO public.courts (name, type, hourly_rate, is_active, sort_order)
           VALUES ($1, $2, $3, TRUE, $4)
           ON CONFLICT (name) DO NOTHING`,
          [court.name, court.type, court.hourlyRate, court.sortOrder],
        );
        courtsInserted += res.rowCount ?? 0;
      }
    }

    return {
      settingsInserted: (settingsRes.rowCount ?? 0) > 0,
      courtsInserted,
    };
  });
}

async function main(): Promise<void> {
  dotenv.config({ path: new URL('../../.env', import.meta.url) });
  const seedEnv = loadSeedEnv(process.env);
  const pool = createPool(seedEnv.DATABASE_URL);
  try {
    const accounts = await seedInitialAccounts(pool, seedEnv);
    const venue = await seedVenueAndCourts(pool);
    console.log(
      `Seed complete: owner ${accounts.ownerInserted ? 'inserted' : 'already existed'}, admin ${accounts.adminInserted ? 'inserted' : 'already existed'}, settings ${venue.settingsInserted ? 'inserted' : 'already existed'}, courts inserted=${venue.courtsInserted}.`,
    );
  } finally {
    await pool.end();
  }
}

const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Seed failed';
    console.error(message);
    process.exitCode = 1;
  });
}
