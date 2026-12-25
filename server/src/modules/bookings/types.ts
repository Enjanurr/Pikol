export type BookingKind = 'ONLINE' | 'WALK_IN' | 'BLOCK';

export type BookingStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'COMPLETED'
  | 'NO_SHOW'
  | 'CANCELLED'
  | 'EXPIRED';

export const ACTIVE_BLOCKING_STATUSES: readonly BookingStatus[] = [
  'PENDING',
  'CONFIRMED',
  'COMPLETED',
];

export interface VenueRecord {
  id: string;
  owner_id: string;
  name: string;
  location: string;
  payment_instructions: string | null;
  created_at: Date;
  updated_at: Date;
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
  updated_at: Date;
}

export interface PublicCourtRecord {
  id: string;
  venue_id: string;
  venue_name?: string;
  venue_location?: string;
  name: string;
  type: string;
  hourly_rate: number;
  is_active: boolean;
  sort_order: number;
  created_at: Date;
}

export interface CourtRecord extends PublicCourtRecord {
  owner_id?: string;
}

export interface BookingRecord {
  id: string;
  booking_group_id: string | null;
  court_id: string;
  user_id: string | null;
  kind: BookingKind;
  status: BookingStatus;
  start_at: Date;
  end_at: Date;
  total_price: number;
  expires_at: Date | null;
  guest_name: string | null;
  guest_phone: string | null;
  note: string | null;
  proof_file_key: string | null;
  payment_reference: string | null;
  proof_submitted_at: Date | null;
  rejection_reason: string | null;
  idempotency_key: string | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  cancelled_at: Date | null;
  cancelled_by: string | null;
}

export interface BookingBlockInput {
  startAt: Date | string;
  endAt: Date | string;
}

export interface CreateOnlineBookingInput {
  courtId: string;
  startAt?: Date | string;
  endAt?: Date | string;
  blocks?: BookingBlockInput[];
  idempotencyKey?: string | null;
}

export interface CreateOnlineBookingResult {
  booking: BookingRecord;
  bookings: BookingRecord[];
  bookingGroupId: string | null;
  replayed: boolean;
}

export class BookingError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}
