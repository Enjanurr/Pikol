import { createHash } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

export const JWT_ISSUER = 'pickle-court';
export const JWT_AUDIENCE = 'pickle-court-web';

const encoder = new TextEncoder();

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  type: 'access';
}

export interface RefreshTokenPayload {
  sub: string;
  jti: string;
  sid: string;
  type: 'refresh';
}

export function hashRefreshToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export async function signAccessToken(
  input: { sub: string; sid: string },
  secret: string,
  ttlSeconds: number,
): Promise<string> {
  const key = encoder.encode(secret);
  return new SignJWT({ sid: input.sid, type: 'access' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(input.sub)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function signRefreshToken(
  input: { sub: string; jti: string; sid: string },
  secret: string,
  ttlSeconds: number,
): Promise<string> {
  const key = encoder.encode(secret);
  return new SignJWT({ sid: input.sid, type: 'refresh' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(input.sub)
    .setJti(input.jti)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function verifyAccessToken(
  token: string,
  secret: string,
): Promise<AccessTokenPayload | null> {
  try {
    const key = encoder.encode(secret);
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    if (
      payload.type !== 'access' ||
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string'
    ) {
      return null;
    }
    return {
      sub: payload.sub,
      sid: payload.sid,
      type: 'access',
    };
  } catch {
    return null;
  }
}

export async function verifyRefreshToken(
  token: string,
  secret: string,
): Promise<RefreshTokenPayload | null> {
  try {
    const key = encoder.encode(secret);
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    if (
      payload.type !== 'refresh' ||
      typeof payload.sub !== 'string' ||
      typeof payload.jti !== 'string' ||
      typeof payload.sid !== 'string'
    ) {
      return null;
    }
    return {
      sub: payload.sub,
      jti: payload.jti,
      sid: payload.sid,
      type: 'refresh',
    };
  } catch {
    return null;
  }
}
