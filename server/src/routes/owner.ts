import { Router } from 'express';
import type { Pool } from 'pg';
import type { RuntimeConfig } from '../lib/env.js';
import { requireAuth } from '../modules/auth/guards.js';
import { BookingError } from '../modules/bookings/types.js';
import { createCourt, listAllCourts, updateCourt } from '../modules/courts/service.js';
import {
  courtIdParamSchema,
  createCourtSchema,
  patchCourtSchema,
} from '../modules/courts/validation.js';
import { getVenueSettings, updateVenueSettings } from '../modules/settings/service.js';
import { patchSettingsSchema } from '../modules/settings/validation.js';

export interface OwnerRouterDeps {
  pool: Pool;
  config: RuntimeConfig;
}

export function createOwnerRouter(deps: OwnerRouterDeps): Router {
  const router = Router();

  // Reuse Phase 1 auth guard — no duplicate auth middleware.
  router.use(requireAuth(['OWNER', 'ADMIN'], { pool: deps.pool, config: deps.config }));

  router.get('/ping', (_req, res) => {
    res.json({ ok: true, scope: 'owner' });
  });

  router.get('/courts', async (_req, res, next) => {
    try {
      const courts = await listAllCourts(deps.pool);
      res.json({ courts });
    } catch (err) {
      next(err);
    }
  });

  router.post('/courts', async (req, res, next) => {
    try {
      const parsed = createCourtSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid court details.',
        });
        return;
      }

      const court = await createCourt(deps.pool, parsed.data);
      res.status(201).json({ court });
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.patch('/courts/:id', async (req, res, next) => {
    try {
      const idParsed = courtIdParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(422).json({ error: 'Invalid court ID.' });
        return;
      }

      const bodyParsed = patchCourtSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        res.status(422).json({
          error: bodyParsed.error.issues[0]?.message ?? 'Invalid court update.',
        });
        return;
      }

      const result = await updateCourt(deps.pool, idParsed.data, bodyParsed.data);
      res.json(result);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/settings', async (_req, res, next) => {
    try {
      const settings = await getVenueSettings(deps.pool);
      res.json({ settings });
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.patch('/settings', async (req, res, next) => {
    try {
      const parsed = patchSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid venue settings.',
        });
        return;
      }

      const settings = await updateVenueSettings(deps.pool, parsed.data);
      res.json({ settings });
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
