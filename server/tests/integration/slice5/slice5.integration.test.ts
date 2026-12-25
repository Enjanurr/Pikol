import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { Express } from 'express';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../../helpers/reset-db.js';
import { seedInitialAccounts, seedVenueAndCourts } from '../../../db/seed/index.js';
import { createApp } from '../../../src/app.js';
import { createPool } from '../../../src/lib/db.js';
import type { RuntimeConfig } from '../../../src/lib/env.js';
import {
  addDaysToDateString,
  getVenueLocalParts,
  venueDateHourToUtc,
} from '../../../src/lib/time.js';
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../../../src/modules/auth/cookies.js';
import { hashRefreshToken, signAccessToken } from '../../../src/modules/auth/tokens.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../.env') });

const APP_ORIGIN = 'http://localhost:5173';
const SWEEP_SECRET = 'slice5-test-sweep-secret-123456';
const SEED_ENV = {
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: 'owner-password-1',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'admin-password-1',
};

function getSafeTestDatabaseUrl(): string {
  const testUrl = process.env.TEST_DATABASE_URL?.trim();
  const mainUrl = process.env.DATABASE_URL?.trim();
  if (!testUrl || testUrl.includes('CHANGE_ME')) {
    throw new Error('TEST_DATABASE_URL must be configured to a separate real PostgreSQL test DB.');
  }
  if (mainUrl && testUrl === mainUrl) {
    throw new Error('TEST_DATABASE_URL must be distinct from DATABASE_URL.');
  }
  return testUrl;
}

function getSetCookies(res: request.Response): string[] {
  const raw = res.headers['set-cookie'];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [String(raw)];
}

function cookiePairFrom(res: request.Response, name: string): string {
  const match = getSetCookies(res).find((c) => c.startsWith(`${name}=`));
  if (!match) throw new Error(`Expected cookie ${name} in response.`);
  return match.split(';', 1)[0];
}

describe('Slice 5 Owner Operations & Admin Owner-Account Management (real PostgreSQL)', () => {
  let pool: Pool;
  let app: Express;
  let config: RuntimeConfig;
  let tomorrowDate: string;

  async function loginAs(
    email: string,
    password: string,
  ): Promise<{ accessCookie: string; refreshCookie: string; userId: string }> {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email, password })
      .expect(200);
    return {
      accessCookie: cookiePairFrom(res, ACCESS_COOKIE_NAME),
      refreshCookie: cookiePairFrom(res, REFRESH_COOKIE_NAME),
      userId: res.body.user.id as string,
    };
  }

  async function createBookerWithCookie(label: string): Promise<{ cookie: string; userId: string }> {
    const userId = randomUUID();
    const familyId = randomUUID();
    const jti = randomUUID();
    const email = `s5-${label}-${randomBytes(3).toString('hex')}@example.com`;
    await pool.query(
      `INSERT INTO public.users (id, name, email, phone, password_hash, role, is_active)
       VALUES ($1, $2, $3, NULL, '$argon2id$dummy', 'BOOKER', TRUE)`,
      [userId, `Booker ${label}`, email],
    );
    await pool.query(
      `INSERT INTO public.refresh_tokens (id, user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
      [jti, userId, familyId, hashRefreshToken(`tok-${jti}`)],
    );
    const access = await signAccessToken({ sub: userId, sid: familyId }, config.accessTokenSecret, 900);
    return { cookie: `${ACCESS_COOKIE_NAME}=${access}`, userId };
  }

  async function firstCourt(): Promise<{ id: string; hourly_rate: number }> {
    const res = await pool.query<{ id: string; hourly_rate: number }>(
      `SELECT id, hourly_rate FROM public.courts ORDER BY sort_order ASC LIMIT 1`,
    );
    return res.rows[0];
  }

  beforeAll(async () => {
    const testDbUrl = getSafeTestDatabaseUrl();
    pool = createPool(testDbUrl, { connectionTimeoutMillis: 60_000 });

    config = {
      nodeEnv: 'test',
      port: 3001,
      trustProxy: 0,
      databaseUrl: testDbUrl,
      appOrigin: APP_ORIGIN,
      cookieSecure: false,
      accessTokenSecret: randomBytes(32).toString('hex'),
      refreshTokenSecret: randomBytes(32).toString('hex'),
      accessTokenTtlSeconds: 900,
      refreshTokenTtlSeconds: 604_800,
      supabaseStorageBucket: 'payment-proofs',
      sweepJobSecret: SWEEP_SECRET,
    };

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
    tomorrowDate = addDaysToDateString(
      getVenueLocalParts(nowRes.rows[0].db_now, 'Asia/Manila').date,
      1,
    );
  });

  beforeEach(async () => {
    app = createApp({ pool, config, disableRateLimit: true });
    await resetTestDatabase(pool);
    await seedInitialAccounts(pool, { DATABASE_URL: config.databaseUrl, ...SEED_ENV });
    await seedVenueAndCourts(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('enforces guest 401, BOOKER 403 on owner+admin, OWNER 403 on admin, and strict CSRF Origin checks', async () => {
    const booker = await createBookerWithCookie('rbac');
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const fakeId = randomUUID();

    // Guest 401
    await request(app).post('/api/owner/walk-ins').set('Origin', APP_ORIGIN).send({}).expect(401);
    await request(app).post('/api/owner/blocks').set('Origin', APP_ORIGIN).send({}).expect(401);
    await request(app)
      .post(`/api/owner/bookings/${fakeId}/no-show`)
      .set('Origin', APP_ORIGIN)
      .send({})
      .expect(401);
    await request(app).get('/api/admin/owners').expect(401);
    await request(app).post('/api/admin/owners').set('Origin', APP_ORIGIN).send({}).expect(401);
    await request(app)
      .patch(`/api/admin/owners/${fakeId}`)
      .set('Origin', APP_ORIGIN)
      .send({ is_active: false })
      .expect(401);

    // BOOKER 403
    await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({})
      .expect(403);
    await request(app)
      .post('/api/owner/blocks')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({})
      .expect(403);
    await request(app)
      .post(`/api/owner/bookings/${fakeId}/no-show`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({})
      .expect(403);
    await request(app).get('/api/admin/owners').set('Cookie', booker.cookie).expect(403);
    await request(app)
      .post('/api/admin/owners')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({})
      .expect(403);
    await request(app)
      .patch(`/api/admin/owners/${fakeId}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ is_active: false })
      .expect(403);

    // OWNER 403 on all ADMIN-only owner-account endpoints
    await request(app).get('/api/admin/owners').set('Cookie', owner.accessCookie).expect(403);
    await request(app)
      .post('/api/admin/owners')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({})
      .expect(403);
    await request(app)
      .patch(`/api/admin/owners/${fakeId}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({ is_active: false })
      .expect(403);

    // CSRF Origin checks on state-changing routes
    for (const badOrigin of [undefined, 'null', 'https://evil.example']) {
      for (const reqInfo of [
        { method: 'post' as const, path: '/api/owner/walk-ins', cookie: owner.accessCookie },
        { method: 'post' as const, path: '/api/owner/blocks', cookie: owner.accessCookie },
        {
          method: 'post' as const,
          path: `/api/owner/bookings/${fakeId}/no-show`,
          cookie: owner.accessCookie,
        },
        { method: 'post' as const, path: '/api/admin/owners', cookie: admin.accessCookie },
        {
          method: 'patch' as const,
          path: `/api/admin/owners/${fakeId}`,
          cookie: admin.accessCookie,
        },
      ]) {
        const req = request(app)[reqInfo.method](reqInfo.path).set('Cookie', reqInfo.cookie);
        if (badOrigin !== undefined) req.set('Origin', badOrigin);
        await req.send({}).expect(403);
      }
    }
  });

  it('creates walk-ins and blocks with server pricing, rejects overlaps (409), and expires overdue holds', async () => {
    const booker = await createBookerWithCookie('wk');
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const court = await firstCourt();

    const start10 = venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString();
    const end12 = venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString();

    // Walk-in ignores client price/status and computes server total_price
    const walkInRes = await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({
        court_id: court.id,
        start_at: start10,
        end_at: end12,
        guest_name: 'Walk-in Guest',
        guest_phone: '09171234567',
        total_price: 1,
        status: 'PENDING',
      })
      .expect(201);
    expect(walkInRes.body.booking.kind).toBe('WALK_IN');
    expect(walkInRes.body.booking.status).toBe('CONFIRMED');
    expect(walkInRes.body.booking.total_price).toBe(court.hourly_rate * 2);

    // Maintenance block succeeds on open slot with total_price = 0
    const start12 = venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString();
    const end14 = venueDateHourToUtc(tomorrowDate, 14, 'Asia/Manila').toISOString();
    const blockRes = await request(app)
      .post('/api/owner/blocks')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.accessCookie)
      .send({
        court_id: court.id,
        start_at: start12,
        end_at: end14,
        note: 'Net replacement',
      })
      .expect(201);
    expect(blockRes.body.booking.kind).toBe('BLOCK');
    expect(blockRes.body.booking.total_price).toBe(0);

    // Overlapping walk-in over walk-in and over block -> 409
    await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({
        court_id: court.id,
        start_at: start10,
        end_at: end12,
        guest_name: 'Overlap',
      })
      .expect(409);
    await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({
        court_id: court.id,
        start_at: start12,
        end_at: end14,
        guest_name: 'Overlap Block',
      })
      .expect(409);

    // Overlapping block over walk-in -> 409
    await request(app)
      .post('/api/owner/blocks')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({
        court_id: court.id,
        start_at: start10,
        end_at: end12,
        note: 'Should conflict',
      })
      .expect(409);

    // Walk-in over an un-swept overdue PENDING hold expires it and succeeds (201)
    const start15 = venueDateHourToUtc(tomorrowDate, 15, 'Asia/Manila').toISOString();
    const end16 = venueDateHourToUtc(tomorrowDate, 16, 'Asia/Manila').toISOString();
    const overdueId = randomUUID();
    await pool.query(
      `INSERT INTO public.bookings (
         id, court_id, user_id, kind, status, start_at, end_at, total_price, expires_at, created_by
       ) VALUES ($1, $2, $3, 'ONLINE', 'PENDING', $4, $5, $6, now() - interval '5 minutes', $3)`,
      [overdueId, court.id, booker.userId, start15, end16, court.hourly_rate],
    );
    await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({
        court_id: court.id,
        start_at: start15,
        end_at: end16,
        guest_name: 'Replaces Overdue',
      })
      .expect(201);
    const oldHold = await pool.query<{ status: string }>(
      `SELECT status FROM public.bookings WHERE id = $1`,
      [overdueId],
    );
    expect(oldHold.rows[0].status).toBe('EXPIRED');

    // Past ended hour, blank guest_name, blank note, inactive court -> 422
    const pastDate = addDaysToDateString(tomorrowDate, -3);
    await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({
        court_id: court.id,
        start_at: venueDateHourToUtc(pastDate, 10, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(pastDate, 11, 'Asia/Manila').toISOString(),
        guest_name: 'Past Guest',
      })
      .expect(422);

    await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({ court_id: court.id, start_at: start15, end_at: end16, guest_name: '   ' })
      .expect(422);

    await request(app)
      .post('/api/owner/blocks')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({ court_id: court.id, start_at: start15, end_at: end16, note: '   ' })
      .expect(422);

    await pool.query(`UPDATE public.courts SET is_active = FALSE WHERE id = $1`, [court.id]);
    await request(app)
      .post('/api/owner/blocks')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({
        court_id: court.id,
        start_at: venueDateHourToUtc(tomorrowDate, 18, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 19, 'Asia/Manila').toISOString(),
        note: 'Inactive court',
      })
      .expect(422);
  });

  it('enforces no-show grace period and frees the current-hour slot for walk-ins', async () => {
    const booker = await createBookerWithCookie('ns');
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const court = await firstCourt();

    // Widen venue hours to 00:00..23:00 and compute current hour in UTC (safe across any wall clock)
    await pool.query(
      `UPDATE public.venue_settings SET timezone = 'UTC', open_time = '00:00:00', close_time = '23:00:00'`,
    );
    const nowRes = await pool.query<{ hour_floor: Date; elapsed_min: number }>(
      `SELECT
         date_trunc('hour', now()) AS hour_floor,
         FLOOR(EXTRACT(EPOCH FROM (now() - date_trunc('hour', now()))) / 60)::int AS elapsed_min`,
    );
    const currentHourStart = nowRes.rows[0].hour_floor;
    const currentHourEnd = new Date(currentHourStart.getTime() + 60 * 60_000);
    const elapsedMin = nowRes.rows[0].elapsed_min;

    // Pick a confirmed booking for the current hour (if UTC hour is 23, shift test hour to 22)
    const testStart =
      currentHourStart.getUTCHours() === 23
        ? new Date(currentHourStart.getTime() - 60 * 60_000)
        : currentHourStart;
    const testEnd = new Date(testStart.getTime() + 60 * 60_000);

    const onlineId = randomUUID();
    await pool.query(
      `INSERT INTO public.bookings (
         id, court_id, user_id, kind, status, start_at, end_at, total_price, created_by
       ) VALUES ($1, $2, $3, 'ONLINE', 'CONFIRMED', $4, $5, $6, $3)`,
      [onlineId, court.id, booker.userId, testStart, testEnd, court.hourly_rate],
    );

    // Block and PENDING cannot be marked NO_SHOW -> 409
    const blockStart = venueDateHourToUtc(tomorrowDate, 8, 'UTC');
    const blockEnd = venueDateHourToUtc(tomorrowDate, 9, 'UTC');
    const blockId = randomUUID();
    await pool.query(
      `INSERT INTO public.bookings (
         id, court_id, user_id, kind, status, start_at, end_at, total_price, note, created_by
       ) VALUES ($1, $2, NULL, 'BLOCK', 'CONFIRMED', $3, $4, 0, 'Maint', $5)`,
      [blockId, court.id, blockStart, blockEnd, owner.userId],
    );
    await request(app)
      .post(`/api/owner/bookings/${blockId}/no-show`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({})
      .expect(409);

    const pendingId = randomUUID();
    await pool.query(
      `INSERT INTO public.bookings (
         id, court_id, user_id, kind, status, start_at, end_at, total_price, expires_at, created_by
       ) VALUES ($1, $2, $3, 'ONLINE', 'PENDING', $4, $5, $6, now() + interval '10 minutes', $3)`,
      [
        pendingId,
        court.id,
        booker.userId,
        venueDateHourToUtc(tomorrowDate, 10, 'UTC'),
        venueDateHourToUtc(tomorrowDate, 11, 'UTC'),
        court.hourly_rate,
      ],
    );
    await request(app)
      .post(`/api/owner/bookings/${pendingId}/no-show`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({})
      .expect(409);

    // Before grace period ends -> 422
    await pool.query(`UPDATE public.venue_settings SET no_show_grace_min = $1`, [
      elapsedMin + 10,
    ]);
    await request(app)
      .post(`/api/owner/bookings/${onlineId}/no-show`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({})
      .expect(422);

    // At/after grace period -> 200 NO_SHOW
    await pool.query(`UPDATE public.venue_settings SET no_show_grace_min = 0`);
    const nsRes = await request(app)
      .post(`/api/owner/bookings/${onlineId}/no-show`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.accessCookie)
      .send({})
      .expect(200);
    expect(nsRes.body.booking.status).toBe('NO_SHOW');

    // Marking NO_SHOW frees the current hour immediately for a walk-in (201)
    if (testStart.getTime() === currentHourStart.getTime()) {
      const wkRes = await request(app)
        .post('/api/owner/walk-ins')
        .set('Origin', APP_ORIGIN)
        .set('Cookie', owner.accessCookie)
        .send({
          court_id: court.id,
          start_at: currentHourStart.toISOString(),
          end_at: currentHourEnd.toISOString(),
          guest_name: 'Current Hour Walk-in',
        })
        .expect(201);
      expect(wkRes.body.booking.status).toBe('CONFIRMED');
    }
  });

  it('auto-completes ended CONFIRMED bookings idempotently and filters/paginates owner bookings', async () => {
    const booker = await createBookerWithCookie('sw');
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const court = await firstCourt();

    const pastDate = addDaysToDateString(tomorrowDate, -2);
    const endedId = randomUUID();
    await pool.query(
      `INSERT INTO public.bookings (
         id, court_id, user_id, kind, status, start_at, end_at, total_price, created_by
       ) VALUES ($1, $2, $3, 'ONLINE', 'CONFIRMED', $4, $5, $6, $3)`,
      [
        endedId,
        court.id,
        booker.userId,
        venueDateHourToUtc(pastDate, 10, 'Asia/Manila'),
        venueDateHourToUtc(pastDate, 11, 'Asia/Manila'),
        court.hourly_rate,
      ],
    );

    // Effective COMPLETED before sweep runs
    const preSweep = await request(app)
      .get(`/api/owner/bookings?status=COMPLETED&date_from=${pastDate}&date_to=${pastDate}&limit=10`)
      .set('Cookie', owner.accessCookie)
      .expect(200);
    expect(preSweep.body.total).toBe(1);
    expect(preSweep.body.bookings[0].id).toBe(endedId);
    expect(preSweep.body.bookings[0].status).toBe('COMPLETED');
    expect(preSweep.body.bookings[0].can_mark_no_show).toBe(true);

    // Sweep transitions row in DB and is idempotent on repeat
    const sweep1 = await request(app)
      .post('/api/jobs/sweep')
      .set('X-Sweep-Secret', SWEEP_SECRET)
      .expect(200);
    expect(sweep1.body.completedCount).toBe(1);

    const dbRow = await pool.query<{ status: string }>(
      `SELECT status FROM public.bookings WHERE id = $1`,
      [endedId],
    );
    expect(dbRow.rows[0].status).toBe('COMPLETED');

    const sweep2 = await request(app)
      .post('/api/jobs/sweep')
      .set('X-Sweep-Secret', SWEEP_SECRET)
      .expect(200);
    expect(sweep2.body).toEqual({ expiredCount: 0, completedCount: 0 });
  });

  it('lets ADMIN create, disable (revoking sessions), and re-enable OWNER without restoring old sessions', async () => {
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const booker = await createBookerWithCookie('nonowner');

    // Create new OWNER (role override ignored; zero password_hash in response)
    const createRes = await request(app)
      .post('/api/admin/owners')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.accessCookie)
      .send({
        name: 'Second Owner',
        email: 'Owner2@Example.com',
        password: 'second-owner-password',
        phone: '09170001111',
        venue_name: 'Riverside Pickleball',
        venue_location: 'Quezon City',
        role: 'ADMIN',
      })
      .expect(201);
    const owner2Id = createRes.body.owner.id as string;
    expect(createRes.body.owner.role).toBe('OWNER');
    expect(createRes.body.owner.email).toBe('owner2@example.com');
    expect(createRes.body.owner.is_active).toBe(true);
    expect(JSON.stringify(createRes.body)).not.toContain('password_hash');

    // Duplicate email (case-insensitive) -> 409
    await request(app)
      .post('/api/admin/owners')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.accessCookie)
      .send({
        name: 'Dup Owner',
        email: 'owner2@example.com',
        password: 'another-password-1',
        venue_name: 'Dup Venue',
      })
      .expect(409);

    // Appears in GET /api/admin/owners
    const listRes = await request(app)
      .get('/api/admin/owners')
      .set('Cookie', admin.accessCookie)
      .expect(200);
    expect(listRes.body.owners.some((o: { id: string }) => o.id === owner2Id)).toBe(true);

    // New OWNER logs in and accesses protected owner route
    const owner2Session = await loginAs('owner2@example.com', 'second-owner-password');
    await request(app)
      .get('/api/owner/courts')
      .set('Cookie', owner2Session.accessCookie)
      .expect(200);

    // ADMIN disables OWNER -> revokes all refresh tokens as DISABLED
    const disableRes = await request(app)
      .patch(`/api/admin/owners/${owner2Id}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.accessCookie)
      .send({ is_active: false })
      .expect(200);
    expect(disableRes.body.owner.is_active).toBe(false);

    const tokenRes = await pool.query<{ revoke_reason: string | null }>(
      `SELECT revoke_reason FROM public.refresh_tokens WHERE user_id = $1`,
      [owner2Id],
    );
    expect(tokenRes.rows.length).toBeGreaterThanOrEqual(1);
    expect(tokenRes.rows.every((r) => r.revoke_reason === 'DISABLED')).toBe(true);

    // Disabled OWNER cannot access protected routes, refresh, or log in
    await request(app)
      .get('/api/owner/courts')
      .set('Cookie', owner2Session.accessCookie)
      .expect(401);
    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner2Session.refreshCookie)
      .expect(401);
    await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email: 'owner2@example.com', password: 'second-owner-password' })
      .expect(401);

    // ADMIN re-enables OWNER -> old sessions STILL fail (401), fresh login succeeds (200)
    const enableRes = await request(app)
      .patch(`/api/admin/owners/${owner2Id}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.accessCookie)
      .send({ is_active: true })
      .expect(200);
    expect(enableRes.body.owner.is_active).toBe(true);

    await request(app)
      .get('/api/owner/courts')
      .set('Cookie', owner2Session.accessCookie)
      .expect(401);
    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner2Session.refreshCookie)
      .expect(401);

    const freshSession = await loginAs('owner2@example.com', 'second-owner-password');
    await request(app)
      .get('/api/owner/courts')
      .set('Cookie', freshSession.accessCookie)
      .expect(200);

    // Patching ADMIN or BOOKER via /api/admin/owners/:id returns 422
    await request(app)
      .patch(`/api/admin/owners/${admin.userId}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.accessCookie)
      .send({ is_active: false })
      .expect(422);
    await request(app)
      .patch(`/api/admin/owners/${booker.userId}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.accessCookie)
      .send({ is_active: false })
      .expect(422);
  });
});
