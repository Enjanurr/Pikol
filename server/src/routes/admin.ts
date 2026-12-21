import { Router } from 'express';
import type { Pool } from 'pg';
import type { RuntimeConfig } from '../lib/env.js';
import { requireAuth } from '../modules/auth/guards.js';
import { BookingError } from '../modules/bookings/types.js';
import {
  createOwnerAccount,
  listOwnerAccounts,
  setOwnerActiveStatus,
} from '../modules/owners/service.js';
import {
  createOwnerSchema,
  ownerIdParamSchema,
  patchOwnerSchema,
} from '../modules/owners/validation.js';

export interface AdminRouterDeps {
  pool: Pool;
  config: RuntimeConfig;
}

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const router = Router();

  // Reuse Phase 1 auth guard — ADMIN only.
  router.use(requireAuth(['ADMIN'], { pool: deps.pool, config: deps.config }));

  router.get('/ping', (_req, res) => {
    res.json({ ok: true, scope: 'admin' });
  });

  router.get('/owners', async (_req, res, next) => {
    try {
      const owners = await listOwnerAccounts(deps.pool);
      res.json({ owners });
    } catch (err) {
      next(err);
    }
  });

  router.post('/owners', async (req, res, next) => {
    try {
      const parsed = createOwnerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid owner account details.',
        });
        return;
      }

      const owner = await createOwnerAccount(deps.pool, parsed.data);
      res.status(201).json({ owner });
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.patch('/owners/:id', async (req, res, next) => {
    try {
      const idParsed = ownerIdParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(422).json({ error: 'Invalid owner account ID.' });
        return;
      }

      const bodyParsed = patchOwnerSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        res.status(422).json({
          error: bodyParsed.error.issues[0]?.message ?? 'Invalid owner account update.',
        });
        return;
      }

      const owner = await setOwnerActiveStatus(deps.pool, idParsed.data, bodyParsed.data.is_active);
      res.json({ owner });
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
