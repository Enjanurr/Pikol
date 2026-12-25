-- Up Migration
ALTER TABLE public.bookings
  ADD COLUMN booking_group_id UUID NULL;

CREATE INDEX bookings_group_id_idx
  ON public.bookings (booking_group_id, start_at)
  WHERE booking_group_id IS NOT NULL;

-- Down Migration
DROP INDEX IF EXISTS public.bookings_group_id_idx;
ALTER TABLE public.bookings
  DROP COLUMN IF EXISTS booking_group_id;
