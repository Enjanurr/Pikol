import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import {
  cancelBooking,
  createBlock,
  createWalkIn,
  fetchOwnerBookings,
  formatVenueRange,
  getTodayVenueDate,
  markBookingNoShow,
  venueDateHourToIso,
  type BookingKind,
  type BookingStatus,
  type OwnerBookingsResponse,
} from '../../lib/booking-api';
import {
  fetchManagedVenues,
  fetchOwnerCourts,
  fetchOwnerSettings,
  type ManagedVenue,
  type OwnerCourt,
  type VenueSettings,
} from '../../lib/venue-api';

function parseHour(timeStr: string): number {
  return Number(timeStr.split(':', 1)[0] ?? '0');
}

function formatHourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

export function OwnerBookingsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [venues, setVenues] = useState<ManagedVenue[]>([]);
  const [venueFilter, setVenueFilter] = useState('');
  const [courts, setCourts] = useState<OwnerCourt[]>([]);
  const [settings, setSettings] = useState<VenueSettings | null>(null);
  const [data, setData] = useState<OwnerBookingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Filters & pagination
  const [statusFilter, setStatusFilter] = useState<BookingStatus | ''>('');
  const [kindFilter, setKindFilter] = useState<BookingKind | ''>('');
  const [courtFilter, setCourtFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const limit = 20;

  // Inline confirm actions
  const [confirmAction, setConfirmAction] = useState<{
    id: string;
    type: 'cancel' | 'no-show';
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Walk-in form
  const [walkInCourtId, setWalkInCourtId] = useState('');
  const [walkInDate, setWalkInDate] = useState('');
  const [walkInStartHour, setWalkInStartHour] = useState(6);
  const [walkInEndHour, setWalkInEndHour] = useState(7);
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [walkInSubmitting, setWalkInSubmitting] = useState(false);

  // Maintenance block form
  const [blockCourtId, setBlockCourtId] = useState('');
  const [blockDate, setBlockDate] = useState('');
  const [blockStartHour, setBlockStartHour] = useState(6);
  const [blockEndHour, setBlockEndHour] = useState(7);
  const [blockNote, setBlockNote] = useState('');
  const [blockSubmitting, setBlockSubmitting] = useState(false);

  const loadMeta = useCallback(async () => {
    const [allCourts, venueSettings, managedVenues] = await Promise.all([
      fetchOwnerCourts(venueFilter || undefined),
      fetchOwnerSettings(venueFilter || undefined),
      isAdmin ? fetchManagedVenues() : Promise.resolve([] as ManagedVenue[]),
    ]);
    if (isAdmin) {
      setVenues(managedVenues);
    }
    setCourts(allCourts);
    setSettings(venueSettings);

    const activeCourts = allCourts.filter((c) => c.is_active);
    const defaultCourt = activeCourts[0]?.id ?? '';
    const today = getTodayVenueDate(venueSettings.timezone);
    const openHour = parseHour(venueSettings.open_time);

    setWalkInCourtId((prev) => (activeCourts.some((c) => c.id === prev) ? prev : defaultCourt));
    setBlockCourtId((prev) => (activeCourts.some((c) => c.id === prev) ? prev : defaultCourt));
    setWalkInDate((prev) => prev || today);
    setBlockDate((prev) => prev || today);
    setWalkInStartHour((prev) => (prev >= openHour ? prev : openHour));
    setWalkInEndHour((prev) => (prev > openHour ? prev : openHour + 1));
    setBlockStartHour((prev) => (prev >= openHour ? prev : openHour));
    setBlockEndHour((prev) => (prev > openHour ? prev : openHour + 1));
  }, [isAdmin, venueFilter]);

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchOwnerBookings({
        venue_id: venueFilter || undefined,
        status: statusFilter || undefined,
        kind: kindFilter || undefined,
        court_id: courtFilter || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        page,
        limit,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load bookings.');
    } finally {
      setLoading(false);
    }
  }, [venueFilter, statusFilter, kindFilter, courtFilter, dateFrom, dateTo, page]);

  useEffect(() => {
    void loadMeta().catch((err: unknown) => {
      setError(err instanceof ApiError ? err.message : 'Failed to load courts and settings.');
    });
  }, [loadMeta]);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  const activeCourts = courts.filter((c) => c.is_active);
  const openHour = settings ? parseHour(settings.open_time) : 6;
  const closeHour = settings ? parseHour(settings.close_time) : 22;
  const startHours: number[] = [];
  for (let h = openHour; h < closeHour; h += 1) startHours.push(h);
  const endHours: number[] = [];
  for (let h = openHour + 1; h <= closeHour; h += 1) endHours.push(h);

  const handleWalkInSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!settings) return;
    setActionError(null);
    setActionNotice(null);

    if (!walkInCourtId || !walkInDate || !guestName.trim()) {
      setActionError('Please choose a court, date, and guest name for the walk-in.');
      return;
    }

    setWalkInSubmitting(true);
    try {
      const res = await createWalkIn({
        court_id: walkInCourtId,
        start_at: venueDateHourToIso(walkInDate, walkInStartHour, settings.timezone),
        end_at: venueDateHourToIso(walkInDate, walkInEndHour, settings.timezone),
        guest_name: guestName.trim(),
        guest_phone: guestPhone.trim() || null,
      });
      setGuestName('');
      setGuestPhone('');
      setActionNotice(
        `Walk-in confirmed for ${res.booking.court_name} (${res.currency} ${res.booking.total_price}).`,
      );
      await loadBookings();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not create walk-in booking.');
    } finally {
      setWalkInSubmitting(false);
    }
  };

  const handleBlockSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!settings) return;
    setActionError(null);
    setActionNotice(null);

    if (!blockCourtId || !blockDate || !blockNote.trim()) {
      setActionError('Please choose a court, date, and reason for the maintenance block.');
      return;
    }

    setBlockSubmitting(true);
    try {
      const res = await createBlock({
        court_id: blockCourtId,
        start_at: venueDateHourToIso(blockDate, blockStartHour, settings.timezone),
        end_at: venueDateHourToIso(blockDate, blockEndHour, settings.timezone),
        note: blockNote.trim(),
      });
      setBlockNote('');
      setActionNotice(`Maintenance block created for ${res.booking.court_name}.`);
      await loadBookings();
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Could not create maintenance block.',
      );
    } finally {
      setBlockSubmitting(false);
    }
  };

  const handleExecuteAction = async (bookingId: string, type: 'cancel' | 'no-show') => {
    setBusyId(bookingId);
    setActionError(null);
    setActionNotice(null);
    try {
      if (type === 'cancel') {
        await cancelBooking(bookingId);
        setActionNotice('Booking cancelled. The slot is now open again.');
      } else {
        await markBookingNoShow(bookingId);
        setActionNotice('Marked as NO_SHOW. The slot is now free for walk-ins.');
      }
      setConfirmAction(null);
      await loadBookings();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Action failed.');
      if (err instanceof ApiError && (err.status === 409 || err.status === 422)) {
        setConfirmAction(null);
        await loadBookings();
      }
    } finally {
      setBusyId(null);
    }
  };

  const clearFilters = () => {
    setVenueFilter('');
    setStatusFilter('');
    setKindFilter('');
    setCourtFilter('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  };

  const bookings = data?.bookings ?? [];
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <section className="page-container">
      <div className="page-header">
        <div>
          <h1>Bookings &amp; Operations</h1>
          <p className="subtitle">
            Manage all bookings, record walk-ins (current hour allowed), add maintenance blocks, and
            mark no-shows.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={loading}
          onClick={() => void loadBookings()}
        >
          Refresh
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

      <div className="ops-forms-grid">
        <div className="card wide-card">
          <h2>New Walk-In</h2>
          <form onSubmit={handleWalkInSubmit} className="auth-form">
            <div className="inline-grid-form">
              <div className="field">
                <label htmlFor="walkin-court">Court</label>
                <select
                  id="walkin-court"
                  value={walkInCourtId}
                  onChange={(e) => setWalkInCourtId(e.target.value)}
                  disabled={walkInSubmitting || activeCourts.length === 0}
                  required
                >
                  {activeCourts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({settings?.currency ?? 'PHP'} {c.hourly_rate}/hr)
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="walkin-date">Date</label>
                <input
                  id="walkin-date"
                  type="date"
                  value={walkInDate}
                  onChange={(e) => setWalkInDate(e.target.value)}
                  disabled={walkInSubmitting}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="walkin-start">Start</label>
                <select
                  id="walkin-start"
                  value={walkInStartHour}
                  onChange={(e) => setWalkInStartHour(Number(e.target.value))}
                  disabled={walkInSubmitting}
                >
                  {startHours.map((h) => (
                    <option key={h} value={h}>
                      {formatHourLabel(h)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="walkin-end">End</label>
                <select
                  id="walkin-end"
                  value={walkInEndHour}
                  onChange={(e) => setWalkInEndHour(Number(e.target.value))}
                  disabled={walkInSubmitting}
                >
                  {endHours.map((h) => (
                    <option key={h} value={h}>
                      {formatHourLabel(h)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="inline-grid-form">
              <div className="field">
                <label htmlFor="walkin-guest">Guest name</label>
                <input
                  id="walkin-guest"
                  type="text"
                  maxLength={120}
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  disabled={walkInSubmitting}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="walkin-phone">
                  Guest phone <span className="optional">(optional)</span>
                </label>
                <input
                  id="walkin-phone"
                  type="text"
                  maxLength={30}
                  value={guestPhone}
                  onChange={(e) => setGuestPhone(e.target.value)}
                  disabled={walkInSubmitting}
                />
              </div>
            </div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={walkInSubmitting || activeCourts.length === 0}
            >
              {walkInSubmitting ? 'Creating...' : 'Create walk-in'}
            </button>
          </form>
        </div>

        <div className="card wide-card">
          <h2>Maintenance Block</h2>
          <form onSubmit={handleBlockSubmit} className="auth-form">
            <div className="inline-grid-form">
              <div className="field">
                <label htmlFor="block-court">Court</label>
                <select
                  id="block-court"
                  value={blockCourtId}
                  onChange={(e) => setBlockCourtId(e.target.value)}
                  disabled={blockSubmitting || activeCourts.length === 0}
                  required
                >
                  {activeCourts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="block-date">Date</label>
                <input
                  id="block-date"
                  type="date"
                  value={blockDate}
                  onChange={(e) => setBlockDate(e.target.value)}
                  disabled={blockSubmitting}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="block-start">Start</label>
                <select
                  id="block-start"
                  value={blockStartHour}
                  onChange={(e) => setBlockStartHour(Number(e.target.value))}
                  disabled={blockSubmitting}
                >
                  {startHours.map((h) => (
                    <option key={h} value={h}>
                      {formatHourLabel(h)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="block-end">End</label>
                <select
                  id="block-end"
                  value={blockEndHour}
                  onChange={(e) => setBlockEndHour(Number(e.target.value))}
                  disabled={blockSubmitting}
                >
                  {endHours.map((h) => (
                    <option key={h} value={h}>
                      {formatHourLabel(h)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="block-note">Reason / note</label>
              <input
                id="block-note"
                type="text"
                maxLength={500}
                value={blockNote}
                onChange={(e) => setBlockNote(e.target.value)}
                disabled={blockSubmitting}
                placeholder="e.g. Net repair or court resurfacing"
                required
              />
            </div>
            <button
              type="submit"
              className="btn btn-secondary"
              disabled={blockSubmitting || activeCourts.length === 0}
            >
              {blockSubmitting ? 'Blocking...' : 'Create block'}
            </button>
          </form>
        </div>
      </div>

      <div className="card wide-card section-card">
        <h2>All Bookings</h2>
        <div className="filter-bar">
          {isAdmin && venues.length > 0 && (
            <div className="field">
              <label htmlFor="filter-venue">Venue</label>
              <select
                id="filter-venue"
                value={venueFilter}
                onChange={(e) => {
                  setVenueFilter(e.target.value);
                  setCourtFilter('');
                  setPage(1);
                }}
              >
                <option value="">All venues</option>
                {venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                    {v.owner_is_active ? '' : ' (Disabled)'}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="filter-status">Status</label>
            <select
              id="filter-status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as BookingStatus | '');
                setPage(1);
              }}
            >
              <option value="">All statuses</option>
              <option value="PENDING">PENDING</option>
              <option value="CONFIRMED">CONFIRMED</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="NO_SHOW">NO_SHOW</option>
              <option value="CANCELLED">CANCELLED</option>
              <option value="EXPIRED">EXPIRED</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="filter-kind">Kind</label>
            <select
              id="filter-kind"
              value={kindFilter}
              onChange={(e) => {
                setKindFilter(e.target.value as BookingKind | '');
                setPage(1);
              }}
            >
              <option value="">All kinds</option>
              <option value="ONLINE">ONLINE</option>
              <option value="WALK_IN">WALK_IN</option>
              <option value="BLOCK">BLOCK</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="filter-court">Court</label>
            <select
              id="filter-court"
              value={courtFilter}
              onChange={(e) => {
                setCourtFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All courts</option>
              {courts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.is_active ? '' : ' (Inactive)'}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="filter-from">From</label>
            <input
              id="filter-from"
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="filter-to">To</label>
            <input
              id="filter-to"
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="field field-action">
            <button type="button" className="btn btn-secondary btn-sm" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        </div>

        {loading ? (
          <p aria-busy="true">Loading bookings...</p>
        ) : bookings.length === 0 ? (
          <p className="muted">No bookings match the current filters.</p>
        ) : (
          <>
            <div className="grid-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Court</th>
                    {isAdmin && <th>Venue</th>}
                    <th>Time</th>
                    <th>Kind</th>
                    <th>Details</th>
                    <th>Total</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {bookings.map((booking) => (
                    <tr key={booking.id}>
                      <td>{booking.court_name}</td>
                      {isAdmin && <td>{booking.venue_name}</td>}
                      <td>{formatVenueRange(booking.start_at, booking.end_at, data!.timezone)}</td>
                      <td>
                        <span className="badge">{booking.kind}</span>
                      </td>
                      <td>
                        {booking.kind === 'ONLINE' && (
                          <>
                            <div>{booking.booker_name ?? 'Booker'}</div>
                            {booking.booker_email && (
                              <div className="field-hint">{booking.booker_email}</div>
                            )}
                          </>
                        )}
                        {booking.kind === 'WALK_IN' && (
                          <>
                            <div>{booking.guest_name}</div>
                            {booking.guest_phone && (
                              <div className="field-hint">{booking.guest_phone}</div>
                            )}
                          </>
                        )}
                        {booking.kind === 'BLOCK' && <div>{booking.note}</div>}
                      </td>
                      <td>
                        {data!.currency} {booking.total_price}
                      </td>
                      <td>
                        <span className={`badge status-badge status-${booking.status}`}>
                          {booking.status}
                        </span>
                      </td>
                      <td>
                        <div className="row-actions">
                          {confirmAction?.id === booking.id ? (
                            <div className="inline-confirm">
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                disabled={busyId === booking.id}
                                onClick={() =>
                                  void handleExecuteAction(booking.id, confirmAction.type)
                                }
                              >
                                {busyId === booking.id
                                  ? 'Working...'
                                  : confirmAction.type === 'cancel'
                                    ? 'Confirm cancel'
                                    : 'Confirm no-show'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={busyId === booking.id}
                                onClick={() => setConfirmAction(null)}
                              >
                                Back
                              </button>
                            </div>
                          ) : (
                            <>
                              {booking.can_mark_no_show && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() =>
                                    setConfirmAction({ id: booking.id, type: 'no-show' })
                                  }
                                >
                                  No-show
                                </button>
                              )}
                              {booking.can_cancel && (
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm"
                                  onClick={() =>
                                    setConfirmAction({ id: booking.id, type: 'cancel' })
                                  }
                                >
                                  Cancel
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pagination-row">
              <span className="field-hint">
                Page {data!.page} of {totalPages} ({data!.total} total)
              </span>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
