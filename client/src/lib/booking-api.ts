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
  created_at: string;
}

export interface BookingDetailResponse {
  booking: SafeBookingView;
  timezone: string;
  currency: string;
  server_now: string;
}

export interface CreateBookingResponse extends BookingDetailResponse {
  replayed: boolean;
}

export interface MyBookingsResponse {
  bookings: SafeBookingView[];
  timezone: string;
  currency: string;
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
  return (await res.json()) as CreateBookingResponse;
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
  return (await res.json()) as { booking: SafeBookingView; server_now: string };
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
