import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../../helpers/reset-db.js';
import { seedInitialAccounts, seedVenueAndCourts } from '../../../db/seed/index.js';
import { createPool } from '../../../src/lib/db.js';
import { addDaysToDateString, getVenueLocalParts, venueDateHourToUtc } from '../../../src/lib/time.js';
import { createOnlineBooking } from '../../../src/modules/bookings/service.js';
import { BookingError } from '../../../src/modules/bookings/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../.env') });

function getSafeTestDatabaseUrl(): string {
  const testUrl = process.env.TEST_DATABASE_URL?.trim();
  const mainUrl = process.env.DATABASE_URL?.trim();

  if (!testUrl || testUrl.includes('CHANGE_ME')) {
    throw new Error(
      'TEST_DATABASE_URL must be configured to a separate real PostgreSQL test database. Never run tests against DATABASE_URL.',
    );
  }
  if (mainUrl && testUrl === mainUrl) {
    throw new Error('TEST_DATABASE_URL must be distinct from DATABASE_URL.');
  }
  return testUrl;
}

describe('Slice 1 Bookings schema & integrity (real PostgreSQL)', () => {
  let pool: Pool;
  let tomorrowDate: string;
  let courtIds: string[];

  async function createUser(role: 'BOOKER' | 'OWNER' | 'ADMIN', suffix: string): Promise<string> {
    const res = await pool.query<{ id: string }>(
      `INSERT INTO public.users (name, email, phone, password_hash, role, is_active)
       VALUES ($1, $2, NULL, '$argon2id$dummy', $3, TRUE)
       RETURNING id`,
      [`User ${suffix}`, `u-${suffix}@example.com`, role],
    );
    return res.rows[0].id;
  }

  beforeAll(async () => {
    pool = createPool(getSafeTestDatabaseUrl());

    // Ensure Phase 1 auth tables exist first (idempotent; never editing 0001).
    const authSql = (
      await readFile(resolve(__dirname, '../../../db/migrations/0001_phase1_auth.sql'), 'utf8')
    ).split('-- Down Migration')[0];
    await pool.query(
      authSql
        .replace('CREATE TABLE public.users', 'CREATE TABLE IF NOT EXISTS public.users')
        .replace(
          'CREATE UNIQUE INDEX users_email_lower_uidx',
          'CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uidx',
        )
        .replace(
          'CREATE TABLE public.refresh_tokens',
          'CREATE TABLE IF NOT EXISTS public.refresh_tokens',
        )
        .replace(
          'CREATE INDEX refresh_tokens_user_family_idx',
          'CREATE INDEX IF NOT EXISTS refresh_tokens_user_family_idx',
        )
        .replace(
          'CREATE INDEX refresh_tokens_family_active_idx',
          'CREATE INDEX IF NOT EXISTS refresh_tokens_family_active_idx',
        ),
    );

    // Apply Slice 1 + Slice 6 + Multi-Owner + Split-Hours + Audit Trail migrations cleanly from scratch on test DB.
    await pool.query(
      'DROP TABLE IF EXISTS public.booking_audit_logs, public.bookings, public.courts, public.venue_settings, public.venues CASCADE',
    );
    await pool.query('DROP FUNCTION IF EXISTS public.prevent_booking_audit_logs_mutation()');
    const slice1Raw = await readFile(
      resolve(__dirname, '../../../db/migrations/0002_slice1_bookings.sql'),
      'utf8',
    );
    const [upSql] = slice1Raw.split('-- Down Migration');
    await pool.query(upSql);

    const slice6Raw = await readFile(
      resolve(__dirname, '../../../db/migrations/0003_court_owner_scoping.sql'),
      'utf8',
    );
    await pool.query(slice6Raw.split('-- Down Migration')[0]);

    const multiOwnerRaw = await readFile(
      resolve(__dirname, '../../../db/migrations/0004_multi_owner_venues.sql'),
      'utf8',
    );
    await pool.query(multiOwnerRaw.split('-- Down Migration')[0]);

    const splitHoursRaw = await readFile(
      resolve(__dirname, '../../../db/migrations/0005_split_hour_bookings.sql'),
      'utf8',
    );
    await pool.query(splitHoursRaw.split('-- Down Migration')[0]);

    const auditTrailRaw = await readFile(
      resolve(__dirname, '../../../db/migrations/0006_booking_audit_trail.sql'),
      'utf8',
    );
    await pool.query(auditTrailRaw.split('-- Down Migration')[0]);

    const nowRes = await pool.query<{ db_now: Date }>('SELECT now() AS db_now');
    const todayVenue = getVenueLocalParts(nowRes.rows[0].db_now, 'Asia/Manila').date;
    tomorrowDate = addDaysToDateString(todayVenue, 1);
  });

  beforeEach(async () => {
    await resetTestDatabase(pool);
    await seedInitialAccounts(pool, {
      DATABASE_URL: process.env.TEST_DATABASE_URL!,
      OWNER_EMAIL: 'fixture-owner@example.com',
      OWNER_PASSWORD: 'owner-password-1',
      ADMIN_EMAIL: 'fixture-admin@example.com',
      ADMIN_PASSWORD: 'admin-password-1',
    });
    await seedVenueAndCourts(pool);
    const courtsRes = await pool.query<{ id: string }>(
      'SELECT id FROM public.courts ORDER BY sort_order ASC',
    );
    courtIds = courtsRes.rows.map((r) => r.id);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('installs btree_gist, enforces exclusion constraint, enables RLS with 0 policies, and blocks non-bypass role', async () => {
    const extRes = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'btree_gist') AS exists`,
    );
    expect(extRes.rows[0].exists).toBe(true);

    const conRes = await pool.query<{ conname: string; contype: string }>(
      `SELECT conname, contype
       FROM pg_constraint
       WHERE conrelid = 'public.bookings'::regclass AND conname = 'bookings_no_overlap'`,
    );
    expect(conRes.rows).toEqual([{ conname: 'bookings_no_overlap', contype: 'x' }]);

    const rlsRes = await pool.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('venues', 'venue_settings', 'courts', 'bookings')
       ORDER BY relname`,
    );
    expect(rlsRes.rows).toEqual([
      { relname: 'bookings', relrowsecurity: true },
      { relname: 'courts', relrowsecurity: true },
      { relname: 'venue_settings', relrowsecurity: true },
      { relname: 'venues', relrowsecurity: true },
    ]);

    const policyRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM pg_policies
       WHERE schemaname = 'public' AND tablename IN ('venues', 'venue_settings', 'courts', 'bookings')`,
    );
    expect(policyRes.rows[0].count).toBe('0');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const anonRes = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AS exists`,
      );
      if (anonRes.rows[0].exists) {
        await client.query('SET LOCAL ROLE anon');
      } else {
        await client.query('CREATE ROLE rls_s1_probe NOLOGIN NOBYPASSRLS');
        await client.query('SET LOCAL ROLE rls_s1_probe');
      }

      for (const tbl of ['venues', 'venue_settings', 'courts', 'bookings']) {
        let blockedOrEmpty = false;
        try {
          const rows = await client.query(`SELECT * FROM public.${tbl}`);
          blockedOrEmpty = rows.rowCount === 0;
        } catch {
          blockedOrEmpty = true;
        }
        expect(blockedOrEmpty).toBe(true);
      }

      let insertFailed = false;
      try {
        await client.query(
          `INSERT INTO public.courts (name, type, hourly_rate) VALUES ('Blocked', 'Outdoor', 100)`,
        );
      } catch {
        insertFailed = true;
      }
      expect(insertFailed).toBe(true);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('seeds venue_settings and 3 default courts insert-only without overwriting or re-adding', async () => {
    // Re-running seed changes nothing.
    const second = await seedVenueAndCourts(pool);
    expect(second).toEqual({ venueInserted: false, settingsInserted: false, courtsInserted: 0 });

    // Modify settings and remove 2 courts (leaving 1) -> seed still does not overwrite or re-add.
    await pool.query(`UPDATE public.venue_settings SET max_hours_per_booking = 6`);
    await pool.query(`DELETE FROM public.courts WHERE sort_order > 1`);

    const third = await seedVenueAndCourts(pool);
    expect(third).toEqual({ venueInserted: false, settingsInserted: false, courtsInserted: 0 });

    const settings = await pool.query<{ max_hours_per_booking: number }>(
      `SELECT max_hours_per_booking FROM public.venue_settings`,
    );
    expect(settings.rows[0].max_hours_per_booking).toBe(6);

    const courts = await pool.query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM public.courts`);
    expect(courts.rows[0].count).toBe(1);

    // Phase 1 accounts seed also remains insert-only.
    const acctSeed = await seedInitialAccounts(pool, {
      DATABASE_URL: getSafeTestDatabaseUrl(),
      OWNER_EMAIL: 'owner@example.com',
      OWNER_PASSWORD: 'owner-password-1',
      ADMIN_EMAIL: 'admin@example.com',
      ADMIN_PASSWORD: 'admin-password-1',
    });
    expect(acctSeed).toEqual({ ownerInserted: true, adminInserted: true });
    expect(
      await seedInitialAccounts(pool, {
        DATABASE_URL: getSafeTestDatabaseUrl(),
        OWNER_EMAIL: 'owner@example.com',
        OWNER_PASSWORD: 'different-password-1',
        ADMIN_EMAIL: 'admin@example.com',
        ADMIN_PASSWORD: 'different-password-2',
      }),
    ).toEqual({ ownerInserted: false, adminInserted: false });
  });

  it('allows exact 1 success out of 10 parallel overlapping bookings and enforces raw DB exclusion', async () => {
    const startAt = venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila');
    const endAt = venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila');
    const userIds = await Promise.all(
      Array.from({ length: 10 }, (_, idx) => createUser('BOOKER', `race-${idx}`)),
    );

    const results = await Promise.allSettled(
      userIds.map((id) =>
        createOnlineBooking(pool, { id, role: 'BOOKER' }, { courtId: courtIds[0], startAt, endAt }),
      ),
    );

    const successes = results.filter((r) => r.status === 'fulfilled');
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(9);
    for (const f of failures) {
      expect(f.reason).toBeInstanceOf(BookingError);
      expect((f.reason as BookingError).statusCode).toBe(409);
    }

    // Also prove the raw SQL exclusion constraint independently rejects overlapping inserts (23P01).
    const extraUser = await createUser('BOOKER', 'raw-overlap');
    await expect(
      pool.query(
        `INSERT INTO public.bookings (court_id, user_id, kind, status, start_at, end_at, total_price, expires_at, created_by)
         VALUES ($1, $2, 'ONLINE', 'CONFIRMED', $3, $4, 1000, NULL, $2)`,
        [courtIds[0], extraUser, venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila'), venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila')],
      ),
    ).rejects.toMatchObject({ code: '23P01' });
  });

  it('allows back-to-back bookings and treats CANCELLED, EXPIRED, and NO_SHOW as non-blocking', async () => {
    const booker = await createUser('BOOKER', 'btb');
    const s10 = venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila');
    const s11 = venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila');
    const s12 = venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila');

    const b1 = await createOnlineBooking(pool, { id: booker, role: 'BOOKER' }, { courtId: courtIds[0], startAt: s10, endAt: s11 });
    const b2 = await createOnlineBooking(pool, { id: booker, role: 'BOOKER' }, { courtId: courtIds[0], startAt: s11, endAt: s12 });
    expect(b1.booking.total_price).toBe(500);
    expect(b1.booking.status).toBe('PENDING');
    expect(b1.booking.expires_at).not.toBeNull();
    expect(b2.booking.id).not.toBe(b1.booking.id);

    for (const nonBlocking of ['CANCELLED', 'EXPIRED', 'NO_SHOW'] as const) {
      await pool.query(`UPDATE public.bookings SET status = $2, expires_at = NULL WHERE id = $1`, [
        b1.booking.id,
        nonBlocking,
      ]);
      const other = await createUser('BOOKER', `nb-${nonBlocking.toLowerCase()}`);
      const rebooked = await createOnlineBooking(
        pool,
        { id: other, role: 'BOOKER' },
        { courtId: courtIds[0], startAt: s10, endAt: s11 },
      );
      expect(rebooked.booking.id).not.toBe(b1.booking.id);
      await pool.query(`UPDATE public.bookings SET status = 'CANCELLED', expires_at = NULL WHERE id = $1`, [
        rebooked.booking.id,
      ]);
    }
  });

  it('expires overdue PENDING holds without sweep and ignores overdue holds on other courts for hold limit', async () => {
    const booker = await createUser('BOOKER', 'expiry');
    const otherBooker = await createUser('BOOKER', 'expiry-other');
    const s10 = venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila');
    const s11 = venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila');
    const s12 = venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila');
    const s13 = venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila');

    // Create 2 holds on Court 2 & Court 3, then backdate their expires_at so both are overdue.
    const h1 = await createOnlineBooking(pool, { id: booker, role: 'BOOKER' }, { courtId: courtIds[1], startAt: s10, endAt: s11 });
    const h2 = await createOnlineBooking(pool, { id: booker, role: 'BOOKER' }, { courtId: courtIds[2], startAt: s11, endAt: s12 });
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '5 minutes' WHERE id IN ($1, $2)`,
      [h1.booking.id, h2.booking.id],
    );

    // Same user can still create 2 fresh active holds on Court 1 (overdue holds on other courts do NOT count).
    await createOnlineBooking(pool, { id: booker, role: 'BOOKER' }, { courtId: courtIds[0], startAt: s10, endAt: s11 });
    await createOnlineBooking(pool, { id: booker, role: 'BOOKER' }, { courtId: courtIds[0], startAt: s11, endAt: s12 });

    // 3rd active hold is rejected with 422.
    await expect(
      createOnlineBooking(pool, { id: booker, role: 'BOOKER' }, { courtId: courtIds[0], startAt: s12, endAt: s13 }),
    ).rejects.toMatchObject({ statusCode: 422 });

    // Another booker can immediately book the overdue slot on Court 2 with no sweep running.
    const taken = await createOnlineBooking(
      pool,
      { id: otherBooker, role: 'BOOKER' },
      { courtId: courtIds[1], startAt: s10, endAt: s11 },
    );
    expect(taken.booking.status).toBe('PENDING');

    const oldRow = await pool.query<{ status: string }>(
      `SELECT status FROM public.bookings WHERE id = $1`,
      [h1.booking.id],
    );
    expect(oldRow.rows[0].status).toBe('EXPIRED');
  });

  it('rejects inactive courts, blocks OWNER/ADMIN from online bookings, and respects proof_required=false', async () => {
    const booker = await createUser('BOOKER', 'rules');
    const owner = await createUser('OWNER', 'rules-owner');
    const admin = await createUser('ADMIN', 'rules-admin');
    const startAt = venueDateHourToUtc(tomorrowDate, 14, 'Asia/Manila');
    const endAt = venueDateHourToUtc(tomorrowDate, 16, 'Asia/Manila');

    await expect(
      createOnlineBooking(pool, { id: owner, role: 'OWNER' }, { courtId: courtIds[0], startAt, endAt }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      createOnlineBooking(pool, { id: admin, role: 'ADMIN' }, { courtId: courtIds[0], startAt, endAt }),
    ).rejects.toMatchObject({ statusCode: 403 });

    await pool.query(`UPDATE public.courts SET is_active = FALSE WHERE id = $1`, [courtIds[0]]);
    await expect(
      createOnlineBooking(pool, { id: booker, role: 'BOOKER' }, { courtId: courtIds[0], startAt, endAt }),
    ).rejects.toMatchObject({ statusCode: 422 });

    // proof_required = false creates CONFIRMED booking with server-calculated price snapshot.
    await pool.query(`UPDATE public.venue_settings SET proof_required = FALSE`);
    const confirmed = await createOnlineBooking(
      pool,
      { id: booker, role: 'BOOKER' },
      { courtId: courtIds[1], startAt, endAt },
    );
    expect(confirmed.booking.status).toBe('CONFIRMED');
    expect(confirmed.booking.expires_at).toBeNull();
    expect(confirmed.booking.total_price).toBe(1000);
  });

  it('replays idempotency_key with matching details (200) and rejects different details (422)', async () => {
    const booker = await createUser('BOOKER', 'idem');
    const startAt = venueDateHourToUtc(tomorrowDate, 8, 'Asia/Manila');
    const endAt = venueDateHourToUtc(tomorrowDate, 9, 'Asia/Manila');

    const first = await createOnlineBooking(
      pool,
      { id: booker, role: 'BOOKER' },
      { courtId: courtIds[0], startAt, endAt, idempotencyKey: 'key-123' },
    );
    expect(first.replayed).toBe(false);

    const replay = await createOnlineBooking(
      pool,
      { id: booker, role: 'BOOKER' },
      { courtId: courtIds[0], startAt, endAt, idempotencyKey: 'key-123' },
    );
    expect(replay.replayed).toBe(true);
    expect(replay.booking.id).toBe(first.booking.id);

    // Different court with same key -> 422
    await expect(
      createOnlineBooking(
        pool,
        { id: booker, role: 'BOOKER' },
        { courtId: courtIds[1], startAt, endAt, idempotencyKey: 'key-123' },
      ),
    ).rejects.toMatchObject({ statusCode: 422 });

    // Different time with same key -> 422
    await expect(
      createOnlineBooking(
        pool,
        { id: booker, role: 'BOOKER' },
        {
          courtId: courtIds[0],
          startAt: venueDateHourToUtc(tomorrowDate, 9, 'Asia/Manila'),
          endAt: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila'),
          idempotencyKey: 'key-123',
        },
      ),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it('enforces DB check constraints on WALK_IN, BLOCK, PENDING expiry, time order, and whole hours', async () => {
    const startAt = venueDateHourToUtc(tomorrowDate, 18, 'Asia/Manila');
    const endAt = venueDateHourToUtc(tomorrowDate, 19, 'Asia/Manila');
    const owner = await createUser('OWNER', 'checks-owner');

    // WALK_IN without created_by
    await expect(
      pool.query(
        `INSERT INTO public.bookings (court_id, kind, status, start_at, end_at, total_price, guest_name)
         VALUES ($1, 'WALK_IN', 'CONFIRMED', $2, $3, 500, 'Walk-in Guest')`,
        [courtIds[0], startAt, endAt],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // BLOCK without created_by
    await expect(
      pool.query(
        `INSERT INTO public.bookings (court_id, kind, status, start_at, end_at, total_price, note)
         VALUES ($1, 'BLOCK', 'CONFIRMED', $2, $3, 0, 'Maintenance')`,
        [courtIds[0], startAt, endAt],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // BLOCK with non-zero price
    await expect(
      pool.query(
        `INSERT INTO public.bookings (court_id, kind, status, start_at, end_at, total_price, note, created_by)
         VALUES ($1, 'BLOCK', 'CONFIRMED', $2, $3, 500, 'Maintenance', $4)`,
        [courtIds[0], startAt, endAt, owner],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // PENDING without expires_at
    await expect(
      pool.query(
        `INSERT INTO public.bookings (court_id, user_id, kind, status, start_at, end_at, total_price, created_by)
         VALUES ($1, $4, 'ONLINE', 'PENDING', $2, $3, 500, $4)`,
        [courtIds[0], startAt, endAt, owner],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // end_at <= start_at
    await expect(
      pool.query(
        `INSERT INTO public.bookings (court_id, kind, status, start_at, end_at, total_price, note, created_by)
         VALUES ($1, 'BLOCK', 'CONFIRMED', $2, $2, 0, 'Bad range', $3)`,
        [courtIds[0], startAt, owner],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // Non-whole-hour start_at
    await expect(
      pool.query(
        `INSERT INTO public.bookings (court_id, kind, status, start_at, end_at, total_price, note, created_by)
         VALUES ($1, 'BLOCK', 'CONFIRMED', $2, $3, 0, 'Half hour', $4)`,
        [courtIds[0], new Date(startAt.getTime() + 30 * 60_000), endAt, owner],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
