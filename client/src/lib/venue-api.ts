import { ApiError, apiFetch } from './api-client';

export type SlotState = 'open' | 'held' | 'booked' | 'blocked';

export interface PublicVenue {
  id: string;
  name: string;
  location: string;
  active_courts_count: number;
  min_hourly_rate: number | null;
  max_hourly_rate: number | null;
  timezone: string;
  open_time: string;
  close_time: string;
  currency: string;
}

export interface ManagedVenue {
  id: string;
  owner_id: string;
  owner_name: string;
  owner_email: string;
  owner_is_active: boolean;
  name: string;
  location: string;
  payment_instructions: string | null;
  active_courts_count: number;
  total_courts_count: number;
  min_hourly_rate: number | null;
  max_hourly_rate: number | null;
  created_at: string;
  updated_at: string;
}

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
  venue: {
    id: string;
    name: string;
    location: string;
  };
  date: string;
  timezone: string;
  currency: string;
  open_time: string;
  close_time: string;
  max_hours_per_booking: number;
  min_date: string;
  max_date: string;
  server_now?: string;
  slots: AvailabilitySlotHeader[];
  courts: AvailabilityCourt[];
}

export interface OwnerCourt {
  id: string;
  venue_id: string;
  venue_name?: string;
  name: string;
  type: string;
  hourly_rate: number;
  is_active: boolean;
  sort_order: number;
  created_at: string;
  owner_id?: string;
  owner_name?: string;
  owner_email?: string;
  owner_is_active?: boolean;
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
  venue_id: string;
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

export async function fetchPublicVenues(): Promise<PublicVenue[]> {
  const res = await apiFetch('/api/venues', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load venues.'));
  }
  const data = (await res.json()) as { venues: PublicVenue[] };
  return data.venues;
}

export async function fetchAvailability(
  date?: string,
  venueId?: string,
): Promise<AvailabilityResponse> {
  const search = new URLSearchParams();
  if (date) search.set('date', date);
  if (venueId) search.set('venue_id', venueId);
  const query = search.toString();
  const res = await apiFetch(`/api/availability${query ? `?${query}` : ''}`, {
    method: 'GET',
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load availability.'));
  }
  return (await res.json()) as AvailabilityResponse;
}

export async function fetchManagedVenues(): Promise<ManagedVenue[]> {
  const res = await apiFetch('/api/owner/venues', { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load venues.'));
  }
  const data = (await res.json()) as { venues: ManagedVenue[] };
  return data.venues;
}

export async function fetchOwnerVenue(venueId?: string): Promise<ManagedVenue> {
  const query = venueId ? `?venue_id=${encodeURIComponent(venueId)}` : '';
  const res = await apiFetch(`/api/owner/venue${query}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load venue.'));
  }
  const data = (await res.json()) as { venue: ManagedVenue };
  return data.venue;
}

export async function updateOwnerVenue(
  payload: Partial<Pick<ManagedVenue, 'name' | 'location' | 'payment_instructions'>> & {
    venue_id?: string;
  },
): Promise<ManagedVenue> {
  const res = await apiFetch('/api/owner/venue', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to update venue.'));
  }
  const data = (await res.json()) as { venue: ManagedVenue };
  return data.venue;
}

export async function fetchOwnerCourts(venueId?: string): Promise<OwnerCourt[]> {
  const query = venueId ? `?venue_id=${encodeURIComponent(venueId)}` : '';
  const res = await apiFetch(`/api/owner/courts${query}`, { method: 'GET' });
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
  venue_id?: string;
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

export async function fetchOwnerSettings(venueId?: string): Promise<VenueSettings> {
  const query = venueId ? `?venue_id=${encodeURIComponent(venueId)}` : '';
  const res = await apiFetch(`/api/owner/settings${query}`, { method: 'GET' });
  if (!res.ok) {
    throw new ApiError(res.status, await readError(res, 'Failed to load venue settings.'));
  }
  const data = (await res.json()) as { settings: VenueSettings };
  return data.settings;
}

export async function updateOwnerSettings(
  payload: Partial<Omit<VenueSettings, 'venue_id' | 'updated_at'>> & { venue_id?: string },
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
