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
  venueInserted: boolean;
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

const SECOND_OWNER_COURTS: ReadonlyArray<{
  name: string;
  type: string;
  hourlyRate: number;
  sortOrder: number;
}> = [
  { name: 'Court 1', type: 'Indoor', hourlyRate: 650, sortOrder: 1 },
  { name: 'Court 2', type: 'Indoor', hourlyRate: 650, sortOrder: 2 },
];

export async function seedVenueAndCourts(
  pool: Pool,
  options?: {
    ownerId?: string;
    venueName?: string;
    venueLocation?: string;
    paymentInstructions?: string | null;
    courts?: ReadonlyArray<{ name: string; type: string; hourlyRate: number; sortOrder: number }>;
  },
): Promise<VenueSeedResult> {
  return withTransaction(pool, async (client) => {
    let ownerId = options?.ownerId;
    if (!ownerId) {
      const ownerRes = await client.query<{ id: string }>(
        `SELECT id
         FROM public.users
         WHERE role = 'OWNER'
         ORDER BY created_at ASC, id ASC
         LIMIT 1`,
      );
      ownerId = ownerRes.rows[0]?.id;
    }
    if (!ownerId) {
      throw new Error('Cannot seed venue and default courts without an existing OWNER user.');
    }

    const venueInsert = await client.query<{ id: string }>(
      `INSERT INTO public.venues (owner_id, name, location, payment_instructions)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (owner_id) DO NOTHING
       RETURNING id`,
      [
        ownerId,
        options?.venueName ?? 'Pickle Court',
        options?.venueLocation ?? 'Main Venue',
        options?.paymentInstructions ?? 'Send GCash/bank payment and upload the receipt screenshot.',
      ],
    );
    const venueInserted = (venueInsert.rowCount ?? 0) > 0;

    let venueId = venueInsert.rows[0]?.id;
    if (!venueId) {
      const existingVenue = await client.query<{ id: string }>(
        `SELECT id FROM public.venues WHERE owner_id = $1`,
        [ownerId],
      );
      venueId = existingVenue.rows[0].id;
    }

    const settingsRes = await client.query(
      `INSERT INTO public.venue_settings (
         venue_id, timezone, open_time, close_time, currency,
         booking_window_days, lead_cutoff_min, cancel_cutoff_hours,
         hold_minutes, review_window_hours, no_show_grace_min,
         max_hours_per_booking, max_pending_per_user, proof_required
       )
       VALUES ($1, 'Asia/Manila', '06:00:00', '22:00:00', 'PHP', 14, 60, 12, 15, 12, 15, 4, 2, TRUE)
       ON CONFLICT (venue_id) DO NOTHING`,
      [venueId],
    );

    const countRes = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM public.courts WHERE venue_id = $1`,
      [venueId],
    );
    let courtsInserted = 0;

    if (countRes.rows[0].count === 0) {
      const courtList = options?.courts ?? DEFAULT_COURTS;
      for (const court of courtList) {
        const res = await client.query(
          `INSERT INTO public.courts (venue_id, name, type, hourly_rate, is_active, sort_order)
           VALUES ($1, $2, $3, $4, TRUE, $5)
           ON CONFLICT (venue_id, name) DO NOTHING`,
          [venueId, court.name, court.type, court.hourlyRate, court.sortOrder],
        );
        courtsInserted += res.rowCount ?? 0;
      }
    }

    return {
      venueInserted,
      settingsInserted: (settingsRes.rowCount ?? 0) > 0,
      courtsInserted,
    };
  });
}

export async function seedDemoOwnersAndVenues(
  pool: Pool,
  seedEnv: SeedEnv,
  rawEnv: NodeJS.ProcessEnv = process.env,
): Promise<{
  accounts: SeedResult;
  owner2Inserted: boolean;
  venue1: VenueSeedResult;
  venue2: VenueSeedResult;
}> {
  const accounts = await seedInitialAccounts(pool, seedEnv);

  const owner1Res = await pool.query<{ id: string }>(
    `SELECT id FROM public.users WHERE LOWER(email) = $1`,
    [seedEnv.OWNER_EMAIL],
  );
  const owner1Id = owner1Res.rows[0].id;

  const owner2Email = normalizeEmail(rawEnv.OWNER2_EMAIL?.trim() || 'owner2@example.com');
  const owner2Password = rawEnv.OWNER2_PASSWORD?.trim() || 'OwnerPass2!';
  const owner2Hash = await hashPassword(owner2Password);
  const owner2Insert = await pool.query<{ id: string }>(
    `INSERT INTO public.users (name, email, phone, password_hash, role, is_active)
     VALUES ($1, $2, NULL, $3, 'OWNER', TRUE)
     ON CONFLICT ((LOWER(email))) DO NOTHING
     RETURNING id`,
    ['Second Venue Owner', owner2Email, owner2Hash],
  );
  const owner2Inserted = (owner2Insert.rowCount ?? 0) > 0;
  let owner2Id = owner2Insert.rows[0]?.id;
  if (!owner2Id) {
    const existingOwner2 = await pool.query<{ id: string }>(
      `SELECT id FROM public.users WHERE LOWER(email) = $1`,
      [owner2Email],
    );
    owner2Id = existingOwner2.rows[0].id;
  }

  const venue1 = await seedVenueAndCourts(pool, {
    ownerId: owner1Id,
    venueName: 'Pickle Court',
    venueLocation: 'Main Venue',
    paymentInstructions: 'Send GCash/bank payment for Pickle Court and upload the receipt screenshot.',
    courts: DEFAULT_COURTS,
  });
  const venue2 = await seedVenueAndCourts(pool, {
    ownerId: owner2Id,
    venueName: 'Riverside Pickleball',
    venueLocation: 'Riverside Complex',
    paymentInstructions: 'Send GCash/bank payment for Riverside Pickleball and upload the receipt screenshot.',
    courts: SECOND_OWNER_COURTS,
  });

  return { accounts, owner2Inserted, venue1, venue2 };
}

async function main(): Promise<void> {
  dotenv.config({ path: new URL('../../.env', import.meta.url) });
  const seedEnv = loadSeedEnv(process.env);
  const pool = createPool(seedEnv.DATABASE_URL);
  try {
    const result = await seedDemoOwnersAndVenues(pool, seedEnv, process.env);
    console.log(
      `Seed complete: owner1 ${result.accounts.ownerInserted ? 'inserted' : 'existed'}, owner2 ${result.owner2Inserted ? 'inserted' : 'existed'}, admin ${result.accounts.adminInserted ? 'inserted' : 'existed'}, venue1 courts inserted=${result.venue1.courtsInserted}, venue2 courts inserted=${result.venue2.courtsInserted}.`,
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
