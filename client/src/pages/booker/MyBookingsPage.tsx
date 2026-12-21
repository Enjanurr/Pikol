import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../../lib/api-client';
import {
  fetchMyBookings,
  formatVenueRange,
  type MyBookingsResponse,
  type SafeBookingView,
} from '../../lib/booking-api';

function isUpcoming(booking: SafeBookingView, serverNowMs: number): boolean {
  const closed =
    booking.status === 'CANCELLED' ||
    booking.status === 'EXPIRED' ||
    booking.status === 'NO_SHOW' ||
    booking.status === 'COMPLETED';
  if (closed) return false;
  return Date.parse(booking.end_at) > serverNowMs;
}

export function MyBookingsPage() {
  const [data, setData] = useState<MyBookingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchMyBookings();
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load your bookings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const serverNowMs = data ? Date.parse(data.server_now) : Date.now();
  const upcoming = data ? data.bookings.filter((b) => isUpcoming(b, serverNowMs)) : [];
  const past = data ? data.bookings.filter((b) => !isUpcoming(b, serverNowMs)) : [];

  const renderTable = (rows: SafeBookingView[], emptyText: string) => {
    if (rows.length === 0) {
      return <p className="muted">{emptyText}</p>;
    }
    return (
      <div className="grid-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Court</th>
              <th>Time</th>
              <th>Total</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((booking) => (
              <tr key={booking.id}>
                <td>{booking.court_name}</td>
                <td>{formatVenueRange(booking.start_at, booking.end_at, data!.timezone)}</td>
                <td>
                  {data!.currency} {booking.total_price}
                </td>
                <td>
                  <span className={`badge status-badge status-${booking.status}`}>
                    {booking.status}
                  </span>
                </td>
                <td>
                  <Link className="btn btn-secondary btn-sm" to={`/bookings/${booking.id}`}>
                    {booking.status === 'PENDING' && !booking.proof_submitted
                      ? 'Upload proof'
                      : 'View status'}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <section className="page-container">
      <div className="page-header">
        <div>
          <h1>My Bookings</h1>
          <p className="subtitle">View your upcoming holds, confirmed courts, and past bookings.</p>
        </div>
        <Link className="btn btn-primary btn-sm" to="/">
          Book a court
        </Link>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="card wide-card" aria-busy="true">
          <p>Loading your bookings...</p>
        </div>
      ) : (
        <>
          <div className="card wide-card section-card">
            <h2>Upcoming</h2>
            {renderTable(upcoming, 'No upcoming bookings yet.')}
          </div>

          <div className="card wide-card section-card">
            <h2>Past / Closed</h2>
            {renderTable(past, 'No past or closed bookings yet.')}
          </div>
        </>
      )}
    </section>
  );
}
