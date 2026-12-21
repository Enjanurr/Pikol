import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { RuntimeConfig } from '../../lib/env.js';
import { withTransaction } from '../../lib/db.js';
import {
  hashRefreshToken,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from './tokens.js';

export type RevokeReason = 'ROTATED' | 'LOGOUT' | 'REUSE' | 'DISABLED';

export interface IssuedSessionTokens {
  accessToken: string;
  accessMaxAgeSeconds: number;
  refreshToken: string;
  refreshMaxAgeSeconds: number;
  familyId: string;
}

export type RotateResult =
  | { ok: true; tokens: IssuedSessionTokens }
  | { ok: false; reason: 'invalid' | 'revoked' | 'reuse' | 'expired' | 'disabled' };

export async function createSession(
  client: PoolClient,
  userId: string,
  config: RuntimeConfig,
): Promise<IssuedSessionTokens> {
  const familyId = randomUUID();
  const jti = randomUUID();

  const [accessToken, refreshToken] = await Promise.all([
    signAccessToken(
      { sub: userId, sid: familyId },
      config.accessTokenSecret,
      config.accessTokenTtlSeconds,
    ),
    signRefreshToken(
      { sub: userId, jti, sid: familyId },
      config.refreshTokenSecret,
      config.refreshTokenTtlSeconds,
    ),
  ]);

  const tokenHash = hashRefreshToken(refreshToken);

  await client.query(
    `INSERT INTO public.refresh_tokens (id, user_id, family_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + ($5 * interval '1 second'))`,
    [jti, userId, familyId, tokenHash, config.refreshTokenTtlSeconds],
  );

  return {
    accessToken,
    accessMaxAgeSeconds: config.accessTokenTtlSeconds,
    refreshToken,
    refreshMaxAgeSeconds: config.refreshTokenTtlSeconds,
    familyId,
  };
}

export async function rotateSession(
  pool: Pool,
  rawRefreshToken: string | undefined,
  config: RuntimeConfig,
): Promise<RotateResult> {
  if (!rawRefreshToken) {
    return { ok: false, reason: 'invalid' };
  }

  const verified = await verifyRefreshToken(rawRefreshToken, config.refreshTokenSecret);
  if (!verified) {
    return { ok: false, reason: 'invalid' };
  }

  const presentedHash = hashRefreshToken(rawRefreshToken);

  return withTransaction(pool, async (client) => {
    const res = await client.query<{
      id: string;
      user_id: string;
      family_id: string;
      expires_at: Date;
      revoked_at: Date | null;
      revoke_reason: RevokeReason | null;
      is_expired: boolean;
      remaining_seconds: number;
      is_active: boolean;
    }>(
      `SELECT
         rt.id,
         rt.user_id,
         rt.family_id,
         rt.expires_at,
         rt.revoked_at,
         rt.revoke_reason,
         (rt.expires_at <= now()) AS is_expired,
         FLOOR(EXTRACT(EPOCH FROM (rt.expires_at - now())))::int AS remaining_seconds,
         u.is_active
       FROM public.refresh_tokens rt
       JOIN public.users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1
       FOR UPDATE OF rt`,
      [presentedHash],
    );

    const row = res.rows[0];
    if (!row) {
      return { ok: false, reason: 'invalid' };
    }

    if (!row.is_active) {
      await client.query(
        `UPDATE public.refresh_tokens
         SET revoked_at = now(), revoke_reason = 'DISABLED'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [row.user_id],
      );
      return { ok: false, reason: 'disabled' };
    }

    if (row.revoked_at !== null) {
      if (row.revoke_reason === 'ROTATED') {
        // Strict immediate revocation with no grace window.
        await client.query(
          `UPDATE public.refresh_tokens
           SET revoked_at = now(), revoke_reason = 'REUSE'
           WHERE family_id = $1 AND revoked_at IS NULL`,
          [row.family_id],
        );
        return { ok: false, reason: 'reuse' };
      }
      return { ok: false, reason: 'revoked' };
    }

    if (row.is_expired || row.remaining_seconds <= 0) {
      return { ok: false, reason: 'expired' };
    }

    const newJti = randomUUID();
    const refreshMaxAgeSeconds = row.remaining_seconds;

    const [accessToken, newRefreshToken] = await Promise.all([
      signAccessToken(
        { sub: row.user_id, sid: row.family_id },
        config.accessTokenSecret,
        config.accessTokenTtlSeconds,
      ),
      signRefreshToken(
        { sub: row.user_id, jti: newJti, sid: row.family_id },
        config.refreshTokenSecret,
        refreshMaxAgeSeconds,
      ),
    ]);

    const newHash = hashRefreshToken(newRefreshToken);

    await client.query(
      `INSERT INTO public.refresh_tokens (id, user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [newJti, row.user_id, row.family_id, newHash, row.expires_at],
    );

    const updated = await client.query(
      `UPDATE public.refresh_tokens
       SET revoked_at = now(), revoke_reason = 'ROTATED', replaced_by_id = $1
       WHERE id = $2 AND revoked_at IS NULL`,
      [newJti, row.id],
    );

    if ((updated.rowCount ?? 0) !== 1) {
      throw new Error('Refresh token rotation state conflict');
    }

    return {
      ok: true,
      tokens: {
        accessToken,
        accessMaxAgeSeconds: config.accessTokenTtlSeconds,
        refreshToken: newRefreshToken,
        refreshMaxAgeSeconds,
        familyId: row.family_id,
      },
    };
  });
}

export async function revokeFamily(
  pool: Pool,
  familyId: string,
  reason: RevokeReason,
): Promise<void> {
  await pool.query(
    `UPDATE public.refresh_tokens
     SET revoked_at = now(), revoke_reason = $2
     WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId, reason],
  );
}

export async function revokeAllUserSessions(
  pool: Pool,
  userId: string,
  reason: RevokeReason = 'DISABLED',
): Promise<void> {
  await pool.query(
    `UPDATE public.refresh_tokens
     SET revoked_at = now(), revoke_reason = $2
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, reason],
  );
}
