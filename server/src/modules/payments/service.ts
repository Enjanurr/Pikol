import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { withTransaction } from '../../lib/db.js';
import {
  MAX_PROOF_BYTES,
  detectImageType,
  type ProofStorage,
  type ProofStreamResult,
} from '../../lib/storage.js';
import type { Role } from '../auth/types.js';
import { insertBookingAuditLogs } from '../bookings/audit.js';
import { getEffectiveBookingStatus } from '../bookings/rules.js';
import { getBookingById, type SafeBookingView } from '../bookings/service.js';
import { BookingError, type BookingStatus } from '../bookings/types.js';

const ALLOWED_PROOF_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function resolveSafeProofContentType(upstreamContentType: string, key: string): string {
  const normalized = upstreamContentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (ALLOWED_PROOF_MIME_TYPES.has(normalized)) {
    return normalized;
  }
  const lowerKey = key.toLowerCase();
  if (lowerKey.endsWith('.jpg') || lowerKey.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerKey.endsWith('.png')) return 'image/png';
  if (lowerKey.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

export interface SubmitPaymentProofInput {
  bookingId: string;
  fileBuffer: Buffer;
  paymentReference: string | null;
}

export interface SubmitPaymentProofResult {
  booking: SafeBookingView;
  bookings: SafeBookingView[];
  server_now: string;
}

export async function submitPaymentProof(
  pool: Pool,
  storage: ProofStorage,
  actor: { id: string; role: Role },
  input: SubmitPaymentProofInput,
): Promise<SubmitPaymentProofResult> {
  if (actor.role !== 'BOOKER') {
    throw new BookingError(403, 'Only booker accounts can upload payment proof.');
  }

  if (input.fileBuffer.length === 0) {
    throw new BookingError(422, 'Payment proof image is required.');
  }
  if (input.fileBuffer.length > MAX_PROOF_BYTES) {
    throw new BookingError(413, 'Payment proof image must be 5 MB or smaller.');
  }

  const detected = detectImageType(input.fileBuffer);
  if (!detected) {
    throw new BookingError(
      422,
      'Invalid image file. Only JPEG, PNG, and WebP images are accepted.',
    );
  }

  // Pre-check ownership and state (entire group if grouped) before uploading to storage.
  const preRes = await pool.query<{
    id: string;
    booking_group_id: string | null;
    user_id: string | null;
    status: BookingStatus;
    proof_submitted_at: Date | null;
    is_expired: boolean;
  }>(
    `SELECT
       id,
       booking_group_id,
       user_id,
       status,
       proof_submitted_at,
       (expires_at IS NOT NULL AND expires_at <= now()) AS is_expired
     FROM public.bookings
     WHERE id = $1`,
    [input.bookingId],
  );
  const pre = preRes.rows[0];
  if (!pre || pre.user_id !== actor.id) {
    throw new BookingError(404, 'Booking not found.');
  }

  const preGroupRows = pre.booking_group_id
    ? (
        await pool.query<{
          id: string;
          user_id: string | null;
          status: BookingStatus;
          proof_submitted_at: Date | null;
          is_expired: boolean;
        }>(
          `SELECT
             id,
             user_id,
             status,
             proof_submitted_at,
             (expires_at IS NOT NULL AND expires_at <= now()) AS is_expired
           FROM public.bookings
           WHERE booking_group_id = $1
           ORDER BY start_at ASC`,
          [pre.booking_group_id],
        )
      ).rows
    : [pre];

  for (const row of preGroupRows) {
    if (row.user_id !== actor.id) {
      throw new BookingError(404, 'Booking not found.');
    }
    if (row.proof_submitted_at !== null) {
      throw new BookingError(409, 'Payment proof has already been submitted for this booking.');
    }
    if (row.status === 'EXPIRED' || (row.status === 'PENDING' && row.is_expired)) {
      throw new BookingError(410, 'This booking hold has expired.');
    }
    if (row.status !== 'PENDING') {
      throw new BookingError(409, 'Payment proof can only be uploaded for pending bookings.');
    }
  }

  const objectKey = `proofs/${randomUUID()}.${detected.ext}`;

  await storage.uploadProof({
    key: objectKey,
    contentType: detected.mime,
    data: input.fileBuffer,
  });

  // Atomic one-time update using DB time: updates the whole group (if grouped) and caps review window at earliest block start.
  try {
    await withTransaction(pool, async (client) => {
      const targetRes = await client.query<{
        id: string;
        booking_group_id: string | null;
        court_id: string;
        venue_id: string;
        user_id: string | null;
      }>(
        `SELECT b.id, b.booking_group_id, b.court_id, c.venue_id, b.user_id
         FROM public.bookings b
         JOIN public.courts c ON c.id = b.court_id
         WHERE b.id = $1`,
        [input.bookingId],
      );
      const target = targetRes.rows[0];
      if (!target || target.user_id !== actor.id) {
        throw new BookingError(404, 'Booking not found.');
      }

      const lockedRows = (
        target.booking_group_id
          ? await client.query<{
              id: string;
              user_id: string | null;
              status: BookingStatus;
              start_at: Date;
              proof_submitted_at: Date | null;
              is_expired: boolean;
            }>(
              `SELECT
                 id,
                 user_id,
                 status,
                 start_at,
                 proof_submitted_at,
                 (expires_at IS NOT NULL AND expires_at <= now()) AS is_expired
               FROM public.bookings
               WHERE booking_group_id = $1
               ORDER BY start_at ASC
               FOR UPDATE`,
              [target.booking_group_id],
            )
          : await client.query<{
              id: string;
              user_id: string | null;
              status: BookingStatus;
              start_at: Date;
              proof_submitted_at: Date | null;
              is_expired: boolean;
            }>(
              `SELECT
                 id,
                 user_id,
                 status,
                 start_at,
                 proof_submitted_at,
                 (expires_at IS NOT NULL AND expires_at <= now()) AS is_expired
               FROM public.bookings
               WHERE id = $1
               FOR UPDATE`,
              [target.id],
            )
      ).rows;

      if (lockedRows.length === 0) {
        throw new BookingError(404, 'Booking not found.');
      }

      for (const row of lockedRows) {
        if (row.user_id !== actor.id) {
          throw new BookingError(404, 'Booking not found.');
        }
        if (row.proof_submitted_at !== null) {
          throw new BookingError(409, 'Payment proof has already been submitted for this booking.');
        }
        if (row.status === 'EXPIRED' || (row.status === 'PENDING' && row.is_expired)) {
          throw new BookingError(410, 'This booking hold has expired.');
        }
        if (row.status !== 'PENDING') {
          throw new BookingError(409, 'Payment proof can only be uploaded for pending bookings.');
        }
      }

      const earliestStartAt = lockedRows[0].start_at;
      const ids = lockedRows.map((r) => r.id);

      await client.query(
        `UPDATE public.bookings b
         SET proof_file_key = $2,
             payment_reference = $3,
             proof_submitted_at = now(),
             expires_at = LEAST(
               now() + (
                 (SELECT s.review_window_hours
                  FROM public.courts c
                  JOIN public.venue_settings s ON s.venue_id = c.venue_id
                  WHERE c.id = b.court_id) * interval '1 hour'
               ),
               $4::timestamptz
             ),
             updated_at = now()
         WHERE b.id = ANY($1::uuid[])`,
        [ids, objectKey, input.paymentReference, earliestStartAt],
      );

      await insertBookingAuditLogs(
        client,
        lockedRows.map((row) => ({
          bookingId: row.id,
          bookingGroupId: target.booking_group_id,
          venueId: target.venue_id,
          actorUserId: actor.id,
          actorRole: 'BOOKER',
          action: 'PROOF_UPLOADED',
          fromStatus: 'PENDING',
          toStatus: 'PENDING',
          reason: null,
        })),
      );
    });
  } catch (err) {
    // Lost a race or hold expired mid-upload: clean up the orphan object.
    try {
      await storage.deleteProof(objectKey);
    } catch {
      // Best-effort cleanup; never hide the domain error.
    }
    throw err;
  }

  const detail = await getBookingById(pool, input.bookingId, actor);
  return {
    booking: detail.booking,
    bookings: detail.bookings,
    server_now: detail.server_now,
  };
}

export async function getPaymentProofStream(
  pool: Pool,
  storage: ProofStorage,
  bookingId: string,
  actor: { id: string; role: Role },
): Promise<ProofStreamResult> {
  if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
    throw new BookingError(403, 'Only owner or admin accounts can view payment proofs.');
  }

  const res = await pool.query<{
    id: string;
    booking_group_id: string | null;
    venue_id: string;
    status: BookingStatus;
    expires_at: Date | null;
    end_at: Date;
    proof_file_key: string | null;
    venue_owner_id: string;
    db_now: Date;
  }>(
    `SELECT
       b.id,
       b.booking_group_id,
       c.venue_id,
       b.status,
       b.expires_at,
       b.end_at,
       b.proof_file_key,
       v.owner_id AS venue_owner_id,
       now() AS db_now
     FROM public.bookings b
     JOIN public.courts c ON c.id = b.court_id
     JOIN public.venues v ON v.id = c.venue_id
     WHERE b.id = $1`,
    [bookingId],
  );
  const row = res.rows[0];
  if (!row || !row.proof_file_key || (actor.role === 'OWNER' && row.venue_owner_id !== actor.id)) {
    throw new BookingError(404, 'Payment proof not found.');
  }

  const stream = await storage.getProofStream(row.proof_file_key);

  await withTransaction(pool, async (client) => {
    const affectedRows = row.booking_group_id
      ? (
          await client.query<{
            id: string;
            status: BookingStatus;
            expires_at: Date | null;
            end_at: Date;
            db_now: Date;
          }>(
            `SELECT id, status, expires_at, end_at, now() AS db_now
             FROM public.bookings
             WHERE booking_group_id = $1
             ORDER BY start_at ASC`,
            [row.booking_group_id],
          )
        ).rows
      : [row];

    await insertBookingAuditLogs(
      client,
      affectedRows.map((item) => {
        const effectiveStatus = getEffectiveBookingStatus(item, item.db_now);
        return {
          bookingId: item.id,
          bookingGroupId: row.booking_group_id,
          venueId: row.venue_id,
          actorUserId: actor.id,
          actorRole: actor.role,
          action: 'PROOF_VIEWED',
          fromStatus: effectiveStatus,
          toStatus: effectiveStatus,
          reason: null,
        };
      }),
    );
  });

  return {
    contentType: resolveSafeProofContentType(stream.contentType, row.proof_file_key),
    body: stream.body,
  };
}
