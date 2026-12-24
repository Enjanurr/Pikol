import type { BookingKind, BookingStatus } from '../lib/booking-api';
import {
  BOOKING_KIND_LABELS,
  BOOKING_KIND_STYLES,
  BOOKING_STATUS_LABELS,
  BOOKING_STATUS_STYLES,
} from '../lib/ui';

interface StatusBadgeProps {
  status: BookingStatus;
}

export function StatusBadge({ status }: StatusBadgeProps) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${BOOKING_STATUS_STYLES[status]}`}
    >
      {BOOKING_STATUS_LABELS[status]}
    </span>
  );
}

interface KindBadgeProps {
  kind: BookingKind;
}

export function KindBadge({ kind }: KindBadgeProps) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${BOOKING_KIND_STYLES[kind]}`}
    >
      {BOOKING_KIND_LABELS[kind]}
    </span>
  );
}

interface ActiveBadgeProps {
  active: boolean;
  activeLabel?: string;
  inactiveLabel?: string;
}

export function ActiveBadge({
  active,
  activeLabel = 'Active',
  inactiveLabel = 'Inactive',
}: ActiveBadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${
        active
          ? 'border-[#b5dec9] bg-brand-soft text-brand'
          : 'border-[#d3dade] bg-[#ebeef0] text-[#49545b]'
      }`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-brand' : 'bg-[#6c7980]'}`}
        aria-hidden="true"
      />
      {active ? activeLabel : inactiveLabel}
    </span>
  );
}
