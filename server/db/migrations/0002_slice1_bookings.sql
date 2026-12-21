-- Up Migration
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE public.venue_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  timezone TEXT NOT NULL DEFAULT 'Asia/Manila',
  open_time TIME NOT NULL DEFAULT '06:00:00',
  close_time TIME NOT NULL DEFAULT '22:00:00',
  currency TEXT NOT NULL DEFAULT 'PHP' CHECK (char_length(trim(currency)) BETWEEN 1 AND 10),
  booking_window_days INTEGER NOT NULL DEFAULT 14 CHECK (booking_window_days >= 1),
  lead_cutoff_min INTEGER NOT NULL DEFAULT 60 CHECK (lead_cutoff_min >= 0),
  cancel_cutoff_hours INTEGER NOT NULL DEFAULT 12 CHECK (cancel_cutoff_hours >= 0),
  hold_minutes INTEGER NOT NULL DEFAULT 15 CHECK (hold_minutes >= 1),
  review_window_hours INTEGER NOT NULL DEFAULT 12 CHECK (review_window_hours >= 1),
  no_show_grace_min INTEGER NOT NULL DEFAULT 15 CHECK (no_show_grace_min >= 0),
  max_hours_per_booking INTEGER NOT NULL DEFAULT 4 CHECK (max_hours_per_booking >= 1),
  max_pending_per_user INTEGER NOT NULL DEFAULT 2 CHECK (max_pending_per_user >= 1),
  proof_required BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT venue_settings_hours_valid CHECK (
    close_time > open_time
    AND EXTRACT(MINUTE FROM open_time) = 0
    AND EXTRACT(SECOND FROM open_time) = 0
    AND EXTRACT(MINUTE FROM close_time) = 0
    AND EXTRACT(SECOND FROM close_time) = 0
  )
);

CREATE TABLE public.courts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE CHECK (char_length(trim(name)) BETWEEN 1 AND 100),
  type TEXT NOT NULL CHECK (char_length(trim(type)) BETWEEN 1 AND 60),
  hourly_rate INTEGER NOT NULL CHECK (hourly_rate >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  court_id UUID NOT NULL REFERENCES public.courts(id) ON DELETE RESTRICT,
  user_id UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('ONLINE', 'WALK_IN', 'BLOCK')),
  status TEXT NOT NULL CHECK (
    status IN ('PENDING', 'CONFIRMED', 'COMPLETED', 'NO_SHOW', 'CANCELLED', 'EXPIRED')
  ),
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  total_price INTEGER NOT NULL CHECK (total_price >= 0),
  expires_at TIMESTAMPTZ NULL,
  guest_name TEXT NULL,
  guest_phone TEXT NULL,
  note TEXT NULL,
  proof_file_key TEXT NULL,
  payment_reference TEXT NULL,
  proof_submitted_at TIMESTAMPTZ NULL,
  rejection_reason TEXT NULL,
  idempotency_key TEXT NULL,
  created_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ NULL,
  cancelled_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  CONSTRAINT bookings_time_order CHECK (end_at > start_at),
  CONSTRAINT bookings_whole_hour_boundaries CHECK (
    EXTRACT(MINUTE FROM start_at AT TIME ZONE 'UTC') = 0
    AND EXTRACT(SECOND FROM start_at AT TIME ZONE 'UTC') = 0
    AND EXTRACT(MINUTE FROM end_at AT TIME ZONE 'UTC') = 0
    AND EXTRACT(SECOND FROM end_at AT TIME ZONE 'UTC') = 0
  ),
  CONSTRAINT bookings_pending_requires_expiry CHECK (
    status <> 'PENDING' OR expires_at IS NOT NULL
  ),
  CONSTRAINT bookings_online_requires_user CHECK (
    kind <> 'ONLINE' OR user_id IS NOT NULL
  ),
  CONSTRAINT bookings_walk_in_requirements CHECK (
    kind <> 'WALK_IN'
    OR (
      guest_name IS NOT NULL
      AND char_length(trim(guest_name)) > 0
      AND created_by IS NOT NULL
    )
  ),
  CONSTRAINT bookings_block_requirements CHECK (
    kind <> 'BLOCK'
    OR (
      note IS NOT NULL
      AND char_length(trim(note)) > 0
      AND created_by IS NOT NULL
      AND total_price = 0
    )
  ),
  CONSTRAINT bookings_no_overlap EXCLUDE USING gist (
    court_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  ) WHERE (status IN ('PENDING', 'CONFIRMED', 'COMPLETED'))
);

CREATE INDEX bookings_court_start_idx ON public.bookings (court_id, start_at);
CREATE INDEX bookings_user_start_idx ON public.bookings (user_id, start_at);
CREATE INDEX bookings_pending_expires_idx ON public.bookings (expires_at) WHERE status = 'PENDING';
CREATE UNIQUE INDEX bookings_user_idempotency_uidx
  ON public.bookings (user_id, idempotency_key)
  WHERE user_id IS NOT NULL AND idempotency_key IS NOT NULL;

-- Block public Supabase Data API access regardless of project defaults.
ALTER TABLE public.venue_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.venue_settings, public.courts, public.bookings FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.venue_settings, public.courts, public.bookings FROM authenticated;
  END IF;
END $$;

-- Down Migration
DROP TABLE IF EXISTS public.bookings;
DROP TABLE IF EXISTS public.courts;
DROP TABLE IF EXISTS public.venue_settings;
