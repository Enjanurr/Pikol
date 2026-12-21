import { Router } from 'express';
import type { Pool } from 'pg';
import type { RuntimeConfig } from '../lib/env.js';
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  setAuthCookies,
} from '../modules/auth/cookies.js';
import { requireAuth } from '../modules/auth/guards.js';
import { createAuthRateLimiters } from '../modules/auth/rate-limit.js';
import {
  AuthError,
  loginUser,
  logoutSession,
  registerBooker,
} from '../modules/auth/service.js';
import { rotateSession } from '../modules/auth/sessions.js';
import { loginSchema, registerSchema } from '../modules/auth/validation.js';

export interface AuthRouterDeps {
  pool: Pool;
  config: RuntimeConfig;
  disableRateLimit?: boolean;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const limiters = createAuthRateLimiters(deps.disableRateLimit ?? false);
  const cookieOpts = { secure: deps.config.cookieSecure };

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.post('/register', limiters.registerLimiter, async (req, res, next) => {
    try {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid registration details.',
        });
        return;
      }

      const result = await registerBooker(deps.pool, parsed.data, deps.config);
      setAuthCookies(res, result.tokens, cookieOpts);
      res.status(201).json({
        user: {
          id: result.user.id,
          name: result.user.name,
          email: result.user.email,
          role: result.user.role,
        },
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post(
    '/login',
    limiters.loginIpLimiter,
    limiters.loginIpEmailLimiter,
    async (req, res, next) => {
      try {
        const parsed = loginSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message ?? 'Invalid login credentials.',
          });
          return;
        }

        const result = await loginUser(deps.pool, parsed.data, deps.config);
        setAuthCookies(res, result.tokens, cookieOpts);
        res.status(200).json({
          user: {
            id: result.user.id,
            name: result.user.name,
            email: result.user.email,
            role: result.user.role,
          },
        });
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        next(err);
      }
    },
  );

  router.post('/refresh', limiters.refreshLimiter, async (req, res, next) => {
    try {
      const rawRefresh = req.cookies?.[REFRESH_COOKIE_NAME];
      const result = await rotateSession(
        deps.pool,
        typeof rawRefresh === 'string' ? rawRefresh : undefined,
        deps.config,
      );

      if (!result.ok) {
        clearAuthCookies(res, cookieOpts);
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      setAuthCookies(res, result.tokens, cookieOpts);
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', async (req, res, next) => {
    try {
      await logoutSession(
        deps.pool,
        {
          refreshCookie: req.cookies?.[REFRESH_COOKIE_NAME],
          accessCookie: req.cookies?.[ACCESS_COOKIE_NAME],
        },
        deps.config,
      );
      clearAuthCookies(res, cookieOpts);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/me',
    requireAuth(['BOOKER', 'OWNER', 'ADMIN'], { pool: deps.pool, config: deps.config }),
    (req, res) => {
      const user = req.authUser!;
      res.status(200).json({
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      });
    },
  );

  return router;
}
