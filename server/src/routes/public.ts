import { Router } from 'express';
import type { Pool } from 'pg';
import { getAvailabilityForDate } from '../modules/availability/service.js';
import { BookingError } from '../modules/bookings/types.js';
import { listActiveCourts } from '../modules/courts/service.js';

export interface PublicRouterDeps {
  pool: Pool;
}

export function createPublicRouter(deps: PublicRouterDeps): Router {
  const router = Router();

  router.get('/courts', async (_req, res, next) => {
    try {
      const courts = await listActiveCourts(deps.pool);
      res.json({ courts });
    } catch (err) {
      next(err);
    }
  });

  router.get('/availability', async (req, res, next) => {
    try {
      const rawDate = typeof req.query.date === 'string' ? req.query.date : undefined;
      const availability = await getAvailabilityForDate(deps.pool, rawDate);
      res.json(availability);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  return router;
}
