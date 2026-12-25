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
import type { ProofStorage } from '../../../src/lib/storage.js';
import { addDaysToDateString, getVenueLocalParts, venueDateHourToUtc } from '../../../src/lib/time.js';
import { ACCESS_COOKIE_NAME } from '../../../src/modules/auth/cookies.js';
import { hashRefreshToken, signAccessToken } from '../../../src/modules/auth/tokens.js';
import { BookingError } from '../../../src/modules/bookings/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../.env') });

const APP_ORIGIN = 'http://localhost:5173';
const SWEEP_SECRET = 'slice4-test-sweep-secret-123456';
const SEED_ENV = {
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: 'owner-password-1',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'admin-password-1',
};

const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(48, 0x2a),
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
  const storage: ProofStorage = {
    async uploadProof({ key, contentType, data }) {
      objects.set(key, { contentType, data: Buffer.from(data) });
    },
    async deleteProof(key) {
      objects.delete(key);
    },
    async getProofStream(key) {
      const entry = objects.get(key);
      if (!entry) {
        throw new BookingError(404, 'Payment proof file not found.');
      }
      return {
        contentType: entry.contentType,
        body: Readable.toWeb(Readable.from(entry.data)) as ReadableStream<Uint8Array>,
      };
    },
  };
  return { storage, objects };
}

function binaryParser(res: request.Response, callback: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  res.on('end', () => {
    callback(null, Buffer.concat(chunks));
  });
}

describe('Slice 4 Payment Review, Proof Streaming & Cancellation (real PostgreSQL)', () => {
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
    const email = `s4-${label}-${randomBytes(3).toString('hex')}@example.com`;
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

  async function firstCourtId(): Promise<string> {
    const courtRes = await pool.query<{ id: string }>(
      `SELECT id FROM public.courts ORDER BY sort_order ASC LIMIT 1`,
    );
    return courtRes.rows[0].id;
  }

  async function createPendingBooking(
    bookerCookie: string,
    courtId: string,
    hour: number,
    date = tomorrowDate,
  ): Promise<string> {
    const startAt = venueDateHourToUtc(date, hour, 'Asia/Manila').toISOString();
    const endAt = venueDateHourToUtc(date, hour + 1, 'Asia/Manila').toISOString();
    const res = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerCookie)
      .send({ court_id: courtId, start_at: startAt, end_at: endAt })
      .expect(201);
    return res.body.booking.id as string;
  }

  async function uploadProof(bookerCookie: string, bookingId: string, ref = 'GCash #12345') {
    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerCookie)
      .field('payment_reference', ref)
      .attach('proof', VALID_PNG, { filename: 'receipt.png', contentType: 'image/png' })
      .expect(200);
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
    await pool.end();
  });

  it('enforces guest 401, BOOKER 403 on owner routes, ownership 404, and strict CSRF Origin checks', async () => {
    const bookerA = await createBookerWithCookie('a');
    const bookerB = await createBookerWithCookie('b');
    const courtId = await firstCourtId();
    const bookingId = await createPendingBooking(bookerA.cookie, courtId, 10);

    // Guest 401 on all Slice 4 endpoints
    await request(app).get('/api/owner/bookings').expect(401);
    await request(app).get(`/api/owner/bookings/${bookingId}/proof`).expect(401);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/approve`)
      .set('Origin', APP_ORIGIN)
      .send({})
      .expect(401);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/reject`)
      .set('Origin', APP_ORIGIN)
      .send({ reason: 'bad' })
      .expect(401);
    await request(app)
      .post(`/api/bookings/${bookingId}/cancel`)
      .set('Origin', APP_ORIGIN)
      .send({ reason: 'Test cancellation' })
      .expect(401);

    // BOOKER 403 on all owner review/proof endpoints
    await request(app).get('/api/owner/bookings').set('Cookie', bookerA.cookie).expect(403);
    await request(app)
      .get(`/api/owner/bookings/${bookingId}/proof`)
      .set('Cookie', bookerA.cookie)
      .expect(403);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({})
      .expect(403);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ reason: 'nope' })
      .expect(403);

    // BOOKER B gets 404 reading or cancelling BOOKER A's booking
    await request(app)
      .get(`/api/bookings/${bookingId}`)
      .set('Cookie', bookerB.cookie)
      .expect(404);
    await request(app)
      .post(`/api/bookings/${bookingId}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerB.cookie)
      .send({ reason: 'Test cancellation' })
      .expect(404);

    // CSRF Origin checks on state-changing routes (missing, "null", foreign)
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    for (const badOrigin of [undefined, 'null', 'https://evil.example']) {
      for (const path of [
        `/api/owner/bookings/${bookingId}/approve`,
        `/api/owner/bookings/${bookingId}/reject`,
        `/api/bookings/${bookingId}/cancel`,
      ]) {
        const req = request(app).post(path).set('Cookie', owner.cookie);
        if (badOrigin !== undefined) req.set('Origin', badOrigin);
        await req.send({ reason: 'x' }).expect(403);
      }
    }
  });

  it('streams payment proofs exclusively through Express with private no-store/nosniff headers and zero key leakage', async () => {
    const booker = await createBookerWithCookie('stream');
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const courtId = await firstCourtId();
    const noProofBookingId = await createPendingBooking(booker.cookie, courtId, 9);
    const proofBookingId = await createPendingBooking(booker.cookie, courtId, 11);

    await uploadProof(booker.cookie, proofBookingId, 'GCash #99999');

    // No booker proof endpoint exists
    await request(app)
      .get(`/api/bookings/${proofBookingId}/proof`)
      .set('Cookie', booker.cookie)
      .expect(404);

    // Booking without proof returns 404
    await request(app)
      .get(`/api/owner/bookings/${noProofBookingId}/proof`)
      .set('Cookie', owner.cookie)
      .expect(404);

    // Both OWNER and ADMIN can list queue without proof_file_key or storage URL leakage
    for (const staffCookie of [owner.cookie, admin.cookie]) {
      const listRes = await request(app)
        .get('/api/owner/bookings?status=PENDING&proof_submitted=true')
        .set('Cookie', staffCookie)
        .expect(200);
      expect(listRes.body.bookings).toHaveLength(1);
      expect(listRes.body.bookings[0].id).toBe(proofBookingId);
      const serialized = JSON.stringify(listRes.body);
      expect(serialized).not.toContain('proof_file_key');
      expect(serialized).not.toContain('proofs/');
      expect(serialized).not.toContain('supabase');

      const streamRes = await request(app)
        .get(`/api/owner/bookings/${proofBookingId}/proof`)
        .set('Cookie', staffCookie)
        .buffer(true)
        .parse(binaryParser)
        .expect(200);

      expect(streamRes.headers['content-type']).toBe('image/png');
      expect(streamRes.headers['cache-control']).toBe('private, no-store');
      expect(streamRes.headers['x-content-type-options']).toBe('nosniff');
      expect(streamRes.headers['content-disposition']).toBe('inline');
      expect(Buffer.isBuffer(streamRes.body)).toBe(true);
      expect(streamRes.body.equals(VALID_PNG)).toBe(true);
    }
  });

  it('handles approve/reject validation and leaves one valid final state under parallel races', async () => {
    const bookerA = await createBookerWithCookie('ar');
    const bookerB = await createBookerWithCookie('br');
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const courtId = await firstCourtId();

    // Approve without proof -> 409
    const noProofId = await createPendingBooking(bookerA.cookie, courtId, 8);
    await request(app)
      .post(`/api/owner/bookings/${noProofId}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({})
      .expect(409);

    // Reject validation (missing/blank -> 422), then reject frees slot and exposes reason
    await uploadProof(bookerA.cookie, noProofId, 'Ref #1');
    await request(app)
      .post(`/api/owner/bookings/${noProofId}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ reason: '   ' })
      .expect(422);

    const rejectRes = await request(app)
      .post(`/api/owner/bookings/${noProofId}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ reason: 'Screenshot is blurry' })
      .expect(200);
    expect(rejectRes.body.booking.status).toBe('CANCELLED');
    expect(rejectRes.body.booking.rejection_reason).toBe('Screenshot is blurry');

    const bookerView = await request(app)
      .get(`/api/bookings/${noProofId}`)
      .set('Cookie', bookerA.cookie)
      .expect(200);
    expect(bookerView.body.booking.rejection_reason).toBe('Screenshot is blurry');

    // Slot immediately rebookable by another booker
    const rebookId = await createPendingBooking(bookerB.cookie, courtId, 8);
    await uploadProof(bookerB.cookie, rebookId, 'Ref #2');

    // Approve after expiry -> 410
    const expiredId = await createPendingBooking(bookerA.cookie, courtId, 10);
    await uploadProof(bookerA.cookie, expiredId, 'Ref #exp');
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [expiredId],
    );
    await request(app)
      .post(`/api/owner/bookings/${expiredId}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({})
      .expect(410);

    // Race 1: parallel approve vs reject
    const [rApprove, rReject] = await Promise.all([
      request(app)
        .post(`/api/owner/bookings/${rebookId}/approve`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', owner.cookie)
        .send({}),
      request(app)
        .post(`/api/owner/bookings/${rebookId}/reject`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', owner.cookie)
        .send({ reason: 'Duplicate check' }),
    ]);
    expect([rApprove.status, rReject.status].sort()).toEqual([200, 409]);
    const race1Row = await pool.query<{ status: string; expires_at: Date | null }>(
      `SELECT status, expires_at FROM public.bookings WHERE id = $1`,
      [rebookId],
    );
    expect(['CONFIRMED', 'CANCELLED']).toContain(race1Row.rows[0].status);
    expect(race1Row.rows[0].expires_at).toBeNull();

    // Race 2: parallel approve vs booker cancel (cutoff high so booker can cancel PENDING but not CONFIRMED)
    const race2Id = await createPendingBooking(bookerA.cookie, courtId, 12);
    await uploadProof(bookerA.cookie, race2Id, 'Ref #race2');
    await pool.query(`UPDATE public.venue_settings SET cancel_cutoff_hours = 9999`);

    const [cApprove, cCancel] = await Promise.all([
      request(app)
        .post(`/api/owner/bookings/${race2Id}/approve`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', owner.cookie)
        .send({}),
      request(app)
        .post(`/api/bookings/${race2Id}/cancel`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', bookerA.cookie)
        .send({ reason: 'Test cancellation' }),
    ]);
    const race2Row = await pool.query<{ status: string }>(
      `SELECT status FROM public.bookings WHERE id = $1`,
      [race2Id],
    );
    if (race2Row.rows[0].status === 'CONFIRMED') {
      expect(cApprove.status).toBe(200);
      expect(cCancel.status).toBe(422);
    } else {
      expect(race2Row.rows[0].status).toBe('CANCELLED');
      expect(cCancel.status).toBe(200);
      expect(cApprove.status).toBe(409);
    }

    // Race 3: parallel approve vs sweep on an expiring hold (sweep uses DB now())
    const race3Id = await createPendingBooking(bookerB.cookie, courtId, 14);
    await uploadProof(bookerB.cookie, race3Id, 'Ref #race3');
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [race3Id],
    );
    const [sApprove, sSweep] = await Promise.all([
      request(app)
        .post(`/api/owner/bookings/${race3Id}/approve`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', owner.cookie)
        .send({}),
      request(app).post('/api/jobs/sweep').set('X-Sweep-Secret', SWEEP_SECRET),
    ]);
    expect(sSweep.status).toBe(200);
    expect([200, 409, 410]).toContain(sApprove.status);
    const race3Row = await pool.query<{ status: string }>(
      `SELECT status FROM public.bookings WHERE id = $1`,
      [race3Id],
    );
    expect(race3Row.rows[0].status).toBe('EXPIRED');
  });

  it('enforces cancel cutoff boundary and DB-time sleep-safe preconditions without running sweep', async () => {
    const bookerA = await createBookerWithCookie('ca');
    const bookerB = await createBookerWithCookie('cb');
    const owner = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const courtId = await firstCourtId();

    // Use 20:00 tomorrow so hours-until-start is safely > 1 regardless of wall clock
    const targetHour = 20;
    const bookingId1 = await createPendingBooking(bookerA.cookie, courtId, targetHour);
    await uploadProof(bookerA.cookie, bookingId1, 'Ref #cut1');
    await request(app)
      .post(`/api/owner/bookings/${bookingId1}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({})
      .expect(200);

    const diffRes = await pool.query<{ diff_hours: number }>(
      `SELECT EXTRACT(EPOCH FROM (start_at - now())) / 3600.0 AS diff_hours
       FROM public.bookings WHERE id = $1`,
      [bookingId1],
    );
    const floorHours = Math.floor(Number(diffRes.rows[0].diff_hours));
    expect(floorHours).toBeGreaterThanOrEqual(1);

    // Just before cutoff -> BOOKER can cancel CONFIRMED and slot reopens
    await pool.query(
      `UPDATE public.venue_settings SET cancel_cutoff_hours = $1`,
      [floorHours],
    );
    const okCancel = await request(app)
      .post(`/api/bookings/${bookingId1}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ reason: 'Schedule changed' })
      .expect(200);
    expect(okCancel.body.booking.status).toBe('CANCELLED');

    // Already CANCELLED -> 409
    await request(app)
      .post(`/api/bookings/${bookingId1}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ reason: 'Retry cancel' })
      .expect(409);

    // Rebook & approve; set cutoff just past now -> BOOKER gets 422, OWNER succeeds 200
    const bookingId2 = await createPendingBooking(bookerB.cookie, courtId, targetHour);
    await uploadProof(bookerB.cookie, bookingId2, 'Ref #cut2');
    await request(app)
      .post(`/api/owner/bookings/${bookingId2}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({})
      .expect(200);

    await pool.query(
      `UPDATE public.venue_settings SET cancel_cutoff_hours = $1`,
      [floorHours + 1],
    );
    const detailAfterCutoff = await request(app)
      .get(`/api/bookings/${bookingId2}`)
      .set('Cookie', bookerB.cookie)
      .expect(200);
    expect(detailAfterCutoff.body.booking.can_cancel).toBe(false);

    await request(app)
      .post(`/api/bookings/${bookingId2}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerB.cookie)
      .send({ reason: 'Test cancellation' })
      .expect(422);

    // BOOKER can still cancel active PENDING even inside cutoff
    const pendingInsideCutoff = await createPendingBooking(bookerA.cookie, courtId, 16);
    await request(app)
      .post(`/api/bookings/${pendingInsideCutoff}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ reason: 'Test cancellation' })
      .expect(200);

    // OWNER can cancel CONFIRMED inside cutoff
    await request(app)
      .post(`/api/bookings/${bookingId2}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ reason: 'Player requested cancel' })
      .expect(200);

    // Un-swept overdue PENDING (raw DB status still 'PENDING') -> cancel returns 409
    const overduePendingId = randomUUID();
    const pastStart = venueDateHourToUtc(addDaysToDateString(tomorrowDate, -2), 10, 'Asia/Manila');
    const pastEnd = venueDateHourToUtc(addDaysToDateString(tomorrowDate, -2), 11, 'Asia/Manila');
    await pool.query(
      `INSERT INTO public.bookings (
         id, court_id, user_id, kind, status, start_at, end_at, total_price, expires_at, created_by
       ) VALUES ($1, $2, $3, 'ONLINE', 'PENDING', $4, $5, 500, now() - interval '10 minutes', $3)`,
      [overduePendingId, courtId, bookerA.userId, pastStart, pastEnd],
    );
    await request(app)
      .post(`/api/bookings/${overduePendingId}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ reason: 'Test cancellation' })
      .expect(409);

    // Un-swept ended CONFIRMED (raw DB status still 'CONFIRMED') -> cancel returns 409 for both BOOKER and OWNER
    const endedConfirmedId = randomUUID();
    const endedStart = venueDateHourToUtc(addDaysToDateString(tomorrowDate, -2), 12, 'Asia/Manila');
    const endedEnd = venueDateHourToUtc(addDaysToDateString(tomorrowDate, -2), 13, 'Asia/Manila');
    await pool.query(
      `INSERT INTO public.bookings (
         id, court_id, user_id, kind, status, start_at, end_at, total_price, created_by
       ) VALUES ($1, $2, $3, 'ONLINE', 'CONFIRMED', $4, $5, 500, $3)`,
      [endedConfirmedId, courtId, bookerA.userId, endedStart, endedEnd],
    );
    await request(app)
      .post(`/api/bookings/${endedConfirmedId}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ reason: 'Test cancellation' })
      .expect(409);
    await request(app)
      .post(`/api/bookings/${endedConfirmedId}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner.cookie)
      .send({ reason: 'Test cancellation' })
      .expect(409);
  });

  it('rejects wrong file types, fake extensions, oversize files, second uploads, expired holds, and cross-owner proof reads', async () => {
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const owner1 = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const booker = await createBookerWithCookie('upload-reg');
    const courtId = await firstCourtId();
    const bookingId = await createPendingBooking(booker.cookie, courtId, 11);

    // Create a second independent OWNER + venue via real admin route.
    await request(app)
      .post('/api/admin/owners')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({
        name: 'Other Owner',
        email: 'other-owner-slice4@example.com',
        password: 'other-owner-password-1',
        venue_name: 'Other Venue',
      })
      .expect(201);
    const owner2 = await loginAs('other-owner-slice4@example.com', 'other-owner-password-1');

    // Wrong file type (text/plain) -> 422
    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .attach('proof', Buffer.from('plain text receipt'), {
        filename: 'receipt.txt',
        contentType: 'text/plain',
      })
      .expect(422);

    // Fake extension (.jpg with non-image bytes) -> 422
    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .attach('proof', Buffer.from('not a real jpeg image payload at all'), {
        filename: 'evil.jpg',
        contentType: 'image/jpeg',
      })
      .expect(422);

    // Oversize file (5 MB + 1 byte) -> 413
    const oversize = Buffer.alloc(5 * 1024 * 1024 + 1, 0x2a);
    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .attach('proof', oversize, {
        filename: 'huge.png',
        contentType: 'image/png',
      })
      .expect(413);

    // Valid first upload succeeds (200), second upload rejected (409).
    await uploadProof(booker.cookie, bookingId, 'FIRST-UPLOAD');
    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .attach('proof', VALID_PNG, { filename: 'second.png', contentType: 'image/png' })
      .expect(409);

    // Role & cross-owner isolation on proof + review routes.
    await request(app).get(`/api/owner/bookings/${bookingId}/proof`).expect(401);
    await request(app)
      .get(`/api/owner/bookings/${bookingId}/proof`)
      .set('Cookie', booker.cookie)
      .expect(403);
    await request(app)
      .get(`/api/owner/bookings/${bookingId}/proof`)
      .set('Cookie', owner2.cookie)
      .expect(404);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner2.cookie)
      .send({})
      .expect(404);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner2.cookie)
      .send({ reason: 'not mine' })
      .expect(404);

    // Owning owner and admin can read proof (200).
    await request(app)
      .get(`/api/owner/bookings/${bookingId}/proof`)
      .set('Cookie', owner1.cookie)
      .expect(200);
    await request(app)
      .get(`/api/owner/bookings/${bookingId}/proof`)
      .set('Cookie', admin.cookie)
      .expect(200);

    // Expired hold upload -> 410 (using real DB timestamp).
    const expiredBookingId = await createPendingBooking(booker.cookie, courtId, 13);
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [expiredBookingId],
    );
    await request(app)
      .post(`/api/bookings/${expiredBookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .attach('proof', VALID_PNG, { filename: 'late.png', contentType: 'image/png' })
      .expect(410);
  });
});
