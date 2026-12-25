import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '../../components/Alert';
import { CancelBookingModal } from '../../components/CancelBookingModal';
import { StatusBadge } from '../../components/StatusBadge';
import { ApiError } from '../../lib/api-client';
import {
  cancelBooking,
  fetchMyBookings,
  formatMergedRanges,
  groupBookingsByGroupId,
  type GroupedBookings,
  type MyBookingsResponse,
  type SafeBookingView,
} from '../../lib/booking-api';
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, CARD_CLASS } from '../../lib/ui';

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
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelModalError, setCancelModalError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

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

  const handleConfirmCancel = async (bookingId: string, reason: string) => {
    setCancellingId(bookingId);
    setCancelModalError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      await cancelBooking(bookingId, reason);
      setConfirmCancelId(null);
      setActionNotice('Booking cancelled. The court slot is open again.');
      await load();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Unable to cancel booking.';
      if (err instanceof ApiError && (err.status === 409 || err.status === 422)) {
        setCancelModalError(message);
        if (err.status === 409) {
          setConfirmCancelId(null);
          await load();
        }
      } else {
        setCancelModalError(message);
      }
    } finally {
      setCancellingId(null);
    }
  };

  const serverNowMs = data ? Date.parse(data.server_now) : Date.now();
  const groupedAll = data ? groupBookingsByGroupId(data.bookings) : [];
  const upcoming = groupedAll.filter((g) => g.items.some((b) => isUpcoming(b, serverNowMs)));
  const past = groupedAll.filter((g) => !g.items.some((b) => isUpcoming(b, serverNowMs)));

  const renderActions = (group: GroupedBookings<SafeBookingView>) => {
    const booking = group.primary;
    const anyPendingUnproofed = group.items.some(
      (item) => item.status === 'PENDING' && !item.proof_submitted,
    );
    const canCancelGroup = booking.can_cancel;

    return (
      <div className="flex flex-wrap gap-2">
        <Link className={anyPendingUnproofed ? BTN_PRIMARY : BTN_SECONDARY} to={`/bookings/${booking.id}`}>
          {anyPendingUnproofed ? 'Upload proof' : 'View details'}
        </Link>
        {canCancelGroup && (
          <button
            type="button"
            className={BTN_DANGER}
            onClick={() => {
              setActionError(null);
              setActionNotice(null);
              setCancelModalError(null);
              setConfirmCancelId(booking.id);
            }}
          >
            Cancel
          </button>
        )}
      </div>
    );
  };

  const renderSection = (
    groups: GroupedBookings<SafeBookingView>[],
    emptyText: string,
    showBrowseCta: boolean,
  ) => {
    if (groups.length === 0) {
      return (
        <div className="rounded-lg border border-dashed border-border-strong bg-surface-subtle p-6 text-center">
          <p className="m-0 text-sm text-ink-muted">{emptyText}</p>
          {showBrowseCta && (
            <div className="mt-4">
              <Link className={BTN_PRIMARY} to="/">
                Browse open courts
              </Link>
            </div>
          )}
        </div>
      );
    }

    return (
      <>
        <div className="space-y-3 md:hidden">
          {groups.map((group) => {
            const booking = group.primary;
            const isSplit = group.items.length > 1;
            return (
              <article
                key={group.key}
                className="rounded-xl border border-border bg-surface-subtle/50 p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-display text-base font-bold text-ink">
                      {booking.court_name}
                    </div>
                    <div className="mt-0.5 text-xs text-ink-muted">
                      {booking.venue_name}
                      {isSplit ? ` · Split (${group.items.length} blocks)` : ''}
                    </div>
                  </div>
                  <StatusBadge status={booking.status} />
                </div>

                <div className="space-y-1 text-sm">
                  <div className="text-ink-secondary tabular-nums">
                    {formatMergedRanges(group.items, data!.timezone)}
                  </div>
                  <div className="font-semibold text-ink tabular-nums">
                    {data!.currency} {group.totalPrice}
                  </div>
                  {booking.status === 'CANCELLED' && booking.rejection_reason && (
                    <p className="m-0 text-xs text-[#7a1914]">
                      Rejected: {booking.rejection_reason}
                    </p>
                  )}
                </div>

                {renderActions(group)}
              </article>
            );
          })}
        </div>

        <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead className="bg-surface-subtle text-left text-xs font-semibold text-ink-secondary">
              <tr>
                <th scope="col" className="border-b border-border px-4 py-3">
                  Court
                </th>
                <th scope="col" className="border-b border-border px-4 py-3">
                  Schedule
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
              {groups.map((group) => {
                const booking = group.primary;
                const isSplit = group.items.length > 1;
                return (
                  <tr key={group.key} className="hover:bg-surface-subtle/50">
                    <td className="px-4 py-3.5 font-medium text-ink">
                      <div>{booking.court_name}</div>
                      <div className="text-xs font-normal text-ink-muted">
                        {booking.venue_name}
                        {isSplit ? ` · Split (${group.items.length} blocks)` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-ink-secondary tabular-nums whitespace-nowrap">
                      {formatMergedRanges(group.items, data!.timezone)}
                    </td>
                    <td className="px-4 py-3.5 font-semibold text-ink tabular-nums whitespace-nowrap">
                      {data!.currency} {group.totalPrice}
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusBadge status={booking.status} />
                      {booking.status === 'CANCELLED' && booking.rejection_reason && (
                        <div className="mt-1 max-w-[220px] text-xs text-[#7a1914]">
                          Rejected: {booking.rejection_reason}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex justify-end">{renderActions(group)}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </>
    );
  };

  return (
    <section className="space-y-5">
      <div className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="m-0 text-2xl font-bold text-ink sm:text-3xl">My bookings</h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            Track upcoming holds, upload payment proofs, and review past sessions.
          </p>
        </div>
        <Link className={`${BTN_PRIMARY} w-full sm:w-auto`} to="/">
          Book a court
        </Link>
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {actionNotice && <Alert variant="success">{actionNotice}</Alert>}
      {actionError && <Alert variant="error">{actionError}</Alert>}

      {loading ? (
        <div className={`${CARD_CLASS} p-8 text-center`} aria-busy="true">
          <p className="m-0 text-sm text-ink-muted">Loading your bookings...</p>
        </div>
      ) : (
        <div className="space-y-5">
          <div className={`${CARD_CLASS} p-5 sm:p-6`}>
            <h2 className="m-0 mb-4 text-lg font-semibold text-ink">Upcoming</h2>
            {renderSection(upcoming, 'No upcoming court bookings yet.', true)}
          </div>

          <div className={`${CARD_CLASS} p-5 sm:p-6`}>
            <h2 className="m-0 mb-4 text-lg font-semibold text-ink">Past and closed</h2>
            {renderSection(past, 'No past or closed bookings yet.', false)}
          </div>
        </div>
      )}

      <CancelBookingModal
        open={Boolean(confirmCancelId)}
        audience="booker"
        busy={Boolean(confirmCancelId && cancellingId === confirmCancelId)}
        error={cancelModalError}
        onClose={() => {
          setConfirmCancelId(null);
          setCancelModalError(null);
        }}
        onConfirm={(reason) => {
          if (confirmCancelId) {
            return handleConfirmCancel(confirmCancelId, reason);
          }
        }}
      />
    </section>
  );
}
