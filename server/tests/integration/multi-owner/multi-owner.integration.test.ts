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
import { seedDemoOwnersAndVenues } from '../../../db/seed/index.js';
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
  Buffer.alloc(32, 0x44),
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

describe('Multi-Owner Venues migration safety, isolation, admin writes, disabled owners & per-venue limits (real PostgreSQL)', () => {
  let pool: Pool;
  let app: Express;
  let config: RuntimeConfig;
  let tomorrowDate: string;
  let authSql: string;
  let slice1UpSql: string;
  let slice6UpSql: string;
  let multiOwnerUpSql: string;
  let splitHoursUpSql: string;
  let auditTrailUpSql: string;

  async function resetToPre0004Schema() {
    await pool.query(
      'DROP TABLE IF EXISTS public.booking_audit_logs, public.bookings, public.courts, public.venue_settings, public.venues CASCADE',
    );
    await pool.query('DROP FUNCTION IF EXISTS public.prevent_booking_audit_logs_mutation()');
    await pool.query('TRUNCATE TABLE public.refresh_tokens, public.users RESTART IDENTITY CASCADE');
    await pool.query(slice1UpSql);
    await pool.query(slice6UpSql);
  }

  async function resetTo0004Schema() {
    await resetToPre0004Schema();
    await pool.query(multiOwnerUpSql);
    await pool.query(splitHoursUpSql);
    await pool.query(auditTrailUpSql);
  }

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
    const email = `mo-${label}-${randomBytes(3).toString('hex')}@example.com`;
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
      sweepJobSecret: 'multi-owner-secret',
    };

    authSql = (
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

    slice1UpSql = (
      await readFile(resolve(__dirname, '../../../db/migrations/0002_slice1_bookings.sql'), 'utf8')
    ).split('-- Down Migration')[0];
    slice6UpSql = (
      await readFile(resolve(__dirname, '../../../db/migrations/0003_court_owner_scoping.sql'), 'utf8')
    ).split('-- Down Migration')[0];
    multiOwnerUpSql = (
      await readFile(resolve(__dirname, '../../../db/migrations/0004_multi_owner_venues.sql'), 'utf8')
    ).split('-- Down Migration')[0];
    splitHoursUpSql = (
      await readFile(resolve(__dirname, '../../../db/migrations/0005_split_hour_bookings.sql'), 'utf8')
    ).split('-- Down Migration')[0];
    auditTrailUpSql = (
      await readFile(resolve(__dirname, '../../../db/migrations/0006_booking_audit_trail.sql'), 'utf8')
    ).split('-- Down Migration')[0];

    const nowRes = await pool.query<{ db_now: Date }>('SELECT now() AS db_now');
    tomorrowDate = addDaysToDateString(getVenueLocalParts(nowRes.rows[0].db_now, 'Asia/Manila').date, 1);
  });

  beforeEach(async () => {
    const mem = createMemoryProofStorage();
    app = createApp({ pool, config, proofStorage: mem.storage, disableRateLimit: true });
    await resetTo0004Schema();
  });

  afterAll(async () => {
    await pool.end();
  });

  it('aborts migration atomically when courts or venue_settings exist with no OWNER user', async () => {
    await resetToPre0004Schema();
    // Simulate legacy pre-0003 nullable owner_id rows to test migration safety.
    await pool.query(`ALTER TABLE public.courts ALTER COLUMN owner_id DROP NOT NULL`);

    // Only an ADMIN user exists; zero OWNER users.
    await pool.query(
      `INSERT INTO public.users (name, email, password_hash, role, is_active)
       VALUES ('Only Admin', 'only-admin@example.com', '$argon2id$dummy', 'ADMIN', TRUE)`,
    );
    await pool.query(
      `INSERT INTO public.venue_settings (id, timezone, open_time, close_time, currency)
       VALUES (1, 'Asia/Manila', '06:00:00', '22:00:00', 'PHP')`,
    );
    await pool.query(
      `INSERT INTO public.courts (name, type, hourly_rate, is_active, sort_order, owner_id)
       VALUES ('Orphan Court', 'Outdoor', 500, TRUE, 1, NULL)`,
    );

    const client = await pool.connect();
    let migrationError: unknown = null;
    try {
      await client.query('BEGIN');
      await client.query(multiOwnerUpSql);
      await client.query('COMMIT');
    } catch (err) {
      migrationError = err;
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    expect(migrationError).not.toBeNull();
    expect((migrationError as Error).message).toMatch(/owner/i);

    // Rolled back cleanly: venues table does NOT exist and Orphan Court is untouched.
    const venuesExists = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name = 'venues'
       ) AS exists`,
    );
    expect(venuesExists.rows[0].exists).toBe(false);

    const orphanCount = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM public.courts WHERE name = 'Orphan Court'`,
    );
    expect(orphanCount.rows[0].count).toBe(1);
  });

  it('migrates NULL/non-OWNER courts, owned courts, customized settings, and bookings losslessly into venues', async () => {
    await resetToPre0004Schema();
    // Simulate legacy pre-0003 nullable owner_id rows to test migration safety.
    await pool.query(`ALTER TABLE public.courts ALTER COLUMN owner_id DROP NOT NULL`);

    const adminRes = await pool.query<{ id: string }>(
      `INSERT INTO public.users (name, email, password_hash, role, is_active, created_at)
       VALUES ('Admin', 'mig-admin@example.com', '$argon2id$dummy', 'ADMIN', TRUE, '2026-01-01T00:00:00Z')
       RETURNING id`,
    );
    const owner1Res = await pool.query<{ id: string }>(
      `INSERT INTO public.users (name, email, password_hash, role, is_active, created_at)
       VALUES ('Seeded Owner', 'mig-owner1@example.com', '$argon2id$dummy', 'OWNER', TRUE, '2026-01-02T00:00:00Z')
       RETURNING id`,
    );
    const owner2Res = await pool.query<{ id: string }>(
      `INSERT INTO public.users (name, email, password_hash, role, is_active, created_at)
       VALUES ('Second Owner', 'mig-owner2@example.com', '$argon2id$dummy', 'OWNER', TRUE, '2026-01-03T00:00:00Z')
       RETURNING id`,
    );
    const bookerRes = await pool.query<{ id: string }>(
      `INSERT INTO public.users (name, email, password_hash, role, is_active, created_at)
       VALUES ('Booker', 'mig-booker@example.com', '$argon2id$dummy', 'BOOKER', TRUE, '2026-01-04T00:00:00Z')
       RETURNING id`,
    );

    const adminId = adminRes.rows[0].id;
    const owner1Id = owner1Res.rows[0].id;
    const owner2Id = owner2Res.rows[0].id;
    const bookerId = bookerRes.rows[0].id;

    // Customized legacy settings (must land on seeded owner1's venue)
    await pool.query(
      `INSERT INTO public.venue_settings (
         id, timezone, open_time, close_time, currency, max_pending_per_user, lead_cutoff_min
       ) VALUES (1, 'UTC', '07:00:00', '21:00:00', 'USD', 5, 90)`,
    );

    const cNull = await pool.query<{ id: string }>(
      `INSERT INTO public.courts (name, type, hourly_rate, is_active, sort_order, owner_id)
       VALUES ('Null Owner Court', 'Outdoor', 400, TRUE, 1, NULL) RETURNING id`,
    );
    const cAdmin = await pool.query<{ id: string }>(
      `INSERT INTO public.courts (name, type, hourly_rate, is_active, sort_order, owner_id)
       VALUES ('Admin Owned Court', 'Indoor', 450, TRUE, 2, $1) RETURNING id`,
      [adminId],
    );
    const cOwner1 = await pool.query<{ id: string }>(
      `INSERT INTO public.courts (name, type, hourly_rate, is_active, sort_order, owner_id)
       VALUES ('Owner 1 Court', 'Outdoor', 500, TRUE, 3, $1) RETURNING id`,
      [owner1Id],
    );
    const cOwner2 = await pool.query<{ id: string }>(
      `INSERT INTO public.courts (name, type, hourly_rate, is_active, sort_order, owner_id)
       VALUES ('Owner 2 Court', 'Indoor', 650, TRUE, 4, $1) RETURNING id`,
      [owner2Id],
    );

    const startAt = venueDateHourToUtc(tomorrowDate, 10, 'UTC');
    const endAt = venueDateHourToUtc(tomorrowDate, 11, 'UTC');
    const bookingRes = await pool.query<{ id: string }>(
      `INSERT INTO public.bookings (court_id, user_id, kind, status, start_at, end_at, total_price, created_by)
       VALUES ($1, $2, 'ONLINE', 'CONFIRMED', $3, $4, 400, $2) RETURNING id`,
      [cNull.rows[0].id, bookerId, startAt, endAt],
    );

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(multiOwnerUpSql);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    // Venues created for both owners; earliest owner receives 'Pickle Court'
    const venuesRes = await pool.query<{ id: string; owner_id: string; name: string }>(
      `SELECT id, owner_id, name FROM public.venues ORDER BY created_at ASC, id ASC`,
    );
    expect(venuesRes.rows).toHaveLength(2);
    const v1 = venuesRes.rows.find((v) => v.owner_id === owner1Id)!;
    const v2 = venuesRes.rows.find((v) => v.owner_id === owner2Id)!;
    expect(v1.name).toBe('Pickle Court');
    expect(v2).toBeDefined();

    // NULL-owned, ADMIN-owned, and Owner 1 courts moved to v1; Owner 2 court moved to v2
    const courtsRes = await pool.query<{ id: string; venue_id: string }>(
      `SELECT id, venue_id FROM public.courts`,
    );
    const byId = new Map(courtsRes.rows.map((r) => [r.id, r.venue_id]));
    expect(byId.get(cNull.rows[0].id)).toBe(v1.id);
    expect(byId.get(cAdmin.rows[0].id)).toBe(v1.id);
    expect(byId.get(cOwner1.rows[0].id)).toBe(v1.id);
    expect(byId.get(cOwner2.rows[0].id)).toBe(v2.id);

    // Existing customized settings preserved on v1; defaults backfilled for v2
    const s1 = await pool.query<{ timezone: string; currency: string; max_pending_per_user: number }>(
      `SELECT timezone, currency, max_pending_per_user FROM public.venue_settings WHERE venue_id = $1`,
      [v1.id],
    );
    expect(s1.rows[0]).toEqual({ timezone: 'UTC', currency: 'USD', max_pending_per_user: 5 });

    const s2 = await pool.query<{ timezone: string; currency: string; max_pending_per_user: number }>(
      `SELECT timezone, currency, max_pending_per_user FROM public.venue_settings WHERE venue_id = $1`,
      [v2.id],
    );
    expect(s2.rows[0]).toEqual({ timezone: 'Asia/Manila', currency: 'PHP', max_pending_per_user: 2 });

    // Existing booking preserved
    const bCheck = await pool.query<{ total_price: number }>(
      `SELECT total_price FROM public.bookings WHERE id = $1`,
      [bookingRes.rows[0].id],
    );
    expect(bCheck.rows[0].total_price).toBe(400);

    // courts.owner_id dropped; bookings_no_overlap intact; RLS enabled with 0 policies on public.venues
    const ownerCol = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'courts' AND column_name = 'owner_id'
       ) AS exists`,
    );
    expect(ownerCol.rows[0].exists).toBe(false);

    const overlapCon = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_constraint
         WHERE conrelid = 'public.bookings'::regclass AND conname = 'bookings_no_overlap'
       ) AS exists`,
    );
    expect(overlapCon.rows[0].exists).toBe(true);

    const rlsRes = await pool.query<{ relrowsecurity: boolean }>(
      `SELECT relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = 'venues'`,
    );
    expect(rlsRes.rows[0].relrowsecurity).toBe(true);

    const policiesRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM pg_policies WHERE schemaname = 'public' AND tablename = 'venues'`,
    );
    expect(policiesRes.rows[0].count).toBe('0');
  });

  it('seeds 2 demo owners with separate venues idempotently and enforces full management permission matrix', async () => {
    const firstSeed = await seedDemoOwnersAndVenues(pool, {
      DATABASE_URL: config.databaseUrl,
      ...SEED_ENV,
    }, { OWNER2_EMAIL: 'owner2@example.com', OWNER2_PASSWORD: 'owner2-password-1' });
    expect(firstSeed.accounts.ownerInserted).toBe(true);
    expect(firstSeed.owner2Inserted).toBe(true);
    expect(firstSeed.venue1.venueInserted).toBe(true);
    expect(firstSeed.venue2.venueInserted).toBe(true);

    // Re-run seed: strictly idempotent
    const secondSeed = await seedDemoOwnersAndVenues(pool, {
      DATABASE_URL: config.databaseUrl,
      ...SEED_ENV,
    }, { OWNER2_EMAIL: 'owner2@example.com', OWNER2_PASSWORD: 'owner2-password-1' });
    expect(secondSeed.accounts.ownerInserted).toBe(false);
    expect(secondSeed.owner2Inserted).toBe(false);
    expect(secondSeed.venue1.venueInserted).toBe(false);
    expect(secondSeed.venue2.venueInserted).toBe(false);
    expect(secondSeed.venue1.courtsInserted).toBe(0);
    expect(secondSeed.venue2.courtsInserted).toBe(0);

    const ownerA = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const ownerB = await loginAs('owner2@example.com', 'owner2-password-1');
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const booker = await createBookerWithCookie('matrix');

    const venueARes = await request(app).get('/api/owner/venue').set('Cookie', ownerA.cookie).expect(200);
    const venueBRes = await request(app).get('/api/owner/venue').set('Cookie', ownerB.cookie).expect(200);
    const venueAId = venueARes.body.venue.id as string;
    const venueBId = venueBRes.body.venue.id as string;
    expect(venueAId).not.toBe(venueBId);

    const courtsBRes = await request(app).get('/api/owner/courts').set('Cookie', ownerB.cookie).expect(200);
    const courtBId = courtsBRes.body.courts[0].id as string;

    // Create a booking + proof on Venue B
    const start10 = venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString();
    const end11 = venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString();
    const bookingBRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ court_id: courtBId, start_at: start10, end_at: end11 })
      .expect(201);
    const bookingBId = bookingBRes.body.booking.id as string;

    await request(app)
      .post(`/api/bookings/${bookingBId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .attach('proof', VALID_PNG, { filename: 'b.png', contentType: 'image/png' })
      .expect(200);

    // 1. Guest -> 401 on management endpoints
    await request(app).get('/api/owner/venues').expect(401);
    await request(app).get('/api/owner/venue').expect(401);
    await request(app).patch('/api/owner/venue').set('Origin', APP_ORIGIN).send({ name: 'X' }).expect(401);
    await request(app).patch(`/api/owner/venues/${venueBId}`).set('Origin', APP_ORIGIN).send({ name: 'X' }).expect(401);
    await request(app).get(`/api/owner/venues/${venueBId}/settings`).expect(401);
    await request(app).patch(`/api/owner/venues/${venueBId}/settings`).set('Origin', APP_ORIGIN).send({ lead_cutoff_min: 30 }).expect(401);
    await request(app).get('/api/admin/owners').expect(401);

    // 2. BOOKER -> 403 on every management endpoint
    await request(app).get('/api/owner/venues').set('Cookie', booker.cookie).expect(403);
    await request(app).get('/api/owner/venue').set('Cookie', booker.cookie).expect(403);
    await request(app).patch('/api/owner/venue').set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({ name: 'X' }).expect(403);
    await request(app).patch(`/api/owner/venues/${venueBId}`).set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({ name: 'X' }).expect(403);
    await request(app).get('/api/owner/settings').set('Cookie', booker.cookie).expect(403);
    await request(app).patch('/api/owner/settings').set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({ lead_cutoff_min: 30 }).expect(403);
    await request(app).get(`/api/owner/venues/${venueBId}/settings`).set('Cookie', booker.cookie).expect(403);
    await request(app).patch(`/api/owner/venues/${venueBId}/settings`).set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({ lead_cutoff_min: 30 }).expect(403);
    await request(app).get('/api/owner/courts').set('Cookie', booker.cookie).expect(403);
    await request(app).post('/api/owner/courts').set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({ name: 'No', type: 'Indoor', hourly_rate: 100 }).expect(403);
    await request(app).patch(`/api/owner/courts/${courtBId}`).set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({ hourly_rate: 100 }).expect(403);
    await request(app).get('/api/owner/bookings').set('Cookie', booker.cookie).expect(403);
    await request(app).get(`/api/owner/bookings/${bookingBId}/proof`).set('Cookie', booker.cookie).expect(403);
    await request(app).post(`/api/owner/bookings/${bookingBId}/approve`).set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({}).expect(403);
    await request(app).post(`/api/owner/bookings/${bookingBId}/reject`).set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({ reason: 'no' }).expect(403);
    await request(app).post('/api/owner/walk-ins').set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({}).expect(403);
    await request(app).post('/api/owner/blocks').set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({}).expect(403);
    await request(app).post(`/api/owner/bookings/${bookingBId}/no-show`).set('Origin', APP_ORIGIN).set('Cookie', booker.cookie).send({}).expect(403);
    await request(app).get('/api/admin/owners').set('Cookie', booker.cookie).expect(403);

    // 3. OWNER A blocked from OWNER B (404 on foreign records; 403 on /api/admin/*)
    const listOwnerAVenues = await request(app).get('/api/owner/venues').set('Cookie', ownerA.cookie).expect(200);
    expect(listOwnerAVenues.body.venues).toHaveLength(1);
    expect(listOwnerAVenues.body.venues[0].id).toBe(venueAId);

    // Spoofed venue_id on /venue and /settings and /courts ignores client value for OWNER A
    const spoofVenue = await request(app)
      .patch('/api/owner/venue')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', ownerA.cookie)
      .send({ venue_id: venueBId, name: 'Pickle Court Updated' })
      .expect(200);
    expect(spoofVenue.body.venue.id).toBe(venueAId);

    const checkVenueB = await request(app).get('/api/owner/venue').set('Cookie', ownerB.cookie).expect(200);
    expect(checkVenueB.body.venue.name).toBe('Riverside Pickleball');

    // Explicit foreign path param -> 404
    await request(app).patch(`/api/owner/venues/${venueBId}`).set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({ name: 'Hijack' }).expect(404);
    await request(app).get(`/api/owner/venues/${venueBId}/settings`).set('Cookie', ownerA.cookie).expect(404);
    await request(app).patch(`/api/owner/venues/${venueBId}/settings`).set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({ lead_cutoff_min: 10 }).expect(404);
    await request(app).patch(`/api/owner/courts/${courtBId}`).set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({ hourly_rate: 100 }).expect(404);
    await request(app).get(`/api/bookings/${bookingBId}`).set('Cookie', ownerA.cookie).expect(404);
    await request(app).post(`/api/bookings/${bookingBId}/cancel`).set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({ reason: 'Test cancellation' }).expect(404);
    await request(app).get(`/api/owner/bookings/${bookingBId}/proof`).set('Cookie', ownerA.cookie).expect(404);
    await request(app).post(`/api/owner/bookings/${bookingBId}/approve`).set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({}).expect(404);
    await request(app).post(`/api/owner/bookings/${bookingBId}/reject`).set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({ reason: 'nope' }).expect(404);
    await request(app).post(`/api/owner/bookings/${bookingBId}/no-show`).set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({}).expect(404);
    await request(app).post('/api/owner/walk-ins').set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({
      court_id: courtBId,
      start_at: venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString(),
      end_at: venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila').toISOString(),
      guest_name: 'Intruder',
    }).expect(404);
    await request(app).post('/api/owner/blocks').set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({
      court_id: courtBId,
      start_at: venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString(),
      end_at: venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila').toISOString(),
      note: 'Intruder block',
    }).expect(404);
    await request(app).get('/api/admin/owners').set('Cookie', ownerA.cookie).expect(403);

    // 4. ADMIN writes WITHOUT venue_id -> 422 (never default to first venue)
    await request(app).patch('/api/owner/venue').set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({ name: 'Missing Venue' }).expect(422);
    await request(app).patch('/api/owner/settings').set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({ lead_cutoff_min: 15 }).expect(422);
    await request(app).post('/api/owner/courts').set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({ name: 'No Venue Court', type: 'Indoor', hourly_rate: 500 }).expect(422);

    // 5. ADMIN writes WITH explicit venue_id succeed on both venues
    await request(app).patch('/api/owner/venue').set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({ venue_id: venueAId, location: 'BGC' }).expect(200);
    await request(app).patch(`/api/owner/venues/${venueBId}`).set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({ location: 'Pasig' }).expect(200);
    await request(app).patch('/api/owner/settings').set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({ venue_id: venueBId, lead_cutoff_min: 20 }).expect(200);
    const adminCourtB = await request(app).post('/api/owner/courts').set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({
      venue_id: venueBId,
      name: 'Court 3',
      type: 'Indoor',
      hourly_rate: 700,
      sort_order: 3,
    }).expect(201);
    expect(adminCourtB.body.court.venue_id).toBe(venueBId);
    await request(app).post(`/api/owner/bookings/${bookingBId}/approve`).set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({}).expect(200);
  }, 150_000);

  it('hides disabled owner venue & courts from public, rejects new bookings (422), and keeps existing bookings for ADMIN', async () => {
    await seedDemoOwnersAndVenues(pool, {
      DATABASE_URL: config.databaseUrl,
      ...SEED_ENV,
    }, { OWNER2_EMAIL: 'owner2@example.com', OWNER2_PASSWORD: 'owner2-password-1' });

    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const ownerB = await loginAs('owner2@example.com', 'owner2-password-1');
    const booker = await createBookerWithCookie('disabled');

    const venueBRes = await request(app).get('/api/owner/venue').set('Cookie', ownerB.cookie).expect(200);
    const venueBId = venueBRes.body.venue.id as string;
    const courtsBRes = await request(app).get('/api/owner/courts').set('Cookie', ownerB.cookie).expect(200);
    const courtBId = courtsBRes.body.courts[0].id as string;

    // Create booking on Venue B while OWNER B is active
    const existingRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: courtBId,
        start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
      })
      .expect(201);
    const existingBookingId = existingRes.body.booking.id as string;

    // Upload proof before disabling owner
    await request(app)
      .post(`/api/bookings/${existingBookingId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .attach('proof', VALID_PNG, { filename: 'dis.png', contentType: 'image/png' })
      .expect(200);

    // Disable OWNER B
    await request(app)
      .patch(`/api/admin/owners/${ownerB.userId}`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({ is_active: false })
      .expect(200);

    // Public endpoints hide Venue B and its courts
    const pubVenues = await request(app).get('/api/venues').expect(200);
    expect(pubVenues.body.venues.some((v: { id: string }) => v.id === venueBId)).toBe(false);

    const pubCourts = await request(app).get('/api/courts').expect(200);
    expect(pubCourts.body.courts.some((c: { venue_id: string }) => c.venue_id === venueBId)).toBe(false);

    const pubCourtsFiltered = await request(app).get(`/api/courts?venue_id=${venueBId}`).expect(200);
    expect(pubCourtsFiltered.body.courts).toEqual([]);

    await request(app).get(`/api/availability?date=${tomorrowDate}&venue_id=${venueBId}`).expect(404);

    // New booking on disabled owner's court is rejected (422)
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: courtBId,
        start_at: venueDateHourToUtc(tomorrowDate, 14, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 15, 'Asia/Manila').toISOString(),
      })
      .expect(422);

    // Existing booking remains intact for ADMIN to read, approve, and cancel
    const adminRead = await request(app).get(`/api/bookings/${existingBookingId}`).set('Cookie', admin.cookie).expect(200);
    expect(adminRead.body.booking.id).toBe(existingBookingId);
    await request(app).post(`/api/owner/bookings/${existingBookingId}/approve`).set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({}).expect(200);
    await request(app).post(`/api/bookings/${existingBookingId}/cancel`).set('Origin', APP_ORIGIN).set('Cookie', admin.cookie).send({ reason: 'Test cancellation' }).expect(200);
  });

  it('enforces max_pending_per_user per venue and allows identical court names across venues', async () => {
    await seedDemoOwnersAndVenues(pool, {
      DATABASE_URL: config.databaseUrl,
      ...SEED_ENV,
    }, { OWNER2_EMAIL: 'owner2@example.com', OWNER2_PASSWORD: 'owner2-password-1' });

    const ownerA = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const ownerB = await loginAs('owner2@example.com', 'owner2-password-1');
    const booker = await createBookerWithCookie('limits');

    // Both venues already have "Court 1" (unique per venue_id, name).
    const courtsA = await request(app).get('/api/owner/courts').set('Cookie', ownerA.cookie).expect(200);
    const courtsB = await request(app).get('/api/owner/courts').set('Cookie', ownerB.cookie).expect(200);
    expect(courtsA.body.courts[0].name).toBe('Court 1');
    expect(courtsB.body.courts[0].name).toBe('Court 1');

    // Venue A allows 1 pending hold; Venue B allows 2 pending holds
    await request(app).patch('/api/owner/settings').set('Origin', APP_ORIGIN).set('Cookie', ownerA.cookie).send({ max_pending_per_user: 1 }).expect(200);
    await request(app).patch('/api/owner/settings').set('Origin', APP_ORIGIN).set('Cookie', ownerB.cookie).send({ max_pending_per_user: 2 }).expect(200);

    const courtA1 = courtsA.body.courts[0].id as string;
    const courtB1 = courtsB.body.courts[0].id as string;

    // 1st hold at Venue A -> 201
    const holdA1 = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: courtA1,
        start_at: venueDateHourToUtc(tomorrowDate, 9, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
      })
      .expect(201);
    expect(holdA1.body.booking.payment_instructions).toContain('Pickle Court');

    // 2nd hold at Venue A -> 422
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: courtA1,
        start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
      })
      .expect(422);

    // Holds at Venue B are counted separately (1st -> 201, 2nd -> 201, 3rd -> 422)
    const holdB1 = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: courtB1,
        start_at: venueDateHourToUtc(tomorrowDate, 9, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
      })
      .expect(201);
    expect(holdB1.body.booking.payment_instructions).toContain('Riverside Pickleball');

    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: courtB1,
        start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
      })
      .expect(201);

    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: courtB1,
        start_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString(),
      })
      .expect(422);
  });
});
