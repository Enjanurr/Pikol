import { Router } from 'express';
import type { Pool } from 'pg';
import type { RuntimeConfig } from '../lib/env.js';
import { runSweep, verifySweepSecret } from '../modules/jobs/sweep.js';

export interface JobsRouterDeps {
  pool: Pool;
  config: RuntimeConfig;
}

export function createJobsRouter(deps: JobsRouterDeps): Router {
  const router = Router();

  router.post('/sweep', async (req, res, next) => {
    try {
      if (!deps.config.sweepJobSecret) {
        res.status(503).json({ error: 'Sweep job secret is not configured.' });
        return;
      }

      const provided =
        typeof req.headers['x-sweep-secret'] === 'string'
          ? req.headers['x-sweep-secret']
          : undefined;

      if (!verifySweepSecret(deps.config.sweepJobSecret, provided)) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const result = await runSweep(deps.pool);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
