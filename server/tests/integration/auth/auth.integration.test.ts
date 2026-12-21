import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { Express } from 'express';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedInitialAccounts } from '../../../db/seed/index.js';
import { createApp } from '../../../src/app.js';
import { createPool } from '../../../src/lib/db.js';
import type { RuntimeConfig } from '../../../src/lib/env.js';
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../../../src/modules/auth/cookies.js';
import { revokeAllUserSessions } from '../../../src/modules/auth/sessions.js';
import { signAccessToken } from '../../../src/modules/auth/tokens.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../.env') });

const APP_ORIGIN = 'http://localhost:5173';

function getSafeTestDatabaseUrl(): string {
  const testUrl = process.env.TEST_DATABASE_URL?.trim();
  const mainUrl = process.env.DATABASE_URL?.trim();

  if (!testUrl || testUrl.includes('CHANGE_ME')) {
    throw new Error(
      'TEST_DATABASE_URL must be configured to a separate real PostgreSQL test database (placeholder CHANGE_ME detected). Never run tests against DATABASE_URL.',
    );
  }
  if (mainUrl && testUrl === mainUrl) {
    throw new Error('TEST_DATABASE_URL must be distinct from DATABASE_URL.');
  }
  return testUrl;
}

function cookieValue(setCookies: string[], name: string): string | null {
  const match = setCookies.find((c) => c.startsWith(`${name}=`));
  if (!match) return null;
  return match.split(';', 1)[0];
}

function cookieHeader(setCookies: string[], names: string[]): string {
  return names
    .map((n) => cookieValue(setCookies, n))
    .filter((v): v is string => Boolean(v && !v.endsWith('=')))
    .join('; ');
}

function getSetCookies(res: request.Response): string[] {
  const raw = res.headers['set-cookie'];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [String(raw)];
}

describe('Phase 1 Auth integration (real PostgreSQL)', () => {
  let pool: Pool;
  let app: Express;
  let config: RuntimeConfig;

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

    const migrationSql = await readFile(
      resolve(__dirname, '../../../db/migrations/0001_phase1_auth.sql'),
      'utf8',
    );
    const upSql = migrationSql.split('-- Down Migration')[0];
    await pool.query(upSql.replace('CREATE TABLE public.users', 'CREATE TABLE IF NOT EXISTS public.users').replace('CREATE UNIQUE INDEX users_email_lower_uidx', 'CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uidx').replace('CREATE TABLE public.refresh_tokens', 'CREATE TABLE IF NOT EXISTS public.refresh_tokens').replace('CREATE INDEX refresh_tokens_user_family_idx', 'CREATE INDEX IF NOT EXISTS refresh_tokens_user_family_idx').replace('CREATE INDEX refresh_tokens_family_active_idx', 'CREATE INDEX IF NOT EXISTS refresh_tokens_family_active_idx'));

    app = createApp({ pool, config, disableRateLimit: true });
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE public.refresh_tokens, public.users RESTART IDENTITY CASCADE');
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('registers BOOKER ignoring client role, sets HttpOnly cookies, no tokens in body, handles duplicate 409', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({
        name: 'Player One',
        email: 'Player@Example.com',
        password: 'password-123',
        role: 'ADMIN',
      })
      .expect(201);

    expect(reg.headers['cache-control']).toBe('no-store');
    expect(reg.body).toEqual({
      user: {
        id: expect.any(String),
        name: 'Player One',
        email: 'player@example.com',
        role: 'BOOKER',
      },
    });
    expect(JSON.stringify(reg.body)).not.toMatch(/token/i);

    const cookies = getSetCookies(reg);
    expect(cookies.find((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=`))).toContain('HttpOnly');
    expect(cookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`))).toContain('Path=/api/auth');

    // Verify password is Argon2id hashed and refresh token is stored only as a SHA-256 hex hash.
    const rawRefresh = cookieValue(cookies, REFRESH_COOKIE_NAME)!.slice(`${REFRESH_COOKIE_NAME}=`.length);
    const dbUser = await pool.query<{ password_hash: string }>(
      `SELECT password_hash FROM public.users WHERE id = $1`,
      [reg.body.user.id],
    );
    expect(dbUser.rows[0].password_hash.startsWith('$argon2id$')).toBe(true);
    const dbToken = await pool.query<{ token_hash: string }>(
      `SELECT token_hash FROM public.refresh_tokens WHERE user_id = $1`,
      [reg.body.user.id],
    );
    expect(dbToken.rows[0].token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(dbToken.rows[0].token_hash).not.toBe(rawRefresh);

    const me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', cookieHeader(cookies, [ACCESS_COOKIE_NAME]))
      .expect(200);
    expect(Object.keys(me.body).sort()).toEqual(['email', 'id', 'name', 'role']);
    expect(me.body.role).toBe('BOOKER');

    await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({ name: 'Dup', email: 'player@example.com', password: 'password-123' })
      .expect(409);
  });

  it('returns identical 401 message for unknown email, wrong password, and disabled user', async () => {
    await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({ name: 'Player', email: 'p@example.com', password: 'password-123' })
      .expect(201);

    const unknown = await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email: 'nobody@example.com', password: 'password-123' })
      .expect(401);

    const wrong = await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email: 'p@example.com', password: 'wrong-password' })
      .expect(401);

    await pool.query(`UPDATE public.users SET is_active = FALSE WHERE LOWER(email) = 'p@example.com'`);
    const disabled = await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email: 'p@example.com', password: 'password-123' })
      .expect(401);

    expect(unknown.body).toEqual(wrong.body);
    expect(disabled.body).toEqual(wrong.body);
  });

  it('rotates refresh tokens, revokes family on reuse, and handles parallel refreshes safely', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({ name: 'Rotator', email: 'r@example.com', password: 'password-123' })
      .expect(201);
    const initialCookies = getSetCookies(reg);
    const oldRefresh = cookieHeader(initialCookies, [REFRESH_COOKIE_NAME]);

    const [p1, p2] = await Promise.all([
      request(app).post('/api/auth/refresh').set('Origin', APP_ORIGIN).set('Cookie', oldRefresh),
      request(app).post('/api/auth/refresh').set('Origin', APP_ORIGIN).set('Cookie', oldRefresh),
    ]);

    const statuses = [p1.status, p2.status].sort();
    expect(statuses).toEqual([200, 401]);

    // Because reuse triggers strict immediate family revocation, even the winner's new cookie is now revoked.
    const winnerRes = p1.status === 200 ? p1 : p2;
    const winnerAccess = cookieHeader(getSetCookies(winnerRes), [ACCESS_COOKIE_NAME]);
    await request(app).get('/api/auth/me').set('Cookie', winnerAccess).expect(401);
  });

  it('revokes session on logout via refresh cookie or access cookie sid fallback', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({ name: 'Logout', email: 'out@example.com', password: 'password-123' })
      .expect(201);
    const cookies = getSetCookies(reg);

    // Logout using only the access cookie (simulating missing refresh cookie).
    await request(app)
      .post('/api/auth/logout')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookieHeader(cookies, [ACCESS_COOKIE_NAME]))
      .expect(204);

    // Old access cookie and refresh cookie are both invalid now.
    await request(app)
      .get('/api/auth/me')
      .set('Cookie', cookieHeader(cookies, [ACCESS_COOKIE_NAME]))
      .expect(401);

    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookieHeader(cookies, [REFRESH_COOKIE_NAME]))
      .expect(401);

    // Repeating logout is harmless.
    await request(app).post('/api/auth/logout').set('Origin', APP_ORIGIN).expect(204);
  });

  it('enforces multi-role guards, disabled-user revocation, and insert-only seed idempotency', async () => {
    const seedEnv = {
      DATABASE_URL: config.databaseUrl,
      OWNER_EMAIL: 'owner@example.com',
      OWNER_PASSWORD: 'owner-password-1',
      ADMIN_EMAIL: 'admin@example.com',
      ADMIN_PASSWORD: 'admin-password-1',
    };

    const firstSeed = await seedInitialAccounts(pool, seedEnv);
    expect(firstSeed).toEqual({ ownerInserted: true, adminInserted: true });

    const secondSeed = await seedInitialAccounts(pool, {
      ...seedEnv,
      OWNER_PASSWORD: 'changed-password-should-not-overwrite',
    });
    expect(secondSeed).toEqual({ ownerInserted: false, adminInserted: false });

    // Original owner password still works.
    const ownerLogin = await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email: seedEnv.OWNER_EMAIL, password: seedEnv.OWNER_PASSWORD })
      .expect(200);
    const ownerAccess = cookieHeader(getSetCookies(ownerLogin), [ACCESS_COOKIE_NAME]);

    const adminLogin = await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email: seedEnv.ADMIN_EMAIL, password: seedEnv.ADMIN_PASSWORD })
      .expect(200);
    const adminAccess = cookieHeader(getSetCookies(adminLogin), [ACCESS_COOKIE_NAME]);

    // Guest 401
    await request(app).get('/api/owner/ping').expect(401);

    // BOOKER forbidden on both owner and admin routes
    const bookerReg = await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({ name: 'Booker', email: 'booker@example.com', password: 'booker-password-1' })
      .expect(201);
    const bookerAccess = cookieHeader(getSetCookies(bookerReg), [ACCESS_COOKIE_NAME]);
    await request(app).get('/api/owner/ping').set('Cookie', bookerAccess).expect(403);
    await request(app).get('/api/admin/ping').set('Cookie', bookerAccess).expect(403);

    // OWNER allowed on owner route, forbidden on admin route
    await request(app).get('/api/owner/ping').set('Cookie', ownerAccess).expect(200);
    await request(app).get('/api/admin/ping').set('Cookie', ownerAccess).expect(403);

    // ADMIN allowed on both
    await request(app).get('/api/owner/ping').set('Cookie', adminAccess).expect(200);
    await request(app).get('/api/admin/ping').set('Cookie', adminAccess).expect(200);

    // Disable OWNER & revoke sessions
    const ownerId = ownerLogin.body.user.id as string;
    await pool.query('UPDATE public.users SET is_active = FALSE WHERE id = $1', [ownerId]);
    await revokeAllUserSessions(pool, ownerId, 'DISABLED');
    await request(app).get('/api/owner/ping').set('Cookie', ownerAccess).expect(401);
  });

  it('rejects disabled user on refresh, clears cookies, and revokes active sessions as DISABLED', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({ name: 'Disabled User', email: 'disabled@example.com', password: 'password-123' })
      .expect(201);
    const userId = reg.body.user.id as string;
    const cookies = getSetCookies(reg);

    await pool.query('UPDATE public.users SET is_active = FALSE WHERE id = $1', [userId]);

    const refRes = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', cookieHeader(cookies, [REFRESH_COOKIE_NAME]))
      .expect(401);

    const cleared = getSetCookies(refRes);
    expect(cookieValue(cleared, ACCESS_COOKIE_NAME)).toBe(`${ACCESS_COOKIE_NAME}=`);
    expect(cookieValue(cleared, REFRESH_COOKIE_NAME)).toBe(`${REFRESH_COOKIE_NAME}=`);

    const reasons = await pool.query<{ revoke_reason: string | null }>(
      `SELECT revoke_reason FROM public.refresh_tokens WHERE user_id = $1`,
      [userId],
    );
    expect(reasons.rows.every((r) => r.revoke_reason === 'DISABLED')).toBe(true);
  });

  it('rejects expired, tampered, wrong-secret, wrong-type, and unsigned tokens with 401 on /api/auth/me', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({ name: 'Token Check', email: 'tok@example.com', password: 'password-123' })
      .expect(201);
    const cookies = getSetCookies(reg);
    const rawAccess = cookieValue(cookies, ACCESS_COOKIE_NAME)!.slice(`${ACCESS_COOKIE_NAME}=`.length);
    const rawRefresh = cookieValue(cookies, REFRESH_COOKIE_NAME)!.slice(`${REFRESH_COOKIE_NAME}=`.length);

    const expired = await signAccessToken({ sub: reg.body.user.id, sid: '00000000-0000-0000-0000-000000000000' }, config.accessTokenSecret, -10);
    const wrongSecret = await signAccessToken({ sub: reg.body.user.id, sid: '00000000-0000-0000-0000-000000000000' }, randomBytes(32).toString('hex'), 60);
    const parts = rawAccess.split('.');
    const sig = parts[2];
    const mid = Math.floor(sig.length / 2);
    const tampered = `${parts[0]}.${parts[1]}.${sig.slice(0, mid)}${sig[mid] === 'A' ? 'B' : 'A'}${sig.slice(mid + 1)}`;
    const unsignedHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const unsignedPayload = Buffer.from(JSON.stringify({ sub: reg.body.user.id, sid: '00000000-0000-0000-0000-000000000000', type: 'access', iss: 'pickle-court', aud: 'pickle-court-web' })).toString('base64url');
    const unsigned = `${unsignedHeader}.${unsignedPayload}.`;

    for (const bad of [expired, wrongSecret, tampered, rawRefresh, unsigned]) {
      await request(app).get('/api/auth/me').set('Cookie', `${ACCESS_COOKIE_NAME}=${bad}`).expect(401);
    }
  });

  it('rejects foreign, missing, "null", and Referer-only Origin with 403 on register and login', async () => {
    for (const path of ['/api/auth/register', '/api/auth/login']) {
      await request(app).post(path).set('Origin', 'https://evil.example.com').send({}).expect(403);
      await request(app).post(path).send({}).expect(403);
      await request(app).post(path).set('Origin', 'null').send({}).expect(403);
      await request(app).post(path).set('Referer', `${APP_ORIGIN}/login`).send({}).expect(403);
    }
  });

  it('rate-limits repeated login attempts per (IP + normalized email) with 429 without blocking other emails', async () => {
    const limitedApp = createApp({ pool, config, disableRateLimit: false });
    const targetEmail = 'target@example.com';

    for (let i = 0; i < 5; i += 1) {
      await request(limitedApp)
        .post('/api/auth/login')
        .set('Origin', APP_ORIGIN)
        .send({ email: targetEmail, password: 'wrong-password' })
        .expect(401);
    }

    await request(limitedApp)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email: 'TARGET@Example.com', password: 'wrong-password' })
      .expect(429);

    // A different email from the same IP is not locked out by the per-email key.
    await request(limitedApp)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email: 'other@example.com', password: 'wrong-password' })
      .expect(401);
  });

  it('enables RLS with no public policies and blocks access for a non-bypass role', async () => {
    const rlsRes = await pool.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('users', 'refresh_tokens')
       ORDER BY relname`,
    );
    expect(rlsRes.rows).toEqual([
      { relname: 'refresh_tokens', relrowsecurity: true },
      { relname: 'users', relrowsecurity: true },
    ]);

    const policiesRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM pg_policies
       WHERE schemaname = 'public' AND tablename IN ('users', 'refresh_tokens')`,
    );
    expect(policiesRes.rows[0].count).toBe('0');

    // Verify a non-bypass role cannot read or insert rows (rolled back cleanly).
    await request(app)
      .post('/api/auth/register')
      .set('Origin', APP_ORIGIN)
      .send({ name: 'RLS Check', email: 'rls@example.com', password: 'password-123' })
      .expect(201);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const anonCheck = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AS exists`,
      );
      if (anonCheck.rows[0].exists) {
        await client.query('SET LOCAL ROLE anon');
      } else {
        await client.query(`CREATE ROLE rls_probe_role NOLOGIN NOBYPASSRLS`);
        await client.query('SET LOCAL ROLE rls_probe_role');
      }

      let selectBlockedOrEmpty = false;
      try {
        const rows = await client.query('SELECT id FROM public.users');
        selectBlockedOrEmpty = rows.rowCount === 0;
      } catch {
        selectBlockedOrEmpty = true;
      }
      expect(selectBlockedOrEmpty).toBe(true);

      let insertFailed = false;
      try {
        await client.query(
          `INSERT INTO public.users (name, email, password_hash, role, is_active)
           VALUES ('Blocked', 'blocked@example.com', 'hash', 'BOOKER', TRUE)`,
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
});
