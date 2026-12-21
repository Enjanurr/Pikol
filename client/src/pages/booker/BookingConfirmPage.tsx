import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../lib/api-client';
import { createBooking, formatVenueRange } from '../../lib/booking-api';
import { fetchAvailability, type AvailabilityCourt } from '../../lib/venue-api';

export function BookingConfirmPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const venueId = searchParams.get('venueId') ?? '';
  const courtId = searchParams.get('courtId') ?? '';
  const date = searchParams.get('date') ?? '';
  const startAt = searchParams.get('startAt') ?? '';
  const endAt = searchParams.get('endAt') ?? '';

  const idempotencyKeyRef = useRef<string>(
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );

  const [court, setCourt] = useState<AvailabilityCourt | null>(null);
  const [currency, setCurrency] = useState('PHP');
  const [timezone, setTimezone] = useState('Asia/Manila');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);

  const hours = useMemo(() => {
    const startMs = Date.parse(startAt);
    const endMs = Date.parse(endAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;
    return (endMs - startMs) / 3_600_000;
  }, [startAt, endAt]);

  const paramsValid = Boolean(courtId && date && startAt && endAt && hours > 0);

  useEffect(() => {
    if (!paramsValid) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchAvailability(date, venueId || undefined)
      .then((res) => {
        if (cancelled) return;
        setCurrency(res.currency);
        setTimezone(res.timezone);
        const found = res.courts.find((c) => c.id === courtId) ?? null;
        setCourt(found);
        if (!found) {
          setError({ message: 'Selected court is no longer active.' });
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
  }, [courtId, date, venueId, paramsValid]);

  const handleConfirm = async () => {
    if (!paramsValid || !court) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await createBooking({
        court_id: courtId,
        start_at: startAt,
        end_at: endAt,
        idempotency_key: idempotencyKeyRef.current,
      });
      navigate(`/bookings/${result.booking.id}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError({
          status: err.status,
          message:
            err.status === 409
              ? 'Slot just taken. Please pick another time on the grid.'
              : err.message,
        });
      } else {
        setError({ message: 'Unable to confirm booking right now.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!paramsValid) {
    return (
      <section className="card status-card">
        <h1>Select a slot first</h1>
        <p className="subtitle">Choose open court hours on the availability grid to book.</p>
        <Link className="btn btn-primary" to="/">
          Back to availability grid
        </Link>
      </section>
    );
  }

  return (
    <section className="card status-card">
      <h1>Confirm Booking</h1>
      <p className="subtitle">Review your selected court and time. Final price is calculated by the server.</p>

      {error && (
        <div className="alert alert-error" role="alert">
          <p style={{ margin: 0 }}>{error.message}</p>
          <div className="row-actions" style={{ marginTop: '0.6rem' }}>
            {error.status === 409 && (
              <Link className="btn btn-secondary btn-sm" to="/">
                Refresh availability grid
              </Link>
            )}
            {error.status === 422 && (
              <Link className="btn btn-secondary btn-sm" to="/my-bookings">
                Go to My Bookings
              </Link>
            )}
          </div>
        </div>
      )}

      {loading ? (
        <p aria-busy="true">Loading court details...</p>
      ) : court ? (
        <>
          <dl className="summary-list">
            <div>
              <dt>Court</dt>
              <dd>
                {court.name} ({court.type})
              </dd>
            </div>
            <div>
              <dt>Time</dt>
              <dd>{formatVenueRange(startAt, endAt, timezone)}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd>
                {hours} hour{hours > 1 ? 's' : ''}
              </dd>
            </div>
            <div>
              <dt>Estimated total</dt>
              <dd>
                <strong>
                  {currency} {court.hourlyRate * hours}
                </strong>
              </dd>
            </div>
          </dl>

          <div className="actions-row" style={{ marginTop: '1.25rem' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={submitting}
              onClick={() => void handleConfirm()}
            >
              {submitting ? 'Confirming...' : 'Confirm booking'}
            </button>
            <Link className="btn btn-secondary" to="/">
              Back to grid
            </Link>
          </div>
        </>
      ) : (
        <Link className="btn btn-secondary" to="/">
          Back to availability grid
        </Link>
      )}
    </section>
  );
}
