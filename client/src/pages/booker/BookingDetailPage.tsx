import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Alert } from '../../components/Alert';
import { ClockIcon } from '../../components/Icons';
import { StatusBadge } from '../../components/StatusBadge';
import { useAuth } from '../../context/AuthContext';
import { ApiError } from '../../lib/api-client';
import {
  cancelBooking,
  fetchBookingById,
  formatMergedRanges,
  formatVenueDateTime,
  formatVenueRange,
  getVenueDateForIso,
  uploadBookingProof,
  type BookingDetailResponse,
  type SafeBookingView,
} from '../../lib/booking-api';
import {
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD_CLASS,
  CONTROL_CLASS,
  LABEL_CLASS,
} from '../../lib/ui';

const ALLOWED_PROOF_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_PROOF_BYTES = 5 * 1024 * 1024;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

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
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [confirmUpload, setConfirmUpload] = useState(false);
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
      setError(err instanceof ApiError ? err.message : 'Unable to load this booking.');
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

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0] ?? null;
    setUploadError(null);
    setUploadNotice(null);
    setConfirmUpload(false);
    if (!picked) {
      setFile(null);
      return;
    }
    if (!ALLOWED_PROOF_TYPES.has(picked.type)) {
      event.target.value = '';
      setFile(null);
      setUploadError('Invalid file type. Choose a JPEG, PNG, or WebP image.');
      return;
    }
    if (picked.size === 0) {
      event.target.value = '';
      setFile(null);
      setUploadError('Selected image file is empty.');
      return;
    }
    if (picked.size > MAX_PROOF_BYTES) {
      event.target.value = '';
      setFile(null);
      setUploadError('Payment proof image must be 5 MB or smaller.');
      return;
    }
    setFile(picked);
  };

  const handleUploadSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail || !file) {
      setUploadError('Choose a JPEG, PNG, or WebP payment proof image before uploading.');
      return;
    }
    setUploadError(null);
    setConfirmUpload(true);
  };

  const handleConfirmUpload = async () => {
    if (!detail || !file) {
      setUploadError('Choose a JPEG, PNG, or WebP payment proof image before uploading.');
      return;
    }

    setUploading(true);
    setUploadError(null);
    setUploadNotice(null);
    try {
      const res = await uploadBookingProof(detail.booking.id, file, reference);
      const updatedBookings =
        res.bookings && res.bookings.length > 0 ? res.bookings : [res.booking];
      setDetail({
        ...detail,
        booking: res.booking,
        bookings: updatedBookings,
        server_now: res.server_now,
      });
      setServerOffsetMs(Date.parse(res.server_now) - Date.now());
      setFile(null);
      setConfirmUpload(false);
      setUploadNotice('Payment proof uploaded. Your booking is now awaiting staff review.');
    } catch (err) {
      setConfirmUpload(false);
      if (err instanceof ApiError) {
        setUploadError(err.message);
        if (err.status === 409 || err.status === 410) {
          await load();
        }
      } else {
        setUploadError('Unable to upload payment proof. Try again in a moment.');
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
      setCancelNotice('Booking cancelled. The court slot is open again.');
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
      <section className={`${CARD_CLASS} mx-auto max-w-2xl p-6 sm:p-8`} aria-busy="true">
        <p className="m-0 text-sm text-ink-muted">Loading booking details...</p>
      </section>
    );
  }

  if (error || !detail) {
    return (
      <section className={`${CARD_CLASS} mx-auto max-w-lg p-6 sm:p-8`} role="alert">
        <h1 className="m-0 text-2xl font-bold text-ink">Booking unavailable</h1>
        <p className="mt-2 text-sm text-ink-muted">{error ?? 'We could not find that booking.'}</p>
        <div className="mt-5">
          <Link className={BTN_SECONDARY} to="/my-bookings">
            View my bookings
          </Link>
        </div>
      </section>
    );
  }

  const { booking, timezone, currency } = detail;
  const groupBookings: SafeBookingView[] =
    detail.bookings && detail.bookings.length > 0 ? detail.bookings : [booking];
  const isGrouped = groupBookings.length > 1;
  const displayTotalPrice =
    detail.group_total_price ?? groupBookings.reduce((sum, b) => sum + b.total_price, 0);
  const displayTotalHours =
    detail.group_total_hours ??
    groupBookings.reduce(
      (sum, b) => sum + Math.max(0, (Date.parse(b.end_at) - Date.parse(b.start_at)) / 3_600_000),
      0,
    );
  const distinctStatuses = new Set(groupBookings.map((b) => b.status));
  const serverNowEstimateMs = nowMs + serverOffsetMs;
  const remainingMs = booking.expires_at
    ? Math.max(0, Date.parse(booking.expires_at) - serverNowEstimateMs)
    : 0;
  const holdExpired =
    booking.status === 'EXPIRED' || (booking.status === 'PENDING' && remainingMs === 0);
  const effectiveStatus = holdExpired ? 'EXPIRED' : booking.status;

  return (
    <section className={`${CARD_CLASS} mx-auto max-w-2xl overflow-hidden`}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4 sm:px-7 sm:py-5">
        <h1 className="m-0 text-2xl font-bold text-ink">Booking status</h1>
        <StatusBadge status={effectiveStatus} />
      </div>

      <div className="space-y-5 p-5 sm:p-7">
        {uploadNotice && <Alert variant="success">{uploadNotice}</Alert>}
        {uploadError && <Alert variant="error">{uploadError}</Alert>}
        {cancelNotice && <Alert variant="success">{cancelNotice}</Alert>}
        {cancelError && <Alert variant="error">{cancelError}</Alert>}
        {booking.status === 'CANCELLED' && booking.rejection_reason && (
          <Alert variant="error">
            <strong>Payment proof rejected:</strong> {booking.rejection_reason}
          </Alert>
        )}

        {booking.status === 'PENDING' && !booking.proof_submitted && !holdExpired && (
          <div className="rounded-xl border border-[#f2d58b] bg-[#fff9e8] p-5 text-center">
            <div className="inline-flex items-center gap-1.5 text-sm font-medium text-[#7c4d00]">
              <ClockIcon className="h-4 w-4" />
              <span>Time left to upload payment proof</span>
            </div>
            <div className="mt-1 font-display text-4xl font-bold tracking-tight text-[#5c3900] tabular-nums">
              {formatCountdown(remainingMs)}
            </div>
          </div>
        )}

        {booking.status === 'PENDING' && !booking.proof_submitted && !holdExpired && booking.payment_instructions && (
          <Alert variant="info">
            <strong className="block font-semibold">Payment instructions</strong>
            <span className="mt-1 block whitespace-pre-wrap">{booking.payment_instructions}</span>
          </Alert>
        )}

        {booking.status === 'PENDING' && booking.proof_submitted && !holdExpired && (
          <Alert variant="info">
            <strong>Awaiting review.</strong> Payment proof was uploaded and cannot be replaced.
            {booking.expires_at && (
              <> Review deadline: {formatVenueDateTime(booking.expires_at, timezone)}.</>
            )}
          </Alert>
        )}

        {holdExpired && (
          <Alert variant="warning">
            <strong>Hold expired.</strong> This slot is open again on the availability grid.
          </Alert>
        )}

        <dl className="divide-y divide-border text-sm">
          <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <dt className="text-ink-muted">Venue</dt>
            <dd className="m-0 font-medium text-ink sm:text-right">
              {booking.venue_name}
              {booking.venue_location ? ` (${booking.venue_location})` : ''}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <dt className="text-ink-muted">Court</dt>
            <dd className="m-0 font-medium text-ink sm:text-right">
              {booking.court_name} ({booking.court_type})
            </dd>
          </div>
          <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <dt className="text-ink-muted">Schedule</dt>
            <dd className="m-0 font-medium text-ink tabular-nums sm:text-right">
              {isGrouped
                ? formatMergedRanges(groupBookings, timezone)
                : formatVenueRange(booking.start_at, booking.end_at, timezone)}
            </dd>
          </div>
          {isGrouped && (
            <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <dt className="text-ink-muted">Blocks ({groupBookings.length})</dt>
              <dd className="m-0 space-y-1.5 sm:text-right">
                {groupBookings.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-xs sm:justify-end"
                  >
                    <span className="text-ink-secondary tabular-nums">
                      {formatVenueRange(item.start_at, item.end_at, timezone)} · {currency}{' '}
                      {item.total_price}
                    </span>
                    {distinctStatuses.size > 1 && <StatusBadge status={item.status} />}
                  </div>
                ))}
              </dd>
            </div>
          )}
          <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <dt className="text-ink-muted">Duration</dt>
            <dd className="m-0 font-medium text-ink tabular-nums sm:text-right">
              {displayTotalHours} {displayTotalHours === 1 ? 'hour' : 'hours'}
            </dd>
          </div>
          <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <dt className="font-semibold text-ink">Total price</dt>
            <dd className="m-0 font-display text-lg font-bold text-brand tabular-nums sm:text-right">
              {currency} {displayTotalPrice}
            </dd>
          </div>
          {booking.payment_reference && (
            <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <dt className="text-ink-muted">Payment reference</dt>
              <dd className="m-0 font-medium text-ink sm:text-right">{booking.payment_reference}</dd>
            </div>
          )}
          {booking.rejection_reason && (
            <div className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <dt className="text-ink-muted">Rejection reason</dt>
              <dd className="m-0 font-medium text-[#7a1914] sm:text-right">
                {booking.rejection_reason}
              </dd>
            </div>
          )}
        </dl>

        {user?.role === 'BOOKER' &&
          booking.status === 'PENDING' &&
          !booking.proof_submitted &&
          !holdExpired && (
            <form
              onSubmit={handleUploadSubmit}
              className="space-y-4 rounded-xl border border-border bg-surface-subtle p-4 sm:p-5"
            >
              <div className="flex flex-col gap-1.5">
                <label htmlFor="proof-file" className={LABEL_CLASS}>
                  Payment proof image
                </label>
                <input
                  id="proof-file"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className={`${CONTROL_CLASS} max-w-full file:mr-3 file:rounded-md file:border-0 file:bg-brand-soft file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-brand hover:file:bg-[#d3efe1]`}
                  onChange={handleFileChange}
                  disabled={uploading || confirmUpload}
                  required
                />
                <small className="text-xs text-ink-muted">JPEG, PNG, or WebP up to 5 MB.</small>
              </div>

              {file && previewUrl && (
                <div className="space-y-2 rounded-lg border border-border bg-white p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                    <span className="truncate font-medium text-ink">{file.name}</span>
                    <span className="tabular-nums">{formatFileSize(file.size)}</span>
                  </div>
                  <img
                    src={previewUrl}
                    alt="Selected payment proof preview"
                    className="max-h-64 w-full rounded-md border border-border bg-surface-subtle object-contain"
                  />
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <label htmlFor="proof-ref" className={LABEL_CLASS}>
                  Payment reference <span className="font-normal text-ink-muted">(optional)</span>
                </label>
                <input
                  id="proof-ref"
                  type="text"
                  maxLength={120}
                  className={CONTROL_CLASS}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  disabled={uploading || confirmUpload}
                  placeholder="e.g. GCash Ref #123456"
                />
              </div>

              {confirmUpload && file ? (
                <div className="space-y-3 rounded-lg border border-[#f2d58b] bg-[#fff9e8] p-3.5">
                  <p className="m-0 text-sm font-medium text-[#5c3900]">
                    Payment proof can only be uploaded once and cannot be replaced after
                    submission. Confirm upload of <strong>{file.name}</strong>?
                  </p>
                  <div className="flex flex-col-reverse gap-2 sm:flex-row">
                    <button
                      type="button"
                      className={BTN_SECONDARY}
                      disabled={uploading}
                      onClick={() => setConfirmUpload(false)}
                    >
                      Change file
                    </button>
                    <button
                      type="button"
                      className={BTN_PRIMARY}
                      disabled={uploading}
                      onClick={() => void handleConfirmUpload()}
                    >
                      {uploading ? 'Uploading...' : 'Confirm upload'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="submit"
                  className={`${BTN_PRIMARY} w-full sm:w-auto`}
                  disabled={uploading || !file}
                >
                  Review &amp; confirm upload
                </button>
              )}

              <p className="m-0 text-xs leading-relaxed text-ink-muted">
                Proof can be uploaded once. For privacy, uploaded receipts are visible to venue
                staff only.
              </p>
            </form>
          )}

        {booking.can_cancel && (
          <div className="border-t border-border pt-4">
            {confirmCancel ? (
              <div className="space-y-3">
                <p className="m-0 text-sm text-ink-secondary">
                  Cancel this booking and reopen the court slot for others?
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={BTN_DANGER}
                    disabled={cancelling}
                    onClick={() => void handleCancel()}
                  >
                    {cancelling ? 'Cancelling...' : 'Confirm cancellation'}
                  </button>
                  <button
                    type="button"
                    className={BTN_SECONDARY}
                    disabled={cancelling}
                    onClick={() => setConfirmCancel(false)}
                  >
                    Keep booking
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className={BTN_DANGER}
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

        <div className="flex flex-wrap gap-2.5 border-t border-border pt-4">
          {user?.role === 'BOOKER' && (
            <Link className={BTN_SECONDARY} to="/my-bookings">
              My bookings
            </Link>
          )}
          <Link
            className={BTN_SECONDARY}
            to={`/?venueId=${encodeURIComponent(booking.venue_id)}&date=${encodeURIComponent(getVenueDateForIso(booking.start_at, timezone))}`}
          >
            Browse availability
          </Link>
        </div>
      </div>
    </section>
  );
}
