import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { parseRuntimeEnv } from '../../src/lib/env.js';
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  setAuthCookies,
} from '../../src/modules/auth/cookies.js';
import { createCsrfMiddleware } from '../../src/modules/auth/csrf.js';
import {
  getDummyPasswordHash,
  hashPassword,
  verifyPassword,
} from '../../src/modules/auth/password.js';
import {
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
} from '../../src/modules/auth/tokens.js';
import { loginSchema, registerSchema } from '../../src/modules/auth/validation.js';

const SECRET_A = randomBytes(32).toString('hex');
const SECRET_B = randomBytes(32).toString('hex');

function baseEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    PORT: '3001',
    TRUST_PROXY: '0',
    DATABASE_URL: 'postgresql://postgres:secret@localhost:5432/pickle_dev',
    APP_ORIGIN: 'http://localhost:5173',
    COOKIE_SECURE: 'false',
    ACCESS_TOKEN_SECRET: SECRET_A,
    REFRESH_TOKEN_SECRET: SECRET_B,
    ACCESS_TOKEN_TTL: '15m',
    REFRESH_TOKEN_TTL: '7d',
    ...overrides,
  };
}

describe('parseRuntimeEnv', () => {
  it('accepts valid dev env without OWNER_* or ADMIN_* seed credentials', () => {
    const cfg = parseRuntimeEnv(baseEnv());
    expect(cfg.trustProxy).toBe(0);
    expect(cfg.accessTokenTtlSeconds).toBe(900);
    expect(cfg.refreshTokenTtlSeconds).toBe(604_800);
  });

  it('rejects missing, short, or identical secrets', () => {
    expect(() => parseRuntimeEnv(baseEnv({ ACCESS_TOKEN_SECRET: '' }))).toThrow(/ACCESS_TOKEN_SECRET/);
    expect(() => parseRuntimeEnv(baseEnv({ ACCESS_TOKEN_SECRET: 'too-short' }))).toThrow(/32 bytes/);
    expect(() =>
      parseRuntimeEnv(baseEnv({ ACCESS_TOKEN_SECRET: SECRET_A, REFRESH_TOKEN_SECRET: SECRET_A })),
    ).toThrow(/distinct/);
  });

  it('rejects blind true or non-numeric TRUST_PROXY', () => {
    expect(() => parseRuntimeEnv(baseEnv({ TRUST_PROXY: 'true' }))).toThrow(/TRUST_PROXY/);
    expect(() => parseRuntimeEnv(baseEnv({ TRUST_PROXY: '-1' }))).toThrow(/TRUST_PROXY/);
  });

  it('fails fast in production if COOKIE_SECURE != true or APP_ORIGIN not https://', () => {
    expect(() =>
      parseRuntimeEnv(
        baseEnv({
          NODE_ENV: 'production',
          COOKIE_SECURE: 'false',
          APP_ORIGIN: 'https://pickle.example.com',
        }),
      ),
    ).toThrow(/COOKIE_SECURE/);

    expect(() =>
      parseRuntimeEnv(
        baseEnv({
          NODE_ENV: 'production',
          COOKIE_SECURE: 'true',
          APP_ORIGIN: 'http://pickle.example.com',
        }),
      ),
    ).toThrow(/https:\/\//);

    const prod = parseRuntimeEnv(
      baseEnv({
        NODE_ENV: 'production',
        COOKIE_SECURE: 'true',
        APP_ORIGIN: 'https://pickle.example.com',
        TRUST_PROXY: '1',
      }),
    );
    expect(prod.cookieSecure).toBe(true);
    expect(prod.trustProxy).toBe(1);
  });
});

describe('validation schemas', () => {
  it('normalizes email, strips client role, and treats empty phone as null', () => {
    const parsed = registerSchema.parse({
      name: '  Alex Santos  ',
      email: '  ALEX@Example.COM ',
      password: 'strong-password-1',
      phone: '   ',
      role: 'ADMIN',
      is_active: false,
    });
    expect(parsed).toEqual({
      name: 'Alex Santos',
      email: 'alex@example.com',
      password: 'strong-password-1',
      phone: null,
    });
    expect('role' in parsed).toBe(false);
    expect('is_active' in parsed).toBe(false);
  });

  it('enforces password bounds on register and allows login normalization', () => {
    expect(
      registerSchema.safeParse({ name: 'A', email: 'a@b.com', password: 'short' }).success,
    ).toBe(false);
    expect(
      registerSchema.safeParse({ name: 'A', email: 'a@b.com', password: 'x'.repeat(129) }).success,
    ).toBe(false);
    expect(loginSchema.parse({ email: ' User@Example.com ', password: 'pw' }).email).toBe(
      'user@example.com',
    );
  });
});

describe('password hashing (Argon2id)', () => {
  it('hashes and verifies with Argon2id and provides a real dummy hash', async () => {
    const hashed = await hashPassword('CorrectHorseBatteryStaple!');
    expect(hashed.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hashed, 'CorrectHorseBatteryStaple!')).toBe(true);
    expect(await verifyPassword(hashed, 'wrong-password')).toBe(false);

    const dummy = await getDummyPasswordHash();
    expect(dummy.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(dummy, 'random-guess')).toBe(false);
  });
});

describe('JWT tokens (jose HS256)', () => {
  it('signs and verifies access and refresh tokens with strict type/secret/alg checks', async () => {
    const access = await signAccessToken({ sub: 'u1', sid: 'f1' }, SECRET_A, 60);
    const refresh = await signRefreshToken({ sub: 'u1', jti: 'j1', sid: 'f1' }, SECRET_B, 60);

    expect(await verifyAccessToken(access, SECRET_A)).toEqual({
      sub: 'u1',
      sid: 'f1',
      type: 'access',
    });
    expect(await verifyRefreshToken(refresh, SECRET_B)).toEqual({
      sub: 'u1',
      jti: 'j1',
      sid: 'f1',
      type: 'refresh',
    });

    // Wrong secret
    expect(await verifyAccessToken(access, SECRET_B)).toBeNull();
    expect(await verifyRefreshToken(refresh, SECRET_A)).toBeNull();

    // Wrong token type
    expect(await verifyAccessToken(refresh, SECRET_B)).toBeNull();
    expect(await verifyRefreshToken(access, SECRET_A)).toBeNull();

    // Tampered token (flip a character in the middle of the signature segment)
    const parts = access.split('.');
    const sig = parts[2];
    const mid = Math.floor(sig.length / 2);
    const flipped = sig[mid] === 'A' ? 'B' : 'A';
    const tampered = `${parts[0]}.${parts[1]}.${sig.slice(0, mid)}${flipped}${sig.slice(mid + 1)}`;
    expect(await verifyAccessToken(tampered, SECRET_A)).toBeNull();

    // Unsigned alg:none token
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: 'u1', sid: 'f1', type: 'access', iss: 'pickle-court', aud: 'pickle-court-web' }),
    ).toString('base64url');
    expect(await verifyAccessToken(`${header}.${payload}.`, SECRET_A)).toBeNull();

    // Expired token
    const expired = await signAccessToken({ sub: 'u1', sid: 'f1' }, SECRET_A, -10);
    expect(await verifyAccessToken(expired, SECRET_A)).toBeNull();
  });
});

describe('cookies', () => {
  it('sets HttpOnly, SameSite=Lax, Secure flags and distinct paths without Domain', async () => {
    const app = express();
    app.post('/set', (_req, res) => {
      setAuthCookies(
        res,
        {
          accessToken: 'a-tok',
          accessMaxAgeSeconds: 900,
          refreshToken: 'r-tok',
          refreshMaxAgeSeconds: 604_800,
        },
        { secure: true },
      );
      res.status(204).end();
    });
    app.post('/clear', (_req, res) => {
      clearAuthCookies(res, { secure: true });
      res.status(204).end();
    });

    const setRes = await request(app).post('/set');
    const setCookies = setRes.headers['set-cookie'] as unknown as string[];
    const accessCookie = setCookies.find((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=`))!;
    const refreshCookie = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`))!;

    expect(accessCookie).toContain('HttpOnly');
    expect(accessCookie).toContain('SameSite=Lax');
    expect(accessCookie).toContain('Secure');
    expect(accessCookie).toContain('Path=/');
    expect(accessCookie).not.toMatch(/Domain=/i);

    expect(refreshCookie).toContain('HttpOnly');
    expect(refreshCookie).toContain('SameSite=Lax');
    expect(refreshCookie).toContain('Secure');
    expect(refreshCookie).toContain('Path=/api/auth');
    expect(refreshCookie).not.toMatch(/Domain=/i);

    const clearRes = await request(app).post('/clear');
    const clearCookies = clearRes.headers['set-cookie'] as unknown as string[];
    expect(clearCookies.find((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=`))).toContain('Path=/');
    expect(clearCookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`))).toContain(
      'Path=/api/auth',
    );
  });
});

describe('CSRF Origin middleware', () => {
  const APP_ORIGIN = 'http://localhost:5173';
  const app = express();
  app.use(createCsrfMiddleware(APP_ORIGIN));
  app.use(express.json());
  app.post('/api/auth/login', (_req, res) => res.json({ ok: true }));
  app.post('/api/jobs/sweep', (_req, res) => res.json({ ok: true }));

  it('allows exact APP_ORIGIN and exempts /api/jobs/sweep', async () => {
    await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .send({ email: 'a@b.com', password: 'secret' })
      .expect(200);

    await request(app).post('/api/jobs/sweep').expect(200);
  });

  it('rejects foreign, missing, "null", and Referer-only Origin with 403', async () => {
    await request(app)
      .post('/api/auth/login')
      .set('Origin', 'https://evil.example.com')
      .send({})
      .expect(403);

    await request(app).post('/api/auth/login').send({}).expect(403);

    await request(app).post('/api/auth/login').set('Origin', 'null').send({}).expect(403);

    await request(app)
      .post('/api/auth/login')
      .set('Referer', `${APP_ORIGIN}/login`)
      .send({})
      .expect(403);
  });

  it('rejects non-JSON bodies on JSON endpoints with 415', async () => {
    await request(app)
      .post('/api/auth/login')
      .set('Origin', APP_ORIGIN)
      .set('Content-Type', 'text/plain')
      .send('hello')
      .expect(415);
  });
});
