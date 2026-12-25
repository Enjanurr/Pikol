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
import type { ProofStorage } from '../../../src/lib/storage.js';
import { addDaysToDateString, getVenueLocalParts, venueDateHourToUtc } from '../../../src/lib/time.js';
import { ACCESS_COOKIE_NAME } from '../../../src/modules/auth/cookies.js';
import { createOnlineBooking } from '../../../src/modules/bookings/service.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../.env') });

const APP_ORIGIN = 'http://localhost:5173';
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

function accessCookieFrom(res: request.Response): string {
  const match = getSetCookies(res).find((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=`));
  if (!match) throw new Error('Expected access cookie in response.');
  return match.split(';', 1)[0];
}

describe('Slice 2 Courts CRUD, Venue Settings & Availability (real PostgreSQL)', () => {
  let pool: Pool;
  let app: Express;
  let config: RuntimeConfig;
  let tomorrowDate: string;

  async function loginAs(email: string, password: string): Promise<{ cookie: string; userId: string }> {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email, password })
      .expect(200);
    return { cookie: accessCookieFrom(res), userId: res.body.user.id as string };
  }

  async function registerBooker(email: string, name = 'Secret Booker'): Promise<{ cookie: string; userId: string }> {
    const res = await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({ name, email, password: 'booker-password-1', phone: '09171234567' })
      .expect(201);
    return { cookie: accessCookieFrom(res), userId: res.body.user.id as string };
  }

  beforeAll(async () => {
    const testDbUrl = getSafeTestDatabaseUrl();
    pool = createPool(testDbUrl);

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

    app = createApp({ pool, config, disableRateLimit: true });
  });

  beforeEach(async () => {
    await resetTestDatabase(pool);
    await seedInitialAccounts(pool, { DATABASE_URL: config.databaseUrl, ...SEED_ENV });
    await seedVenueAndCourts(pool);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('enforces guest 401, BOOKER 403, OWNER/ADMIN 200, and CSRF 403 on all management endpoints', async () => {
    const courtsRes = await pool.query<{ id: string }>('SELECT id FROM public.courts LIMIT 1');
    const courtId = courtsRes.rows[0].id;
    const booker = await registerBooker('booker@example.com');
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);

    // Guest gets 401 on every management endpoint
    await request(app).get('/api/owner/courts').expect(401);
    await request(app)
      .post('/api/owner/courts')
      .set('Origin', APP_ORIGIN)
      .send({ name: 'Guest Court', type: 'Outdoor', hourly_rate: 400 })
      .expect(401);
    await request(app)
      .patch(`/api/owner/courts/${courtId}`)
      .set('Origin', APP_ORIGIN)
      .send({ hourly_rate: 400 })
      .expect(401);
    await request(app).get('/api/owner/settings').expect(401);
    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .send({ lead_cutoff_min: 30 })
      .expect(401);

    // BOOKER gets 403 on every management endpoint
    await request(app).get('/api/owner/courts').set('Cookie', booker.cookie).expect(403);
    await request(app)
      .post('/api/owner/courts')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ name: 'Booker Court', type: 'Outdoor', hourly_rate: 400 })
      .expect(403);
    await request(app)
      .patch(`/api/owner/courts/${courtId}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ hourly_rate: 400 })
      .expect(403);
    await request(app).get('/api/owner/settings').set('Cookie', booker.cookie).expect(403);
    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ lead_cutoff_min: 30 })
      .expect(403);

    // OWNER and ADMIN succeed on reads/courts/own settings; ADMIN requires venue_id on writes; foreign Origin returns 403
    await request(app).get('/api/owner/courts').set('Cookie', owner.cookie).expect(200);
    await request(app).get('/api/owner/settings').set('Cookie', owner.cookie).expect(200);
    await request(app).get('/api/owner/settings').set('Cookie', admin.cookie).expect(200);
    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ lead_cutoff_min: 30 })
      .expect(200);
    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({ lead_cutoff_min: 30 })
      .expect(422);
    await request(app)
      .post('/api/owner/courts')
      .set('Origin', 'https://evil.example.com')
      .set('Cookie', owner.cookie)
      .send({ name: 'Evil', type: 'Outdoor', hourly_rate: 400 })
      .expect(403);
  });

  it('adds a 4th court dynamically to public courts & grid with no code change and rejects duplicates with 409', async () => {
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);

    const before = await request(app).get('/api/courts').expect(200);
    expect(before.body.courts).toHaveLength(3);

    const created = await request(app)
      .post('/api/owner/courts')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ name: 'Court 4', type: 'Indoor', hourly_rate: 700, sort_order: 4 })
      .expect(201);
    expect(created.body.court.name).toBe('Court 4');

    // Duplicate court name -> 409
    await request(app)
      .post('/api/owner/courts')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ name: 'Court 4', type: 'Outdoor', hourly_rate: 600 })
      .expect(409);

    const afterCourts = await request(app).get('/api/courts').expect(200);
    expect(afterCourts.body.courts).toHaveLength(4);
    expect(afterCourts.body.courts[3].name).toBe('Court 4');

    const grid = await request(app)
      .get(`/api/availability?date=${tomorrowDate}`)
      .expect(200);
    expect(grid.body.courts).toHaveLength(4);
    expect(grid.body.courts.map((c: { name: string }) => c.name)).toContain('Court 4');
  });

  it('preserves old prices on rate change, warns about future bookings on deactivate, keeps history, and reactivates', async () => {
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const booker = await registerBooker('hist@example.com');
    const courtsRes = await pool.query<{ id: string }>(
      'SELECT id FROM public.courts ORDER BY sort_order ASC',
    );
    const court1 = courtsRes.rows[0].id;

    const startAt = venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila');
    const endAt = venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila');
    const { booking } = await createOnlineBooking(
      pool,
      { id: booker.userId, role: 'BOOKER' },
      { courtId: court1, startAt, endAt },
    );
    expect(booking.total_price).toBe(1000);

    // Update hourly rate -> existing booking snapshot stays 1000.
    await request(app)
      .patch(`/api/owner/courts/${court1}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ hourly_rate: 800 })
      .expect(200);
    const dbBookingAfterRate = await pool.query<{ total_price: number }>(
      `SELECT total_price FROM public.bookings WHERE id = $1`,
      [booking.id],
    );
    expect(dbBookingAfterRate.rows[0].total_price).toBe(1000);

    // Deactivate court -> returns futureBookings warning, removes from public views, keeps DB row.
    const deact = await request(app)
      .patch(`/api/owner/courts/${court1}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ is_active: false })
      .expect(200);
    expect(deact.body.court.is_active).toBe(false);
    expect(deact.body.futureBookings).toHaveLength(1);
    expect(deact.body.futureBookings[0].id).toBe(booking.id);

    const publicCourts = await request(app).get('/api/courts').expect(200);
    expect(publicCourts.body.courts.map((c: { id: string }) => c.id)).not.toContain(court1);

    const gridAfterDeact = await request(app)
      .get(`/api/availability?date=${tomorrowDate}`)
      .expect(200);
    expect(gridAfterDeact.body.courts.map((c: { id: string }) => c.id)).not.toContain(court1);

    const stillExists = await pool.query(`SELECT id FROM public.bookings WHERE id = $1`, [
      booking.id,
    ]);
    expect(stillExists.rowCount).toBe(1);

    // Reactivate -> court returns to public views.
    await request(app)
      .patch(`/api/owner/courts/${court1}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ is_active: true })
      .expect(200);

    const reactivatedCourts = await request(app).get('/api/courts').expect(200);
    expect(reactivatedCourts.body.courts.map((c: { id: string }) => c.id)).toContain(court1);
  });

  it('shows Slice 1 bookings accurately on the grid (held/booked/blocked/open) with zero booker PII', async () => {
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const booker = await registerBooker('private-player@example.com', 'Confidential Name');
    const courtsRes = await pool.query<{ id: string }>(
      'SELECT id FROM public.courts ORDER BY sort_order ASC',
    );
    const c1 = courtsRes.rows[0].id;

    // 08:00 active PENDING (created via Slice 1 service) -> held
    await createOnlineBooking(
      pool,
      { id: booker.userId, role: 'BOOKER' },
      {
        courtId: c1,
        startAt: venueDateHourToUtc(tomorrowDate, 8, 'Asia/Manila'),
        endAt: venueDateHourToUtc(tomorrowDate, 9, 'Asia/Manila'),
      },
    );

    // 09:00 overdue PENDING -> open
    const overdue = await createOnlineBooking(
      pool,
      { id: booker.userId, role: 'BOOKER' },
      {
        courtId: c1,
        startAt: venueDateHourToUtc(tomorrowDate, 9, 'Asia/Manila'),
        endAt: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila'),
      },
    );
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '10 minutes' WHERE id = $1`,
      [overdue.booking.id],
    );

    // 10:00 CONFIRMED WALK_IN -> booked
    await pool.query(
      `INSERT INTO public.bookings (court_id, kind, status, start_at, end_at, total_price, guest_name, created_by)
       VALUES ($1, 'WALK_IN', 'CONFIRMED', $2, $3, 500, 'Hidden Guest', $4)`,
      [
        c1,
        venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila'),
        venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila'),
        owner.userId,
      ],
    );

    // 11:00 CONFIRMED BLOCK -> blocked
    await pool.query(
      `INSERT INTO public.bookings (court_id, kind, status, start_at, end_at, total_price, note, created_by)
       VALUES ($1, 'BLOCK', 'CONFIRMED', $2, $3, 0, 'Secret Maintenance Note', $4)`,
      [
        c1,
        venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila'),
        venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila'),
        owner.userId,
      ],
    );

    // 12:00 CANCELLED, 13:00 EXPIRED, 14:00 NO_SHOW -> all open
    for (const [hour, status] of [
      [12, 'CANCELLED'],
      [13, 'EXPIRED'],
      [14, 'NO_SHOW'],
    ] as const) {
      await pool.query(
        `INSERT INTO public.bookings (court_id, user_id, kind, status, start_at, end_at, total_price, created_by)
         VALUES ($1, $2, 'ONLINE', $3, $4, $5, 500, $2)`,
        [
          c1,
          booker.userId,
          status,
          venueDateHourToUtc(tomorrowDate, hour, 'Asia/Manila'),
          venueDateHourToUtc(tomorrowDate, hour + 1, 'Asia/Manila'),
        ],
      );
    }

    const res = await request(app)
      .get(`/api/availability?date=${tomorrowDate}`)
      .expect(200);

    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('Confidential Name');
    expect(raw).not.toContain('private-player@example.com');
    expect(raw).not.toContain('09171234567');
    expect(raw).not.toContain('Hidden Guest');
    expect(raw).not.toContain('Secret Maintenance Note');
    expect(raw).not.toContain(booker.userId);
    expect(raw).not.toMatch(/user_id|guest_name|payment_reference/i);

    const court1Grid = res.body.courts.find((c: { id: string }) => c.id === c1);
    const stateAt = (hour: number) => {
      const idx = res.body.slots.findIndex((s: { hour: number }) => s.hour === hour);
      return court1Grid.slots[idx].state;
    };

    expect(stateAt(7)).toBe('open');
    expect(stateAt(8)).toBe('held');
    expect(stateAt(9)).toBe('open'); // overdue PENDING
    expect(stateAt(10)).toBe('booked');
    expect(stateAt(11)).toBe('blocked');
    expect(stateAt(12)).toBe('open'); // CANCELLED
    expect(stateAt(13)).toBe('open'); // EXPIRED
    expect(stateAt(14)).toBe('open'); // NO_SHOW
  });

  it('validates venue timezone/hours, shifts grid UTC instants accurately, and rejects bad/out-of-window dates', async () => {
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const venueRes = await pool.query<{ id: string }>('SELECT id FROM public.venues LIMIT 1');
    const venueId = venueRes.rows[0].id;

    // Invalid timezone & hours -> 422
    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({ venue_id: venueId, timezone: 'Asia/Kolkata' })
      .expect(422);

    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({ venue_id: venueId, open_time: '22:00', close_time: '06:00' })
      .expect(422);

    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({ venue_id: venueId, open_time: '06:30' })
      .expect(422);

    // Change venue timezone to America/New_York and verify UTC slot shift.
    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({ venue_id: venueId, timezone: 'America/New_York', open_time: '08:00', close_time: '20:00' })
      .expect(200);

    const gridNy = await request(app)
      .get(`/api/availability?date=${tomorrowDate}`)
      .expect(200);
    expect(gridNy.body.timezone).toBe('America/New_York');
    expect(gridNy.body.slots[0].startAt).toBe(
      venueDateHourToUtc(tomorrowDate, 8, 'America/New_York').toISOString(),
    );

    // Bad & out-of-window dates -> 422
    await request(app).get('/api/availability?date=not-a-date').expect(422);
    await request(app).get('/api/availability?date=2099-01-01').expect(422);
  });

  it('sets Cache-Control: no-store and reflects normal approval, walk-in, block, edge hours, conflicts, and releasing statuses', async () => {
    const stored = new Map<string, { contentType: string; data: Buffer }>();
    const memStorage: ProofStorage = {
      async uploadProof({ key, contentType, data }) {
        stored.set(key, { contentType, data });
      },
      async deleteProof(key) {
        stored.delete(key);
      },
      async getProofStream(key) {
        const item = stored.get(key);
        if (!item) throw new Error('not found');
        return {
          contentType: item.contentType,
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(item.data);
              controller.close();
            },
          }),
        };
      },
    };
    const appWithStorage = createApp({
      pool,
      config,
      proofStorage: memStorage,
      disableRateLimit: true,
    });

    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const booker = await registerBooker('avail-reg-booker@example.com');
    const venueRes = await pool.query<{ id: string }>('SELECT id FROM public.venues LIMIT 1');
    const venueId = venueRes.rows[0].id;
    const courtRes = await pool.query<{ id: string }>(
      `SELECT id FROM public.courts WHERE venue_id = $1 AND is_active = TRUE ORDER BY sort_order ASC LIMIT 1`,
      [venueId],
    );
    const courtId = courtRes.rows[0].id;

    const slotStateAt = async (date: string, hour: number) => {
      const res = await request(appWithStorage)
        .get(`/api/availability?date=${date}&venue_id=${venueId}`)
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const court = res.body.courts.find((c: { id: string }) => c.id === courtId);
      const idx = res.body.slots.findIndex((s: { hour: number }) => s.hour === hour);
      return court.slots[idx].state as string;
    };

    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );

    // Normal booker booking at opening edge hour (06:00-07:00 Asia/Manila, crosses UTC midnight).
    const c1Start = venueDateHourToUtc(tomorrowDate, 6, 'Asia/Manila').toISOString();
    const c1End = venueDateHourToUtc(tomorrowDate, 7, 'Asia/Manila').toISOString();
    const c1Create = await request(appWithStorage)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ court_id: courtId, start_at: c1Start, end_at: c1End, idempotency_key: randomUUID() })
      .expect(201);
    expect(await slotStateAt(tomorrowDate, 6)).toBe('held');

    await request(appWithStorage)
      .post(`/api/bookings/${c1Create.body.booking.id}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .attach('proof', png, { filename: 'proof.png', contentType: 'image/png' })
      .field('payment_reference', 'REG-C1')
      .expect(200);
    await request(appWithStorage)
      .post(`/api/owner/bookings/${c1Create.body.booking.id}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({})
      .expect(200);
    expect(await slotStateAt(tomorrowDate, 6)).toBe('booked');

    // Overlap guard on reserved slot.
    await request(appWithStorage)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ court_id: courtId, start_at: c1Start, end_at: c1End, idempotency_key: randomUUID() })
      .expect(409);

    // Owner walk-in (10:00-11:00) -> booked, overlap -> 409.
    const c2Start = venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString();
    const c2End = venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString();
    const c2Create = await request(appWithStorage)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ court_id: courtId, start_at: c2Start, end_at: c2End, guest_name: 'Walk-in Guest' })
      .expect(201);
    expect(await slotStateAt(tomorrowDate, 10)).toBe('booked');
    await request(appWithStorage)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ court_id: courtId, start_at: c2Start, end_at: c2End, idempotency_key: randomUUID() })
      .expect(409);

    // Owner block at closing edge hour (21:00-22:00) -> blocked.
    const c3Start = venueDateHourToUtc(tomorrowDate, 21, 'Asia/Manila').toISOString();
    const c3End = venueDateHourToUtc(tomorrowDate, 22, 'Asia/Manila').toISOString();
    await request(appWithStorage)
      .post('/api/owner/blocks')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ court_id: courtId, start_at: c3Start, end_at: c3End, note: 'Court lighting check' })
      .expect(201);
    expect(await slotStateAt(tomorrowDate, 21)).toBe('blocked');

    // Cancel frees the slot back to open.
    await request(appWithStorage)
      .post(`/api/bookings/${c2Create.body.booking.id}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ reason: 'Test cancellation' })
      .expect(200);
    expect(await slotStateAt(tomorrowDate, 10)).toBe('open');
  });
});
