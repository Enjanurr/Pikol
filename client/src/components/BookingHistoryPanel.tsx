import { useCallback, useEffect, useState } from 'react';
import { Alert } from './Alert';
import { ApiError } from '../lib/api-client';
import {
  fetchBookingHistory,
  formatVenueDateTime,
  type AuditActorRole,
  type BookingAuditAction,
  type BookingHistoryResponse,
  type BookingStatus,
} from '../lib/booking-api';
import { BTN_SECONDARY, CARD_CLASS } from '../lib/ui';

export interface BookingHistoryPanelProps {
  bookingId: string;
  refreshKey?: number;
  title?: string;
  embedded?: boolean;
}

const ACTION_LABELS: Record<BookingAuditAction, string> = {
  CREATED: 'Booking created',
  PROOF_UPLOADED: 'Payment proof uploaded',
  APPROVED: 'Payment approved',
  REJECTED: 'Payment rejected',
  EXPIRED: 'Hold expired',
  CANCELLED: 'Booking cancelled',
  NO_SHOW: 'Marked no-show',
  COMPLETED: 'Booking completed',
  PROOF_VIEWED: 'Payment proof viewed',
};

const ACTOR_LABELS: Record<AuditActorRole, string> = {
  BOOKER: 'Booker',
  OWNER: 'Owner',
  ADMIN: 'Admin',
  SYSTEM: 'System',
};

const ACTOR_STYLES: Record<AuditActorRole, string> = {
  BOOKER: 'border-[#bdd9f3] bg-[#edf6ff] text-[#124b80]',
  OWNER: 'border-[#c2e4d3] bg-brand-soft text-brand',
  ADMIN: 'border-[#d6ccf7] bg-[#f4f0ff] text-[#4c2f96]',
  SYSTEM: 'border-border bg-surface-subtle text-ink-secondary',
};

const STATUS_LABELS: Record<BookingStatus, string> = {
  PENDING: 'Pending',
  CONFIRMED: 'Confirmed',
  COMPLETED: 'Completed',
  NO_SHOW: 'No-show',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
};

export function BookingHistoryPanel({
  bookingId,
  refreshKey = 0,
  title = 'History',
  embedded = false,
}: BookingHistoryPanelProps) {
  const [data, setData] = useState<BookingHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchBookingHistory(bookingId);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load booking history.');
    } finally {
      setLoading(false);
    }
  }, [bookingId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const content = (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-base font-semibold text-ink">{title}</h2>
        {data && (
          <span className="text-xs text-ink-muted">{data.timezone}</span>
        )}
      </div>

      {loading ? (
        <p className="m-0 text-sm text-ink-muted" aria-busy="true">
          Loading history...
        </p>
      ) : error ? (
        <div className="space-y-2.5">
          <Alert variant="error">{error}</Alert>
          <button type="button" className={BTN_SECONDARY} onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : !data || data.entries.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border-strong bg-surface-subtle p-4 text-center">
          <p className="m-0 text-sm text-ink-muted">No history recorded</p>
        </div>
      ) : (
        <ol className="m-0 list-none space-y-2.5 p-0">
          {data.entries.map((entry) => {
            const transitionText =
              entry.from_status === null
                ? `Created as ${STATUS_LABELS[entry.to_status]}`
                : entry.from_status === entry.to_status
                  ? STATUS_LABELS[entry.to_status]
                  : `${STATUS_LABELS[entry.from_status]} → ${STATUS_LABELS[entry.to_status]}`;

            return (
              <li
                key={entry.id}
                className="rounded-lg border border-border bg-surface-subtle/60 px-3.5 py-2.5 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink">{ACTION_LABELS[entry.action]}</span>
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${ACTOR_STYLES[entry.actor_role]}`}
                    >
                      {ACTOR_LABELS[entry.actor_role]}
                    </span>
                  </div>
                  <time
                    dateTime={entry.created_at}
                    className="text-xs text-ink-muted tabular-nums"
                  >
                    {formatVenueDateTime(entry.created_at, data.timezone)}
                  </time>
                </div>

                <div className="mt-1 text-xs text-ink-secondary">{transitionText}</div>

                {entry.reason && (
                  <p className="mt-1.5 mb-0 whitespace-pre-wrap break-words rounded border border-border bg-white px-2.5 py-1.5 text-xs text-ink">
                    {entry.reason}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );

  if (embedded) {
    return <div className="border-t border-border pt-5">{content}</div>;
  }

  return <section className={`${CARD_CLASS} p-5 sm:p-6`}>{content}</section>;
}
