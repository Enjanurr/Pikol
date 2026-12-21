import type { RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { normalizeEmail } from './validation.js';

const WINDOW_MS = 15 * 60 * 1000;

const noopLimiter: RequestHandler = (_req, _res, next) => {
  next();
};

export interface AuthRateLimiters {
  registerLimiter: RequestHandler;
  loginIpLimiter: RequestHandler;
  loginIpEmailLimiter: RequestHandler;
  refreshLimiter: RequestHandler;
}

export function createAuthRateLimiters(disabled = false): AuthRateLimiters {
  if (disabled) {
    return {
      registerLimiter: noopLimiter,
      loginIpLimiter: noopLimiter,
      loginIpEmailLimiter: noopLimiter,
      refreshLimiter: noopLimiter,
    };
  }

  const registerLimiter = rateLimit({
    windowMs: WINDOW_MS,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many registration attempts. Please try again later.' },
  });

  const loginIpLimiter = rateLimit({
    windowMs: WINDOW_MS,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many login attempts. Please try again later.' },
  });

  const loginIpEmailLimiter = rateLimit({
    windowMs: WINDOW_MS,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const rawEmail =
        req.body && typeof req.body === 'object' && typeof (req.body as { email?: unknown }).email === 'string'
          ? normalizeEmail((req.body as { email: string }).email)
          : '';
      return `${req.ip ?? 'unknown'}:${rawEmail}`;
    },
    message: { error: 'Too many login attempts for this account. Please try again later.' },
  });

  const refreshLimiter = rateLimit({
    windowMs: WINDOW_MS,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many refresh requests. Please try again later.' },
  });

  return {
    registerLimiter,
    loginIpLimiter,
    loginIpEmailLimiter,
    refreshLimiter,
  };
}

export function createBookingCreateLimiter(disabled = false): RequestHandler {
  if (disabled) {
    return noopLimiter;
  }
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many booking requests. Please try again later.' },
  });
}
