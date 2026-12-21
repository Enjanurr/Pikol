import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import {
  cancelBooking,
  fetchBookingById,
  formatVenueRange,
  uploadBookingProof,
  type BookingDetailResponse,
} from '../../lib/booking-api';

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function BookingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();

  const [detail, setDetail] = useState<BookingDetailResponse | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [reference, setReference] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelNotice, setCancelNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchBookingById(id);
      setDetail(res);
      setServerOffsetMs(Date.parse(res.server_now) - Date.now());
      setNowMs(Date.now());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load booking.');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!detail || detail.booking.status !== 'PENDING' || !detail.booking.expires_at) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [detail]);

  const handleUpload = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail || !file) {
      setUploadError('Please choose a JPEG, PNG, or WebP payment proof image.');
      return;
    }

    setUploading(true);
    setUploadError(null);
    setUploadNotice(null);
    try {
      const res = await uploadBookingProof(detail.booking.id, file, reference);
      setDetail({ ...detail, booking: res.booking, server_now: res.server_now });
      setServerOffsetMs(Date.parse(res.server_now) - Date.now());
      setFile(null);
      setUploadNotice('Payment proof uploaded. Your booking is now awaiting review.');
    } catch (err) {
      if (err instanceof ApiError) {
        setUploadError(err.message);
        if (err.status === 409 || err.status === 410) {
          await load();
        }
      } else {
        setUploadError('Unable to upload payment proof right now.');
      }
    } finally {
      setUploading(false);
    }
  };

  const handleCancel = async () => {
    if (!detail) return;
    setCancelling(true);
    setCancelError(null);
    setCancelNotice(null);
    try {
      const res = await cancelBooking(detail.booking.id);
      setDetail(res);
      setServerOffsetMs(Date.parse(res.server_now) - Date.now());
      setConfirmCancel(false);
      setCancelNotice('Booking cancelled. The slot is now open again.');
    } catch (err) {
      setCancelError(err instanceof ApiError ? err.message : 'Unable to cancel booking.');
      if (err instanceof ApiError && (err.status === 409 || err.status === 422)) {
        setConfirmCancel(false);
        await load();
      }
    } finally {
      setCancelling(false);
    }
  };

  if (loading) {
    return (
      <section className="card status-card" aria-busy="true">
        <p>Loading booking details...</p>
      </section>
    );
  }

  if (error || !detail) {
    return (
      <section className="card status-card" role="alert">
        <h1>Booking unavailable</h1>
        <p className="subtitle">{error ?? 'Booking not found.'}</p>
        <Link className="btn btn-secondary" to="/my-bookings">
          Go to My Bookings
        </Link>
      </section>
    );
  }

  const { booking, timezone, currency } = detail;
  const serverNowEstimateMs = nowMs + serverOffsetMs;
  const remainingMs = booking.expires_at
    ? Math.max(0, Date.parse(booking.expires_at) - serverNowEstimateMs)
    : 0;
  const holdExpired = booking.status === 'EXPIRED' || (booking.status === 'PENDING' && remainingMs === 0);

  return (
    <section className="card status-card">
      <div className="detail-header">
        <h1>Booking Status</h1>
        <span className={`badge status-badge status-${holdExpired ? 'EXPIRED' : booking.status}`}>
          {holdExpired ? 'EXPIRED' : booking.status}
        </span>
      </div>

      {uploadNotice && (
        <div className="alert alert-success" role="status">
          {uploadNotice}
        </div>
      )}
      {uploadError && (
        <div className="alert alert-error" role="alert">
          {uploadError}
        </div>
      )}
      {cancelNotice && (
        <div className="alert alert-success" role="status">
          {cancelNotice}
        </div>
      )}
      {cancelError && (
        <div className="alert alert-error" role="alert">
          {cancelError}
        </div>
      )}
      {booking.status === 'CANCELLED' && booking.rejection_reason && (
        <div className="alert alert-error" role="alert">
          <strong>Payment proof rejected:</strong> {booking.rejection_reason}
        </div>
      )}

      <dl className="summary-list">
        <div>
          <dt>Venue</dt>
          <dd>
            {booking.venue_name}
            {booking.venue_location ? ` (${booking.venue_location})` : ''}
          </dd>
        </div>
        <div>
          <dt>Court</dt>
          <dd>
            {booking.court_name} ({booking.court_type})
          </dd>
        </div>
        <div>
          <dt>Time</dt>
          <dd>{formatVenueRange(booking.start_at, booking.end_at, timezone)}</dd>
        </div>
        <div>
          <dt>Total price</dt>
          <dd>
            <strong>
              {currency} {booking.total_price}
            </strong>
          </dd>
        </div>
        {booking.payment_reference && (
          <div>
            <dt>Payment reference</dt>
            <dd>{booking.payment_reference}</dd>
          </div>
        )}
        {booking.rejection_reason && (
          <div>
            <dt>Rejection reason</dt>
            <dd>{booking.rejection_reason}</dd>
          </div>
        )}
      </dl>

      {booking.status === 'PENDING' && !booking.proof_submitted && !holdExpired && (
        <>
          <div className="countdown-box">
            <div className="countdown-label">Time left to upload payment proof</div>
            <div className="countdown-value">{formatCountdown(remainingMs)}</div>
          </div>
          {booking.payment_instructions && (
            <div className="alert alert-info" style={{ marginTop: '0.75rem' }}>
              <strong>Payment instructions:</strong> {booking.payment_instructions}
            </div>
          )}
        </>
      )}

      {booking.status === 'PENDING' && booking.proof_submitted && !holdExpired && (
        <div className="alert alert-info" role="status">
          <strong>Awaiting review.</strong> Payment proof was submitted and cannot be replaced.
          {booking.expires_at && (
            <> Review deadline: {new Date(booking.expires_at).toLocaleString()}.</>
          )}
        </div>
      )}

      {holdExpired && (
        <div className="alert alert-warning" role="alert">
          <strong>Hold expired.</strong> This slot is open again for booking.
        </div>
      )}

      {user?.role === 'BOOKER' &&
        booking.status === 'PENDING' &&
        !booking.proof_submitted &&
        !holdExpired && (
          <form onSubmit={handleUpload} className="auth-form" style={{ marginTop: '1rem' }}>
            <div className="field">
              <label htmlFor="proof-file">Payment proof image (JPEG, PNG, or WebP, max 5 MB)</label>
              <input
                id="proof-file"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                disabled={uploading}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="proof-ref">
                Payment reference <span className="optional">(optional)</span>
              </label>
              <input
                id="proof-ref"
                type="text"
                maxLength={120}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                disabled={uploading}
                placeholder="e.g. GCash Ref #123456"
              />
            </div>

            <button type="submit" className="btn btn-primary" disabled={uploading}>
              {uploading ? 'Uploading...' : 'Submit payment proof'}
            </button>
            <small className="field-hint">
              Payment proof can be uploaded once. For privacy, uploaded proof files are visible to
              venue staff only.
            </small>
          </form>
        )}

      {booking.can_cancel && (
        <div className="inline-confirm-box" style={{ marginTop: '1rem' }}>
          {confirmCancel ? (
            <>
              <p className="field-hint" style={{ margin: '0 0 0.5rem' }}>
                Cancel this booking and reopen the slot?
              </p>
              <div className="actions-row">
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={cancelling}
                  onClick={() => void handleCancel()}
                >
                  {cancelling ? 'Cancelling...' : 'Confirm cancel'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={cancelling}
                  onClick={() => setConfirmCancel(false)}
                >
                  Keep booking
                </button>
              </div>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => {
                setCancelError(null);
                setCancelNotice(null);
                setConfirmCancel(true);
              }}
            >
              Cancel booking
            </button>
          )}
        </div>
      )}

      <div className="actions-row" style={{ marginTop: '1.25rem' }}>
        {user?.role === 'BOOKER' && (
          <Link className="btn btn-secondary" to="/my-bookings">
            My Bookings
          </Link>
        )}
        <Link className="btn btn-secondary" to="/">
          Availability Grid
        </Link>
      </div>
    </section>
  );
}
