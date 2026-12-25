import { Router } from 'express';
import type { Pool } from 'pg';
import { getAvailabilityForDate } from '../modules/availability/service.js';
import { BookingError } from '../modules/bookings/types.js';
import { listActiveCourts } from '../modules/courts/service.js';
import { listPublicVenues } from '../modules/venues/service.js';
import { venueIdParamSchema } from '../modules/venues/validation.js';

export interface PublicRouterDeps {
  pool: Pool;
}

export function createPublicRouter(deps: PublicRouterDeps): Router {
  const router = Router();

  router.get('/venues', async (_req, res, next) => {
    try {
      const venues = await listPublicVenues(deps.pool);
      res.json({ venues });
    } catch (err) {
      next(err);
    }
  });

  router.get('/courts', async (req, res, next) => {
    try {
      let venueId: string | undefined;
      if (typeof req.query.venue_id === 'string' && req.query.venue_id.trim() !== '') {
        const parsed = venueIdParamSchema.safeParse(req.query.venue_id);
        if (!parsed.success) {
          res.status(422).json({ error: 'Invalid venue_id.' });
          return;
        }
        venueId = parsed.data;
      }

      const courts = await listActiveCourts(deps.pool, venueId);
      res.json({ courts });
    } catch (err) {
      next(err);
    }
  });

  router.get('/availability', async (req, res, next) => {
    try {
      const rawDate = typeof req.query.date === 'string' ? req.query.date : undefined;
      let venueId: string | undefined;
      if (typeof req.query.venue_id === 'string' && req.query.venue_id.trim() !== '') {
        const parsed = venueIdParamSchema.safeParse(req.query.venue_id);
        if (!parsed.success) {
          res.status(422).json({ error: 'Invalid venue_id.' });
          return;
        }
        venueId = parsed.data;
      }

      const availability = await getAvailabilityForDate(deps.pool, rawDate, venueId);
      res.setHeader('Cache-Control', 'no-store');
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
