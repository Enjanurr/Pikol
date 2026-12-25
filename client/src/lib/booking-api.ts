import { ApiError, apiFetch } from './api-client';

export type BookingKind = 'ONLINE' | 'WALK_IN' | 'BLOCK';
export type BookingStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'COMPLETED'
  | 'NO_SHOW'
  | 'CANCELLED'
  | 'EXPIRED';

export interface SafeBookingView {
  id: string;
  booking_group_id: string | null;
  venue_id: string;
  venue_name: string;
  venue_location: string;
  court_id: string;
  court_name: string;
  court_type: string;
  kind: BookingKind;
  status: BookingStatus;
  start_at: string;
  end_at: string;
  total_price: number;
  expires_at: string | null;
  proof_submitted: boolean;
  proof_submitted_at: string | null;
  payment_reference: string | null;
  rejection_reason: string | null;
  can_cancel: boolean;
  created_at: string;
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  payment_instructions?: string | null;
}

export interface OwnerBookingView extends SafeBookingView {
  user_id: string | null;
  booker_name: string | null;
  booker_email: string | null;
  booker_phone: string | null;
  guest_name: string | null;
  guest_phone: string | null;
  note: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  can_mark_no_show: boolean;
}

export interface BookingDetailResponse {
  booking: SafeBookingView;
  bookings?: SafeBookingView[];
  booking_group_id?: string | null;
  group_total_price?: number;
  group_total_hours?: number;
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  server_now: string;
}

export interface CreateBookingResponse extends BookingDetailResponse {
  replayed: boolean;
}

export interface MyBookingsResponse {
  bookings: SafeBookingView[];
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  server_now: string;
}

export interface OwnerBookingsResponse {
  bookings: OwnerBookingView[];
  total: number;
  page: number;
  limit: number;
  timezone: string;
  currency: string;
  cancel_cutoff_hours: number;
  no_show_grace_min: number;
  server_now: string;
}

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === 'string' && data.error.trim().length > 0) {
      return data.error;
    }
  } catch {
    // Non-JSON response
  }
  return fallback;
}

const AVAILABILITY_CHANNEL_NAME = 'pc-availability';
const AVAILABILITY_EVENT_NAME = 'pc-availability-changed';

let availabilityChannel: BroadcastChannel | null = null;

function getAvailabilityChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!availabilityChannel) {
    availabilityChannel = new BroadcastChannel(AVAILABILITY_CHANNEL_NAME);
  }
  return availabilityChannel;
}

export function notifyAvailabilityChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AVAILABILITY_EVENT_NAME));
  }
  const ch = getAvailabilityChannel();
  if (ch) {
    ch.postMessage({ type: 'AVAILABILITY_CHANGED' });
  }
}

export function subscribeAvailabilityChanges(listener: () => void): () => void {
  const onEvent = () => listener();
  if (typeof window !== 'undefined') {
    window.addEventListener(AVAILABILITY_EVENT_NAME, onEvent);
  }
  const ch = getAvailabilityChannel();
  const onMessage = () => listener();
  if (ch) {
    ch.addEventListener('message', onMessage);
  }
  return () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener(AVAILABILITY_EVENT_NAME, onEvent);
    }
    if (ch) {
      ch.removeEventListener('message', onMessage);
    }
  };
}

export interface BookingBlockPayload {
  start_at: string;
  end_at: string;
}

export async function createBooking(payload: {
  court_id: string;
  start_at?: string;
  end_at?: string;
  blocks?: BookingBlockPayload[];
  idempotency_key: string;
}): Promise<CreateBookingResponse> {
  const res = await apiFetch('/api/bookings', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Could not create booking.'));
  }
  const data = (await res.json()) as CreateBookingResponse;
  notifyAvailabilityChanged();
  return data;
}

export async function fetchMyBookings(): Promise<MyBookingsResponse> {
  const res = await apiFetch('/api/bookings/mine', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load your bookings.'));
  }
  return (await res.json()) as MyBookingsResponse;
}

export async function fetchBookingById(id: string): Promise<BookingDetailResponse> {
  const res = await apiFetch(`/api/bookings/${encodeURIComponent(id)}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load booking details.'));
  }
  return (await res.json()) as BookingDetailResponse;
}

export async function uploadBookingProof(
  bookingId: string,
  file: File,
  paymentReference?: string,
): Promise<{ booking: SafeBookingView; bookings?: SafeBookingView[]; server_now: string }> {
  const form = new FormData();
  form.append('proof', file);
  if (paymentReference && paymentReference.trim().length > 0) {
    form.append('payment_reference', paymentReference.trim());
  }

  const res = await apiFetch(`/api/bookings/${encodeURIComponent(bookingId)}/proof`, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to upload payment proof.'));
  }
  const data = (await res.json()) as {
    booking: SafeBookingView;
    bookings?: SafeBookingView[];
    server_now: string;
  };
  notifyAvailabilityChanged();
  return data;
}

export type AuditActorRole = 'BOOKER' | 'OWNER' | 'ADMIN' | 'SYSTEM';

export type BookingAuditAction =
  | 'CREATED'
  | 'PROOF_UPLOADED'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'NO_SHOW'
  | 'COMPLETED'
  | 'PROOF_VIEWED';

export interface BookingAuditEntry {
  id: string;
  created_at: string;
  booking_id: string;
  booking_group_id: string | null;
  venue_id: string;
  actor_role: AuditActorRole;
  action: BookingAuditAction;
  from_status: BookingStatus | null;
  to_status: BookingStatus;
  reason: string | null;
}

export interface BookingHistoryResponse {
  booking_id: string;
  booking_group_id: string | null;
  timezone: string;
  entries: BookingAuditEntry[];
}

export async function fetchBookingHistory(bookingId: string): Promise<BookingHistoryResponse> {
  const res = await apiFetch(`/api/bookings/${encodeURIComponent(bookingId)}/history`, {
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load booking history.'));
  }
  return (await res.json()) as BookingHistoryResponse;
}

export async function cancelBooking(
  bookingId: string,
  reason: string,
): Promise<BookingDetailResponse> {
  const res = await apiFetch(`/api/bookings/${encodeURIComponent(bookingId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to cancel booking.'));
  }
  const data = (await res.json()) as BookingDetailResponse;
  notifyAvailabilityChanged();
  return data;
}

export async function fetchOwnerBookings(params?: {
  status?: BookingStatus;
  proof_submitted?: boolean;
  court_id?: string;
  venue_id?: string;
  kind?: BookingKind;
  date_from?: string;
  date_to?: string;
  page?: number;
  limit?: number;
}): Promise<OwnerBookingsResponse> {
  const search = new URLSearchParams();
  if (params?.status) search.set('status', params.status);
  if (params?.proof_submitted !== undefined) {
    search.set('proof_submitted', String(params.proof_submitted));
  }
  if (params?.court_id) search.set('court_id', params.court_id);
  if (params?.venue_id) search.set('venue_id', params.venue_id);
  if (params?.kind) search.set('kind', params.kind);
  if (params?.date_from) search.set('date_from', params.date_from);
  if (params?.date_to) search.set('date_to', params.date_to);
  if (params?.page !== undefined) search.set('page', String(params.page));
  if (params?.limit !== undefined) search.set('limit', String(params.limit));

  const query = search.toString();
  const path = query ? `/api/owner/bookings?${query}` : '/api/owner/bookings';
  const res = await apiFetch(path, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load bookings.'));
  }
  return (await res.json()) as OwnerBookingsResponse;
}

export type OwnerPaymentTab = 'needs_review' | 'approved' | 'rejected' | 'expired';

export interface OwnerPaymentItemView {
  id: string;
  booking_group_id: string | null;
  venue_id: string;
  venue_name: string;
  court_id: string;
  court_name: string;
  court_type: string;
  booker_name: string | null;
  status: BookingStatus;
  start_at: string;
  end_at: string;
  total_price: number;
  expires_at: string | null;
  proof_submitted_at: string;
  payment_reference: string | null;
  rejection_reason: string | null;
  timezone: string;
  currency: string;
}

export interface OwnerPaymentTabCounts {
  needs_review: number;
  approved: number;
  rejected: number;
  expired: number;
}

export interface OwnerPaymentsResponse {
  tab: OwnerPaymentTab;
  counts: OwnerPaymentTabCounts;
  bookings: OwnerPaymentItemView[];
  total: number;
  page: number;
  limit: number;
  timezone: string;
  currency: string;
  server_now: string;
}

export async function fetchOwnerPayments(params?: {
  tab?: OwnerPaymentTab;
  venue_id?: string;
  page?: number;
  limit?: number;
}): Promise<OwnerPaymentsResponse> {
  const search = new URLSearchParams();
  if (params?.tab) search.set('tab', params.tab);
  if (params?.venue_id) search.set('venue_id', params.venue_id);
  if (params?.page !== undefined) search.set('page', String(params.page));
  if (params?.limit !== undefined) search.set('limit', String(params.limit));

  const query = search.toString();
  const path = query ? `/api/owner/payments?${query}` : '/api/owner/payments';
  const res = await apiFetch(path, { method: 'GET', cache: 'no-store' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load payments.'));
  }
  return (await res.json()) as OwnerPaymentsResponse;
}

export async function fetchOwnerProofBlob(bookingId: string): Promise<Blob> {
  const res = await apiFetch(`/api/owner/bookings/${encodeURIComponent(bookingId)}/proof`, {
    method: 'GET',
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load payment proof image.'));
  }
  return await res.blob();
}

export async function approveOwnerBooking(bookingId: string): Promise<BookingDetailResponse> {
  const res = await apiFetch(`/api/owner/bookings/${encodeURIComponent(bookingId)}/approve`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to approve booking.'));
  }
  const data = (await res.json()) as BookingDetailResponse;
  notifyAvailabilityChanged();
  return data;
}

export async function rejectOwnerBooking(
  bookingId: string,
  reason: string,
): Promise<BookingDetailResponse> {
  const res = await apiFetch(`/api/owner/bookings/${encodeURIComponent(bookingId)}/reject`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to reject booking.'));
  }
  const data = (await res.json()) as BookingDetailResponse;
  notifyAvailabilityChanged();
  return data;
}

export async function createWalkIn(payload: {
  court_id: string;
  start_at: string;
  end_at: string;
  guest_name: string;
  guest_phone?: string | null;
}): Promise<BookingDetailResponse> {
  const res = await apiFetch('/api/owner/walk-ins', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to create walk-in booking.'));
  }
  const data = (await res.json()) as BookingDetailResponse;
  notifyAvailabilityChanged();
  return data;
}

export async function createBlock(payload: {
  court_id: string;
  start_at: string;
  end_at: string;
  note: string;
}): Promise<BookingDetailResponse> {
  const res = await apiFetch('/api/owner/blocks', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to create maintenance block.'));
  }
  const data = (await res.json()) as BookingDetailResponse;
  notifyAvailabilityChanged();
  return data;
}

export async function markBookingNoShow(bookingId: string): Promise<BookingDetailResponse> {
  const res = await apiFetch(`/api/owner/bookings/${encodeURIComponent(bookingId)}/no-show`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to mark booking as no-show.'));
  }
  const data = (await res.json()) as BookingDetailResponse;
  notifyAvailabilityChanged();
  return data;
}

function getTzOffsetMinutes(timeZone: string, instant: Date): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = Number(part.value);
  }
  const hour = map.hour === 24 ? 0 : map.hour;
  const asUtcMs = Date.UTC(map.year, map.month - 1, map.day, hour, map.minute, map.second);
  const instantSecMs = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((asUtcMs - instantSecMs) / 60_000);
}

export function getVenueDateForIso(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(iso));
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

export function getTodayVenueDate(timeZone: string): string {
  return getVenueDateForIso(new Date().toISOString(), timeZone);
}

export function venueDateHourToIso(dateStr: string, hour: number, timeZone: string): string {
  const [yearStr, monthStr, dayStr] = dateStr.split('-');
  const guessUtcMs = Date.UTC(Number(yearStr), Number(monthStr) - 1, Number(dayStr), hour, 0, 0);
  const firstOffsetMin = getTzOffsetMinutes(timeZone, new Date(guessUtcMs));
  const adjustedMs = guessUtcMs - firstOffsetMin * 60_000;
  const secondOffsetMin = getTzOffsetMinutes(timeZone, new Date(adjustedMs));
  return new Date(guessUtcMs - secondOffsetMin * 60_000).toISOString();
}

export interface MergedSlotRange {
  startHour: number;
  endHour: number;
  startAt: string;
  endAt: string;
  hours: number;
  label: string;
}

export function formatHour12(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  const period = normalized >= 12 ? 'PM' : 'AM';
  const hour12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${hour12}:00 ${period}`;
}

export function formatVenueDateTime(iso: string, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  };
  if (timeZone) {
    options.timeZone = timeZone;
  }
  return new Intl.DateTimeFormat('en-US', options).format(new Date(iso));
}

export function mergeSlotIndices(
  indices: ReadonlyArray<number>,
  slots: ReadonlyArray<{ hour: number; startAt: string; endAt: string }>,
): MergedSlotRange[] {
  const sorted = Array.from(new Set(indices))
    .filter((idx) => idx >= 0 && idx < slots.length)
    .sort((a, b) => a - b);
  const ranges: MergedSlotRange[] = [];
  for (const idx of sorted) {
    const slot = slots[idx];
    const prev = ranges[ranges.length - 1];
    if (prev && slot.hour === prev.endHour) {
      prev.endHour = slot.hour + 1;
      prev.endAt = slot.endAt;
      prev.hours += 1;
      prev.label = `${formatHour12(prev.startHour)}–${formatHour12(prev.endHour)}`;
    } else {
      ranges.push({
        startHour: slot.hour,
        endHour: slot.hour + 1,
        startAt: slot.startAt,
        endAt: slot.endAt,
        hours: 1,
        label: `${formatHour12(slot.hour)}–${formatHour12(slot.hour + 1)}`,
      });
    }
  }
  return ranges;
}

export function formatBlockTimesOnly(
  blocks: ReadonlyArray<{ start_at: string; end_at: string }>,
  timeZone: string,
): string {
  const sorted = [...blocks].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  const timeFmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  return sorted
    .map((b) => {
      const s = new Date(b.start_at);
      const e = new Date(b.end_at);
      return `${timeFmt.format(s)}–${timeFmt.format(e)}`;
    })
    .join(', ');
}

export function formatMergedRanges(
  blocks: ReadonlyArray<{ start_at: string; end_at: string }>,
  timeZone: string,
): string {
  if (blocks.length === 0) return '';
  if (blocks.length === 1) {
    return formatVenueRange(blocks[0].start_at, blocks[0].end_at, timeZone);
  }
  const sorted = [...blocks].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  const dateFmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  return `${dateFmt.format(new Date(sorted[0].start_at))} · ${formatBlockTimesOnly(sorted, timeZone)} (${timeZone})`;
}

export interface GroupableBooking {
  id: string;
  booking_group_id: string | null;
  start_at: string;
  end_at: string;
  total_price: number;
}

export interface GroupedBookings<T extends GroupableBooking> {
  key: string;
  groupId: string | null;
  primary: T;
  items: T[];
  totalPrice: number;
  totalHours: number;
}

export function groupBookingsByGroupId<T extends GroupableBooking>(
  rows: ReadonlyArray<T>,
): GroupedBookings<T>[] {
  const result: GroupedBookings<T>[] = [];
  const byGroup = new Map<string, GroupedBookings<T>>();

  for (const row of rows) {
    const hours = Math.max(0, (Date.parse(row.end_at) - Date.parse(row.start_at)) / 3_600_000);
    if (!row.booking_group_id) {
      result.push({
        key: row.id,
        groupId: null,
        primary: row,
        items: [row],
        totalPrice: row.total_price,
        totalHours: hours,
      });
      continue;
    }

    const existing = byGroup.get(row.booking_group_id);
    if (existing) {
      existing.items.push(row);
      existing.totalPrice += row.total_price;
      existing.totalHours += hours;
      existing.items.sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
      existing.primary = existing.items[0];
    } else {
      const entry: GroupedBookings<T> = {
        key: row.booking_group_id,
        groupId: row.booking_group_id,
        primary: row,
        items: [row],
        totalPrice: row.total_price,
        totalHours: hours,
      };
      byGroup.set(row.booking_group_id, entry);
      result.push(entry);
    }
  }

  return result;
}

export function formatVenueRange(
  startIso: string,
  endIso: string,
  timeZone: string,
): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const dateFmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  const timeFmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  return `${dateFmt.format(start)} · ${timeFmt.format(start)}–${timeFmt.format(end)} (${timeZone})`;
}
