import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
  MAX_PROOF_BYTES,
  detectImageType,
  type ProofStorage,
  type ProofStreamResult,
} from '../../lib/storage.js';
import type { Role } from '../auth/types.js';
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

  // Pre-check ownership and state before uploading to storage to avoid unnecessary uploads.
  const preRes = await pool.query<{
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
     WHERE id = $1`,
    [input.bookingId],
  );
  const pre = preRes.rows[0];
  if (!pre || pre.user_id !== actor.id) {
    throw new BookingError(404, 'Booking not found.');
  }
  if (pre.proof_submitted_at !== null) {
    throw new BookingError(409, 'Payment proof has already been submitted for this booking.');
  }
  if (pre.status === 'EXPIRED' || (pre.status === 'PENDING' && pre.is_expired)) {
    throw new BookingError(410, 'This booking hold has expired.');
  }
  if (pre.status !== 'PENDING') {
    throw new BookingError(409, 'Payment proof can only be uploaded for pending bookings.');
  }

  const objectKey = `proofs/${randomUUID()}.${detected.ext}`;

  await storage.uploadProof({
    key: objectKey,
    contentType: detected.mime,
    data: input.fileBuffer,
  });

  // Atomic one-time update using DB time: stops 15-min timer, starts review window capped at slot start.
  const updateRes = await pool.query<{ id: string }>(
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
           b.start_at
         ),
         updated_at = now()
     WHERE b.id = $1
       AND b.user_id = $4
       AND b.status = 'PENDING'
       AND b.proof_submitted_at IS NULL
       AND b.expires_at > now()
     RETURNING b.id`,
    [input.bookingId, objectKey, input.paymentReference, actor.id],
  );

  if ((updateRes.rowCount ?? 0) !== 1) {
    // Lost a race or hold expired mid-upload: clean up the orphan object.
    try {
      await storage.deleteProof(objectKey);
    } catch {
      // Best-effort cleanup; never hide the domain error.
    }

    const postRes = await pool.query<{
      user_id: string | null;
      status: BookingStatus;
      proof_submitted_at: Date | null;
      is_expired: boolean;
    }>(
      `SELECT
         user_id,
         status,
         proof_submitted_at,
         (expires_at IS NOT NULL AND expires_at <= now()) AS is_expired
       FROM public.bookings
       WHERE id = $1`,
      [input.bookingId],
    );
    const post = postRes.rows[0];
    if (!post || post.user_id !== actor.id) {
      throw new BookingError(404, 'Booking not found.');
    }
    if (post.proof_submitted_at !== null) {
      throw new BookingError(409, 'Payment proof has already been submitted for this booking.');
    }
    if (post.status === 'EXPIRED' || (post.status === 'PENDING' && post.is_expired)) {
      throw new BookingError(410, 'This booking hold has expired.');
    }
    throw new BookingError(409, 'Payment proof can only be uploaded for pending bookings.');
  }

  const detail = await getBookingById(pool, input.bookingId, actor);
  return {
    booking: detail.booking,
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

  const res = await pool.query<{ proof_file_key: string | null; venue_owner_id: string }>(
    `SELECT b.proof_file_key, v.owner_id AS venue_owner_id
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
  return {
    contentType: resolveSafeProofContentType(stream.contentType, row.proof_file_key),
    body: stream.body,
  };
}
