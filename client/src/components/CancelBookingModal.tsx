import { useEffect, useState, type FormEvent } from 'react';
import { Alert } from './Alert';
import { Modal } from './Modal';
import { BTN_DANGER, BTN_SECONDARY, LABEL_CLASS, TEXTAREA_CLASS } from '../lib/ui';

export interface CancelBookingModalProps {
  open: boolean;
  audience: 'booker' | 'staff';
  title?: string;
  subtitle?: string;
  busy?: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: (reason: string) => void | Promise<void>;
}

const MAX_REASON_LENGTH = 500;

export function CancelBookingModal({
  open,
  audience,
  title = 'Cancel booking',
  subtitle,
  busy = false,
  error = null,
  onClose,
  onConfirm,
}: CancelBookingModalProps) {
  const [reason, setReason] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setReason('');
      setLocalError(null);
    }
  }, [open]);

  const trimmed = reason.trim();
  const displayError = localError ?? error;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (trimmed.length === 0) {
      setLocalError('Please add a short cancellation reason.');
      return;
    }
    if (trimmed.length > MAX_REASON_LENGTH) {
      setLocalError(`Reason must be at most ${MAX_REASON_LENGTH} characters.`);
      return;
    }
    setLocalError(null);
    await onConfirm(trimmed);
  };

  return (
    <Modal
      open={open}
      title={title}
      subtitle={
        subtitle ??
        'This cancels the booking and reopens the court slot for others.'
      }
      busy={busy}
      onClose={onClose}
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {displayError && <Alert variant="error">{displayError}</Alert>}

        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="cancel-booking-reason" className={LABEL_CLASS}>
              Reason for cancelling <span className="font-normal text-ink-muted">(required)</span>
            </label>
            <span className="text-xs text-ink-muted tabular-nums">
              {reason.length}/{MAX_REASON_LENGTH}
            </span>
          </div>
          <textarea
            id="cancel-booking-reason"
            rows={3}
            maxLength={MAX_REASON_LENGTH}
            className={TEXTAREA_CLASS}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              if (localError) setLocalError(null);
            }}
            disabled={busy}
            placeholder={
              audience === 'booker'
                ? 'e.g. Schedule changed, weather, or booking a different time'
                : 'e.g. Court maintenance, weather closure, or player requested cancel'
            }
            required
          />
          <p className="m-0 text-xs text-ink-muted">
            {audience === 'booker'
              ? 'Add a quick note (e.g. schedule changed or wrong time) so your booking history stays clear.'
              : 'This note is saved permanently in the booking audit history.'}
          </p>
        </div>

        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={onClose}>
            Keep booking
          </button>
          <button
            type="submit"
            className={BTN_DANGER}
            disabled={busy || trimmed.length === 0}
          >
            {busy ? 'Cancelling...' : 'Confirm cancellation'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
