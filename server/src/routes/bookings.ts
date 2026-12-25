import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import type { Pool } from 'pg';
import type { RuntimeConfig } from '../lib/env.js';
import { MAX_PROOF_BYTES, type ProofStorage } from '../lib/storage.js';
import { requireAuth } from '../modules/auth/guards.js';
import { createBookingCreateLimiter } from '../modules/auth/rate-limit.js';
import { getBookingHistory } from '../modules/bookings/audit.js';
import {
  cancelBooking,
  createOnlineBooking,
  getBookingById,
  listMyBookings,
} from '../modules/bookings/service.js';
import { BookingError } from '../modules/bookings/types.js';
import {
  bookingIdParamSchema,
  cancelBookingSchema,
  createBookingSchema,
  proofUploadFieldsSchema,
} from '../modules/bookings/validation.js';
import { submitPaymentProof } from '../modules/payments/service.js';

export interface BookingsRouterDeps {
  pool: Pool;
  config: RuntimeConfig;
  proofStorage: ProofStorage;
  disableRateLimit?: boolean;
}

const uploadSingleProof = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PROOF_BYTES,
    files: 1,
  },
}).single('proof');

const parseProofUpload: RequestHandler = (req, res, next) => {
  uploadSingleProof(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'Payment proof image must be 5 MB or smaller.' });
        return;
      }
      res.status(422).json({ error: 'Invalid upload payload.' });
      return;
    }
    res.status(422).json({ error: 'Invalid upload payload.' });
  });
};

export function createBookingsRouter(deps: BookingsRouterDeps): Router {
  const router = Router();
  const bookingLimiter = createBookingCreateLimiter(deps.disableRateLimit ?? false);
  const authDeps = { pool: deps.pool, config: deps.config };

  router.post(
    '/',
    requireAuth(['BOOKER'], authDeps),
    bookingLimiter,
    async (req, res, next) => {
      try {
        const parsed = createBookingSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(422).json({
            error: parsed.error.issues[0]?.message ?? 'Invalid booking request.',
          });
          return;
        }

        const actor = req.authUser!;
        const result = await createOnlineBooking(
          deps.pool,
          { id: actor.id, role: actor.role },
          {
            courtId: parsed.data.court_id,
            startAt: parsed.data.start_at,
            endAt: parsed.data.end_at,
            blocks: parsed.data.blocks?.map((b) => ({
              startAt: b.start_at,
              endAt: b.end_at,
            })),
            idempotencyKey: parsed.data.idempotency_key,
          },
        );

        const detail = await getBookingById(deps.pool, result.booking.id, {
          id: actor.id,
          role: actor.role,
        });

        res.status(result.replayed ? 200 : 201).json({
          booking: detail.booking,
          bookings: detail.bookings,
          booking_group_id: detail.booking_group_id,
          group_total_price: detail.group_total_price,
          group_total_hours: detail.group_total_hours,
          replayed: result.replayed,
          timezone: detail.timezone,
          currency: detail.currency,
          cancel_cutoff_hours: detail.cancel_cutoff_hours,
          server_now: detail.server_now,
        });
      } catch (err) {
        if (err instanceof BookingError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        next(err);
      }
    },
  );

  router.get('/mine', requireAuth(['BOOKER'], authDeps), async (req, res, next) => {
    try {
      const data = await listMyBookings(deps.pool, req.authUser!.id);
      res.json(data);
    } catch (err) {
      if (err instanceof BookingError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get(
    '/:id',
    requireAuth(['BOOKER', 'OWNER', 'ADMIN'], authDeps),
    async (req, res, next) => {
      try {
        const idParsed = bookingIdParamSchema.safeParse(req.params.id);
        if (!idParsed.success) {
          res.status(422).json({ error: 'Invalid booking ID.' });
          return;
        }

        const data = await getBookingById(deps.pool, idParsed.data, {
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
    },
  );

  router.post(
    '/:id/proof',
    requireAuth(['BOOKER'], authDeps),
    parseProofUpload,
    async (req, res, next) => {
      try {
        const idParsed = bookingIdParamSchema.safeParse(req.params.id);
        if (!idParsed.success) {
          res.status(422).json({ error: 'Invalid booking ID.' });
          return;
        }

        if (!req.file) {
          res.status(422).json({ error: 'Payment proof image file is required.' });
          return;
        }

        const fieldsParsed = proofUploadFieldsSchema.safeParse(req.body ?? {});
        if (!fieldsParsed.success) {
          res.status(422).json({
            error: fieldsParsed.error.issues[0]?.message ?? 'Invalid payment reference.',
          });
          return;
        }

        const result = await submitPaymentProof(
          deps.pool,
          deps.proofStorage,
          { id: req.authUser!.id, role: req.authUser!.role },
          {
            bookingId: idParsed.data,
            fileBuffer: req.file.buffer,
            paymentReference: fieldsParsed.data.payment_reference,
          },
        );

        res.status(200).json(result);
      } catch (err) {
        if (err instanceof BookingError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        next(err);
      }
    },
  );

  router.get(
    '/:id/history',
    requireAuth(['BOOKER', 'OWNER', 'ADMIN'], authDeps),
    async (req, res, next) => {
      try {
        const idParsed = bookingIdParamSchema.safeParse(req.params.id);
        if (!idParsed.success) {
          res.status(422).json({ error: 'Invalid booking ID.' });
          return;
        }

        const data = await getBookingHistory(deps.pool, idParsed.data, {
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
    },
  );

  router.post(
    '/:id/cancel',
    requireAuth(['BOOKER', 'OWNER', 'ADMIN'], authDeps),
    async (req, res, next) => {
      try {
        const idParsed = bookingIdParamSchema.safeParse(req.params.id);
        if (!idParsed.success) {
          res.status(422).json({ error: 'Invalid booking ID.' });
          return;
        }

        const bodyParsed = cancelBookingSchema.safeParse(req.body ?? {});
        if (!bodyParsed.success) {
          res.status(422).json({
            error: bodyParsed.error.issues[0]?.message ?? 'Cancellation reason is required.',
          });
          return;
        }

        const result = await cancelBooking(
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
    },
  );

  return router;
}
