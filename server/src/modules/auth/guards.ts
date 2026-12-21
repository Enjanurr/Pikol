import type { RequestHandler } from 'express';
import type { Pool } from 'pg';
import type { RuntimeConfig } from '../../lib/env.js';
import { ACCESS_COOKIE_NAME } from './cookies.js';
import { verifyAccessToken } from './tokens.js';
import type { Role } from './types.js';

export interface AuthGuardDeps {
  pool: Pool;
  config: RuntimeConfig;
}

export function requireAuth(allowedRoles: readonly Role[], deps: AuthGuardDeps): RequestHandler {
  const allowed = new Set<Role>(allowedRoles);

  return async (req, res, next) => {
    try {
      const token = req.cookies?.[ACCESS_COOKIE_NAME];
      if (typeof token !== 'string' || token.length === 0) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const payload = await verifyAccessToken(token, deps.config.accessTokenSecret);
      if (!payload) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const result = await deps.pool.query<{
        id: string;
        name: string;
        email: string;
        role: Role;
        is_active: boolean;
        session_active: boolean;
      }>(
        `SELECT
           u.id,
           u.name,
           u.email,
           u.role,
           u.is_active,
           EXISTS (
             SELECT 1
             FROM public.refresh_tokens rt
             WHERE rt.user_id = u.id
               AND rt.family_id = $2
               AND rt.revoked_at IS NULL
               AND rt.expires_at > now()
           ) AS session_active
         FROM public.users u
         WHERE u.id = $1`,
        [payload.sub, payload.sid],
      );

      const user = result.rows[0];
      if (!user || !user.is_active || !user.session_active) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      if (!allowed.has(user.role)) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }

      req.authUser = {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        familyId: payload.sid,
      };

      next();
    } catch (err) {
      next(err);
    }
  };
}
