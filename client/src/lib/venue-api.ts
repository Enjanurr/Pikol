import { ApiError, apiFetch } from './api-client';

export type SlotState = 'open' | 'held' | 'booked' | 'blocked';

export interface AvailabilitySlotHeader {
  hour: number;
  label: string;
  startAt: string;
  endAt: string;
}

export interface AvailabilityCourtSlot {
  startAt: string;
  endAt: string;
  state: SlotState;
}

export interface AvailabilityCourt {
  id: string;
  name: string;
  type: string;
  hourlyRate: number;
  sortOrder: number;
  slots: AvailabilityCourtSlot[];
}

export interface AvailabilityResponse {
  date: string;
  timezone: string;
  currency: string;
  open_time: string;
  close_time: string;
  max_hours_per_booking: number;
  min_date: string;
  max_date: string;
  slots: AvailabilitySlotHeader[];
  courts: AvailabilityCourt[];
}

export interface OwnerCourt {
  id: string;
  name: string;
  type: string;
  hourly_rate: number;
  is_active: boolean;
  sort_order: number;
  created_at: string;
  future_bookings_count?: number;
}

export interface FutureCourtBooking {
  id: string;
  kind: 'ONLINE' | 'WALK_IN' | 'BLOCK';
  status: string;
  start_at: string;
  end_at: string;
}

export interface VenueSettings {
  id: number;
  timezone: string;
  open_time: string;
  close_time: string;
  currency: string;
  booking_window_days: number;
  lead_cutoff_min: number;
  cancel_cutoff_hours: number;
  hold_minutes: number;
  review_window_hours: number;
  no_show_grace_min: number;
  max_hours_per_booking: number;
  max_pending_per_user: number;
  proof_required: boolean;
  updated_at: string;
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

export async function fetchAvailability(date?: string): Promise<AvailabilityResponse> {
  const query = date ? `?date=${encodeURIComponent(date)}` : '';
  const res = await apiFetch(`/api/availability${query}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load availability.'));
  }
  return (await res.json()) as AvailabilityResponse;
}

export async function fetchOwnerCourts(): Promise<OwnerCourt[]> {
  const res = await apiFetch('/api/owner/courts', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load courts.'));
  }
  const data = (await res.json()) as { courts: OwnerCourt[] };
  return data.courts;
}

export async function createOwnerCourt(payload: {
  name: string;
  type: string;
  hourly_rate: number;
  sort_order: number;
}): Promise<OwnerCourt> {
  const res = await apiFetch('/api/owner/courts', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to create court.'));
  }
  const data = (await res.json()) as { court: OwnerCourt };
  return data.court;
}

export async function updateOwnerCourt(
  id: string,
  payload: Partial<{
    name: string;
    type: string;
    hourly_rate: number;
    sort_order: number;
    is_active: boolean;
  }>,
): Promise<{ court: OwnerCourt; futureBookings: FutureCourtBooking[] }> {
  const res = await apiFetch(`/api/owner/courts/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to update court.'));
  }
  return (await res.json()) as { court: OwnerCourt; futureBookings: FutureCourtBooking[] };
}

export async function fetchOwnerSettings(): Promise<VenueSettings> {
  const res = await apiFetch('/api/owner/settings', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load venue settings.'));
  }
  const data = (await res.json()) as { settings: VenueSettings };
  return data.settings;
}

export async function updateOwnerSettings(
  payload: Partial<Omit<VenueSettings, 'id' | 'updated_at'>>,
): Promise<VenueSettings> {
  const res = await apiFetch('/api/owner/settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to update venue settings.'));
  }
  const data = (await res.json()) as { settings: VenueSettings };
  return data.settings;
}
