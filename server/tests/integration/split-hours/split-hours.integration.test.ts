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

function createMemoryProofStorage() {
  const files = new Map<string, { contentType: string; data: Buffer }>();
  const storage: ProofStorage = {
    async uploadProof({ key, contentType, data }) {
      files.set(key, { contentType, data: Buffer.from(data) });
    },
    async deleteProof(key) {
      files.delete(key);
    },
    async getProofStream(key) {
      const item = files.get(key);
      if (!item) throw new BookingError(404, 'Payment proof file not found.');
      return {
        contentType: item.contentType,
        body: Readable.toWeb(Readable.from([item.data])) as unknown as ReadableStream<Uint8Array>,
      };
    },
  };
  return { storage, files };
}

describe('Split-hour bookings (real PostgreSQL, zero mocks)', () => {
  let pool: Pool;
  let config: RuntimeConfig;
  let app: Express;
  let tomorrowDate: string;
  let memStorage: ReturnType<typeof createMemoryProofStorage>;

  async function cookieForUserId(userId: string): Promise<string> {
    const familyId = randomUUID();
    const jti = randomUUID();
    await pool.query(
      `INSERT INTO public.refresh_tokens (id, user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
      [jti, userId, familyId, hashRefreshToken(`tok-${jti}`)],
    );
    const access = await signAccessToken({ sub: userId, sid: familyId }, config.accessTokenSecret, 900);
    return `${ACCESS_COOKIE_NAME}=${access}`;
  }

  async function createBooker(label: string): Promise<{ userId: string; cookie: string }> {
    const userId = randomUUID();
    const email = `split-${label}-${randomBytes(4).toString('hex')}@example.com`;
    await pool.query(
      `INSERT INTO public.users (id, name, email, password_hash, role, is_active)
       VALUES ($1, $2, $3, '$argon2id$dummy', 'BOOKER', TRUE)`,
      [userId, `Split ${label}`, email],
    );
    return { userId, cookie: await cookieForUserId(userId) };
  }

  async function getSeededVenues() {
    const res = await pool.query<{ id: string; owner_id: string }>(
      `SELECT id, owner_id FROM public.venues ORDER BY created_at ASC`,
    );
    return res.rows;
  }

  async function getFirstActiveCourt(venueId: string) {
    const res = await pool.query<{ id: string; hourly_rate: number }>(
      `SELECT id, hourly_rate FROM public.courts WHERE venue_id = $1 AND is_active = TRUE ORDER BY sort_order ASC LIMIT 1`,
      [venueId],
    );
    return res.rows[0];
  }

  async function slotStateAt(venueId: string, courtId: string, date: string, hour: number): Promise<string> {
    const res = await request(app)
      .get(`/api/availability?date=${date}&venue_id=${venueId}`)
      .expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const court = res.body.courts.find((c: { id: string }) => c.id === courtId);
    const idx = res.body.slots.findIndex((s: { hour: number }) => s.hour === hour);
    return court.slots[idx].state as string;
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
      sweepJobSecret: 'split-hours-sweep-secret',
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
        .replace('CREATE TABLE public.refresh_tokens', 'CREATE TABLE IF NOT EXISTS public.refresh_tokens')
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
    for (const mig of [
      '0002_slice1_bookings.sql',
      '0003_court_owner_scoping.sql',
      '0004_multi_owner_venues.sql',
      '0005_split_hour_bookings.sql',
      '0006_booking_audit_trail.sql',
    ]) {
      const sql = (await readFile(resolve(__dirname, `../../../db/migrations/${mig}`), 'utf8')).split(
        '-- Down Migration',
      )[0];
      await pool.query(sql);
    }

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
    await seedDemoOwnersAndVenues(pool, { DATABASE_URL: config.databaseUrl, ...SEED_ENV });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('keeps legacy single consecutive booking working with booking_group_id = NULL and merges touching blocks', async () => {
    const venues = await getSeededVenues();
    const court = await getFirstActiveCourt(venues[0].id);
    const booker = await createBooker('single');

    const legacyRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court.id,
        start_at: venueDateHourToUtc(tomorrowDate, 6, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 8, 'Asia/Manila').toISOString(),
      })
      .expect(201);

    expect(legacyRes.body.booking_group_id).toBeNull();
    expect(legacyRes.body.booking.booking_group_id).toBeNull();
    expect(legacyRes.body.bookings).toHaveLength(1);
    expect(legacyRes.body.group_total_hours).toBe(2);

    // Adjacent blocks sent via blocks[] merge into a single row with booking_group_id = NULL.
    const mergedRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
          },
          {
            start_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString(),
          },
        ],
      })
      .expect(201);

    expect(mergedRes.body.booking_group_id).toBeNull();
    expect(mergedRes.body.bookings).toHaveLength(1);
    expect(mergedRes.body.group_total_hours).toBe(2);
  });

  it('creates split blocks with shared group ID, counts group as 1 pending hold, allows gap booking, and enforces UTC-midnight same-day timezone edge', async () => {
    const venues = await getSeededVenues();
    const court = await getFirstActiveCourt(venues[0].id);
    const bookerA = await createBooker('a');
    const bookerB = await createBooker('b');

    // Blocks spanning UTC midnight in Asia/Manila:
    // 06:00–07:00 = prev UTC day 22:00Z–23:00Z; 08:00–09:00 = 00:00Z–01:00Z.
    const createRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(tomorrowDate, 6, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 7, 'Asia/Manila').toISOString(),
          },
          {
            start_at: venueDateHourToUtc(tomorrowDate, 8, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 9, 'Asia/Manila').toISOString(),
          },
        ],
        idempotency_key: 'split-key-1',
      })
      .expect(201);

    expect(createRes.body.booking_group_id).toBeTruthy();
    expect(createRes.body.bookings).toHaveLength(2);
    expect(createRes.body.group_total_hours).toBe(2);
    expect(createRes.body.group_total_price).toBe(court.hourly_rate * 2);

    // Gap hour (07:00–08:00) is open and bookable by another booker.
    expect(await slotStateAt(venues[0].id, court.id, tomorrowDate, 6)).toBe('held');
    expect(await slotStateAt(venues[0].id, court.id, tomorrowDate, 7)).toBe('open');
    expect(await slotStateAt(venues[0].id, court.id, tomorrowDate, 8)).toBe('held');

    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerB.cookie)
      .send({
        court_id: court.id,
        start_at: venueDateHourToUtc(tomorrowDate, 7, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 8, 'Asia/Manila').toISOString(),
      })
      .expect(201);

    // Group counts as ONE hold toward max_pending_per_user (default 2), so bookerA can create a 2nd hold.
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court.id,
        start_at: venueDateHourToUtc(tomorrowDate, 14, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 15, 'Asia/Manila').toISOString(),
      })
      .expect(201);

    // Third active hold fails with 422.
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court.id,
        start_at: venueDateHourToUtc(tomorrowDate, 16, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 17, 'Asia/Manila').toISOString(),
      })
      .expect(422);

    // Idempotency replay with matching blocks returns 200; mismatched blocks returns 422.
    const replayRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(tomorrowDate, 8, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 9, 'Asia/Manila').toISOString(),
          },
          {
            start_at: venueDateHourToUtc(tomorrowDate, 6, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 7, 'Asia/Manila').toISOString(),
          },
        ],
        idempotency_key: 'split-key-1',
      })
      .expect(200);
    expect(replayRes.body.replayed).toBe(true);
    expect(replayRes.body.booking_group_id).toBe(createRes.body.booking_group_id);

    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(tomorrowDate, 6, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 7, 'Asia/Manila').toISOString(),
          },
          {
            start_at: venueDateHourToUtc(tomorrowDate, 18, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 19, 'Asia/Manila').toISOString(),
          },
        ],
        idempotency_key: 'split-key-1',
      })
      .expect(422);
  });

  it('rolls back all blocks on partial conflict (409 naming the block) and allows only 1 winner under concurrent overlap race', async () => {
    const venues = await getSeededVenues();
    const court = await getFirstActiveCourt(venues[0].id);
    const bookerA = await createBooker('race-a');
    const bookerB = await createBooker('race-b');

    // Existing booking on 10:00–12:00.
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerB.cookie)
      .send({
        court_id: court.id,
        start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString(),
      })
      .expect(201);

    // Multi-block request where block 1 (06:00–08:00) is open and block 2 (10:00–12:00) conflicts.
    const conflictRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(tomorrowDate, 6, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 8, 'Asia/Manila').toISOString(),
          },
          {
            start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString(),
          },
        ],
      })
      .expect(409);

    expect(conflictRes.body.error).toContain('10:00 AM–12:00 PM');
    expect(await slotStateAt(venues[0].id, court.id, tomorrowDate, 6)).toBe('open');
    expect(await slotStateAt(venues[0].id, court.id, tomorrowDate, 7)).toBe('open');

    // Simultaneous overlapping multi-block requests: exactly 1 succeeds (201) and 1 conflicts (409).
    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/bookings')
        .set('Origin', APP_ORIGIN)
        .set('Cookie', bookerA.cookie)
        .send({
          court_id: court.id,
          blocks: [
            {
              start_at: venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila').toISOString(),
              end_at: venueDateHourToUtc(tomorrowDate, 14, 'Asia/Manila').toISOString(),
            },
            {
              start_at: venueDateHourToUtc(tomorrowDate, 16, 'Asia/Manila').toISOString(),
              end_at: venueDateHourToUtc(tomorrowDate, 17, 'Asia/Manila').toISOString(),
            },
          ],
        }),
      request(app)
        .post('/api/bookings')
        .set('Origin', APP_ORIGIN)
        .set('Cookie', bookerB.cookie)
        .send({
          court_id: court.id,
          blocks: [
            {
              start_at: venueDateHourToUtc(tomorrowDate, 16, 'Asia/Manila').toISOString(),
              end_at: venueDateHourToUtc(tomorrowDate, 17, 'Asia/Manila').toISOString(),
            },
            {
              start_at: venueDateHourToUtc(tomorrowDate, 19, 'Asia/Manila').toISOString(),
              end_at: venueDateHourToUtc(tomorrowDate, 20, 'Asia/Manila').toISOString(),
            },
          ],
        }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const groupRows = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM public.bookings WHERE booking_group_id IS NOT NULL`,
    );
    expect(Number(groupRows.rows[0].count)).toBe(2);
  });

  it('rejects over-max total hours, past/cutoff, out-of-window, and cross-date requests with 422', async () => {
    const venues = await getSeededVenues();
    const court = await getFirstActiveCourt(venues[0].id);
    const booker = await createBooker('val');
    const farDate = addDaysToDateString(tomorrowDate, 30);
    const pastDate = addDaysToDateString(tomorrowDate, -3);

    // Over max_hours_per_booking (default 4) across blocks: 2 + 3 = 5.
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(tomorrowDate, 6, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 8, 'Asia/Manila').toISOString(),
          },
          {
            start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila').toISOString(),
          },
        ],
      })
      .expect(422);

    // Past date.
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(pastDate, 10, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(pastDate, 11, 'Asia/Manila').toISOString(),
          },
        ],
      })
      .expect(422);

    // Out-of-window date.
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(farDate, 10, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(farDate, 11, 'Asia/Manila').toISOString(),
          },
        ],
      })
      .expect(422);

    // Cross-date blocks.
    const dayAfter = addDaysToDateString(tomorrowDate, 1);
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
          },
          {
            start_at: venueDateHourToUtc(dayAfter, 10, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(dayAfter, 11, 'Asia/Manila').toISOString(),
          },
        ],
      })
      .expect(422);
  });

  it('handles group proof upload, approve/reject, booker cutoff cancel, per-row owner cancel after approval, expiry, and RBAC', async () => {
    const venues = await getSeededVenues();
    const court = await getFirstActiveCourt(venues[0].id);
    const owner1Cookie = await cookieForUserId(venues[0].owner_id);
    const owner2Cookie = await cookieForUserId(venues[1].owner_id);
    const bookerA = await createBooker('life-a');
    const bookerB = await createBooker('life-b');
    const day2 = addDaysToDateString(tomorrowDate, 2);

    const makeGroup = async (date: string, h1: number, h2: number) => {
      const res = await request(app)
        .post('/api/bookings')
        .set('Origin', APP_ORIGIN)
        .set('Cookie', bookerA.cookie)
        .send({
          court_id: court.id,
          blocks: [
            {
              start_at: venueDateHourToUtc(date, h1, 'Asia/Manila').toISOString(),
              end_at: venueDateHourToUtc(date, h1 + 1, 'Asia/Manila').toISOString(),
            },
            {
              start_at: venueDateHourToUtc(date, h2, 'Asia/Manila').toISOString(),
              end_at: venueDateHourToUtc(date, h2 + 1, 'Asia/Manila').toISOString(),
            },
          ],
        })
        .expect(201);
      return res.body.bookings as Array<{ id: string }>;
    };

    // Group 1: upload proof -> RBAC checks -> approve -> per-row owner cancel.
    const g1 = await makeGroup(day2, 6, 10);
    await request(app)
      .post(`/api/bookings/${g1[0].id}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .attach('proof', VALID_PNG, { filename: 'group-proof.png', contentType: 'image/png' })
      .field('payment_reference', 'GRP-1')
      .expect(200);

    // Second upload on sibling row fails with 409.
    await request(app)
      .post(`/api/bookings/${g1[1].id}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .attach('proof', VALID_PNG, { filename: 'group-proof-2.png', contentType: 'image/png' })
      .expect(409);

    // RBAC: guest 401, booker 403, other owner 404, other booker 404.
    await request(app).get(`/api/owner/bookings/${g1[0].id}/proof`).expect(401);
    await request(app)
      .get(`/api/owner/bookings/${g1[0].id}/proof`)
      .set('Cookie', bookerA.cookie)
      .expect(403);
    await request(app)
      .get(`/api/owner/bookings/${g1[0].id}/proof`)
      .set('Cookie', owner2Cookie)
      .expect(404);
    await request(app)
      .post(`/api/owner/bookings/${g1[0].id}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner2Cookie)
      .send({})
      .expect(404);
    await request(app)
      .get(`/api/bookings/${g1[0].id}`)
      .set('Cookie', bookerB.cookie)
      .expect(404);

    // Approve whole group via first block -> both blocks CONFIRMED and grid shows booked (Reserved).
    await request(app)
      .post(`/api/owner/bookings/${g1[0].id}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1Cookie)
      .send({})
      .expect(200);
    expect(await slotStateAt(venues[0].id, court.id, day2, 6)).toBe('booked');
    expect(await slotStateAt(venues[0].id, court.id, day2, 10)).toBe('booked');

    // Once CONFIRMED, owner cancel applies ONLY to the targeted block row.
    await request(app)
      .post(`/api/bookings/${g1[0].id}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1Cookie)
      .send({ reason: 'Court maintenance' })
      .expect(200);
    expect(await slotStateAt(venues[0].id, court.id, day2, 6)).toBe('open');
    expect(await slotStateAt(venues[0].id, court.id, day2, 10)).toBe('booked');

    // Group 2: reject cancels whole group and reopens all slots.
    const g2 = await makeGroup(day2, 13, 16);
    await request(app)
      .post(`/api/bookings/${g2[0].id}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .attach('proof', VALID_PNG, { filename: 'group-proof-rej.png', contentType: 'image/png' })
      .expect(200);
    await request(app)
      .post(`/api/owner/bookings/${g2[1].id}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1Cookie)
      .send({ reason: 'Blurry receipt' })
      .expect(200);
    expect(await slotStateAt(venues[0].id, court.id, day2, 13)).toBe('open');
    expect(await slotStateAt(venues[0].id, court.id, day2, 16)).toBe('open');

    // Group 3: booker cancel before cutoff cancels whole group; overdue PENDING expiry frees all blocks.
    const g3 = await makeGroup(day2, 18, 20);
    await request(app)
      .post(`/api/bookings/${g3[0].id}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ reason: 'Plans changed' })
      .expect(200);
    expect(await slotStateAt(venues[0].id, court.id, day2, 18)).toBe('open');
    expect(await slotStateAt(venues[0].id, court.id, day2, 20)).toBe('open');

    // Booker cancel after earliest-block cutoff returns 422 and leaves both blocks CONFIRMED.
    const g4 = await makeGroup(day2, 18, 20);
    await pool.query(
      `UPDATE public.bookings SET status = 'CONFIRMED', expires_at = NULL WHERE id = ANY($1::uuid[])`,
      [g4.map((r) => r.id)],
    );
    await pool.query(
      `UPDATE public.venue_settings SET cancel_cutoff_hours = 200 WHERE venue_id = $1`,
      [venues[0].id],
    );
    await request(app)
      .post(`/api/bookings/${g4[1].id}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({ reason: 'Plans changed' })
      .expect(422);
    expect(await slotStateAt(venues[0].id, court.id, day2, 18)).toBe('booked');
    expect(await slotStateAt(venues[0].id, court.id, day2, 20)).toBe('booked');

    // Expiry frees all blocks in a PENDING group.
    await pool.query(
      `UPDATE public.bookings SET status = 'PENDING', expires_at = now() - interval '1 minute' WHERE id = ANY($1::uuid[])`,
      [g4.map((r) => r.id)],
    );
    expect(await slotStateAt(venues[0].id, court.id, day2, 18)).toBe('open');
    expect(await slotStateAt(venues[0].id, court.id, day2, 20)).toBe('open');
  });
});
