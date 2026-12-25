import type { BookingKind, BookingStatus } from './booking-api';
import type { SlotState } from './venue-api';

export const BOOKING_STATUS_LABELS: Record<BookingStatus, string> = {
  PENDING: 'Pending',
  CONFIRMED: 'Confirmed',
  COMPLETED: 'Completed',
  NO_SHOW: 'No-show',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
};

export const BOOKING_STATUS_STYLES: Record<BookingStatus, string> = {
  PENDING: 'bg-[#fff3d6] text-[#8a5300] border-[#f2d58b]',
  CONFIRMED: 'bg-brand-soft text-brand border-[#b5dec9]',
  COMPLETED: 'bg-[#e6ecf8] text-[#1d4487] border-[#c4d3ee]',
  NO_SHOW: 'bg-[#ebeef0] text-[#49545b] border-[#d3dade]',
  CANCELLED: 'bg-[#ebeef0] text-[#49545b] border-[#d3dade]',
  EXPIRED: 'bg-[#ebeef0] text-[#49545b] border-[#d3dade]',
};

export const BOOKING_KIND_LABELS: Record<BookingKind, string> = {
  ONLINE: 'Online',
  WALK_IN: 'Walk-in',
  BLOCK: 'Maintenance block',
};

export const BOOKING_KIND_STYLES: Record<BookingKind, string> = {
  ONLINE: 'bg-[#eef4f1] text-ink-secondary border-border',
  WALK_IN: 'bg-[#f4f7f5] text-ink-secondary border-border-strong',
  BLOCK: 'bg-[#ebeef0] text-[#49545b] border-[#d3dade]',
};

export const SLOT_STATE_LABELS: Record<SlotState, string> = {
  open: 'Open',
  held: 'Held',
  booked: 'Reserved',
  blocked: 'Blocked',
};

export const SLOT_STATE_STYLES: Record<SlotState, string> = {
  open: 'bg-brand-soft text-brand border-[#c2e4d3]',
  held: 'bg-[#fff3d6] text-[#8a5300] border-[#f2d58b]',
  booked: 'bg-[#e6ecf8] text-[#1d4487] border-[#c4d3ee]',
  blocked: 'bg-[#ebeef0] text-[#49545b] border-[#d3dade]',
};

export const CONTROL_CLASS =
  'min-h-[44px] w-full rounded-lg border border-border-strong bg-white px-3 py-2 text-sm text-ink placeholder:text-ink-muted/75 transition-colors focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25 disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:opacity-70';

export const TEXTAREA_CLASS =
  'min-h-[96px] w-full resize-y rounded-lg border border-border-strong bg-white px-3 py-2.5 text-sm text-ink placeholder:text-ink-muted/75 transition-colors focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25 disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:opacity-70';

export const LABEL_CLASS = 'text-sm font-medium text-ink';

export const CARD_CLASS =
  'rounded-xl border border-border bg-surface shadow-[0_1px_2px_rgba(20,33,27,0.04)]';

export const BTN_BASE =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap';

export const BTN_PRIMARY = `${BTN_BASE} border-transparent bg-brand text-white hover:bg-brand-hover`;

export const BTN_SECONDARY = `${BTN_BASE} border-border-strong bg-white text-ink hover:bg-surface-subtle`;

export const BTN_DANGER = `${BTN_BASE} border-[#efc4c1] bg-[#fbe9e8] text-[#9e221b] hover:bg-[#f6d7d5]`;

export const BTN_GHOST_LIGHT =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-white/20 bg-white/5 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-white/12 whitespace-nowrap';

export const BTN_LIME =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-transparent bg-lime px-4 py-2 text-sm font-semibold text-shell-top transition-colors hover:bg-[#c8e36d] whitespace-nowrap';

export function getUserInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
