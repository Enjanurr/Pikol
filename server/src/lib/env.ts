import { z } from 'zod';

const DURATION_RE = /^(\d+)([smhd])$/;

const UNIT_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 60 * 60,
  d: 60 * 60 * 24,
};

export function parseDurationToSeconds(input: string): number {
  const trimmed = input.trim();
  const match = DURATION_RE.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid duration format "${input}". Expected e.g. 15m, 7d, 3600s.`);
  }
  const value = Number(match[1]);
  const unit = match[2];
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Duration value must be a positive integer: "${input}".`);
  }
  return value * UNIT_SECONDS[unit];
}

function isValidOrigin(raw: string): boolean {
  if (raw.endsWith('/')) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return url.origin === raw;
  } catch {
    return false;
  }
}

const booleanStringSchema = z.enum(['true', 'false']).transform((v) => v === 'true');

const durationSchema = z.string().transform((val, ctx) => {
  try {
    return parseDurationToSeconds(val);
  } catch (err) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: err instanceof Error ? err.message : 'Invalid duration',
    });
    return z.NEVER;
  }
});

const runtimeEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    TRUST_PROXY: z
      .string()
      .default('0')
      .transform((val, ctx) => {
        if (!/^\d+$/.test(val.trim())) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'TRUST_PROXY must be a non-negative integer hop count (0-10), never "true"',
          });
          return z.NEVER;
        }
        const n = Number(val.trim());
        if (n < 0 || n > 10) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'TRUST_PROXY must be between 0 and 10',
          });
          return z.NEVER;
        }
        return n;
      }),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    APP_ORIGIN: z
      .string()
      .min(1, 'APP_ORIGIN is required')
      .refine(isValidOrigin, 'APP_ORIGIN must be an exact origin URL with no trailing slash or path'),
    COOKIE_SECURE: booleanStringSchema.default('false'),
    ACCESS_TOKEN_SECRET: z
      .string()
      .min(1, 'ACCESS_TOKEN_SECRET is required')
      .refine(
        (s) => Buffer.byteLength(s, 'utf8') >= 32,
        'ACCESS_TOKEN_SECRET must be at least 32 bytes',
      ),
    REFRESH_TOKEN_SECRET: z
      .string()
      .min(1, 'REFRESH_TOKEN_SECRET is required')
      .refine(
        (s) => Buffer.byteLength(s, 'utf8') >= 32,
        'REFRESH_TOKEN_SECRET must be at least 32 bytes',
      ),
    ACCESS_TOKEN_TTL: durationSchema.default('15m'),
    REFRESH_TOKEN_TTL: durationSchema.default('7d'),
    SUPABASE_URL: z
      .string()
      .optional()
      .transform((v) => {
        const t = v?.trim();
        return t && t.length > 0 ? t : undefined;
      })
      .refine((v) => {
        if (!v) return true;
        try {
          const u = new URL(v);
          return u.protocol === 'https:' || u.protocol === 'http:';
        } catch {
          return false;
        }
      }, 'SUPABASE_URL must be a valid http(s) URL'),
    SUPABASE_SERVICE_ROLE_KEY: z
      .string()
      .optional()
      .transform((v) => {
        const t = v?.trim();
        return t && t.length > 0 ? t : undefined;
      }),
    SUPABASE_STORAGE_BUCKET: z
      .string()
      .optional()
      .transform((v) => {
        const t = v?.trim();
        return t && t.length > 0 ? t : 'payment-proofs';
      }),
    SWEEP_JOB_SECRET: z
      .string()
      .optional()
      .transform((v) => {
        const t = v?.trim();
        return t && t.length > 0 ? t : undefined;
      }),
  })
  .superRefine((data, ctx) => {
    if (data.ACCESS_TOKEN_SECRET === data.REFRESH_TOKEN_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REFRESH_TOKEN_SECRET'],
        message: 'ACCESS_TOKEN_SECRET and REFRESH_TOKEN_SECRET must be distinct',
      });
    }
    if (data.NODE_ENV === 'production') {
      if (!data.COOKIE_SECURE) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['COOKIE_SECURE'],
          message: 'COOKIE_SECURE must be true in production',
        });
      }
      if (!data.APP_ORIGIN.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['APP_ORIGIN'],
          message: 'APP_ORIGIN must use https:// in production',
        });
      }
    }
  });

export interface RuntimeConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  trustProxy: number;
  databaseUrl: string;
  appOrigin: string;
  cookieSecure: boolean;
  accessTokenSecret: string;
  refreshTokenSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  supabaseUrl?: string;
  supabaseServiceRoleKey?: string;
  supabaseStorageBucket: string;
  sweepJobSecret?: string;
}

export function parseRuntimeEnv(rawEnv: NodeJS.ProcessEnv): RuntimeConfig {
  const parsed = runtimeEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid server environment: ${details}`);
  }
  const d = parsed.data;
  return {
    nodeEnv: d.NODE_ENV,
    port: d.PORT,
    trustProxy: d.TRUST_PROXY,
    databaseUrl: d.DATABASE_URL,
    appOrigin: d.APP_ORIGIN,
    cookieSecure: d.COOKIE_SECURE,
    accessTokenSecret: d.ACCESS_TOKEN_SECRET,
    refreshTokenSecret: d.REFRESH_TOKEN_SECRET,
    accessTokenTtlSeconds: d.ACCESS_TOKEN_TTL,
    refreshTokenTtlSeconds: d.REFRESH_TOKEN_TTL,
    supabaseUrl: d.SUPABASE_URL,
    supabaseServiceRoleKey: d.SUPABASE_SERVICE_ROLE_KEY,
    supabaseStorageBucket: d.SUPABASE_STORAGE_BUCKET,
    sweepJobSecret: d.SWEEP_JOB_SECRET,
  };
}

export function loadRuntimeEnv(): RuntimeConfig {
  return parseRuntimeEnv(process.env);
}
