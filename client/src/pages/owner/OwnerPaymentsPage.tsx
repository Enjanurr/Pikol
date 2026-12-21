import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api-client';
import {
  approveOwnerBooking,
  fetchOwnerBookings,
  fetchOwnerProofBlob,
  formatVenueRange,
  rejectOwnerBooking,
  type OwnerBookingsResponse,
  type OwnerBookingView,
} from '../../lib/booking-api';

export function OwnerPaymentsPage() {
  const [data, setData] = useState<OwnerBookingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [selected, setSelected] = useState<OwnerBookingView | null>(null);
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [proofLoading, setProofLoading] = useState(false);
  const [proofError, setProofError] = useState<string | null>(null);

  const [rejectReason, setRejectReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchOwnerBookings({
        status: 'PENDING',
        proof_submitted: true,
        limit: 50,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load payment review queue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    if (!selected) {
      setProofUrl(null);
      setProofError(null);
      setProofLoading(false);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;

    setProofLoading(true);
    setProofError(null);
    setProofUrl(null);
    setRejectReason('');

    void fetchOwnerProofBlob(selected.id)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setProofUrl(objectUrl);
      })
      .catch((err) => {
        if (cancelled) return;
        setProofError(
          err instanceof ApiError ? err.message : 'Unable to load payment proof image.',
        );
      })
      .finally(() => {
        if (!cancelled) setProofLoading(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [selected]);

  const handleApprove = async () => {
    if (!selected) return;
    setSubmitting(true);
    setActionError(null);
    setActionNotice(null);
    try {
      await approveOwnerBooking(selected.id);
      setActionNotice(`Approved booking for ${selected.court_name}.`);
      setSelected(null);
      await loadQueue();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to approve booking.');
      if (err instanceof ApiError && (err.status === 409 || err.status === 410)) {
        setSelected(null);
        await loadQueue();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) return;
    const trimmed = rejectReason.trim();
    if (!trimmed) {
      setActionError('Please enter a rejection reason.');
      return;
    }

    setSubmitting(true);
    setActionError(null);
    setActionNotice(null);
    try {
      await rejectOwnerBooking(selected.id, trimmed);
      setActionNotice(`Rejected booking for ${selected.court_name}. The slot is now open again.`);
      setSelected(null);
      setRejectReason('');
      await loadQueue();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Unable to reject booking.');
      if (err instanceof ApiError && (err.status === 409 || err.status === 410)) {
        setSelected(null);
        await loadQueue();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const bookings = data?.bookings ?? [];

  return (
    <section className="page-container">
      <div className="page-header">
        <div>
          <h1>Payment Review</h1>
          <p className="subtitle">
            Review submitted payment proofs streamed securely through the server, then approve or
            reject each pending booking.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={loading}
          onClick={() => void loadQueue()}
        >
          Refresh queue
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {actionNotice && (
        <div className="alert alert-success" role="status">
          {actionNotice}
        </div>
      )}
      {actionError && (
        <div className="alert alert-error" role="alert">
          {actionError}
        </div>
      )}

      {loading ? (
        <div className="card wide-card" aria-busy="true">
          <p>Loading payment proofs...</p>
        </div>
      ) : bookings.length === 0 ? (
        <div className="card wide-card">
          <p className="muted">No payment proofs awaiting review.</p>
        </div>
      ) : (
        <div className="card wide-card section-card">
          <div className="grid-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Court</th>
                  <th>Time</th>
                  <th>Booker</th>
                  <th>Total</th>
                  <th>Reference</th>
                  <th>Review Deadline</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {bookings.map((booking) => (
                  <tr key={booking.id}>
                    <td>{booking.court_name}</td>
                    <td>{formatVenueRange(booking.start_at, booking.end_at, data!.timezone)}</td>
                    <td>
                      <div>{booking.booker_name ?? 'Unknown'}</div>
                      {booking.booker_email && (
                        <div className="field-hint">{booking.booker_email}</div>
                      )}
                    </td>
                    <td>
                      {data!.currency} {booking.total_price}
                    </td>
                    <td>{booking.payment_reference ?? '—'}</td>
                    <td>
                      {booking.expires_at ? new Date(booking.expires_at).toLocaleString() : '—'}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setActionError(null);
                          setActionNotice(null);
                          setSelected(booking);
                        }}
                      >
                        Review
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {selected && (
        <div className="card wide-card section-card review-panel">
          <div className="detail-header">
            <h2>Review Booking Proof</h2>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={submitting}
              onClick={() => setSelected(null)}
            >
              Close
            </button>
          </div>

          <div className="review-grid">
            <div>
              <dl className="summary-list">
                <div>
                  <dt>Court</dt>
                  <dd>
                    {selected.court_name} ({selected.court_type})
                  </dd>
                </div>
                <div>
                  <dt>Time</dt>
                  <dd>{formatVenueRange(selected.start_at, selected.end_at, data!.timezone)}</dd>
                </div>
                <div>
                  <dt>Booker</dt>
                  <dd>
                    {selected.booker_name ?? 'Unknown'}
                    {selected.booker_email ? ` (${selected.booker_email})` : ''}
                  </dd>
                </div>
                <div>
                  <dt>Total</dt>
                  <dd>
                    <strong>
                      {data!.currency} {selected.total_price}
                    </strong>
                  </dd>
                </div>
                <div>
                  <dt>Payment reference</dt>
                  <dd>{selected.payment_reference ?? 'None provided'}</dd>
                </div>
                <div>
                  <dt>Review deadline</dt>
                  <dd>
                    {selected.expires_at ? new Date(selected.expires_at).toLocaleString() : '—'}
                  </dd>
                </div>
              </dl>

              <div className="actions-row" style={{ marginTop: '1rem' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={submitting}
                  onClick={() => void handleApprove()}
                >
                  {submitting ? 'Processing...' : 'Approve payment'}
                </button>
              </div>

              <form onSubmit={handleReject} className="auth-form" style={{ marginTop: '1.25rem' }}>
                <div className="field">
                  <label htmlFor="reject-reason">Rejection reason (required to reject)</label>
                  <textarea
                    id="reject-reason"
                    rows={3}
                    maxLength={500}
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    disabled={submitting}
                    placeholder="e.g. Amount does not match booking total or image is unreadable."
                  />
                </div>
                <button type="submit" className="btn btn-danger" disabled={submitting}>
                  {submitting ? 'Processing...' : 'Reject payment'}
                </button>
              </form>
            </div>

            <div className="proof-preview-box">
              {proofLoading && <p className="muted">Loading proof image...</p>}
              {proofError && (
                <div className="alert alert-error" role="alert">
                  {proofError}
                </div>
              )}
              {proofUrl && (
                <img
                  src={proofUrl}
                  alt={`Payment proof for ${selected.court_name}`}
                  className="proof-preview-img"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
