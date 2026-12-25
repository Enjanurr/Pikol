import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { Alert } from '../../components/Alert';
import { BookingHistoryPanel } from '../../components/BookingHistoryPanel';
import { RefreshIcon } from '../../components/Icons';
import { Modal } from '../../components/Modal';
import { StatusBadge } from '../../components/StatusBadge';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import {
  approveOwnerBooking,
  fetchOwnerPayments,
  fetchOwnerProofBlob,
  formatMergedRanges,
  formatVenueDateTime,
  groupBookingsByGroupId,
  rejectOwnerBooking,
  type GroupedBookings,
  type OwnerPaymentItemView,
  type OwnerPaymentsResponse,
  type OwnerPaymentTab,
} from '../../lib/booking-api';
import {
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD_CLASS,
  CONTROL_CLASS,
  LABEL_CLASS,
  TEXTAREA_CLASS,
} from '../../lib/ui';
import { fetchManagedVenues, type ManagedVenue } from '../../lib/venue-api';

const TABS: ReadonlyArray<{ id: OwnerPaymentTab; label: string; emptyTitle: string; emptyBody: string }> = [
  {
    id: 'needs_review',
    label: 'Needs review',
    emptyTitle: 'All caught up',
    emptyBody: 'No payment proofs are waiting for review right now.',
  },
  {
    id: 'approved',
    label: 'Approved',
    emptyTitle: 'All caught up',
    emptyBody: 'No approved payment reviews yet.',
  },
  {
    id: 'rejected',
    label: 'Rejected',
    emptyTitle: 'All caught up',
    emptyBody: 'No rejected payment proofs yet.',
  },
  {
    id: 'expired',
    label: 'Expired',
    emptyTitle: 'All caught up',
    emptyBody: 'No expired payment review windows.',
  },
];

const MAX_REASON_LENGTH = 500;

function formatTimeLeft(expiresAtIso: string | null, serverNowMs: number): string {
  if (!expiresAtIso) return '—';
  const remainingMs = Date.parse(expiresAtIso) - serverNowMs;
  if (remainingMs <= 0) return 'Expired';
  const totalSec = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, '0')}m left`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s left`;
  return `${secs}s left`;
}

export function OwnerPaymentsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [venues, setVenues] = useState<ManagedVenue[]>([]);
  const [venueFilter, setVenueFilter] = useState('');
  const [activeTab, setActiveTab] = useState<OwnerPaymentTab>('needs_review');
  const [data, setData] = useState<OwnerPaymentsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());

  // Deduplicated proof thumbnail cache (object URLs revoked on unmount)
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [thumbErrors, setThumbErrors] = useState<Record<string, boolean>>({});
  const thumbCacheRef = useRef<Map<string, string>>(new Map());
  const thumbInflightRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);

  // Modals
  const [viewGroup, setViewGroup] = useState<GroupedBookings<OwnerPaymentItemView> | null>(null);
  const [viewProofUrl, setViewProofUrl] = useState<string | null>(null);
  const [viewProofLoading, setViewProofLoading] = useState(false);
  const [viewProofError, setViewProofError] = useState<string | null>(null);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);

  const [approveTarget, setApproveTarget] = useState<GroupedBookings<OwnerPaymentItemView> | null>(
    null,
  );
  const [rejectTarget, setRejectTarget] = useState<GroupedBookings<OwnerPaymentItemView> | null>(
    null,
  );
  const [rejectReason, setRejectReason] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    const cache = thumbCacheRef.current;
    return () => {
      mountedRef.current = false;
      for (const url of cache.values()) {
        URL.revokeObjectURL(url);
      }
      cache.clear();
    };
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    void fetchManagedVenues()
      .then((list) => {
        if (active) setVenues(list);
      })
      .catch(() => {
        // Non-blocking; payment list surfaces its own errors.
      });
    return () => {
      active = false;
    };
  }, [isAdmin]);

  const loadQueue = useCallback(
    async (opts?: { silent?: boolean; tab?: OwnerPaymentTab; venueId?: string }) => {
      const targetTab = opts?.tab ?? activeTab;
      const targetVenue = opts?.venueId ?? venueFilter;
      const seq = ++reqSeqRef.current;

      if (!opts?.silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await fetchOwnerPayments({
          tab: targetTab,
          venue_id: isAdmin && targetVenue ? targetVenue : undefined,
          limit: 50,
        });
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        setData(res);
        setServerOffsetMs(Date.parse(res.server_now) - Date.now());
        setNowMs(Date.now());
      } catch (err) {
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        setError(err instanceof ApiError ? err.message : 'Unable to load payment reviews.');
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current && !opts?.silent) {
          setLoading(false);
        }
      }
    },
    [activeTab, isAdmin, venueFilter],
  );

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  // Silent refresh on window focus / tab visibility regain
  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadQueue({ silent: true });
      }
    };
    window.addEventListener('focus', refreshIfVisible);
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      window.removeEventListener('focus', refreshIfVisible);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [loadQueue]);

  // Live countdown ticker while viewing Needs review
  useEffect(() => {
    if (activeTab !== 'needs_review') return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeTab]);

  const ensureProofThumbnail = useCallback(async (bookingId: string): Promise<string | null> => {
    const cached = thumbCacheRef.current.get(bookingId);
    if (cached) return cached;
    if (thumbInflightRef.current.has(bookingId)) return null;

    thumbInflightRef.current.add(bookingId);
    try {
      const blob = await fetchOwnerProofBlob(bookingId);
      const url = URL.createObjectURL(blob);
      if (!mountedRef.current) {
        URL.revokeObjectURL(url);
        return null;
      }
      thumbCacheRef.current.set(bookingId, url);
      setThumbs((prev) => ({ ...prev, [bookingId]: url }));
      setThumbErrors((prev) => {
        if (!prev[bookingId]) return prev;
        const next = { ...prev };
        delete next[bookingId];
        return next;
      });
      return url;
    } catch {
      if (mountedRef.current) {
        setThumbErrors((prev) => ({ ...prev, [bookingId]: true }));
      }
      return null;
    } finally {
      thumbInflightRef.current.delete(bookingId);
    }
  }, []);

  const groups = data ? groupBookingsByGroupId(data.bookings) : [];

  // Load thumbnails once per visible group primary booking
  useEffect(() => {
    if (!data) return;
    for (const group of groupBookingsByGroupId(data.bookings)) {
      const id = group.primary.id;
      if (!thumbCacheRef.current.has(id) && !thumbInflightRef.current.has(id)) {
        void ensureProofThumbnail(id);
      }
    }
  }, [data, ensureProofThumbnail]);

  // Load proof image for large modal view
  useEffect(() => {
    if (!viewGroup) {
      setViewProofUrl(null);
      setViewProofError(null);
      setViewProofLoading(false);
      return;
    }

    const id = viewGroup.primary.id;
    const cached = thumbCacheRef.current.get(id);
    if (cached) {
      setViewProofUrl(cached);
      setViewProofError(null);
      setViewProofLoading(false);
      setHistoryRefreshKey((prev) => prev + 1);
      return;
    }

    let cancelled = false;
    setViewProofLoading(true);
    setViewProofError(null);
    setViewProofUrl(null);

    void fetchOwnerProofBlob(id)
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        if (!mountedRef.current) {
          URL.revokeObjectURL(url);
          return;
        }
        thumbCacheRef.current.set(id, url);
        setThumbs((prev) => ({ ...prev, [id]: url }));
        if (!cancelled) {
          setViewProofUrl(url);
          setHistoryRefreshKey((prev) => prev + 1);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setViewProofError(
            err instanceof ApiError ? err.message : 'Unable to load payment proof image.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setViewProofLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [viewGroup]);

  const handleActionError = useCallback(
    async (err: unknown, fallback: string, onCloseModal: () => void) => {
      if (err instanceof ApiError) {
        if (err.status === 410) {
          setActionError('This payment review window has expired. The list has been refreshed.');
          onCloseModal();
          await loadQueue({ silent: true });
          return;
        }
        if (err.status === 409) {
          setActionError('This payment was already decided. The list has been refreshed.');
          onCloseModal();
          await loadQueue({ silent: true });
          return;
        }
        if (err.status === 404) {
          setActionError('This booking is no longer available. The list has been refreshed.');
          onCloseModal();
          await loadQueue({ silent: true });
          return;
        }
        setModalError(err.message);
        return;
      }
      setModalError(fallback);
    },
    [loadQueue],
  );

  const handleConfirmApprove = async () => {
    if (!approveTarget) return;
    setSubmitting(true);
    setModalError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      await approveOwnerBooking(approveTarget.primary.id);
      setActionNotice(
        approveTarget.items.length > 1
          ? `Approved payment for ${approveTarget.primary.court_name} (${approveTarget.items.length} split blocks). Status is now Confirmed.`
          : `Approved payment for ${approveTarget.primary.court_name}. Status is now Confirmed.`,
      );
      setApproveTarget(null);
      setViewGroup(null);
      await loadQueue({ silent: true });
    } catch (err) {
      await handleActionError(err, 'Unable to approve payment.', () => {
        setApproveTarget(null);
        setViewGroup(null);
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmReject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!rejectTarget) return;
    const trimmed = rejectReason.trim();
    if (trimmed.length === 0) {
      setModalError('Enter a reason before rejecting this payment.');
      return;
    }

    setSubmitting(true);
    setModalError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      await rejectOwnerBooking(rejectTarget.primary.id, trimmed);
      setActionNotice(
        rejectTarget.items.length > 1
          ? `Rejected payment for ${rejectTarget.primary.court_name} (${rejectTarget.items.length} split blocks). Slots are open again.`
          : `Rejected payment for ${rejectTarget.primary.court_name}. The slot is open again.`,
      );
      setRejectTarget(null);
      setRejectReason('');
      setViewGroup(null);
      await loadQueue({ silent: true });
    } catch (err) {
      await handleActionError(err, 'Unable to reject payment.', () => {
        setRejectTarget(null);
        setRejectReason('');
        setViewGroup(null);
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx = idx;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = TABS.length - 1;
    else return;

    event.preventDefault();
    const nextTab = TABS[nextIdx].id;
    setActiveTab(nextTab);
    setActionError(null);
    setActionNotice(null);
    const target = document.getElementById(`payments-tab-${nextTab}`);
    target?.focus();
  };

  const currentTabMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0];
  const counts = data?.counts ?? { needs_review: 0, approved: 0, rejected: 0, expired: 0 };
  const serverNowMs = nowMs + serverOffsetMs;
  const isNeedsReviewTab = activeTab === 'needs_review';

  const openViewModal = (group: GroupedBookings<OwnerPaymentItemView>) => {
    setModalError(null);
    setActionError(null);
    setActionNotice(null);
    setViewGroup(group);
  };

  const openApproveModal = (group: GroupedBookings<OwnerPaymentItemView>) => {
    setModalError(null);
    setActionError(null);
    setActionNotice(null);
    setApproveTarget(group);
  };

  const openRejectModal = (group: GroupedBookings<OwnerPaymentItemView>) => {
    setModalError(null);
    setActionError(null);
    setActionNotice(null);
    setRejectReason('');
    setRejectTarget(group);
  };

  const renderThumbnail = (group: GroupedBookings<OwnerPaymentItemView>) => {
    const id = group.primary.id;
    const url = thumbs[id];
    const failed = thumbErrors[id];
    const label = `View payment proof for ${group.primary.booker_name ?? 'Player'}, ${group.primary.court_name}`;

    return (
      <button
        type="button"
        onClick={() => openViewModal(group)}
        aria-label={label}
        className="group relative flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-surface-subtle transition-colors hover:border-brand focus:outline-none focus:ring-2 focus:ring-brand/40 cursor-pointer"
      >
        {url ? (
          <img
            src={url}
            alt=""
            className="h-full w-full object-cover transition-transform group-hover:scale-105"
          />
        ) : failed ? (
          <span className="px-1 text-center text-[10px] font-medium text-ink-muted">No preview</span>
        ) : (
          <span className="text-[10px] font-medium text-ink-muted">Loading...</span>
        )}
      </button>
    );
  };

  const renderItemActions = (group: GroupedBookings<OwnerPaymentItemView>, compact = false) => {
    if (!isNeedsReviewTab) {
      return (
        <button
          type="button"
          className={`${BTN_SECONDARY} ${compact ? 'min-h-[44px] px-3 text-xs' : 'w-full'}`}
          disabled={submitting}
          onClick={() => openViewModal(group)}
        >
          View proof
        </button>
      );
    }

    return (
      <div className={compact ? 'flex flex-wrap items-center justify-end gap-1.5' : 'grid grid-cols-3 gap-2'}>
        <button
          type="button"
          className={`${BTN_PRIMARY} min-h-[44px] px-3 text-xs`}
          disabled={submitting}
          onClick={() => openApproveModal(group)}
        >
          Approve
        </button>
        <button
          type="button"
          className={`${BTN_DANGER} min-h-[44px] px-3 text-xs`}
          disabled={submitting}
          onClick={() => openRejectModal(group)}
        >
          Reject
        </button>
        <button
          type="button"
          className={`${BTN_SECONDARY} min-h-[44px] px-3 text-xs`}
          disabled={submitting}
          onClick={() => openViewModal(group)}
        >
          View proof
        </button>
      </div>
    );
  };

  return (
    <section className="space-y-5">
      <div className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="m-0 text-2xl font-bold text-ink sm:text-3xl">Payment review</h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            {isNeedsReviewTab
              ? 'Oldest review deadlines appear first. Review proof images before confirming bookings.'
              : 'Read-only history of payment proofs. Approved bookings keep status Confirmed.'}
          </p>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          {isAdmin && venues.length > 0 && (
            <div className="flex flex-col gap-1">
              <label htmlFor="payments-venue" className={LABEL_CLASS}>
                Venue
              </label>
              <select
                id="payments-venue"
                className={CONTROL_CLASS}
                value={venueFilter}
                onChange={(e) => {
                  setVenueFilter(e.target.value);
                  setActionError(null);
                  setActionNotice(null);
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

          <button
            type="button"
            className={`${BTN_SECONDARY} w-full sm:w-auto`}
            onClick={() => void loadQueue()}
            disabled={loading || submitting}
          >
            <RefreshIcon />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Payment review status filters"
        className="flex gap-1.5 overflow-x-auto pb-1"
      >
        {TABS.map((tab, idx) => {
          const isSelected = activeTab === tab.id;
          const count = counts[tab.id];
          return (
            <button
              key={tab.id}
              id={`payments-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls="payments-tabpanel"
              tabIndex={isSelected ? 0 : -1}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              onClick={() => {
                setActiveTab(tab.id);
                setActionError(null);
                setActionNotice(null);
              }}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-lg border px-3.5 text-sm font-semibold transition-colors cursor-pointer ${
                isSelected
                  ? 'border-brand bg-brand text-white'
                  : 'border-border bg-white text-ink-secondary hover:bg-surface-subtle hover:text-ink'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`inline-flex min-w-[22px] items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-bold tabular-nums ${
                  isSelected ? 'bg-white/20 text-white' : 'bg-surface-subtle text-ink'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {error && <Alert variant="error">{error}</Alert>}
      {actionNotice && <Alert variant="success">{actionNotice}</Alert>}
      {actionError && <Alert variant="error">{actionError}</Alert>}

      <div
        id="payments-tabpanel"
        role="tabpanel"
        aria-labelledby={`payments-tab-${activeTab}`}
      >
        {loading ? (
          <div className={`${CARD_CLASS} p-8 text-center`} aria-busy="true">
            <p className="m-0 text-sm text-ink-muted">Loading payment reviews...</p>
          </div>
        ) : groups.length === 0 ? (
          <div className={`${CARD_CLASS} p-10 text-center`}>
            <p className="m-0 font-display text-lg font-bold text-ink">
              {currentTabMeta.emptyTitle}
            </p>
            <p className="mt-1.5 text-sm text-ink-muted">{currentTabMeta.emptyBody}</p>
          </div>
        ) : (
          <div className={`${CARD_CLASS} p-4 sm:p-6`}>
            <div className="space-y-3 md:hidden">
              {groups.map((group) => {
                const booking = group.primary;
                const isSplit = group.items.length > 1;
                return (
                  <article
                    key={group.key}
                    className="space-y-3 rounded-xl border border-border bg-surface-subtle/50 p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        {renderThumbnail(group)}
                        <div className="min-w-0">
                          <div className="font-display text-base font-bold text-ink">
                            {booking.court_name}
                          </div>
                          <div className="text-xs text-ink-muted">
                            {booking.booker_name ?? 'Player'}
                            {isAdmin ? ` · ${booking.venue_name}` : ''}
                            {isSplit ? ` · Split (${group.items.length} blocks)` : ''}
                          </div>
                          <div className="mt-1">
                            <StatusBadge status={booking.status} />
                          </div>
                        </div>
                      </div>
                      <div className="font-display text-base font-bold text-brand tabular-nums whitespace-nowrap">
                        {booking.currency} {group.totalPrice}
                      </div>
                    </div>

                    <div className="space-y-1 text-sm text-ink-secondary">
                      <div className="tabular-nums">
                        {formatMergedRanges(group.items, booking.timezone)}
                      </div>
                      <div>Reference: {booking.payment_reference ?? 'None'}</div>
                      <div className="text-xs text-ink-muted tabular-nums">
                        Uploaded: {formatVenueDateTime(booking.proof_submitted_at, booking.timezone)}
                      </div>
                      {isNeedsReviewTab && (
                        <div className="text-xs font-semibold text-amber-800 tabular-nums">
                          {formatTimeLeft(booking.expires_at, serverNowMs)}
                        </div>
                      )}
                      {booking.rejection_reason && (
                        <p className="mt-1.5 mb-0 whitespace-pre-wrap break-words rounded border border-[#f0c5c2] bg-[#fef2f1] px-2.5 py-1.5 text-xs text-[#8f241f]">
                          Rejection reason: {booking.rejection_reason}
                        </p>
                      )}
                    </div>

                    {renderItemActions(group, false)}
                  </article>
                );
              })}
            </div>

            <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
              <table className="w-full min-w-[920px] border-collapse text-sm">
                <thead className="bg-surface-subtle text-left text-xs font-semibold text-ink-secondary">
                  <tr>
                    <th scope="col" className="border-b border-border px-3 py-3">
                      Proof
                    </th>
                    <th scope="col" className="border-b border-border px-3 py-3">
                      Player &amp; court
                    </th>
                    <th scope="col" className="border-b border-border px-3 py-3">
                      Date &amp; time
                    </th>
                    <th scope="col" className="border-b border-border px-3 py-3">
                      Total
                    </th>
                    <th scope="col" className="border-b border-border px-3 py-3">
                      Reference
                    </th>
                    <th scope="col" className="border-b border-border px-3 py-3">
                      Uploaded
                    </th>
                    {isNeedsReviewTab && (
                      <th scope="col" className="border-b border-border px-3 py-3">
                        Time left
                      </th>
                    )}
                    <th scope="col" className="border-b border-border px-3 py-3">
                      Status
                    </th>
                    <th scope="col" className="border-b border-border px-3 py-3 text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/80">
                  {groups.map((group) => {
                    const booking = group.primary;
                    const isSplit = group.items.length > 1;
                    return (
                      <tr key={group.key} className="align-top hover:bg-surface-subtle/50">
                        <td className="px-3 py-3">{renderThumbnail(group)}</td>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-ink">
                            {booking.booker_name ?? 'Player'}
                          </div>
                          <div className="text-xs text-ink-secondary">{booking.court_name}</div>
                          {isAdmin && (
                            <div className="text-xs text-ink-muted">{booking.venue_name}</div>
                          )}
                          {isSplit && (
                            <div className="text-xs font-medium text-brand">
                              Split ({group.items.length} blocks)
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-ink-secondary tabular-nums whitespace-nowrap">
                          {formatMergedRanges(group.items, booking.timezone)}
                        </td>
                        <td className="px-3 py-3 font-semibold text-ink tabular-nums whitespace-nowrap">
                          {booking.currency} {group.totalPrice}
                        </td>
                        <td className="px-3 py-3 text-ink-secondary">
                          {booking.payment_reference ?? '—'}
                        </td>
                        <td className="px-3 py-3 text-xs text-ink-muted tabular-nums whitespace-nowrap">
                          {formatVenueDateTime(booking.proof_submitted_at, booking.timezone)}
                        </td>
                        {isNeedsReviewTab && (
                          <td className="px-3 py-3 text-xs font-semibold text-amber-800 tabular-nums whitespace-nowrap">
                            {formatTimeLeft(booking.expires_at, serverNowMs)}
                          </td>
                        )}
                        <td className="px-3 py-3">
                          <StatusBadge status={booking.status} />
                          {booking.rejection_reason && (
                            <p className="mt-1.5 mb-0 max-w-[200px] whitespace-pre-wrap break-words text-xs text-[#8f241f]">
                              {booking.rejection_reason}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right">
                          {renderItemActions(group, true)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Large proof & History modal */}
      <Modal
        open={Boolean(viewGroup)}
        title="Payment proof"
        subtitle={
          viewGroup
            ? `${viewGroup.primary.court_name} — ${viewGroup.primary.booker_name ?? 'Player'}${viewGroup.items.length > 1 ? ` (Split: ${viewGroup.items.length} blocks)` : ''}`
            : undefined
        }
        size="xl"
        busy={submitting}
        onClose={() => setViewGroup(null)}
      >
        {viewGroup && (
          <div className="space-y-5">
            {modalError && <Alert variant="error">{modalError}</Alert>}

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-start">
              <div className="space-y-4">
                <dl className="divide-y divide-border text-sm">
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Status</dt>
                    <dd className="m-0 sm:text-right">
                      <StatusBadge status={viewGroup.primary.status} />
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Court</dt>
                    <dd className="m-0 font-medium text-ink sm:text-right">
                      {viewGroup.primary.court_name} ({viewGroup.primary.court_type})
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Schedule</dt>
                    <dd className="m-0 font-medium text-ink tabular-nums sm:text-right">
                      {formatMergedRanges(viewGroup.items, viewGroup.primary.timezone)}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Player</dt>
                    <dd className="m-0 font-medium text-ink sm:text-right">
                      {viewGroup.primary.booker_name ?? 'Player'}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="font-semibold text-ink">Total</dt>
                    <dd className="m-0 font-display text-lg font-bold text-brand tabular-nums sm:text-right">
                      {viewGroup.primary.currency} {viewGroup.totalPrice}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Reference</dt>
                    <dd className="m-0 font-medium text-ink sm:text-right">
                      {viewGroup.primary.payment_reference ?? 'None provided'}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-ink-muted">Uploaded</dt>
                    <dd className="m-0 text-ink-secondary tabular-nums sm:text-right">
                      {formatVenueDateTime(
                        viewGroup.primary.proof_submitted_at,
                        viewGroup.primary.timezone,
                      )}
                    </dd>
                  </div>
                  {viewGroup.primary.expires_at && isNeedsReviewTab && (
                    <div className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:justify-between sm:gap-4">
                      <dt className="text-ink-muted">Time left</dt>
                      <dd className="m-0 font-semibold text-amber-800 tabular-nums sm:text-right">
                        {formatTimeLeft(viewGroup.primary.expires_at, serverNowMs)}
                      </dd>
                    </div>
                  )}
                  {viewGroup.primary.rejection_reason && (
                    <div className="flex flex-col gap-1 py-2.5">
                      <dt className="text-ink-muted">Rejection reason</dt>
                      <dd className="m-0 whitespace-pre-wrap break-words rounded border border-[#f0c5c2] bg-[#fef2f1] px-2.5 py-1.5 text-xs text-[#8f241f]">
                        {viewGroup.primary.rejection_reason}
                      </dd>
                    </div>
                  )}
                </dl>

                {isNeedsReviewTab && (
                  <div className="grid grid-cols-2 gap-2 pt-2">
                    <button
                      type="button"
                      className={BTN_PRIMARY}
                      disabled={submitting}
                      onClick={() => openApproveModal(viewGroup)}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className={BTN_DANGER}
                      disabled={submitting}
                      onClick={() => openRejectModal(viewGroup)}
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>

              <div className="flex min-h-[240px] items-center justify-center rounded-xl border border-border bg-surface-subtle p-3">
                {viewProofLoading && (
                  <p className="m-0 text-sm text-ink-muted">Loading proof image...</p>
                )}
                {viewProofError && <Alert variant="error">{viewProofError}</Alert>}
                {viewProofUrl && (
                  <img
                    src={viewProofUrl}
                    alt={`Payment proof for ${viewGroup.primary.court_name}`}
                    className="max-h-[480px] w-full rounded-lg object-contain"
                  />
                )}
              </div>
            </div>

            <BookingHistoryPanel
              bookingId={viewGroup.primary.id}
              refreshKey={historyRefreshKey}
              embedded
            />
          </div>
        )}
      </Modal>

      {/* Approve confirmation modal */}
      <Modal
        open={Boolean(approveTarget)}
        title="Approve payment?"
        subtitle={
          approveTarget
            ? approveTarget.items.length > 1
              ? `This confirms all ${approveTarget.items.length} split blocks and marks them Reserved on the availability grid.`
              : 'This confirms the booking and marks the slot Reserved on the availability grid.'
            : undefined
        }
        busy={submitting}
        onClose={() => setApproveTarget(null)}
      >
        {approveTarget && (
          <div className="space-y-4">
            {modalError && <Alert variant="error">{modalError}</Alert>}
            <dl className="divide-y divide-border text-sm">
              <div className="flex justify-between gap-4 py-2">
                <dt className="text-ink-muted">Player</dt>
                <dd className="m-0 font-medium text-ink">
                  {approveTarget.primary.booker_name ?? 'Player'}
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-2">
                <dt className="text-ink-muted">Court</dt>
                <dd className="m-0 font-medium text-ink">{approveTarget.primary.court_name}</dd>
              </div>
              <div className="flex justify-between gap-4 py-2">
                <dt className="text-ink-muted">Date &amp; time</dt>
                <dd className="m-0 text-right font-medium text-ink tabular-nums">
                  {formatMergedRanges(approveTarget.items, approveTarget.primary.timezone)}
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-2">
                <dt className="font-semibold text-ink">Total</dt>
                <dd className="m-0 font-bold text-brand tabular-nums">
                  {approveTarget.primary.currency} {approveTarget.totalPrice}
                </dd>
              </div>
            </dl>
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                className={BTN_SECONDARY}
                disabled={submitting}
                onClick={() => setApproveTarget(null)}
              >
                Back
              </button>
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={submitting}
                onClick={() => void handleConfirmApprove()}
              >
                {submitting ? 'Approving...' : 'Confirm approve'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Reject reason modal */}
      <Modal
        open={Boolean(rejectTarget)}
        title="Reject payment proof"
        subtitle={
          rejectTarget
            ? rejectTarget.items.length > 1
              ? `This cancels all ${rejectTarget.items.length} split blocks and reopens the court slots.`
              : 'This cancels the booking and reopens the court slot.'
            : undefined
        }
        busy={submitting}
        onClose={() => {
          setRejectTarget(null);
          setRejectReason('');
        }}
      >
        {rejectTarget && (
          <form onSubmit={(e) => void handleConfirmReject(e)} className="space-y-4">
            {modalError && <Alert variant="error">{modalError}</Alert>}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor="reject-payment-reason" className={LABEL_CLASS}>
                  Rejection reason <span className="font-normal text-ink-muted">(required)</span>
                </label>
                <span className="text-xs text-ink-muted tabular-nums">
                  {rejectReason.length}/{MAX_REASON_LENGTH}
                </span>
              </div>
              <textarea
                id="reject-payment-reason"
                rows={3}
                maxLength={MAX_REASON_LENGTH}
                className={TEXTAREA_CLASS}
                value={rejectReason}
                onChange={(e) => {
                  setRejectReason(e.target.value);
                  if (modalError) setModalError(null);
                }}
                disabled={submitting}
                placeholder="e.g. Amount does not match booking total or image is unreadable."
                required
              />
            </div>
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                className={BTN_SECONDARY}
                disabled={submitting}
                onClick={() => {
                  setRejectTarget(null);
                  setRejectReason('');
                }}
              >
                Back
              </button>
              <button
                type="submit"
                className={BTN_DANGER}
                disabled={submitting || rejectReason.trim().length === 0}
              >
                {submitting ? 'Rejecting...' : 'Confirm reject'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </section>
  );
}
