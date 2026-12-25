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
const SEED_ENV = {
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: 'owner-password-1',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'admin-password-1',
};

const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 0x33),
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
      if (!entry) throw new BookingError(404, 'Payment proof file not found.');
      return {
        contentType: entry.contentType,
        body: Readable.toWeb(Readable.from(entry.data)) as ReadableStream<Uint8Array>,
      };
    },
  };
  return { storage, objects };
}

describe('Slice 6 Per-Owner Court & Booking Scoping and Admin-Only Settings (real PostgreSQL)', () => {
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

  async function createBookerWithCookie(label: string): Promise<{ cookie: string; userId: string }> {
    const userId = randomUUID();
    const familyId = randomUUID();
    const jti = randomUUID();
    const email = `s6-${label}-${randomBytes(3).toString('hex')}@example.com`;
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
      sweepJobSecret: 'slice6-secret',
    };

    const authSql = (
      await readFile(resolve(__dirname, '../../../db/migrations/0001_phase1_auth.sql'), 'utf8')
    ).split('-- Down Migration')[0];
    await pool.query(
      authSql
        .replace('CREATE TABLE public.users', 'CREATE TABLE IF NOT EXISTS public.users')
        .replace('CREATE UNIQUE INDEX users_email_lower_uidx', 'CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uidx')
        .replace('CREATE TABLE public.refresh_tokens', 'CREATE TABLE IF NOT EXISTS public.refresh_tokens')
        .replace('CREATE INDEX refresh_tokens_user_family_idx', 'CREATE INDEX IF NOT EXISTS refresh_tokens_user_family_idx')
        .replace('CREATE INDEX refresh_tokens_family_active_idx', 'CREATE INDEX IF NOT EXISTS refresh_tokens_family_active_idx'),
    );

    await pool.query(
      'DROP TABLE IF EXISTS public.booking_audit_logs, public.bookings, public.courts, public.venue_settings, public.venues CASCADE',
    );
    await pool.query('DROP FUNCTION IF EXISTS public.prevent_booking_audit_logs_mutation()');
    const slice1Raw = await readFile(resolve(__dirname, '../../../db/migrations/0002_slice1_bookings.sql'), 'utf8');
    const [s1Up] = slice1Raw.split('-- Down Migration');
    await pool.query(s1Up);

    const slice6Raw = await readFile(resolve(__dirname, '../../../db/migrations/0003_court_owner_scoping.sql'), 'utf8');
    await pool.query(slice6Raw.split('-- Down Migration')[0]);

    const multiOwnerRaw = await readFile(resolve(__dirname, '../../../db/migrations/0004_multi_owner_venues.sql'), 'utf8');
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
    tomorrowDate = addDaysToDateString(getVenueLocalParts(nowRes.rows[0].db_now, 'Asia/Manila').date, 1);
  });

  beforeEach(async () => {
    const mem = createMemoryProofStorage();
    app = createApp({ pool, config, proofStorage: mem.storage, disableRateLimit: true });
    await resetTestDatabase(pool);
    await seedInitialAccounts(pool, { DATABASE_URL: config.databaseUrl, ...SEED_ENV });
    await seedVenueAndCourts(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('isolates courts per OWNER while keeping all active courts visible on the public grid', async () => {
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const ownerA = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);

    const ownerBVenueRes = await request(app)
      .post('/api/admin/owners')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({
        name: 'Owner B',
        email: 'ownerb@example.com',
        password: 'ownerb-password-1',
        venue_name: 'Owner B Venue',
      })
      .expect(201);
    const ownerBVenueId = ownerBVenueRes.body.venue.id as string;
    await request(app)
      .post('/api/admin/owners')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({
        name: 'Owner C',
        email: 'ownerc@example.com',
        password: 'ownerc-password-1',
        venue_name: 'Owner C Venue',
      })
      .expect(201);

    const ownerB = await loginAs('ownerb@example.com', 'ownerb-password-1');
    const ownerC = await loginAs('ownerc@example.com', 'ownerc-password-1');
    const ownerAVenueRes = await request(app).get('/api/owner/venue').set('Cookie', ownerA.cookie).expect(200);
    const ownerAVenueId = ownerAVenueRes.body.venue.id as string;

    // OWNER A creating a court with client venue_id/owner_id = ownerB ignores client values
    const aCourtRes = await request(app)
      .post('/api/owner/courts')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerA.cookie)
      .send({
        name: 'Owner A Court 4',
        type: 'Indoor',
        hourly_rate: 600,
        sort_order: 4,
        venue_id: ownerBVenueId,
        owner_id: ownerB.userId,
      })
      .expect(201);
    expect(aCourtRes.body.court.venue_id).toBe(ownerAVenueId);
    const aCourtId = aCourtRes.body.court.id as string;

    // OWNER B creates their own court
    const bCourtRes = await request(app)
      .post('/api/owner/courts')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerB.cookie)
      .send({ name: 'Owner B Court 1', type: 'Outdoor', hourly_rate: 450, sort_order: 5 })
      .expect(201);
    expect(bCourtRes.body.court.venue_id).toBe(ownerBVenueId);
    const bCourtId = bCourtRes.body.court.id as string;

    // Scoped listings
    const listA = await request(app).get('/api/owner/courts').set('Cookie', ownerA.cookie).expect(200);
    expect(listA.body.courts).toHaveLength(4);
    expect(listA.body.courts.every((c: { owner_id: string }) => c.owner_id === ownerA.userId)).toBe(true);

    const listB = await request(app).get('/api/owner/courts').set('Cookie', ownerB.cookie).expect(200);
    expect(listB.body.courts).toHaveLength(1);
    expect(listB.body.courts[0].id).toBe(bCourtId);

    const listC = await request(app).get('/api/owner/courts').set('Cookie', ownerC.cookie).expect(200);
    expect(listC.body.courts).toEqual([]);

    const listAdmin = await request(app).get('/api/owner/courts').set('Cookie', admin.cookie).expect(200);
    expect(listAdmin.body.courts).toHaveLength(5);

    // OWNER B cannot edit/deactivate OWNER A's court (404); OWNER A and ADMIN can (200)
    await request(app)
      .patch(`/api/owner/courts/${aCourtId}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerB.cookie)
      .send({ hourly_rate: 1 })
      .expect(404);
    await request(app)
      .patch(`/api/owner/courts/${aCourtId}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerA.cookie)
      .send({ hourly_rate: 620 })
      .expect(200);
    await request(app)
      .patch(`/api/owner/courts/${bCourtId}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({ hourly_rate: 480 })
      .expect(200);

    // Public courts & availability show ALL 5 active courts across owners with zero owner_id/email leakage
    const pubCourts = await request(app).get('/api/courts').expect(200);
    expect(pubCourts.body.courts).toHaveLength(5);
    expect(JSON.stringify(pubCourts.body)).not.toContain('owner_id');
    expect(JSON.stringify(pubCourts.body)).not.toContain('ownerb@example.com');

    const grid = await request(app).get(`/api/availability?date=${tomorrowDate}&venue_id=${ownerAVenueId}`).expect(200);
    expect(grid.body.courts).toHaveLength(4);
    expect(JSON.stringify(grid.body)).not.toContain('owner_id');
    const gridB = await request(app).get(`/api/availability?date=${tomorrowDate}&venue_id=${ownerBVenueId}`).expect(200);
    expect(gridB.body.courts).toHaveLength(1);
    expect(JSON.stringify(gridB.body)).not.toContain('owner_id');
  });

  it('isolates bookings, proof streaming, approve, reject, cancel, walk-ins, blocks, and no-show per OWNER, and scopes settings per venue', async () => {
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const ownerA = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const booker = await createBookerWithCookie('iso');

    const ownerBVenueRes = await request(app)
      .post('/api/admin/owners')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({
        name: 'Owner B',
        email: 'ownerb2@example.com',
        password: 'ownerb-password-2',
        venue_name: 'Owner B Venue',
      })
      .expect(201);
    const ownerBVenueId = ownerBVenueRes.body.venue.id as string;
    const ownerB = await loginAs('ownerb2@example.com', 'ownerb-password-2');

    const aCourts = await request(app).get('/api/owner/courts').set('Cookie', ownerA.cookie).expect(200);
    const aCourtId = aCourts.body.courts[0].id as string;

    const start10 = venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString();
    const end11 = venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString();
    const start12 = venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString();
    const end13 = venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila').toISOString();

    const bookingRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ court_id: aCourtId, start_at: start10, end_at: end11 })
      .expect(201);
    const bookingId = bookingRes.body.booking.id as string;

    await request(app)
      .post(`/api/bookings/${bookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .attach('proof', VALID_PNG, { filename: 'proof.png', contentType: 'image/png' })
      .expect(200);

    // Owner bookings list is scoped to own courts
    const listA = await request(app).get('/api/owner/bookings').set('Cookie', ownerA.cookie).expect(200);
    expect(listA.body.bookings).toHaveLength(1);
    const listB = await request(app).get('/api/owner/bookings').set('Cookie', ownerB.cookie).expect(200);
    expect(listB.body.bookings).toHaveLength(0);
    const listAdmin = await request(app).get('/api/owner/bookings').set('Cookie', admin.cookie).expect(200);
    expect(listAdmin.body.bookings).toHaveLength(1);

    // OWNER B gets 404 on every single-resource action against OWNER A's booking/court
    await request(app).get(`/api/bookings/${bookingId}`).set('Cookie', ownerB.cookie).expect(404);
    await request(app).get(`/api/owner/bookings/${bookingId}/proof`).set('Cookie', ownerB.cookie).expect(404);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerB.cookie)
      .send({})
      .expect(404);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerB.cookie)
      .send({ reason: 'Not my court' })
      .expect(404);
    await request(app)
      .post(`/api/bookings/${bookingId}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerB.cookie)
      .send({ reason: 'Test cancellation' })
      .expect(404);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/no-show`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerB.cookie)
      .send({})
      .expect(404);
    await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerB.cookie)
      .send({ court_id: aCourtId, start_at: start12, end_at: end13, guest_name: 'Intruder' })
      .expect(404);
    await request(app)
      .post('/api/owner/blocks')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerB.cookie)
      .send({ court_id: aCourtId, start_at: start12, end_at: end13, note: 'Intruder block' })
      .expect(404);

    // OWNER A succeeds on own court/booking
    await request(app).get(`/api/owner/bookings/${bookingId}/proof`).set('Cookie', ownerA.cookie).expect(200);
    await request(app)
      .post(`/api/owner/bookings/${bookingId}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerA.cookie)
      .send({})
      .expect(200);
    await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerA.cookie)
      .send({ court_id: aCourtId, start_at: start12, end_at: end13, guest_name: 'Legit Guest' })
      .expect(201);

    // Per-venue settings: OWNER A edits own venue (200) and gets 404 on OWNER B's venue; ADMIN must pass venue_id (422 if missing, 200 with venue_id)
    const ownerAVenueRes = await request(app).get('/api/owner/venue').set('Cookie', ownerA.cookie).expect(200);
    const ownerAVenueId = ownerAVenueRes.body.venue.id as string;

    await request(app).get('/api/owner/settings').set('Cookie', ownerA.cookie).expect(200);
    await request(app).get('/api/owner/settings').set('Cookie', admin.cookie).expect(200);
    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerA.cookie)
      .send({ lead_cutoff_min: 30 })
      .expect(200);
    await request(app)
      .patch(`/api/owner/venues/${ownerBVenueId}/settings`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerA.cookie)
      .send({ lead_cutoff_min: 15 })
      .expect(404);
    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({ lead_cutoff_min: 45 })
      .expect(422);
    await request(app)
      .patch('/api/owner/settings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({ venue_id: ownerAVenueId, lead_cutoff_min: 45 })
      .expect(200);
  });
});
