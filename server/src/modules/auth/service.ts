import type { Pool } from 'pg';
import type { RuntimeConfig } from '../../lib/env.js';
import { withTransaction } from '../../lib/db.js';
import { getDummyPasswordHash, hashPassword, verifyPassword } from './password.js';
import { createSession, revokeFamily, type IssuedSessionTokens } from './sessions.js';
import { hashRefreshToken, verifyAccessToken, verifyRefreshToken } from './tokens.js';
import type { PublicUser, Role } from './types.js';
import type { LoginInput, RegisterInput } from './validation.js';

export class AuthError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface AuthResult {
  user: PublicUser;
  tokens: IssuedSessionTokens;
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === '23505'
  );
}

export async function registerBooker(
  pool: Pool,
  input: RegisterInput,
  config: RuntimeConfig,
): Promise<AuthResult> {
  const passwordHash = await hashPassword(input.password);

  try {
    return await withTransaction(pool, async (client) => {
      // Public registration always forces BOOKER and is_active = TRUE.
      const insertRes = await client.query<{
        id: string;
        name: string;
        email: string;
        role: Role;
      }>(
        `INSERT INTO public.users (name, email, phone, password_hash, role, is_active)
         VALUES ($1, $2, $3, $4, 'BOOKER', TRUE)
         RETURNING id, name, email, role`,
        [input.name, input.email, input.phone, passwordHash],
      );

      const user = insertRes.rows[0];
      const tokens = await createSession(client, user.id, config);

      return { user, tokens };
    });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new AuthError(409, 'An account with this email already exists.');
    }
    throw err;
  }
}

const GENERIC_LOGIN_ERROR = 'Invalid email or password.';

export async function loginUser(
  pool: Pool,
  input: LoginInput,
  config: RuntimeConfig,
): Promise<AuthResult> {
  const userRes = await pool.query<{
    id: string;
    name: string;
    email: string;
    password_hash: string;
    role: Role;
    is_active: boolean;
  }>(
    `SELECT id, name, email, password_hash, role, is_active
     FROM public.users
     WHERE LOWER(email) = $1`,
    [input.email],
  );

  const row = userRes.rows[0];
  const hashToVerify = row ? row.password_hash : await getDummyPasswordHash();
  const passwordOk = await verifyPassword(hashToVerify, input.password);

  if (!row || !passwordOk || !row.is_active) {
    throw new AuthError(401, GENERIC_LOGIN_ERROR);
  }

  const tokens = await withTransaction(pool, (client) => createSession(client, row.id, config));

  return {
    user: {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
    },
    tokens,
  };
}

export async function logoutSession(
  pool: Pool,
  cookies: { refreshCookie: unknown; accessCookie: unknown },
  config: RuntimeConfig,
): Promise<void> {
  if (typeof cookies.refreshCookie === 'string' && cookies.refreshCookie.length > 0) {
    const verifiedRefresh = await verifyRefreshToken(
      cookies.refreshCookie,
      config.refreshTokenSecret,
    );
    if (verifiedRefresh) {
      await revokeFamily(pool, verifiedRefresh.sid, 'LOGOUT');
      return;
    }

    const tokenHash = hashRefreshToken(cookies.refreshCookie);
    const lookup = await pool.query<{ family_id: string }>(
      `SELECT family_id FROM public.refresh_tokens WHERE token_hash = $1`,
      [tokenHash],
    );
    if (lookup.rows[0]) {
      await revokeFamily(pool, lookup.rows[0].family_id, 'LOGOUT');
      return;
    }
  }

  // Fallback: if the refresh cookie is missing/expired, revoke via verified access cookie sid.
  if (typeof cookies.accessCookie === 'string' && cookies.accessCookie.length > 0) {
    const verifiedAccess = await verifyAccessToken(
      cookies.accessCookie,
      config.accessTokenSecret,
    );
    if (verifiedAccess) {
      await revokeFamily(pool, verifiedAccess.sid, 'LOGOUT');
    }
  }
}
