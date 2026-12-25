import { randomBytes, randomUUID } from 'node:crypto';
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
import {
  addDaysToDateString,
  getVenueLocalParts,
  venueDateHourToUtc,
} from '../../../src/lib/time.js';
import { ACCESS_COOKIE_NAME } from '../../../src/modules/auth/cookies.js';
import { hashRefreshToken, signAccessToken } from '../../../src/modules/auth/tokens.js';
import { BookingError } from '../../../src/modules/bookings/types.js';
import { applyCoreMigrations, resetTestDatabase } from '../../helpers/reset-db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../.env') });

const APP_ORIGIN = 'http://localhost:5173';
const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(48, 0x2a),
]);

const SEED_ENV = {
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: 'owner-password-1',
  OWNER2_EMAIL: 'owner2@example.com',
  OWNER2_PASSWORD: 'owner2-password-1',
  ADMIN_EMAIL: 'admin@example.com',
  ADMIN_PASSWORD: 'admin-password-1',
};

function createMemoryProofStorage(): {
  storage: ProofStorage;
  objects: Map<string, { contentType: string; data: Buffer }>;
} {
  const objects = new Map<string, { contentType: string; data: Buffer }>();
  const storage: ProofStorage = {
    async uploadProof({ key, contentType, data }) {
      objects.set(key, { contentType, data: Buffer.from(data) });
    },
    async getProofStream(key) {
      const obj = objects.get(key);
      if (!obj) {
        throw new BookingError(404, 'Payment proof file not found.');
      }
      return {
        contentType: obj.contentType,
        body: Readable.toWeb(Readable.from([obj.data])) as unknown as ReadableStream<Uint8Array>,
      };
    },
    async deleteProof(key) {
      objects.delete(key);
    },
  };
  return { storage, objects };
}

function accessCookieFrom(res: request.Response): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const access = list.find((c) => c.startsWith('pc_access='));
  if (!access) {
    throw new Error('Expected pc_access cookie');
  }
  return access.split(';', 1)[0];
}

describe('Owner payment review endpoint & rules (real PostgreSQL, zero mocks)', () => {
  let pool: Pool;
  let app: Express;
  let config: RuntimeConfig;
  let memStorage: ReturnType<typeof createMemoryProofStorage>;
  let tomorrowDate: string;

  async function loginAs(email: string, password: string): Promise<{ cookie: string; userId: string }> {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email, password })
      .expect(200);
    return { cookie: accessCookieFrom(res), userId: res.body.user.id as string };
  }

  async function createBooker(label: string): Promise<{
    cookie: string;
    userId: string;
    name: string;
    email: string;
    phone: string;
  }> {
    const userId = randomUUID();
    const familyId = randomUUID();
    const jti = randomUUID();
    const name = `Player ${label}`;
    const email = `pay-${label}-${randomBytes(3).toString('hex')}@example.com`;
    const phone = '+639175559999';
    await pool.query(
      `INSERT INTO public.users (id, name, email, phone, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, '$argon2id$dummy', 'BOOKER', TRUE)`,
      [userId, name, email, phone],
    );
    await pool.query(
      `INSERT INTO public.refresh_tokens (id, user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '7 days')`,
      [jti, userId, familyId, hashRefreshToken(`tok-${jti}`)],
    );
    const token = await signAccessToken(
      { sub: userId, sid: familyId },
      config.accessTokenSecret,
      900,
    );
    return { cookie: `${ACCESS_COOKIE_NAME}=${token}`, userId, name, email, phone };
  }

  async function getSeededVenues(): Promise<Array<{ id: string; owner_id: string }>> {
    const res = await pool.query<{ id: string; owner_id: string }>(
      `SELECT id, owner_id FROM public.venues ORDER BY created_at ASC, name ASC`,
    );
    return res.rows;
  }

  async function getFirstActiveCourt(venueId: string): Promise<{ id: string }> {
    const res = await pool.query<{ id: string }>(
      `SELECT id FROM public.courts WHERE venue_id = $1 AND is_active = TRUE ORDER BY sort_order ASC LIMIT 1`,
      [venueId],
    );
    return res.rows[0];
  }

  async function createBookingWithProof(
    cookie: string,
    courtId: string,
    dateStr: string,
    hours: Array<[number, number]>,
    ref: string,
  ): Promise<{ id: string; ids: string[]; groupId: string | null }> {
    const res = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookie)
      .send({
        court_id: courtId,
        blocks: hours.map(([startH, endH]) => ({
          start_at: venueDateHourToUtc(dateStr, startH, 'Asia/Manila').toISOString(),
          end_at: venueDateHourToUtc(dateStr, endH, 'Asia/Manila').toISOString(),
        })),
      })
      .expect(201);
    const id = res.body.booking.id as string;
    const ids = (res.body.bookings as Array<{ id: string }>).map((b) => b.id);
    const groupId = res.body.booking_group_id as string | null;

    await request(app)
      .post(`/api/bookings/${id}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookie)
      .field('payment_reference', ref)
      .attach('proof', VALID_PNG, { filename: 'proof.png', contentType: 'image/png' })
      .expect(200);

    return { id, ids, groupId };
  }

  beforeAll(async () => {
    const testDbUrl = process.env.TEST_DATABASE_URL?.trim();
    if (!testDbUrl) {
      throw new Error('TEST_DATABASE_URL is required for integration tests.');
    }

    config = {
      nodeEnv: 'test',
      port: 3001,
      trustProxy: 0,
      databaseUrl: testDbUrl,
      appOrigin: APP_ORIGIN,
      cookieSecure: false,
      accessTokenSecret: 'test-access-secret-owner-payments-0123456789ab',
      refreshTokenSecret: 'test-refresh-secret-owner-payments-0123456789ab',
      accessTokenTtlSeconds: 900,
      refreshTokenTtlSeconds: 604_800,
      supabaseStorageBucket: 'payment-proofs',
    };

    pool = createPool(testDbUrl, { connectionTimeoutMillis: 60_000 });
    await applyCoreMigrations(pool);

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
    await seedDemoOwnersAndVenues(
      pool,
      { DATABASE_URL: config.databaseUrl, ...SEED_ENV },
      { OWNER2_EMAIL: SEED_ENV.OWNER2_EMAIL, OWNER2_PASSWORD: SEED_ENV.OWNER2_PASSWORD },
    );
    // Raise pending hold limit for fixture setup across multiple tabs.
    await pool.query(`UPDATE public.venue_settings SET max_pending_per_user = 20`);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('returns accurate tab items, split-group counts, excludes cancelled bookings with a reason from Rejected, and leaks zero PII/file keys', async () => {
    const venues = await getSeededVenues();
    const court1 = await getFirstActiveCourt(venues[0].id);
    const owner1 = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const booker = await createBooker('Tabs');

    // 1. Split-hour PENDING with proof -> counts as 1 item in needs_review
    const splitPending = await createBookingWithProof(
      booker.cookie,
      court1.id,
      tomorrowDate,
      [
        [6, 7],
        [8, 9],
      ],
      'REF-SPLIT-1',
    );
    expect(splitPending.ids).toHaveLength(2);

    // 2. Approved (CONFIRMED)
    const approvedConfirmed = await createBookingWithProof(
      booker.cookie,
      court1.id,
      tomorrowDate,
      [[10, 11]],
      'REF-CONF-1',
    );
    await request(app)
      .post(`/api/owner/bookings/${approvedConfirmed.id}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({})
      .expect(200);

    // 3. Approved then COMPLETED
    const approvedCompleted = await createBookingWithProof(
      booker.cookie,
      court1.id,
      tomorrowDate,
      [[11, 12]],
      'REF-COMP-1',
    );
    await request(app)
      .post(`/api/owner/bookings/${approvedCompleted.id}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({})
      .expect(200);
    await pool.query(
      `UPDATE public.bookings
       SET status = 'COMPLETED',
           start_at = date_trunc('hour', now()) - interval '3 hours',
           end_at = date_trunc('hour', now()) - interval '2 hours'
       WHERE id = $1`,
      [approvedCompleted.id],
    );

    // 4. Rejected with reason -> appears in rejected
    const rejectedItem = await createBookingWithProof(
      booker.cookie,
      court1.id,
      tomorrowDate,
      [[13, 14]],
      'REF-REJ-1',
    );
    await request(app)
      .post(`/api/owner/bookings/${rejectedItem.id}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({ reason: 'Unreadable receipt' })
      .expect(200);

    // 5. Explicit rule: proof-submitted booking CANCELLED with a reason MUST NOT appear in Rejected (or any tab)
    const cancelledWithReason = await createBookingWithProof(
      booker.cookie,
      court1.id,
      tomorrowDate,
      [[14, 15]],
      'REF-CANCEL-1',
    );
    await request(app)
      .post(`/api/bookings/${cancelledWithReason.id}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({ reason: 'Changed my mind' })
      .expect(200);

    // 6. Expired (un-swept overdue PENDING with proof)
    const expiredItem = await createBookingWithProof(
      booker.cookie,
      court1.id,
      tomorrowDate,
      [[15, 16]],
      'REF-EXP-1',
    );
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '5 minutes' WHERE id = $1`,
      [expiredItem.id],
    );

    // 7. Noise rows that must never appear in any payment tab: un-proofed PENDING + WALK_IN
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', booker.cookie)
      .send({
        court_id: court1.id,
        start_at: venueDateHourToUtc(tomorrowDate, 17, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 18, 'Asia/Manila').toISOString(),
      })
      .expect(201);
    await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({
        court_id: court1.id,
        start_at: venueDateHourToUtc(tomorrowDate, 18, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 19, 'Asia/Manila').toISOString(),
        guest_name: 'Walk In Guest',
        guest_phone: '+639181112222',
      })
      .expect(201);

    const needsReview = await request(app)
      .get('/api/owner/payments?tab=needs_review')
      .set('Cookie', owner1.cookie)
      .expect(200);
    expect(needsReview.headers['cache-control']).toBe('no-store');
    expect(needsReview.body.counts).toEqual({
      needs_review: 1,
      approved: 2,
      rejected: 1,
      expired: 1,
    });
    expect(needsReview.body.bookings).toHaveLength(2); // 2 blocks of the split group
    expect(needsReview.body.bookings[0].booker_name).toBe(booker.name);

    const approved = await request(app)
      .get('/api/owner/payments?tab=approved')
      .set('Cookie', owner1.cookie)
      .expect(200);
    expect(approved.body.bookings.map((b: { status: string }) => b.status).sort()).toEqual([
      'COMPLETED',
      'CONFIRMED',
    ]);
    expect(JSON.stringify(approved.body)).not.toContain('"Paid"');

    const rejected = await request(app)
      .get('/api/owner/payments?tab=rejected')
      .set('Cookie', owner1.cookie)
      .expect(200);
    expect(rejected.body.bookings).toHaveLength(1);
    expect(rejected.body.bookings[0].id).toBe(rejectedItem.id);
    expect(rejected.body.bookings[0].rejection_reason).toBe('Unreadable receipt');
    expect(rejected.body.bookings.some((b: { id: string }) => b.id === cancelledWithReason.id)).toBe(
      false,
    );

    const expired = await request(app)
      .get('/api/owner/payments?tab=expired')
      .set('Cookie', owner1.cookie)
      .expect(200);
    expect(expired.body.bookings).toHaveLength(1);
    expect(expired.body.bookings[0].id).toBe(expiredItem.id);
    expect(expired.body.bookings[0].status).toBe('EXPIRED');

    // Privacy scan across all 4 tabs
    for (const res of [needsReview, approved, rejected, expired]) {
      const raw = JSON.stringify(res.body);
      expect(raw).not.toContain('proof_file_key');
      expect(raw).not.toContain('proofs/');
      expect(raw).not.toContain('booker_email');
      expect(raw).not.toContain('booker_phone');
      expect(raw).not.toContain('guest_phone');
      expect(raw).not.toContain(booker.email);
      expect(raw).not.toContain(booker.phone);
      expect(raw).not.toContain('+639181112222');
      expect(raw).not.toContain(cancelledWithReason.id);
    }
  });

  it('handles double approve safely, rejects empty reason, handles 409/410, and enforces full role matrix', async () => {
    const venues = await getSeededVenues();
    const court1 = await getFirstActiveCourt(venues[0].id);
    const court2 = await getFirstActiveCourt(venues[1].id);
    const owner1 = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const owner2 = await loginAs(SEED_ENV.OWNER2_EMAIL, SEED_ENV.OWNER2_PASSWORD);
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const booker = await createBooker('Rbac');

    // Role checks on GET /api/owner/payments
    await request(app).get('/api/owner/payments').expect(401);
    await request(app).get('/api/owner/payments').set('Cookie', booker.cookie).expect(403);
    await request(app)
      .get('/api/owner/payments?tab=invalid')
      .set('Cookie', owner1.cookie)
      .expect(422);

    const b1 = await createBookingWithProof(
      booker.cookie,
      court1.id,
      tomorrowDate,
      [[8, 9]],
      'REF-V1',
    );
    const b2 = await createBookingWithProof(
      booker.cookie,
      court2.id,
      tomorrowDate,
      [[8, 9]],
      'REF-V2',
    );

    // OWNER 1 ignores client venue_id and only sees Venue 1; gets 404 on Venue 2 actions
    const o1List = await request(app)
      .get(`/api/owner/payments?venue_id=${venues[1].id}`)
      .set('Cookie', owner1.cookie)
      .expect(200);
    expect(o1List.body.counts.needs_review).toBe(1);
    expect(o1List.body.bookings[0].id).toBe(b1.id);

    await request(app)
      .post(`/api/owner/bookings/${b2.id}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({})
      .expect(404);
    await request(app)
      .post(`/api/owner/bookings/${b2.id}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({ reason: 'nope' })
      .expect(404);

    // OWNER 2 only sees Venue 2
    const o2List = await request(app)
      .get('/api/owner/payments')
      .set('Cookie', owner2.cookie)
      .expect(200);
    expect(o2List.body.counts.needs_review).toBe(1);
    expect(o2List.body.bookings[0].id).toBe(b2.id);

    // ADMIN sees both venues and can filter by venue_id
    const adminAll = await request(app)
      .get('/api/owner/payments')
      .set('Cookie', admin.cookie)
      .expect(200);
    expect(adminAll.body.counts.needs_review).toBe(2);

    const adminFiltered = await request(app)
      .get(`/api/owner/payments?venue_id=${venues[1].id}`)
      .set('Cookie', admin.cookie)
      .expect(200);
    expect(adminFiltered.body.counts.needs_review).toBe(1);
    expect(adminFiltered.body.bookings[0].id).toBe(b2.id);

    // Reject requires a non-empty reason
    await request(app)
      .post(`/api/owner/bookings/${b1.id}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({ reason: '   ' })
      .expect(422);

    // Parallel double approve -> exactly 1x 200 and 1x 409, exactly 1 APPROVED audit entry
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/owner/bookings/${b1.id}/approve`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', owner1.cookie)
        .send({}),
      request(app)
        .post(`/api/owner/bookings/${b1.id}/approve`)
        .set('Origin', APP_ORIGIN)
        .set('Cookie', owner1.cookie)
        .send({}),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);

    const approvedAudit = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM public.booking_audit_logs WHERE booking_id = $1 AND action = 'APPROVED'`,
      [b1.id],
    );
    expect(approvedAudit.rows[0].cnt).toBe(1);

    // Expired review window returns 410 on approve
    await pool.query(
      `UPDATE public.bookings SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [b2.id],
    );
    await request(app)
      .post(`/api/owner/bookings/${b2.id}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner2.cookie)
      .send({})
      .expect(410);
  });
});
