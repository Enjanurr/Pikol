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
import type { OwnerPaymentsQuery, OwnerPaymentTab } from '../bookings/validation.js';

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

export interface OwnerPaymentItemView {
  id: string;
  booking_group_id: string | null;
  venue_id: string;
  venue_name: string;
  court_id: string;
  court_name: string;
  court_type: string;
  booker_name: string | null;
  status: BookingStatus;
  start_at: string;
  end_at: string;
  total_price: number;
  expires_at: string | null;
  proof_submitted_at: string;
  payment_reference: string | null;
  rejection_reason: string | null;
  timezone: string;
  currency: string;
}

export interface OwnerPaymentTabCounts {
  needs_review: number;
  approved: number;
  rejected: number;
  expired: number;
}

export interface OwnerPaymentsListResponse {
  tab: OwnerPaymentTab;
  counts: OwnerPaymentTabCounts;
  bookings: OwnerPaymentItemView[];
  total: number;
  page: number;
  limit: number;
  timezone: string;
  currency: string;
  server_now: string;
}

function tabConditionSql(tab: OwnerPaymentTab, dbNowParam: string): string {
  switch (tab) {
    case 'needs_review':
      return `b.status = 'PENDING' AND b.expires_at > ${dbNowParam}`;
    case 'approved':
      return `b.status IN ('CONFIRMED', 'COMPLETED', 'NO_SHOW')`;
    case 'rejected':
      // Explicit rule: only rejected payments have rejection_reason set; normal cancels stay NULL.
      return `b.status = 'CANCELLED' AND b.rejection_reason IS NOT NULL`;
    case 'expired':
      return `(b.status = 'EXPIRED' OR (b.status = 'PENDING' AND b.expires_at <= ${dbNowParam}))`;
  }
}

function tabGroupSortExpr(tab: OwnerPaymentTab): { selectExpr: string; orderBy: string } {
  switch (tab) {
    case 'needs_review':
      return {
        selectExpr: `MIN(b.expires_at) AS sort_primary, MIN(b.proof_submitted_at) AS sort_secondary`,
        orderBy: `sort_primary ASC NULLS LAST, sort_secondary ASC`,
      };
    case 'approved':
      return {
        selectExpr: `MAX(b.updated_at) AS sort_primary, MAX(b.proof_submitted_at) AS sort_secondary`,
        orderBy: `sort_primary DESC NULLS LAST, sort_secondary DESC`,
      };
    case 'rejected':
      return {
        selectExpr: `MAX(b.cancelled_at) AS sort_primary, MAX(b.proof_submitted_at) AS sort_secondary`,
        orderBy: `sort_primary DESC NULLS LAST, sort_secondary DESC`,
      };
    case 'expired':
      return {
        selectExpr: `MAX(b.expires_at) AS sort_primary, MAX(b.proof_submitted_at) AS sort_secondary`,
        orderBy: `sort_primary DESC NULLS LAST, sort_secondary DESC`,
      };
  }
}

export async function listOwnerPayments(
  pool: Pool,
  query: OwnerPaymentsQuery,
  actor: { id: string; role: Role },
): Promise<OwnerPaymentsListResponse> {
  if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
    throw new BookingError(403, 'Only owner or admin accounts can view payment reviews.');
  }

  const metaRes =
    actor.role === 'OWNER'
      ? await pool.query<{ timezone: string; currency: string; db_now: Date }>(
          `SELECT s.timezone, s.currency, now() AS db_now
           FROM public.venues v
           JOIN public.venue_settings s ON s.venue_id = v.id
           WHERE v.owner_id = $1
           LIMIT 1`,
          [actor.id],
        )
      : query.venue_id
        ? await pool.query<{ timezone: string; currency: string; db_now: Date }>(
            `SELECT s.timezone, s.currency, now() AS db_now
             FROM public.venue_settings s
             WHERE s.venue_id = $1`,
            [query.venue_id],
          )
        : await pool.query<{ timezone: string; currency: string; db_now: Date }>(
            `SELECT s.timezone, s.currency, now() AS db_now
             FROM public.venues v
             JOIN public.venue_settings s ON s.venue_id = v.id
             ORDER BY v.created_at ASC, v.name ASC
             LIMIT 1`,
          );

  const meta = metaRes.rows[0] ?? {
    timezone: 'Asia/Manila',
    currency: 'PHP',
    db_now: new Date(),
  };

  const baseConditions = [`b.kind = 'ONLINE'`, `b.proof_submitted_at IS NOT NULL`];
  const baseParams: unknown[] = [];

  if (actor.role === 'OWNER') {
    // Strictly derived from session; ignore any client-supplied venue_id.
    baseParams.push(actor.id);
    baseConditions.push(`v.owner_id = $${baseParams.length}`);
  } else if (query.venue_id) {
    baseParams.push(query.venue_id);
    baseConditions.push(`c.venue_id = $${baseParams.length}`);
  }

  const dbNowParam = `$${baseParams.length + 1}`;
  const countParams = [...baseParams, meta.db_now];
  const baseWhere = baseConditions.join(' AND ');

  const countsRes = await pool.query<OwnerPaymentTabCounts>(
    `SELECT
       COUNT(DISTINCT COALESCE(b.booking_group_id, b.id)) FILTER (
         WHERE ${tabConditionSql('needs_review', dbNowParam)}
       )::int AS needs_review,
       COUNT(DISTINCT COALESCE(b.booking_group_id, b.id)) FILTER (
         WHERE ${tabConditionSql('approved', dbNowParam)}
       )::int AS approved,
       COUNT(DISTINCT COALESCE(b.booking_group_id, b.id)) FILTER (
         WHERE ${tabConditionSql('rejected', dbNowParam)}
       )::int AS rejected,
       COUNT(DISTINCT COALESCE(b.booking_group_id, b.id)) FILTER (
         WHERE ${tabConditionSql('expired', dbNowParam)}
       )::int AS expired
     FROM public.bookings b
     JOIN public.courts c ON c.id = b.court_id
     JOIN public.venues v ON v.id = c.venue_id
     WHERE ${baseWhere}`,
    countParams,
  );

  const counts: OwnerPaymentTabCounts = countsRes.rows[0] ?? {
    needs_review: 0,
    approved: 0,
    rejected: 0,
    expired: 0,
  };

  const offset = (query.page - 1) * query.limit;
  const tabNeedsDbNow = query.tab === 'needs_review' || query.tab === 'expired';
  const listBaseParams = tabNeedsDbNow ? [...baseParams, meta.db_now] : [...baseParams];
  const tabCond = tabConditionSql(query.tab, dbNowParam);
  const { selectExpr, orderBy } = tabGroupSortExpr(query.tab);
  const limitParam = `$${listBaseParams.length + 1}`;
  const offsetParam = `$${listBaseParams.length + 2}`;
  const listParams = [...listBaseParams, query.limit, offset];

  // Never select proof_file_key, booker_email, booker_phone, or guest contact fields.
  const rowsRes = await pool.query<{
    id: string;
    booking_group_id: string | null;
    venue_id: string;
    venue_name: string;
    court_id: string;
    court_name: string;
    court_type: string;
    booker_name: string | null;
    status: BookingStatus;
    start_at: Date;
    end_at: Date;
    total_price: number;
    expires_at: Date | null;
    proof_submitted_at: Date;
    payment_reference: string | null;
    rejection_reason: string | null;
    timezone: string;
    currency: string;
  }>(
    `WITH matching_groups AS (
       SELECT
         COALESCE(b.booking_group_id, b.id) AS group_key,
         ${selectExpr}
       FROM public.bookings b
       JOIN public.courts c ON c.id = b.court_id
       JOIN public.venues v ON v.id = c.venue_id
       WHERE ${baseWhere}
         AND ${tabCond}
       GROUP BY COALESCE(b.booking_group_id, b.id)
       ORDER BY ${orderBy}
       LIMIT ${limitParam}
       OFFSET ${offsetParam}
     )
     SELECT
       b.id,
       b.booking_group_id,
       c.venue_id,
       v.name AS venue_name,
       b.court_id,
       c.name AS court_name,
       c.type AS court_type,
       u.name AS booker_name,
       b.status,
       b.start_at,
       b.end_at,
       b.total_price,
       b.expires_at,
       b.proof_submitted_at,
       b.payment_reference,
       b.rejection_reason,
       s.timezone,
       s.currency
     FROM matching_groups mg
     JOIN public.bookings b ON COALESCE(b.booking_group_id, b.id) = mg.group_key
     JOIN public.courts c ON c.id = b.court_id
     JOIN public.venues v ON v.id = c.venue_id
     JOIN public.venue_settings s ON s.venue_id = c.venue_id
     LEFT JOIN public.users u ON u.id = b.user_id
     WHERE ${baseWhere}
       AND ${tabCond}
     ORDER BY ${orderBy.replaceAll('sort_primary', 'mg.sort_primary').replaceAll('sort_secondary', 'mg.sort_secondary')}, b.start_at ASC`,
    listParams,
  );

  return {
    tab: query.tab,
    counts,
    bookings: rowsRes.rows.map((row) => ({
      id: row.id,
      booking_group_id: row.booking_group_id,
      venue_id: row.venue_id,
      venue_name: row.venue_name,
      court_id: row.court_id,
      court_name: row.court_name,
      court_type: row.court_type,
      booker_name: row.booker_name,
      status: getEffectiveBookingStatus(row, meta.db_now),
      start_at: row.start_at.toISOString(),
      end_at: row.end_at.toISOString(),
      total_price: row.total_price,
      expires_at: row.expires_at ? row.expires_at.toISOString() : null,
      proof_submitted_at: row.proof_submitted_at.toISOString(),
      payment_reference: row.payment_reference,
      rejection_reason: row.rejection_reason,
      timezone: row.timezone,
      currency: row.currency,
    })),
    total: counts[query.tab],
    page: query.page,
    limit: query.limit,
    timezone: meta.timezone,
    currency: meta.currency,
    server_now: meta.db_now.toISOString(),
  };
}
