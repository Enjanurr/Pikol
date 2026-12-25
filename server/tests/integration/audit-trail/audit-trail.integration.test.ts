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
const SWEEP_SECRET = 'test-sweep-secret-audit-trail-123456';
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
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

describe('Booking & payment audit trail (real PostgreSQL, zero mocks)', () => {
  let pool: Pool;
  let app: Express;
  let config: RuntimeConfig;
  let memStorage: ReturnType<typeof createMemoryProofStorage>;
  let tomorrowDate: string;

  async function loginAs(
    email: string,
    password: string,
  ): Promise<{ cookie: string; userId: string }> {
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
    email: string;
    phone: string;
  }> {
    const userId = randomUUID();
    const familyId = randomUUID();
    const jti = randomUUID();
    const email = `audit-${label}-${randomBytes(3).toString('hex')}@example.com`;
    const phone = '+639175551234';
    await pool.query(
      `INSERT INTO public.users (id, name, email, phone, password_hash, role, is_active)
       VALUES ($1, $2, $3, $4, '$argon2id$dummy', 'BOOKER', TRUE)`,
      [userId, `Booker ${label}`, email, phone],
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
    return { cookie: `${ACCESS_COOKIE_NAME}=${token}`, userId, email, phone };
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
      accessTokenSecret: 'test-access-secret-audit-trail-0123456789abcdef',
      refreshTokenSecret: 'test-refresh-secret-audit-trail-0123456789abcdef',
      accessTokenTtlSeconds: 900,
      refreshTokenTtlSeconds: 604_800,
      supabaseStorageBucket: 'payment-proofs',
      sweepJobSecret: SWEEP_SECRET,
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
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('records every booking/payment action transactionally, one entry per affected split-hour block, with zero PII or secrets', async () => {
    const venues = await getSeededVenues();
    const court1 = await getFirstActiveCourt(venues[0].id);
    const owner1 = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const bookerA = await createBooker('lifecycle');
    const paymentRef = 'GCASH-SECRET-REF-999';

    // 1. Split-hour online booking (2 blocks: 06-07, 08-09) -> 2 CREATED entries
    const createRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court1.id,
        idempotency_key: 'audit-idem-1',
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
      })
      .expect(201);
    const groupRows = createRes.body.bookings as Array<{ id: string }>;
    expect(groupRows).toHaveLength(2);

    // Idempotency replay writes zero extra audit entries
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court1.id,
        idempotency_key: 'audit-idem-1',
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
      })
      .expect(200);

    // 2. Upload proof -> 2 PROOF_UPLOADED entries (no file key or payment reference stored)
    await request(app)
      .post(`/api/bookings/${groupRows[0].id}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .field('payment_reference', paymentRef)
      .attach('proof', VALID_PNG, { filename: 'proof.png', contentType: 'image/png' })
      .expect(200);

    // 3. Proof viewed by OWNER and ADMIN -> 2 PROOF_VIEWED entries each
    await request(app)
      .get(`/api/owner/bookings/${groupRows[0].id}/proof`)
      .set('Cookie', owner1.cookie)
      .expect(200);
    await request(app)
      .get(`/api/owner/bookings/${groupRows[0].id}/proof`)
      .set('Cookie', admin.cookie)
      .expect(200);

    // 4. Approve -> 2 APPROVED entries
    await request(app)
      .post(`/api/owner/bookings/${groupRows[0].id}/approve`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({})
      .expect(200);

    // 5. Cancel single confirmed block by OWNER -> 422 without reason, 200 with reason (leaves rejection_reason NULL)
    await request(app)
      .post(`/api/bookings/${groupRows[0].id}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({})
      .expect(422);
    await request(app)
      .post(`/api/bookings/${groupRows[0].id}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({ reason: '   ' })
      .expect(422);
    await request(app)
      .post(`/api/bookings/${groupRows[0].id}/cancel`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({ reason: 'Court surface drying' })
      .expect(200);

    const cancelledRow = await pool.query<{ rejection_reason: string | null }>(
      `SELECT rejection_reason FROM public.bookings WHERE id = $1`,
      [groupRows[0].id],
    );
    expect(cancelledRow.rows[0].rejection_reason).toBeNull();

    // 6. Reject flow on another booking -> 1 CREATED + 1 PROOF_UPLOADED + 1 REJECTED with reason
    const rejRes = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court1.id,
        start_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString(),
      })
      .expect(201);
    const rejId = rejRes.body.booking.id as string;
    await request(app)
      .post(`/api/bookings/${rejId}/proof`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .attach('proof', VALID_PNG, { filename: 'rej.png', contentType: 'image/png' })
      .expect(200);
    await request(app)
      .post(`/api/owner/bookings/${rejId}/reject`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({ reason: 'Blurry screenshot' })
      .expect(200);

    // 7. Walk-in & Block + No-show
    const walkInGuest = 'Juan Private Guest';
    const walkInPhone = '+639189998888';
    const walkInRes = await request(app)
      .post('/api/owner/walk-ins')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({
        court_id: court1.id,
        start_at: venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 14, 'Asia/Manila').toISOString(),
        guest_name: walkInGuest,
        guest_phone: walkInPhone,
      })
      .expect(201);
    const walkInId = walkInRes.body.booking.id as string;

    // Move walk-in start into past whole hours (past grace) so no-show succeeds
    await pool.query(
      `UPDATE public.bookings
       SET start_at = date_trunc('hour', now()) - interval '2 hours',
           end_at = date_trunc('hour', now()) - interval '1 hour'
       WHERE id = $1`,
      [walkInId],
    );
    await request(app)
      .post(`/api/owner/bookings/${walkInId}/no-show`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({})
      .expect(200);

    const blockRes = await request(app)
      .post('/api/owner/blocks')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', owner1.cookie)
      .send({
        court_id: court1.id,
        start_at: venueDateHourToUtc(tomorrowDate, 15, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 16, 'Asia/Manila').toISOString(),
        note: 'Net tension repair',
      })
      .expect(201);
    const blockId = blockRes.body.booking.id as string;

    // 8. Check exact action counts on group 1
    const groupLogs = await pool.query<{
      booking_id: string;
      actor_role: string;
      actor_user_id: string | null;
      action: string;
      from_status: string | null;
      to_status: string;
      reason: string | null;
    }>(
      `SELECT booking_id, actor_role, actor_user_id, action, from_status, to_status, reason
       FROM public.booking_audit_logs
       WHERE booking_group_id = $1
       ORDER BY created_at ASC, id ASC`,
      [createRes.body.booking_group_id],
    );
    const byAction = (act: string) => groupLogs.rows.filter((r) => r.action === act);
    expect(byAction('CREATED')).toHaveLength(2);
    expect(byAction('PROOF_UPLOADED')).toHaveLength(2);
    expect(byAction('PROOF_VIEWED')).toHaveLength(4); // 2 blocks x (OWNER + ADMIN)
    expect(byAction('APPROVED')).toHaveLength(2);
    expect(byAction('CANCELLED')).toHaveLength(1); // single confirmed block cancelled by owner
    expect(byAction('CANCELLED')[0].from_status).toBe('CONFIRMED');
    expect(byAction('CANCELLED')[0].to_status).toBe('CANCELLED');
    expect(byAction('CANCELLED')[0].reason).toBe('Court surface drying');
    expect(byAction('CANCELLED')[0].actor_user_id).toBe(owner1.userId);

    // Check reject, walk-in, no-show, block logs
    const rejLogs = await pool.query(
      `SELECT action, from_status, to_status, reason, actor_role FROM public.booking_audit_logs WHERE booking_id = $1 ORDER BY created_at ASC, id ASC`,
      [rejId],
    );
    expect(rejLogs.rows.map((r) => r.action)).toEqual(['CREATED', 'PROOF_UPLOADED', 'REJECTED']);
    expect(rejLogs.rows[2]).toMatchObject({
      from_status: 'PENDING',
      to_status: 'CANCELLED',
      reason: 'Blurry screenshot',
      actor_role: 'OWNER',
    });

    const walkInLogs = await pool.query(
      `SELECT action, from_status, to_status, reason, actor_role FROM public.booking_audit_logs WHERE booking_id = $1 ORDER BY created_at ASC, id ASC`,
      [walkInId],
    );
    expect(walkInLogs.rows.map((r) => r.action)).toEqual(['CREATED', 'NO_SHOW']);
    expect(walkInLogs.rows[0].reason).toBeNull();
    expect(walkInLogs.rows[1].from_status).toBe('COMPLETED');
    expect(walkInLogs.rows[1].to_status).toBe('NO_SHOW');

    const blockLogs = await pool.query(
      `SELECT action, reason FROM public.booking_audit_logs WHERE booking_id = $1`,
      [blockId],
    );
    expect(blockLogs.rows).toEqual([{ action: 'CREATED', reason: 'Net tension repair' }]);

    // Privacy scan: zero emails, phones, guest names, payment references, or file keys in DB audit table or API responses
    const allAuditJson = JSON.stringify(
      (await pool.query(`SELECT * FROM public.booking_audit_logs`)).rows,
    );
    for (const forbidden of [
      bookerA.email,
      bookerA.phone,
      SEED_ENV.OWNER_EMAIL,
      walkInGuest,
      walkInPhone,
      paymentRef,
      'proofs/',
      SWEEP_SECRET,
    ]) {
      expect(allAuditJson).not.toContain(forbidden);
    }

    // History API omits PROOF_VIEWED for BOOKER and omits actor_user_id for everyone
    const bookerHistory = await request(app)
      .get(`/api/bookings/${groupRows[0].id}/history`)
      .set('Cookie', bookerA.cookie)
      .expect(200);
    expect(bookerHistory.headers['cache-control']).toBe('no-store');
    expect(
      bookerHistory.body.entries.some((e: { action: string }) => e.action === 'PROOF_VIEWED'),
    ).toBe(false);
    expect(JSON.stringify(bookerHistory.body)).not.toContain('actor_user_id');

    const ownerHistory = await request(app)
      .get(`/api/bookings/${groupRows[0].id}/history`)
      .set('Cookie', owner1.cookie)
      .expect(200);
    expect(
      ownerHistory.body.entries.filter((e: { action: string }) => e.action === 'PROOF_VIEWED'),
    ).toHaveLength(4);
    expect(JSON.stringify(ownerHistory.body)).not.toContain('actor_user_id');
  });

  it('writes SYSTEM entries on sweep expiry and auto-complete, and zero entries on failed/rolled-back actions', async () => {
    const venues = await getSeededVenues();
    const court1 = await getFirstActiveCourt(venues[0].id);
    const bookerA = await createBooker('sweep');

    // Insert overdue PENDING (no prior audit rows) and ended CONFIRMED
    const expId = randomUUID();
    const compId = randomUUID();
    await pool.query(
      `INSERT INTO public.bookings (id, court_id, user_id, kind, status, start_at, end_at, total_price, expires_at, created_by)
       VALUES ($1, $2, $3, 'ONLINE', 'PENDING', $4, $5, 500, now() - interval '5 minutes', $3)`,
      [
        expId,
        court1.id,
        bookerA.userId,
        venueDateHourToUtc(tomorrowDate, 9, 'Asia/Manila'),
        venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila'),
      ],
    );
    await pool.query(
      `INSERT INTO public.bookings (id, court_id, user_id, kind, status, start_at, end_at, total_price, created_by)
       VALUES ($1, $2, $3, 'ONLINE', 'CONFIRMED', date_trunc('hour', now()) - interval '3 hours', date_trunc('hour', now()) - interval '2 hours', 500, $3)`,
      [compId, court1.id, bookerA.userId],
    );

    const sweepRes = await request(app)
      .post('/api/jobs/sweep')
      .set('x-sweep-secret', SWEEP_SECRET)
      .send({})
      .expect(200);
    expect(sweepRes.body.expiredCount).toBe(1);
    expect(sweepRes.body.completedCount).toBe(1);

    const sweepLogs = await pool.query<{
      booking_id: string;
      actor_user_id: string | null;
      actor_role: string;
      action: string;
      from_status: string;
      to_status: string;
    }>(
      `SELECT booking_id, actor_user_id, actor_role, action, from_status, to_status
       FROM public.booking_audit_logs
       WHERE booking_id = ANY($1::uuid[])`,
      [[expId, compId]],
    );
    expect(sweepLogs.rows).toHaveLength(2);
    expect(sweepLogs.rows.find((r) => r.booking_id === expId)).toMatchObject({
      actor_user_id: null,
      actor_role: 'SYSTEM',
      action: 'EXPIRED',
      from_status: 'PENDING',
      to_status: 'EXPIRED',
    });
    expect(sweepLogs.rows.find((r) => r.booking_id === compId)).toMatchObject({
      actor_user_id: null,
      actor_role: 'SYSTEM',
      action: 'COMPLETED',
      from_status: 'CONFIRMED',
      to_status: 'COMPLETED',
    });

    // Failed/rolled-back split-hour booking writes zero audit rows
    const beforeCount = (
      await pool.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM public.booking_audit_logs`)
    ).rows[0].cnt;

    const existing = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court1.id,
        start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
      })
      .expect(201);
    expect(existing.body.booking.id).toBeTruthy();

    const afterOne = (
      await pool.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM public.booking_audit_logs`)
    ).rows[0].cnt;
    expect(afterOne).toBe(beforeCount + 1);

    // Partial conflict -> 409 rollback -> zero new entries
    await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court1.id,
        blocks: [
          {
            start_at: venueDateHourToUtc(tomorrowDate, 12, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 13, 'Asia/Manila').toISOString(),
          },
          {
            start_at: venueDateHourToUtc(tomorrowDate, 10, 'Asia/Manila').toISOString(),
            end_at: venueDateHourToUtc(tomorrowDate, 11, 'Asia/Manila').toISOString(),
          },
        ],
      })
      .expect(409);

    const afterFail = (
      await pool.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM public.booking_audit_logs`)
    ).rows[0].cnt;
    expect(afterFail).toBe(afterOne);
  });

  it('enforces append-only immutability (UPDATE/DELETE/TRUNCATE 42501), RLS, and history role matrix', async () => {
    const venues = await getSeededVenues();
    const court1 = await getFirstActiveCourt(venues[0].id);
    const owner1 = await loginAs(SEED_ENV.OWNER_EMAIL, SEED_ENV.OWNER_PASSWORD);
    const owner2 = await loginAs(SEED_ENV.OWNER2_EMAIL, SEED_ENV.OWNER2_PASSWORD);
    const admin = await loginAs(SEED_ENV.ADMIN_EMAIL, SEED_ENV.ADMIN_PASSWORD);
    const bookerA = await createBooker('rbac-a');
    const bookerB = await createBooker('rbac-b');

    const created = await request(app)
      .post('/api/bookings')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', bookerA.cookie)
      .send({
        court_id: court1.id,
        start_at: venueDateHourToUtc(tomorrowDate, 17, 'Asia/Manila').toISOString(),
        end_at: venueDateHourToUtc(tomorrowDate, 18, 'Asia/Manila').toISOString(),
      })
      .expect(201);
    const bookingId = created.body.booking.id as string;

    // Role matrix on GET /api/bookings/:id/history
    await request(app).get(`/api/bookings/${bookingId}/history`).expect(401);
    await request(app)
      .get(`/api/bookings/${bookingId}/history`)
      .set('Cookie', bookerA.cookie)
      .expect(200);
    await request(app)
      .get(`/api/bookings/${bookingId}/history`)
      .set('Cookie', bookerB.cookie)
      .expect(404);
    await request(app)
      .get(`/api/bookings/${bookingId}/history`)
      .set('Cookie', owner1.cookie)
      .expect(200);
    await request(app)
      .get(`/api/bookings/${bookingId}/history`)
      .set('Cookie', owner2.cookie)
      .expect(404);
    await request(app)
      .get(`/api/bookings/${bookingId}/history`)
      .set('Cookie', admin.cookie)
      .expect(200);

    // Pre-existing booking with no audit rows returns empty array
    const legacyId = randomUUID();
    await pool.query(
      `INSERT INTO public.bookings (id, court_id, user_id, kind, status, start_at, end_at, total_price, created_by)
       VALUES ($1, $2, $3, 'ONLINE', 'CONFIRMED', $4, $5, 500, $3)`,
      [
        legacyId,
        court1.id,
        bookerA.userId,
        venueDateHourToUtc(tomorrowDate, 19, 'Asia/Manila'),
        venueDateHourToUtc(tomorrowDate, 20, 'Asia/Manila'),
      ],
    );
    const legacyHistory = await request(app)
      .get(`/api/bookings/${legacyId}/history`)
      .set('Cookie', bookerA.cookie)
      .expect(200);
    expect(legacyHistory.body.entries).toEqual([]);

    // DB-level immutability: UPDATE, DELETE, and TRUNCATE all fail with 42501
    for (const sql of [
      `UPDATE public.booking_audit_logs SET reason = 'tampered' WHERE booking_id = '${bookingId}'`,
      `DELETE FROM public.booking_audit_logs WHERE booking_id = '${bookingId}'`,
      `TRUNCATE TABLE public.booking_audit_logs`,
    ]) {
      let code: string | undefined;
      try {
        await pool.query(sql);
      } catch (err) {
        code = (err as { code?: string }).code;
      }
      expect(code).toBe('42501');
    }

    // RLS enabled with zero public policies
    const rlsRes = await pool.query<{ relrowsecurity: boolean }>(
      `SELECT relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = 'booking_audit_logs'`,
    );
    expect(rlsRes.rows[0]?.relrowsecurity).toBe(true);

    const policiesRes = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'booking_audit_logs'`,
    );
    expect(policiesRes.rows[0]?.count).toBe(0);
  });
});
