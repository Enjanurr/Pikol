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

export async function createBooking(payload: {
  court_id: string;
  start_at: string;
  end_at: string;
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
): Promise<{ booking: SafeBookingView; server_now: string }> {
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
  const data = (await res.json()) as { booking: SafeBookingView; server_now: string };
  notifyAvailabilityChanged();
  return data;
}

export async function cancelBooking(bookingId: string): Promise<BookingDetailResponse> {
  const res = await apiFetch(`/api/bookings/${encodeURIComponent(bookingId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({}),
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
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return `${dateFmt.format(start)} · ${timeFmt.format(start)}–${timeFmt.format(end)} (${timeZone})`;
}
