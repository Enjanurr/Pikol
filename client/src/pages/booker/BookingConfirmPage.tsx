import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert } from '../../components/Alert';
import { ApiError } from '../../lib/api-client';
import { createBooking, formatMergedRanges } from '../../lib/booking-api';
import { BTN_PRIMARY, BTN_SECONDARY, CARD_CLASS, SLOT_STATE_LABELS } from '../../lib/ui';
import { fetchAvailability, type AvailabilityCourt } from '../../lib/venue-api';

interface RequestedBlock {
  startAt: string;
  endAt: string;
  hours: number;
}

function parseBlocksParam(
  blocksParam: string | null,
  legacyStartAt: string,
  legacyEndAt: string,
): RequestedBlock[] {
  const rawPairs: Array<{ startAt: string; endAt: string }> = [];
  if (blocksParam && blocksParam.trim().length > 0) {
    for (const part of blocksParam.split(',')) {
      const [s, e] = part.split('~');
      if (s && e) rawPairs.push({ startAt: s.trim(), endAt: e.trim() });
    }
  } else if (legacyStartAt && legacyEndAt) {
    rawPairs.push({ startAt: legacyStartAt, endAt: legacyEndAt });
  }

  const parsed: RequestedBlock[] = [];
  for (const pair of rawPairs) {
    const startMs = Date.parse(pair.startAt);
    const endMs = Date.parse(pair.endAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
    parsed.push({
      startAt: pair.startAt,
      endAt: pair.endAt,
      hours: (endMs - startMs) / 3_600_000,
    });
  }
  return parsed.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
}

export function BookingConfirmPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const venueId = searchParams.get('venueId') ?? '';
  const courtId = searchParams.get('courtId') ?? '';
  const date = searchParams.get('date') ?? '';
  const blocksParam = searchParams.get('blocks');
  const startAt = searchParams.get('startAt') ?? '';
  const endAt = searchParams.get('endAt') ?? '';

  const idempotencyKeyRef = useRef<string>(
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );

  const requestedBlocks = useMemo(
    () => parseBlocksParam(blocksParam, startAt, endAt),
    [blocksParam, startAt, endAt],
  );
  const totalHours = useMemo(
    () => requestedBlocks.reduce((sum, b) => sum + b.hours, 0),
    [requestedBlocks],
  );
  const paramsValid = Boolean(courtId && date && requestedBlocks.length > 0 && totalHours > 0);

  const [court, setCourt] = useState<AvailabilityCourt | null>(null);
  const [venueName, setVenueName] = useState('');
  const [currency, setCurrency] = useState('PHP');
  const [timezone, setTimezone] = useState('Asia/Manila');
  const [blockedSubmitReason, setBlockedSubmitReason] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);

  const gridReturnUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (venueId) params.set('venueId', venueId);
    if (date) params.set('date', date);
    const qs = params.toString();
    return qs ? `/?${qs}` : '/';
  }, [venueId, date]);

  useEffect(() => {
    if (!paramsValid) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setBlockedSubmitReason(null);
    fetchAvailability(date, venueId || undefined)
      .then((res) => {
        if (cancelled) return;
        setCurrency(res.currency);
        setTimezone(res.timezone);
        setVenueName(res.venue.name);
        const found = res.courts.find((c) => c.id === courtId) ?? null;
        setCourt(found);
        if (!found) {
          setBlockedSubmitReason('Selected court is no longer active.');
          setError({ message: 'Selected court is no longer active. Pick another court.' });
          return;
        }

        if (totalHours > res.max_hours_per_booking) {
          const msg = `Selected total (${totalHours} hours) exceeds the limit of ${res.max_hours_per_booking} hours per booking.`;
          setBlockedSubmitReason(msg);
          setError({ status: 422, message: msg });
          return;
        }

        const serverNowMs = res.server_now ? Date.parse(res.server_now) : null;
        for (const block of requestedBlocks) {
          const reqStartMs = Date.parse(block.startAt);
          const reqEndMs = Date.parse(block.endAt);
          if (serverNowMs !== null && reqStartMs <= serverNowMs) {
            const msg = 'One of your selected hours is already in the past. Return to the grid to pick open times.';
            setBlockedSubmitReason(msg);
            setError({ status: 422, message: msg });
            return;
          }
          const blockedSlot = found.slots.find((slot) => {
            const sMs = Date.parse(slot.startAt);
            const eMs = Date.parse(slot.endAt);
            return sMs < reqEndMs && eMs > reqStartMs && slot.state !== 'open';
          });
          if (blockedSlot && blockedSlot.state !== 'open') {
            const msg = `One of your selected slots is currently ${SLOT_STATE_LABELS[blockedSlot.state]}. Return to the grid to pick another open time.`;
            setBlockedSubmitReason(msg);
            setError({ status: 409, message: msg });
            return;
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError({
          status: err instanceof ApiError ? err.status : undefined,
          message: err instanceof ApiError ? err.message : 'Unable to load booking summary.',
        });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [courtId, date, venueId, requestedBlocks, totalHours, paramsValid]);

  const handleConfirm = async () => {
    if (!paramsValid || !court || blockedSubmitReason) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await createBooking({
        court_id: courtId,
        blocks: requestedBlocks.map((b) => ({ start_at: b.startAt, end_at: b.endAt })),
        idempotency_key: idempotencyKeyRef.current,
      });
      navigate(`/bookings/${result.booking.id}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError({
          status: err.status,
          message: err.message,
        });
      } else {
        setError({ message: 'Unable to confirm booking. Try again in a moment.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!paramsValid) {
    return (
      <section className={`${CARD_CLASS} mx-auto max-w-lg p-6 sm:p-8`}>
        <h1 className="m-0 text-2xl font-bold text-ink">Select a slot first</h1>
        <p className="mt-2 text-sm text-ink-muted">
          Choose open hours on the availability grid before confirming a reservation.
        </p>
        <div className="mt-5">
          <Link className={BTN_PRIMARY} to="/">
            Browse open courts
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className={`${CARD_CLASS} mx-auto max-w-xl p-6 sm:p-8`}>
      <div className="border-b border-border pb-4">
        <h1 className="m-0 text-2xl font-bold text-ink">Confirm reservation</h1>
        <p className="mt-1.5 text-sm text-ink-muted">
          Review your court and schedule. Final pricing is verified by the server when you hold the
          slot{requestedBlocks.length > 1 ? 's' : ''}.
        </p>
      </div>

      {error && (
        <Alert variant="error" className="mt-5">
          <p className="m-0">{error.message}</p>
          {(error.status === 409 || error.status === 422) && (
            <div className="mt-3 flex flex-wrap gap-2">
              {error.status === 409 && (
                <Link className={BTN_SECONDARY} to={gridReturnUrl}>
                  Refresh availability
                </Link>
              )}
              {error.status === 422 && (
                <Link className={BTN_SECONDARY} to="/my-bookings">
                  View my bookings
                </Link>
              )}
            </div>
          )}
        </Alert>
      )}

      {loading ? (
        <p className="mt-6 text-sm text-ink-muted" aria-busy="true">
          Loading court details...
        </p>
      ) : court ? (
        <div className="mt-5 space-y-6">
          <dl className="divide-y divide-border text-sm">
            {venueName && (
              <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                <dt className="text-ink-muted">Venue</dt>
                <dd className="m-0 font-medium text-ink sm:text-right">{venueName}</dd>
              </div>
            )}
            <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <dt className="text-ink-muted">Court</dt>
              <dd className="m-0 font-medium text-ink sm:text-right">
                {court.name} ({court.type})
              </dd>
            </div>
            <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <dt className="text-ink-muted">Schedule</dt>
              <dd className="m-0 font-medium text-ink tabular-nums sm:text-right">
                {formatMergedRanges(
                  requestedBlocks.map((b) => ({ start_at: b.startAt, end_at: b.endAt })),
                  timezone,
                )}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <dt className="text-ink-muted">Duration</dt>
              <dd className="m-0 font-medium text-ink tabular-nums sm:text-right">
                {totalHours} {totalHours === 1 ? 'hour' : 'hours'}
                {requestedBlocks.length > 1 ? ` (${requestedBlocks.length} blocks)` : ''}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5 py-3.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <dt className="font-semibold text-ink">Estimated total</dt>
              <dd className="m-0 font-display text-xl font-bold text-brand tabular-nums sm:text-right">
                {currency} {court.hourlyRate * totalHours}
              </dd>
            </div>
          </dl>

          <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
            <Link className={BTN_SECONDARY} to={gridReturnUrl}>
              Back to grid
            </Link>
            <button
              type="button"
              className={BTN_PRIMARY}
              disabled={submitting || blockedSubmitReason !== null}
              onClick={() => void handleConfirm()}
            >
              {submitting ? 'Confirming...' : 'Confirm reservation'}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-5">
          <Link className={BTN_SECONDARY} to={gridReturnUrl}>
            Back to availability
          </Link>
        </div>
      )}
    </section>
  );
}
