import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { CancelBookingModal } from '../../components/CancelBookingModal';
import { BlockIcon, PlusIcon, RefreshIcon } from '../../components/Icons';
import { Modal } from '../../components/Modal';
import { KindBadge, StatusBadge } from '../../components/StatusBadge';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import {
  cancelBooking,
  createBlock,
  createWalkIn,
  fetchOwnerBookings,
  formatHour12,
  formatVenueRange,
  getTodayVenueDate,
  markBookingNoShow,
  venueDateHourToIso,
  type BookingKind,
  type BookingStatus,
  type OwnerBookingsResponse,
  type OwnerBookingView,
} from '../../lib/booking-api';
import {
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD_CLASS,
  CONTROL_CLASS,
  LABEL_CLASS,
} from '../../lib/ui';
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
  return formatHour12(hour);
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

  // Modals
  const [walkInModalOpen, setWalkInModalOpen] = useState(false);
  const [blockModalOpen, setBlockModalOpen] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Inline confirm actions
  const [confirmAction, setConfirmAction] = useState<{
    id: string;
    type: 'cancel' | 'no-show';
  } | null>(null);
  const [cancelModalError, setCancelModalError] = useState<string | null>(null);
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
    setModalError(null);
    setActionError(null);
    setActionNotice(null);

    if (!walkInCourtId || !walkInDate || !guestName.trim()) {
      setModalError('Choose a court, date, and guest name for the walk-in.');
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
      setWalkInModalOpen(false);
      setActionNotice(
        `Walk-in confirmed for ${res.booking.court_name} (${res.currency} ${res.booking.total_price}).`,
      );
      await loadBookings();
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : 'Could not create walk-in booking.');
    } finally {
      setWalkInSubmitting(false);
    }
  };

  const handleBlockSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!settings) return;
    setModalError(null);
    setActionError(null);
    setActionNotice(null);

    if (!blockCourtId || !blockDate || !blockNote.trim()) {
      setModalError('Choose a court, date, and reason for the maintenance block.');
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
      setBlockModalOpen(false);
      setActionNotice(`Maintenance block saved for ${res.booking.court_name}.`);
      await loadBookings();
    } catch (err) {
      setModalError(
        err instanceof ApiError ? err.message : 'Could not create maintenance block.',
      );
    } finally {
      setBlockSubmitting(false);
    }
  };

  const handleExecuteAction = async (
    bookingId: string,
    type: 'cancel' | 'no-show',
    reason?: string,
  ) => {
    setBusyId(bookingId);
    setActionError(null);
    setActionNotice(null);
    if (type === 'cancel') {
      setCancelModalError(null);
    }
    try {
      if (type === 'cancel') {
        await cancelBooking(bookingId, reason ?? '');
        setActionNotice('Booking cancelled. The court slot is open again.');
      } else {
        await markBookingNoShow(bookingId);
        setActionNotice('Marked as no-show. The slot is now free for walk-ins.');
      }
      setConfirmAction(null);
      await loadBookings();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Action failed.';
      if (type === 'cancel') {
        setCancelModalError(message);
        if (err instanceof ApiError && err.status === 409) {
          setConfirmAction(null);
          await loadBookings();
        }
      } else {
        setActionError(message);
        if (err instanceof ApiError && (err.status === 409 || err.status === 422)) {
          setConfirmAction(null);
          await loadBookings();
        }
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

  const renderBookingDetails = (booking: OwnerBookingView) => {
    if (booking.kind === 'ONLINE') {
      return (
        <>
          <div className="font-medium text-ink">{booking.booker_name ?? 'Booker'}</div>
          {booking.booker_email && (
            <div className="text-xs text-ink-muted">{booking.booker_email}</div>
          )}
        </>
      );
    }
    if (booking.kind === 'WALK_IN') {
      return (
        <>
          <div className="font-medium text-ink">{booking.guest_name}</div>
          {booking.guest_phone && (
            <div className="text-xs text-ink-muted">{booking.guest_phone}</div>
          )}
        </>
      );
    }
    return <div className="text-ink-secondary">{booking.note}</div>;
  };

  const renderRowActions = (booking: OwnerBookingView) => {
    if (!booking.can_mark_no_show && !booking.can_cancel) {
      return <span className="text-xs text-ink-muted">—</span>;
    }

    if (confirmAction?.id === booking.id && confirmAction.type === 'no-show') {
      return (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BTN_DANGER}
            disabled={busyId === booking.id}
            onClick={() => void handleExecuteAction(booking.id, 'no-show')}
          >
            {busyId === booking.id ? 'Working...' : 'Confirm no-show'}
          </button>
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={busyId === booking.id}
            onClick={() => setConfirmAction(null)}
          >
            Back
          </button>
        </div>
      );
    }

    return (
      <div className="flex flex-wrap gap-2">
        {booking.can_mark_no_show && (
          <button
            type="button"
            className={BTN_SECONDARY}
            onClick={() => setConfirmAction({ id: booking.id, type: 'no-show' })}
          >
            No-show
          </button>
        )}
        {booking.can_cancel && (
          <button
            type="button"
            className={BTN_DANGER}
            onClick={() => {
              setCancelModalError(null);
              setConfirmAction({ id: booking.id, type: 'cancel' });
            }}
          >
            Cancel
          </button>
        )}
      </div>
    );
  };

  const bookings = data?.bookings ?? [];
  const groupTotals = new Map<string, { count: number; totalPrice: number }>();
  for (const b of bookings) {
    if (!b.booking_group_id) continue;
    const prev = groupTotals.get(b.booking_group_id) ?? { count: 0, totalPrice: 0 };
    groupTotals.set(b.booking_group_id, {
      count: prev.count + 1,
      totalPrice: prev.totalPrice + b.total_price,
    });
  }
  const renderGroupTag = (booking: OwnerBookingView) => {
    if (!booking.booking_group_id) return null;
    const info = groupTotals.get(booking.booking_group_id);
    return (
      <div className="mt-0.5 text-xs font-medium text-brand">
        Split group {booking.booking_group_id.slice(0, 6)}
        {info && info.count > 1 && data
          ? ` (${info.count} blocks · ${data.currency} ${info.totalPrice})`
          : ''}
      </div>
    );
  };
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <section className="space-y-5">
      <div className="flex flex-col gap-4 border-b border-border pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="m-0 text-2xl font-bold text-ink sm:text-3xl">Bookings</h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            Track reservations, record walk-ins, block maintenance hours, and mark no-shows.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BTN_PRIMARY}
            disabled={activeCourts.length === 0 || !settings}
            onClick={() => {
              setModalError(null);
              setWalkInModalOpen(true);
            }}
          >
            <PlusIcon />
            <span>Record walk-in</span>
          </button>
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={activeCourts.length === 0 || !settings}
            onClick={() => {
              setModalError(null);
              setBlockModalOpen(true);
            }}
          >
            <BlockIcon />
            <span>Block hours</span>
          </button>
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={loading}
            onClick={() => void loadBookings()}
          >
            <RefreshIcon />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {actionNotice && <Alert variant="success">{actionNotice}</Alert>}
      {actionError && <Alert variant="error">{actionError}</Alert>}

      <div className={`${CARD_CLASS} p-5 sm:p-6 space-y-5`}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 xl:items-end">
          {isAdmin && venues.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="filter-venue" className={LABEL_CLASS}>
                Venue
              </label>
              <select
                id="filter-venue"
                className={CONTROL_CLASS}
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

          <div className="flex flex-col gap-1.5">
            <label htmlFor="filter-status" className={LABEL_CLASS}>
              Status
            </label>
            <select
              id="filter-status"
              className={CONTROL_CLASS}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as BookingStatus | '');
                setPage(1);
              }}
            >
              <option value="">All statuses</option>
              <option value="PENDING">Pending</option>
              <option value="CONFIRMED">Confirmed</option>
              <option value="COMPLETED">Completed</option>
              <option value="NO_SHOW">No-show</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="EXPIRED">Expired</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="filter-kind" className={LABEL_CLASS}>
              Kind
            </label>
            <select
              id="filter-kind"
              className={CONTROL_CLASS}
              value={kindFilter}
              onChange={(e) => {
                setKindFilter(e.target.value as BookingKind | '');
                setPage(1);
              }}
            >
              <option value="">All kinds</option>
              <option value="ONLINE">Online</option>
              <option value="WALK_IN">Walk-in</option>
              <option value="BLOCK">Maintenance block</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="filter-court" className={LABEL_CLASS}>
              Court
            </label>
            <select
              id="filter-court"
              className={CONTROL_CLASS}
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

          <div className="flex flex-col gap-1.5">
            <label htmlFor="filter-from" className={LABEL_CLASS}>
              From
            </label>
            <input
              id="filter-from"
              type="date"
              className={CONTROL_CLASS}
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="filter-to" className={LABEL_CLASS}>
              To
            </label>
            <input
              id="filter-to"
              type="date"
              className={CONTROL_CLASS}
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
            />
          </div>

          <div className="flex flex-col justify-end">
            <button type="button" className={`${BTN_SECONDARY} w-full`} onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        </div>

        {loading ? (
          <p className="m-0 py-6 text-center text-sm text-ink-muted" aria-busy="true">
            Loading bookings...
          </p>
        ) : bookings.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-strong bg-surface-subtle p-6 text-center">
            <p className="m-0 text-sm text-ink-muted">No bookings match the current filters.</p>
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {bookings.map((booking) => (
                <article
                  key={booking.id}
                  className="space-y-3 rounded-xl border border-border bg-surface-subtle/50 p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-display text-base font-bold text-ink">
                        {booking.court_name}
                      </div>
                      {renderGroupTag(booking)}
                      {isAdmin && (
                        <div className="text-xs text-ink-muted">{booking.venue_name}</div>
                      )}
                    </div>
                    <StatusBadge status={booking.status} />
                  </div>

                  <div className="space-y-1.5 text-sm">
                    <div className="text-ink-secondary tabular-nums">
                      {formatVenueRange(booking.start_at, booking.end_at, data!.timezone)}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <KindBadge kind={booking.kind} />
                      <span className="font-semibold text-ink tabular-nums">
                        {data!.currency} {booking.total_price}
                      </span>
                    </div>
                    <div className="pt-0.5">{renderBookingDetails(booking)}</div>
                  </div>

                  {renderRowActions(booking)}
                </article>
              ))}
            </div>

            <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
              <table className="w-full min-w-[780px] border-collapse text-sm">
                <thead className="bg-surface-subtle text-left text-xs font-semibold text-ink-secondary">
                  <tr>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Court
                    </th>
                    {isAdmin && (
                      <th scope="col" className="border-b border-border px-4 py-3">
                        Venue
                      </th>
                    )}
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Schedule
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Kind
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Details
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Total
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="border-b border-border px-4 py-3 text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/80">
                  {bookings.map((booking) => (
                    <tr key={booking.id} className="hover:bg-surface-subtle/50">
                      <td className="px-4 py-3.5 font-medium text-ink whitespace-nowrap">
                        <div>{booking.court_name}</div>
                        {renderGroupTag(booking)}
                      </td>
                      {isAdmin && (
                        <td className="px-4 py-3.5 text-ink-secondary whitespace-nowrap">
                          {booking.venue_name}
                        </td>
                      )}
                      <td className="px-4 py-3.5 text-ink-secondary tabular-nums whitespace-nowrap">
                        {formatVenueRange(booking.start_at, booking.end_at, data!.timezone)}
                      </td>
                      <td className="px-4 py-3.5">
                        <KindBadge kind={booking.kind} />
                      </td>
                      <td className="px-4 py-3.5">{renderBookingDetails(booking)}</td>
                      <td className="px-4 py-3.5 font-semibold text-ink tabular-nums whitespace-nowrap">
                        {data!.currency} {booking.total_price}
                      </td>
                      <td className="px-4 py-3.5">
                        <StatusBadge status={booking.status} />
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex justify-end">{renderRowActions(booking)}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-xs text-ink-muted tabular-nums">
                Page {data!.page} of {totalPages} ({data!.total} total)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={BTN_SECONDARY}
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className={BTN_SECONDARY}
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

      <Modal
        open={walkInModalOpen}
        title="Record walk-in"
        subtitle="Current hour bookings are allowed, including slots freed by a no-show."
        busy={walkInSubmitting}
        onClose={() => setWalkInModalOpen(false)}
      >
        <form onSubmit={handleWalkInSubmit} className="space-y-4">
          {modalError && <Alert variant="error">{modalError}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="walkin-court" className={LABEL_CLASS}>
                Court
              </label>
              <select
                id="walkin-court"
                className={CONTROL_CLASS}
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

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="walkin-date" className={LABEL_CLASS}>
                Date
              </label>
              <input
                id="walkin-date"
                type="date"
                className={CONTROL_CLASS}
                value={walkInDate}
                onChange={(e) => setWalkInDate(e.target.value)}
                disabled={walkInSubmitting}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="walkin-start" className={LABEL_CLASS}>
                Start hour
              </label>
              <select
                id="walkin-start"
                className={CONTROL_CLASS}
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

            <div className="flex flex-col gap-1.5">
              <label htmlFor="walkin-end" className={LABEL_CLASS}>
                End hour
              </label>
              <select
                id="walkin-end"
                className={CONTROL_CLASS}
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

            <div className="flex flex-col gap-1.5">
              <label htmlFor="walkin-guest" className={LABEL_CLASS}>
                Guest name
              </label>
              <input
                id="walkin-guest"
                type="text"
                maxLength={120}
                className={CONTROL_CLASS}
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                disabled={walkInSubmitting}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="walkin-phone" className={LABEL_CLASS}>
                Guest phone <span className="font-normal text-ink-muted">(optional)</span>
              </label>
              <input
                id="walkin-phone"
                type="text"
                maxLength={30}
                className={CONTROL_CLASS}
                value={guestPhone}
                onChange={(e) => setGuestPhone(e.target.value)}
                disabled={walkInSubmitting}
              />
            </div>
          </div>

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              className={BTN_SECONDARY}
              disabled={walkInSubmitting}
              onClick={() => setWalkInModalOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={BTN_PRIMARY}
              disabled={walkInSubmitting || activeCourts.length === 0}
            >
              {walkInSubmitting ? 'Saving...' : 'Save walk-in'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={blockModalOpen}
        title="Block court hours"
        subtitle="Reserve hours for repairs, cleaning, or private venue maintenance."
        busy={blockSubmitting}
        onClose={() => setBlockModalOpen(false)}
      >
        <form onSubmit={handleBlockSubmit} className="space-y-4">
          {modalError && <Alert variant="error">{modalError}</Alert>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="block-court" className={LABEL_CLASS}>
                Court
              </label>
              <select
                id="block-court"
                className={CONTROL_CLASS}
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

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="block-date" className={LABEL_CLASS}>
                Date
              </label>
              <input
                id="block-date"
                type="date"
                className={CONTROL_CLASS}
                value={blockDate}
                onChange={(e) => setBlockDate(e.target.value)}
                disabled={blockSubmitting}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="block-start" className={LABEL_CLASS}>
                Start hour
              </label>
              <select
                id="block-start"
                className={CONTROL_CLASS}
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

            <div className="flex flex-col gap-1.5">
              <label htmlFor="block-end" className={LABEL_CLASS}>
                End hour
              </label>
              <select
                id="block-end"
                className={CONTROL_CLASS}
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

            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <label htmlFor="block-note" className={LABEL_CLASS}>
                Reason / note
              </label>
              <input
                id="block-note"
                type="text"
                maxLength={500}
                className={CONTROL_CLASS}
                value={blockNote}
                onChange={(e) => setBlockNote(e.target.value)}
                disabled={blockSubmitting}
                placeholder="e.g. Net repair or court resurfacing"
                required
              />
            </div>
          </div>

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              className={BTN_SECONDARY}
              disabled={blockSubmitting}
              onClick={() => setBlockModalOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={BTN_PRIMARY}
              disabled={blockSubmitting || activeCourts.length === 0}
            >
              {blockSubmitting ? 'Saving...' : 'Save block'}
            </button>
          </div>
        </form>
      </Modal>

      <CancelBookingModal
        open={confirmAction?.type === 'cancel'}
        audience="staff"
        busy={Boolean(confirmAction?.type === 'cancel' && busyId === confirmAction.id)}
        error={cancelModalError}
        onClose={() => {
          setConfirmAction(null);
          setCancelModalError(null);
        }}
        onConfirm={(reason) => {
          if (confirmAction?.type === 'cancel') {
            return handleExecuteAction(confirmAction.id, 'cancel', reason);
          }
        }}
      />
    </section>
  );
}
