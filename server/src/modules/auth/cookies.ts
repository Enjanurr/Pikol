import type { CookieOptions, Response } from 'express';

export const ACCESS_COOKIE_NAME = 'pc_access';
export const REFRESH_COOKIE_NAME = 'pc_refresh';

export const ACCESS_COOKIE_PATH = '/';
export const REFRESH_COOKIE_PATH = '/api/auth';

export interface AuthCookieOptions {
  secure: boolean;
}

function baseCookieOptions(path: string, secure: boolean): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path,
  };
}

export function setAuthCookies(
  res: Response,
  tokens: {
    accessToken: string;
    accessMaxAgeSeconds: number;
    refreshToken: string;
    refreshMaxAgeSeconds: number;
  },
  options: AuthCookieOptions,
): void {
  res.cookie(ACCESS_COOKIE_NAME, tokens.accessToken, {
    ...baseCookieOptions(ACCESS_COOKIE_PATH, options.secure),
    maxAge: Math.max(0, Math.floor(tokens.accessMaxAgeSeconds * 1000)),
  });
  res.cookie(REFRESH_COOKIE_NAME, tokens.refreshToken, {
    ...baseCookieOptions(REFRESH_COOKIE_PATH, options.secure),
    maxAge: Math.max(0, Math.floor(tokens.refreshMaxAgeSeconds * 1000)),
  });
}

export function clearAuthCookies(res: Response, options: AuthCookieOptions): void {
  res.clearCookie(ACCESS_COOKIE_NAME, baseCookieOptions(ACCESS_COOKIE_PATH, options.secure));
  res.clearCookie(REFRESH_COOKIE_NAME, baseCookieOptions(REFRESH_COOKIE_PATH, options.secure));
}
