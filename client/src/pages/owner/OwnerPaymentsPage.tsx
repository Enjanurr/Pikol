import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { BookingHistoryPanel } from '../../components/BookingHistoryPanel';
import { RefreshIcon } from '../../components/Icons';
import { Modal } from '../../components/Modal';
import { ApiError } from '../../lib/api-client';
import {
  approveOwnerBooking,
  fetchOwnerBookings,
  fetchOwnerProofBlob,
  formatMergedRanges,
  formatVenueDateTime,
  groupBookingsByGroupId,
  rejectOwnerBooking,
  type GroupedBookings,
  type OwnerBookingsResponse,
  type OwnerBookingView,
} from '../../lib/booking-api';
import {
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD_CLASS,
  LABEL_CLASS,
  TEXTAREA_CLASS,
} from '../../lib/ui';

export function OwnerPaymentsPage() {
  const [data, setData] = useState<OwnerBookingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [selected, setSelected] = useState<GroupedBookings<OwnerBookingView> | null>(null);
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [proofLoading, setProofLoading] = useState(false);
  const [proofError, setProofError] = useState<string | null>(null);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);

  const [rejectReason, setRejectReason] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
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
      setModalError(null);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;

    setProofLoading(true);
    setProofError(null);
    setProofUrl(null);
    setRejectReason('');
    setModalError(null);

    void fetchOwnerProofBlob(selected.primary.id)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setProofUrl(objectUrl);
        setHistoryRefreshKey((prev) => prev + 1);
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
    setModalError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      await approveOwnerBooking(selected.primary.id);
      setActionNotice(
        selected.items.length > 1
          ? `Approved payment for ${selected.primary.court_name} (${selected.items.length} split blocks).`
          : `Approved payment for ${selected.primary.court_name}.`,
      );
      setSelected(null);
      await loadQueue();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Unable to approve booking.';
      if (err instanceof ApiError && (err.status === 409 || err.status === 410)) {
        setActionError(message);
        setSelected(null);
        await loadQueue();
      } else {
        setModalError(message);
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
      setModalError('Enter a rejection reason before rejecting payment.');
      return;
    }

    setSubmitting(true);
    setModalError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      await rejectOwnerBooking(selected.primary.id, trimmed);
      setActionNotice(
        selected.items.length > 1
          ? `Rejected payment for ${selected.primary.court_name} (${selected.items.length} split blocks). All slots are open again.`
          : `Rejected payment for ${selected.primary.court_name}. The slot is open again.`,
      );
      setSelected(null);
      setRejectReason('');
      await loadQueue();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Unable to reject booking.';
      if (err instanceof ApiError && (err.status === 409 || err.status === 410)) {
        setActionError(message);
        setSelected(null);
        await loadQueue();
      } else {
        setModalError(message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const bookings = data?.bookings ?? [];
  const reviewGroups = groupBookingsByGroupId(bookings);

  return (
    <section className="space-y-5">
      <div className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="m-0 text-2xl font-bold text-ink sm:text-3xl">Payment review</h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            Inspect submitted receipts streamed securely through the server, then approve or reject.
          </p>
        </div>
        <button
          type="button"
          className={`${BTN_SECONDARY} w-full sm:w-auto`}
          disabled={loading}
          onClick={() => void loadQueue()}
        >
          <RefreshIcon />
          <span>Refresh queue</span>
        </button>
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {actionNotice && <Alert variant="success">{actionNotice}</Alert>}
      {actionError && <Alert variant="error">{actionError}</Alert>}

      {loading ? (
        <div className={`${CARD_CLASS} p-8 text-center`} aria-busy="true">
          <p className="m-0 text-sm text-ink-muted">Loading payment proofs...</p>
        </div>
      ) : reviewGroups.length === 0 ? (
        <div className={`${CARD_CLASS} p-8 text-center`}>
          <p className="m-0 text-base font-semibold text-ink">All caught up</p>
          <p className="mt-1.5 text-sm text-ink-muted">
            No payment proofs are waiting for review right now.
          </p>
        </div>
      ) : (
        <div className={`${CARD_CLASS} p-5 sm:p-6`}>
          <div className="space-y-3 md:hidden">
            {reviewGroups.map((group) => {
              const booking = group.primary;
              const isSplit = group.items.length > 1;
              return (
                <article
                  key={group.key}
                  className="space-y-3 rounded-xl border border-border bg-surface-subtle/50 p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-display text-base font-bold text-ink">
                        {booking.court_name}
                      </div>
                      <div className="text-xs text-ink-muted">
                        {booking.booker_name ?? 'Unknown'}
                        {isSplit ? ` · Split (${group.items.length} blocks)` : ''}
                      </div>
                    </div>
                    <div className="font-display text-base font-bold text-brand tabular-nums whitespace-nowrap">
                      {data!.currency} {group.totalPrice}
                    </div>
                  </div>

                  <div className="space-y-1 text-sm text-ink-secondary">
                    <div className="tabular-nums">
                      {formatMergedRanges(group.items, data!.timezone)}
                    </div>
                    <div>Reference: {booking.payment_reference ?? 'None'}</div>
                    <div className="text-xs text-ink-muted">
                      Deadline:{' '}
                      {booking.expires_at
                        ? formatVenueDateTime(booking.expires_at, data!.timezone)
                        : '—'}
                    </div>
                  </div>

                  <button
                    type="button"
                    className={`${BTN_PRIMARY} w-full`}
                    onClick={() => {
                      setActionError(null);
                      setActionNotice(null);
                      setSelected(group);
                    }}
                  >
                    Review proof
                  </button>
                </article>
              );
            })}
          </div>

          <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
            <table className="w-full min-w-[720px] border-collapse text-sm">
              <thead className="bg-surface-subtle text-left text-xs font-semibold text-ink-secondary">
                <tr>
                  <th scope="col" className="border-b border-border px-4 py-3">
                    Court
                  </th>
                  <th scope="col" className="border-b border-border px-4 py-3">
                    Schedule
                  </th>
                  <th scope="col" className="border-b border-border px-4 py-3">
                    Player
                  </th>
                  <th scope="col" className="border-b border-border px-4 py-3">
                    Total
                  </th>
                  <th scope="col" className="border-b border-border px-4 py-3">
                    Reference
                  </th>
                  <th scope="col" className="border-b border-border px-4 py-3">
                    Review deadline
                  </th>
                  <th scope="col" className="border-b border-border px-4 py-3 text-right">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/80">
                {reviewGroups.map((group) => {
                  const booking = group.primary;
                  const isSplit = group.items.length > 1;
                  return (
                    <tr key={group.key} className="hover:bg-surface-subtle/50">
                      <td className="px-4 py-3.5 font-medium text-ink whitespace-nowrap">
                        <div>{booking.court_name}</div>
                        {isSplit && (
                          <div className="text-xs font-normal text-brand">
                            Split ({group.items.length} blocks)
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-ink-secondary tabular-nums whitespace-nowrap">
                        {formatMergedRanges(group.items, data!.timezone)}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-ink">
                          {booking.booker_name ?? 'Unknown'}
                        </div>
                        {booking.booker_email && (
                          <div className="text-xs text-ink-muted">{booking.booker_email}</div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 font-semibold text-ink tabular-nums whitespace-nowrap">
                        {data!.currency} {group.totalPrice}
                      </td>
                      <td className="px-4 py-3.5 text-ink-secondary">
                        {booking.payment_reference ?? '—'}
                      </td>
                      <td className="px-4 py-3.5 text-xs text-ink-muted tabular-nums whitespace-nowrap">
                        {booking.expires_at
                          ? formatVenueDateTime(booking.expires_at, data!.timezone)
                          : '—'}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <button
                          type="button"
                          className={BTN_PRIMARY}
                          onClick={() => {
                            setActionError(null);
                            setActionNotice(null);
                            setSelected(group);
                          }}
                        >
                          Review proof
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal
        open={Boolean(selected)}
        title="Review payment proof"
        subtitle={
          selected
            ? `${selected.primary.court_name} — ${selected.primary.booker_name ?? 'Player'}${selected.items.length > 1 ? ` (Split: ${selected.items.length} blocks)` : ''}`
            : undefined
        }
        size="xl"
        busy={submitting}
        onClose={() => setSelected(null)}
      >
        {selected && data && (
          <div className="space-y-5">
            {modalError && <Alert variant="error">{modalError}</Alert>}

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-start">
              <div className="space-y-5">
                <dl className="divide-y divide-border text-sm">
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Court</dt>
                    <dd className="m-0 font-medium text-ink sm:text-right">
                      {selected.primary.court_name} ({selected.primary.court_type})
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Schedule</dt>
                    <dd className="m-0 font-medium text-ink tabular-nums sm:text-right">
                      {formatMergedRanges(selected.items, data.timezone)}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Player</dt>
                    <dd className="m-0 font-medium text-ink sm:text-right">
                      {selected.primary.booker_name ?? 'Unknown'}
                      {selected.primary.booker_email ? ` (${selected.primary.booker_email})` : ''}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="font-semibold text-ink">Total due</dt>
                    <dd className="m-0 font-display text-lg font-bold text-brand tabular-nums sm:text-right">
                      {data.currency} {selected.totalPrice}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Reference</dt>
                    <dd className="m-0 font-medium text-ink sm:text-right">
                      {selected.primary.payment_reference ?? 'None provided'}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Deadline</dt>
                    <dd className="m-0 text-ink-secondary tabular-nums sm:text-right">
                      {selected.primary.expires_at
                        ? formatVenueDateTime(selected.primary.expires_at, data.timezone)
                        : '—'}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  className={`${BTN_PRIMARY} w-full`}
                  disabled={submitting}
                  onClick={() => void handleApprove()}
                >
                  {submitting
                    ? 'Processing...'
                    : selected.items.length > 1
                      ? `Approve all ${selected.items.length} blocks`
                      : 'Approve payment'}
                </button>

                <form
                  onSubmit={handleReject}
                  className="space-y-3 border-t border-border pt-4"
                >
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="reject-reason" className={LABEL_CLASS}>
                      Rejection reason <span className="font-normal text-ink-muted">(required)</span>
                    </label>
                    <textarea
                      id="reject-reason"
                      rows={3}
                      maxLength={500}
                      className={TEXTAREA_CLASS}
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      disabled={submitting}
                      placeholder="e.g. Amount does not match booking total or image is unreadable."
                    />
                  </div>
                  <button type="submit" className={`${BTN_DANGER} w-full`} disabled={submitting}>
                    {submitting
                      ? 'Processing...'
                      : selected.items.length > 1
                        ? `Reject all ${selected.items.length} blocks`
                        : 'Reject payment'}
                  </button>
                </form>
              </div>

              <div className="flex min-h-[240px] items-center justify-center rounded-xl border border-border bg-surface-subtle p-3">
                {proofLoading && (
                  <p className="m-0 text-sm text-ink-muted">Loading proof image...</p>
                )}
                {proofError && <Alert variant="error">{proofError}</Alert>}
                {proofUrl && (
                  <img
                    src={proofUrl}
                    alt={`Payment proof for ${selected.primary.court_name}`}
                    className="max-h-[480px] w-full rounded-lg object-contain"
                  />
                )}
              </div>
            </div>

            <BookingHistoryPanel
              bookingId={selected.primary.id}
              refreshKey={historyRefreshKey}
              embedded
            />
          </div>
        )}
      </Modal>
    </section>
  );
}
