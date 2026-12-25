import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';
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
import { MAX_PROOF_BYTES, type ProofStorage } from '../../../src/lib/storage.js';
import { addDaysToDateString, getVenueLocalParts, venueDateHourToUtc } from '../../../src/lib/time.js';
import { ACCESS_COOKIE_NAME } from '../../../src/modules/auth/cookies.js';
import { hashRefreshToken, signAccessToken } from '../../../src/modules/auth/tokens.js';
import { BookingError } from '../../../src/modules/bookings/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../.env') });

const APP_ORIGIN = 'http://localhost:5173';
const SWEEP_SECRET = 'test-sweep-secret-value-123456';
const SEED_ENV = {
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: 'owner-password-1',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'admin-password-1',
};

const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 0x11),
]);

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

function createMemoryProofStorage() {
  const objects = new Map<string, { contentType: string; data: Buffer }>();
  const deletedKeys: string[] = [];

  const storage: ProofStorage = {
    async uploadProof({ key, contentType, data }) {
      objects.set(key, { contentType, data: Buffer.from(data) });
    },
    async deleteProof(key) {
      deletedKeys.push(key);
      objects.delete(key);
    },
    async getProofStream(key) {
      const entry = objects.get(key);
      if (!entry) {
        throw new BookingError(404, 'Not found');
      }
      return {
        contentType: entry.contentType,
        body: Readable.toWeb(Readable.from(entry.data)) as ReadableStream<Uint8Array>,
      };
    },
  };

  return { storage, objects, deletedKeys };
}

describe('Slice 3 Booker Booking, Hold Expiry, Proof Upload & My Bookings (real PostgreSQL)', () => {
  let pool: Pool;
  let app: Express;
  let config: RuntimeConfig;
  let tomorrowDate: string;
  let memStorage: ReturnType<typeof createMemoryProofStorage>;

  async function loginAs(email: string, password: string): Promise<{ cookie: string; userId: string }> {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email, password })
      .expect(200);
    return { cookie: accessCookieFrom(res), userId: res.body.user.id as string };
  }

  async function createBookerWithCookie(label: string): Promise<{ cookie: string; userId: string }> {
    const userId = randomUUID();
    const familyId = randomUUID();
    const jti = randomUUID();
    const email = `s3-${label}-${randomBytes(3).toString('hex')}@example.com`;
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
    memStorage = createMemoryProofStorage();
    app = createApp({ pool, config, proofStorage: memStorage.storage, disableRateLimit: true });
    await resetTestDatabase(pool);
    await seedInitialAccounts(pool, { DATABASE_URL: config.databaseUrl, ...SEED_ENV });
    await seedVenueAndCourts(pool);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('yields exactly 1 success (201) and 19 conflicts (409) across 20 simultaneous POST /api/bookings requests', async () => {
    const courtsRes = await pool.query<{ id: string }>(
      'SELECT id FROM public.courts ORDER BY sort_order ASC',
    );
    const courtId = courtsRes.rows[0].id;
    const startAt = venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString();
    const endAt = venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString();

    // Bulk-create 20 bookers with active session families.
    const cookies: string[] = [];
    const userValues: string[] = [];
    const tokenValues: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const uid = randomUUID();
      const fid = randomUUID();
      const jti = randomUUID();
      const th = hashRefreshToken(`race-${jti}`);
      userValues.push(`('${uid}', 'Racer ${i}', 'racer-${i}@example.com', '$argon2id$dummy', 'BOOKER', TRUE)`);
      tokenValues.push(`('${jti}', '${uid}', '${fid}', '${th}', now() + interval '1 day')`);
      const tok = await signAccessToken({ sub: uid, sid: fid }, config.accessTokenSecret, 900);
      cookies.push(`${ACCESS_COOKIE_NAME}=${tok}`);
    }
    await pool.query(
      `INSERT INTO public.users (id, name, email, password_hash, role, is_active) VALUES ${userValues.join(',')}`,
    );
    await pool.query(
      `INSERT INTO public.refresh_tokens (id, user_id, family_id, token_hash, expires_at) VALUES ${tokenValues.join(',')}`,
    );

    const responses = await Promise.all(
      cookies.map((cookie) =>
        request(app)
          .post('/api/bookings')
          .set('Origin', APP_ORIGIN)
          .set('Cookie', cookie)
          .send({ court_id: courtId, start_at: startAt, end_at: endAt }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(19);
  }, 90_000);

  it('enforces roles, server rules, idempotency_key 200/422, CSRF Origin 403, and booking rate limit 429', async () => {
    const courtsRes = await pool.query<{ id: string }>(
      'SELECT id FROM public.courts ORDER BY sort_order ASC',
    );
    const court1 = courtsRes.rows[0].id;
    const court2 = courtsRes.rows[1].id;
    const booker = await createBookerWithCookie('rules');
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);

    const startAt = venueDateHourToUtc(tomorrowDate, 14, 'Asia/Manila').toISOString();
    const endAt = venueDateHourToUtc(tomorrowDate, 15, 'Asia/Manila').toISOString();

    // Guest 401
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .send({ court_id: court1, start_at: startAt, end_at: endAt })
      .expect(401);

    // OWNER & ADMIN 403
    for (const staff of [owner, admin]) {
      await request(app)
        .post('/api/bookings')
        .set('Origin', APP_ORIGIN)
        .set('Cookie', staff.cookie)
        .send({ court_id: court1, start_at: startAt, end_at: endAt })
        .expect(403);
      await request(app).get('/api/bookings/mine').set('Cookie', staff.cookie).expect(403);
    }

    // Foreign Origin 403
    await request(app)
      .post('/api/bookings')
      .set('Origin', 'https://evil.example.com')
      .set('Cookie', booker.cookie)
      .send({ court_id: court1, start_at: startAt, end_at: endAt })
      .expect(403);

    // Past & out-of-window & out-of-hours -> 422
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court1,
        start_at: '2020-01-01T02:00:00.000Z',
        end_at: '2020-01-01T03:00:00.000Z',
      })
      .expect(422);
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court1,
        start_at: venueDateHourToUtc('2099-01-01', 10, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc('2099-01-01', 11, 'Asia/Manila').toISOString(),
      })
      .expect(422);

    // Idempotency key: 201 first, 200 replay, 422 mismatch
    const first = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court1,
        start_at: startAt,
        end_at: endAt,
        idempotency_key: 'idem-s3-1',
        total_price: 1, // ignored
      })
      .expect(201);
    expect(first.body.booking.total_price).toBe(500);

    const replay = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ court_id: court1, start_at: startAt, end_at: endAt, idempotency_key: 'idem-s3-1' })
      .expect(200);
    expect(replay.body.booking.id).toBe(first.body.booking.id);

    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ court_id: court2, start_at: startAt, end_at: endAt, idempotency_key: 'idem-s3-1' })
      .expect(422);

    // Rate limit (separate app instance with disableRateLimit: false, limit = 30)
    const limitedApp = createApp({
      pool,
      config,
      proofStorage: memStorage.storage,
      disableRateLimit: false,
    });
    let hit429 = false;
    for (let i = 0; i < 31; i += 1) {
      const r = await request(limitedApp)
        .post('/api/bookings')
        .set('Origin', APP_ORIGIN)
        .set('Cookie', booker.cookie)
        .send({ court_id: 'not-a-uuid', start_at: startAt, end_at: endAt });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  }, 90_000);

  it('expires holds safely without sweep and runs idempotent POST /api/jobs/sweep', async () => {
    const courtsRes = await pool.query<{ id: string }>(
      'SELECT id FROM public.courts ORDER BY sort_order ASC',
    );
    const c1 = courtsRes.rows[0].id;
    const bookerA = await createBookerWithCookie('expA');
    const bookerB = await createBookerWithCookie('expB');
    const startAt = venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString();
    const endAt = venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila').toISOString();

    const hold = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ court_id: c1, start_at: startAt, end_at: endAt })
      .expect(201);

    // Backdate hold to simulate server sleep / missed sweep.
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '10 minutes' WHERE id = $1`,
      [hold.body.booking.id],
    );

    // My Bookings shows EXPIRED even before sweep runs.
    const mine = await request(app).get('/api/bookings/mine').set('Cookie', bookerA.cookie).expect(200);
    expect(mine.body.bookings[0].status).toBe('EXPIRED');

    // Slot is immediately rebookable with sweep off.
    const rebook = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerB.cookie)
      .send({ court_id: c1, start_at: startAt, end_at: endAt })
      .expect(201);

    // Create an overdue PENDING and an ended CONFIRMED booking for sweep testing.
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '2 minutes' WHERE id = $1`,
      [rebook.body.booking.id],
    );
    await pool.query(
      `INSERT INTO public.bookings (court_id, user_id, kind, status, start_at, end_at, total_price, created_by)
       VALUES ($1, $2, 'ONLINE', 'CONFIRMED', $3, $4, 500, $2)`,
      [c1, bookerA.userId, '2026-12-01T02:00:00Z', '2026-12-01T03:00:00Z'],
    );

    // Bad/missing sweep secret -> 401
    await request(app).post('/api/jobs/sweep').expect(401);
    await request(app).post('/api/jobs/sweep').set('x-sweep-secret', 'wrong').expect(401);

    // Valid secret with NO Origin and NO cookies -> 200 and idempotent on repeat.
    const s1 = await request(app)
      .post('/api/jobs/sweep')
      .set('x-sweep-secret', SWEEP_SECRET)
      .expect(200);
    expect(s1.body).toEqual({ expiredCount: 1, completedCount: 1 });

    const s2 = await request(app)
      .post('/api/jobs/sweep')
      .set('x-sweep-secret', SWEEP_SECRET)
      .expect(200);
    expect(s2.body).toEqual({ expiredCount: 0, completedCount: 0 });
  });

  it('enforces ownership isolation (404), hides proof_file_key, and validates atomic one-time proof upload', async () => {
    const courtsRes = await pool.query<{ id: string }>(
      'SELECT id FROM public.courts ORDER BY sort_order ASC',
    );
    const c1 = courtsRes.rows[0].id;
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const bookerA = await createBookerWithCookie('ownA');
    const bookerB = await createBookerWithCookie('ownB');

    const startAt = venueDateHourToUtc(tomorrowDate, 16, 'Asia/Manila').toISOString();
    const endAt = venueDateHourToUtc(tomorrowDate, 17, 'Asia/Manila').toISOString();

    const created = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ court_id: c1, start_at: startAt, end_at: endAt })
      .expect(201);
    const bookingId = created.body.booking.id as string;

    // Booker B cannot read or upload proof for Booker A's booking (404).
    await request(app).get(`/api/bookings/${bookingId}`).set('Cookie', bookerB.cookie).expect(404);
    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerB.cookie)
      .attach('proof', VALID_PNG, 'receipt.png')
      .expect(404);

    // Spoofed file (text claiming image/jpeg) -> 422
    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .attach('proof', Buffer.from('fake image bytes'), { filename: 'fake.jpg', contentType: 'image/jpeg' })
      .expect(422);

    // Oversize file (> 5 MB) -> 413
    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .attach('proof', Buffer.alloc(MAX_PROOF_BYTES + 10), 'big.png')
      .expect(413);

    // Parallel duplicate valid uploads -> exact 1 200 and 1 409, only 1 object retained.
    const [u1, u2] = await Promise.all([
      request(app)
        .post(`/api/bookings/${bookingId}/proof`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', bookerA.cookie)
        .field('payment_reference', 'REF-999')
        .attach('proof', VALID_PNG, 'receipt1.png'),
      request(app)
        .post(`/api/bookings/${bookingId}/proof`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', bookerA.cookie)
        .field('payment_reference', 'REF-888')
        .attach('proof', VALID_PNG, 'receipt2.png'),
    ]);
    expect([u1.status, u2.status].sort()).toEqual([200, 409]);
    expect(memStorage.objects.size).toBe(1);

    const winner = u1.status === 200 ? u1 : u2;
    expect(winner.body.booking.proof_submitted).toBe(true);
    expect(JSON.stringify(winner.body)).not.toContain('proof_file_key');
    expect(JSON.stringify(winner.body)).not.toContain('proofs/');

    // Owner can read booking details without leaking proof_file_key.
    const ownerView = await request(app)
      .get(`/api/bookings/${bookingId}`)
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(ownerView.body.booking.proof_submitted).toBe(true);
    expect(JSON.stringify(ownerView.body)).not.toContain('proof_file_key');

    // Second upload attempt after submission -> 409 (and no extra object stored).
    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .attach('proof', VALID_PNG, 'retry.png')
      .expect(409);
    expect(memStorage.objects.size).toBe(1);

    // Upload after hold expiry -> 410.
    const expiring = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: c1,
        start_at: venueDateHourToUtc(tomorrowDate, 18, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 19, 'Asia/Manila').toISOString(),
      })
      .expect(201);
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [expiring.body.booking.id],
    );
    await request(app)
      .post(`/api/bookings/${expiring.body.booking.id}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .attach('proof', VALID_PNG, 'late.png')
      .expect(410);
  }, 60_000);
});
