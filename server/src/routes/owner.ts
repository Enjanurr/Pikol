import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { Router } from 'express';
import type { Pool } from 'pg';
import type { RuntimeConfig } from '../lib/env.js';
import type { ProofStorage } from '../lib/storage.js';
import { requireAuth } from '../modules/auth/guards.js';
import {
  approveBooking,
  createBlockBooking,
  createWalkInBooking,
  listOwnerBookings,
  markBookingNoShow,
  rejectBooking,
} from '../modules/bookings/service.js';
import { BookingError } from '../modules/bookings/types.js';
import {
  bookingIdParamSchema,
  createBlockSchema,
  createWalkInSchema,
  ownerBookingsQuerySchema,
  ownerPaymentsQuerySchema,
  rejectBookingSchema,
} from '../modules/bookings/validation.js';
import { createCourt, listAllCourts, updateCourt } from '../modules/courts/service.js';
import {
  courtIdParamSchema,
  createCourtSchema,
  patchCourtSchema,
} from '../modules/courts/validation.js';
import { getPaymentProofStream, listOwnerPayments } from '../modules/payments/service.js';
import { getVenueSettings, updateVenueSettings } from '../modules/settings/service.js';
import { patchSettingsSchema } from '../modules/settings/validation.js';
import {
  getManagedVenue,
  listManagedVenues,
  updateManagedVenue,
} from '../modules/venues/service.js';
import { patchVenueSchema, venueIdParamSchema } from '../modules/venues/validation.js';

export interface OwnerRouterDeps {
  pool: Pool;
  config: RuntimeConfig;
  proofStorage: ProofStorage;
}

function readOptionalVenueId(raw: unknown): { ok: true; value: string | undefined } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: undefined };
  }
  const parsed = venueIdParamSchema.safeParse(raw);
  if (!parsed.success) return { ok: false };
  return { ok: true, value: parsed.data };
}

export function createOwnerRouter(deps: OwnerRouterDeps): Router {
  const router = Router();

  // Reuse Phase 1 auth guard — no duplicate auth middleware.
  router.use(requireAuth(['OWNER', 'ADMIN'], { pool: deps.pool, config: deps.config }));

  router.get('/ping', (_req, res) => {
    res.json({ ok: true, scope: 'owner' });
  });

  // Venues
  router.get('/venues', async (req, res, next) => {
    try {
      const venues = await listManagedVenues(deps.pool, {
        id: req.authUser!.id,
        role: req.authUser!.role,
      });
      res.json({ venues });
    } catch (err) {
      next(err);
    }
  });

  router.get('/venue', async (req, res, next) => {
    try {
      const qVenue = readOptionalVenueId(req.query.venue_id);
      if (!qVenue.ok) {
        res.status(422).json({ error: 'Invalid venue_id.' });
        return;
      }
      const venue = await getManagedVenue(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        qVenue.value,
      );
      res.json({ venue });
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.patch('/venue', async (req, res, next) => {
    try {
      const parsed = patchVenueSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid venue details.',
        });
        return;
      }
      const qVenue = readOptionalVenueId(req.query.venue_id);
      if (!qVenue.ok) {
        res.status(422).json({ error: 'Invalid venue_id.' });
        return;
      }
      // ADMIN must explicitly supply venue_id; OWNER always ignores client venue_id/owner_id.
      const requestedVenueId = parsed.data.venue_id ?? qVenue.value;
      const venue = await updateManagedVenue(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        requestedVenueId,
      );
      res.json({ venue });
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.patch('/venues/:id', async (req, res, next) => {
    try {
      const idParsed = venueIdParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(422).json({ error: 'Invalid venue ID.' });
        return;
      }
      const parsed = patchVenueSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid venue details.',
        });
        return;
      }
      const venue = await updateManagedVenue(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        idParsed.data,
        true,
      );
      res.json({ venue });
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // Courts
  router.get('/courts', async (req, res, next) => {
    try {
      const qVenue = readOptionalVenueId(req.query.venue_id);
      if (!qVenue.ok) {
        res.status(422).json({ error: 'Invalid venue_id.' });
        return;
      }
      const courts = await listAllCourts(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        qVenue.value,
      );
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

      const court = await createCourt(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
      );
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

      const result = await updateCourt(
        deps.pool,
        idParsed.data,
        { id: req.authUser!.id, role: req.authUser!.role },
        bodyParsed.data,
      );
      res.json(result);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // Settings (per venue)
  router.get('/settings', async (req, res, next) => {
    try {
      const qVenue = readOptionalVenueId(req.query.venue_id);
      if (!qVenue.ok) {
        res.status(422).json({ error: 'Invalid venue_id.' });
        return;
      }
      const settings = await getVenueSettings(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        qVenue.value,
      );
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
      const rawVenue =
        (typeof req.body?.venue_id === 'string' ? req.body.venue_id : undefined) ??
        req.query.venue_id;
      const qVenue = readOptionalVenueId(rawVenue);
      if (!qVenue.ok) {
        res.status(422).json({ error: 'Invalid venue_id.' });
        return;
      }

      const settings = await updateVenueSettings(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        qVenue.value,
      );
      res.json({ settings });
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/venues/:id/settings', async (req, res, next) => {
    try {
      const idParsed = venueIdParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(422).json({ error: 'Invalid venue ID.' });
        return;
      }
      const settings = await getVenueSettings(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        idParsed.data,
        true,
      );
      res.json({ settings });
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.patch('/venues/:id/settings', async (req, res, next) => {
    try {
      const idParsed = venueIdParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(422).json({ error: 'Invalid venue ID.' });
        return;
      }
      const parsed = patchSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid venue settings.',
        });
        return;
      }
      const settings = await updateVenueSettings(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        idParsed.data,
        true,
      );
      res.json({ settings });
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // Payment review queue (tabs + group counts, zero PII)
  router.get('/payments', async (req, res, next) => {
    try {
      const parsed = ownerPaymentsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid payment filter parameters.',
        });
        return;
      }

      const data = await listOwnerPayments(deps.pool, parsed.data, {
        id: req.authUser!.id,
        role: req.authUser!.role,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // Bookings & payment review
  router.get('/bookings', async (req, res, next) => {
    try {
      const parsed = ownerBookingsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid booking filter parameters.',
        });
        return;
      }

      const data = await listOwnerBookings(deps.pool, parsed.data, {
        id: req.authUser!.id,
        role: req.authUser!.role,
      });
      res.json(data);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/bookings/:id/proof', async (req, res, next) => {
    try {
      const idParsed = bookingIdParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(422).json({ error: 'Invalid booking ID.' });
        return;
      }

      const stream = await getPaymentProofStream(deps.pool, deps.proofStorage, idParsed.data, {
        id: req.authUser!.id,
        role: req.authUser!.role,
      });

      res.setHeader('Content-Type', stream.contentType);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', 'inline');

      await pipeline(Readable.fromWeb(stream.body as unknown as NodeReadableStream), res);
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/bookings/:id/approve', async (req, res, next) => {
    try {
      const idParsed = bookingIdParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(422).json({ error: 'Invalid booking ID.' });
        return;
      }

      const result = await approveBooking(deps.pool, idParsed.data, {
        id: req.authUser!.id,
        role: req.authUser!.role,
      });
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/bookings/:id/reject', async (req, res, next) => {
    try {
      const idParsed = bookingIdParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(422).json({ error: 'Invalid booking ID.' });
        return;
      }

      const bodyParsed = rejectBookingSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        res.status(422).json({
          error: bodyParsed.error.issues[0]?.message ?? 'Rejection reason is required.',
        });
        return;
      }

      const result = await rejectBooking(
        deps.pool,
        idParsed.data,
        {
          id: req.authUser!.id,
          role: req.authUser!.role,
        },
        bodyParsed.data.reason,
      );
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/walk-ins', async (req, res, next) => {
    try {
      const parsed = createWalkInSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid walk-in details.',
        });
        return;
      }

      const result = await createWalkInBooking(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        {
          courtId: parsed.data.court_id,
          startAt: parsed.data.start_at,
          endAt: parsed.data.end_at,
          guestName: parsed.data.guest_name,
          guestPhone: parsed.data.guest_phone,
        },
      );
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/blocks', async (req, res, next) => {
    try {
      const parsed = createBlockSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid block details.',
        });
        return;
      }

      const result = await createBlockBooking(
        deps.pool,
        { id: req.authUser!.id, role: req.authUser!.role },
        {
          courtId: parsed.data.court_id,
          startAt: parsed.data.start_at,
          endAt: parsed.data.end_at,
          note: parsed.data.note,
        },
      );
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/bookings/:id/no-show', async (req, res, next) => {
    try {
      const idParsed = bookingIdParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(422).json({ error: 'Invalid booking ID.' });
        return;
      }

      const result = await markBookingNoShow(deps.pool, idParsed.data, {
        id: req.authUser!.id,
        role: req.authUser!.role,
      });
      res.status(200).json(result);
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
