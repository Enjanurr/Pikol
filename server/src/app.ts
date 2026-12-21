import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler, type Express } from 'express';
import type { Pool } from 'pg';
import type { RuntimeConfig } from './lib/env.js';
import { createProofStorageFromConfig, type ProofStorage } from './lib/storage.js';
import { createCsrfMiddleware } from './modules/auth/csrf.js';
import { requireAuth } from './modules/auth/guards.js';
import { createAuthRouter } from './routes/auth.js';
import { createBookingsRouter } from './routes/bookings.js';
import { createJobsRouter } from './routes/jobs.js';
import { createOwnerRouter } from './routes/owner.js';
import { createPublicRouter } from './routes/public.js';

export interface CreateAppOptions {
  pool: Pool;
  config: RuntimeConfig;
  proofStorage?: ProofStorage;
  disableRateLimit?: boolean;
}

export function createApp(options: CreateAppOptions): Express {
  const app = express();

  app.set('trust proxy', options.config.trustProxy);
  app.disable('x-powered-by');

  app.use(cookieParser());
  app.use(createCsrfMiddleware(options.config.appOrigin));
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use(
    '/api/auth',
    createAuthRouter({
      pool: options.pool,
      config: options.config,
      disableRateLimit: options.disableRateLimit,
    }),
  );

  const proofStorage = options.proofStorage ?? createProofStorageFromConfig(options.config);

  app.use('/api', createPublicRouter({ pool: options.pool }));
  app.use(
    '/api/bookings',
    createBookingsRouter({
      pool: options.pool,
      config: options.config,
      proofStorage,
      disableRateLimit: options.disableRateLimit,
    }),
  );
  app.use('/api/jobs', createJobsRouter({ pool: options.pool, config: options.config }));
  app.use(
    '/api/owner',
    createOwnerRouter({ pool: options.pool, config: options.config, proofStorage }),
  );

  app.get(
    '/api/admin/ping',
    requireAuth(['ADMIN'], { pool: options.pool, config: options.config }),
    (_req, res) => {
      res.json({ ok: true, scope: 'admin' });
    },
  );

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    if (
      typeof err === 'object' &&
      err !== null &&
      'type' in err &&
      (err as { type?: unknown }).type === 'entity.parse.failed'
    ) {
      res.status(400).json({ error: 'Invalid JSON body.' });
      return;
    }

    if (
      typeof err === 'object' &&
      err !== null &&
      'status' in err &&
      (err as { status?: unknown }).status === 413
    ) {
      res.status(413).json({ error: 'Request body is too large.' });
      return;
    }

    // Never log request bodies, passwords, tokens, or payment proofs.
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    console.error(`[server-error] ${message}`);
    res.status(500).json({ error: 'Internal server error.' });
  };

  app.use(errorHandler);

  return app;
}
