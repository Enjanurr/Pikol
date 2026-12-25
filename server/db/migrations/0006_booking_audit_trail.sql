-- Up Migration
CREATE TABLE public.booking_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  booking_group_id UUID NULL,
  venue_id UUID NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  actor_user_id UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('BOOKER', 'OWNER', 'ADMIN', 'SYSTEM')),
  action TEXT NOT NULL CHECK (
    action IN (
      'CREATED',
      'PROOF_UPLOADED',
      'APPROVED',
      'REJECTED',
      'EXPIRED',
      'CANCELLED',
      'NO_SHOW',
      'COMPLETED',
      'PROOF_VIEWED'
    )
  ),
  from_status TEXT NULL CHECK (
    from_status IS NULL
    OR from_status IN ('PENDING', 'CONFIRMED', 'COMPLETED', 'NO_SHOW', 'CANCELLED', 'EXPIRED')
  ),
  to_status TEXT NOT NULL CHECK (
    to_status IN ('PENDING', 'CONFIRMED', 'COMPLETED', 'NO_SHOW', 'CANCELLED', 'EXPIRED')
  ),
  reason TEXT NULL CHECK (reason IS NULL OR char_length(reason) <= 500),
  CONSTRAINT booking_audit_logs_actor_role_user_check CHECK (
    (actor_role = 'SYSTEM' AND actor_user_id IS NULL)
    OR (actor_role <> 'SYSTEM' AND actor_user_id IS NOT NULL)
  ),
  CONSTRAINT booking_audit_logs_from_status_action_check CHECK (
    (action = 'CREATED' AND from_status IS NULL)
    OR (action <> 'CREATED' AND from_status IS NOT NULL)
  ),
  CONSTRAINT booking_audit_logs_reason_action_check CHECK (
    action NOT IN ('REJECTED', 'CANCELLED')
    OR (reason IS NOT NULL AND char_length(btrim(reason)) > 0)
  )
);

CREATE INDEX booking_audit_logs_booking_created_idx
  ON public.booking_audit_logs (booking_id, created_at ASC, id ASC);

CREATE INDEX booking_audit_logs_group_created_idx
  ON public.booking_audit_logs (booking_group_id, created_at ASC, id ASC)
  WHERE booking_group_id IS NOT NULL;

CREATE INDEX booking_audit_logs_venue_created_idx
  ON public.booking_audit_logs (venue_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_booking_audit_logs_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'booking_audit_logs is append-only and cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER booking_audit_logs_no_update_delete
  BEFORE UPDATE OR DELETE ON public.booking_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_booking_audit_logs_mutation();

CREATE TRIGGER booking_audit_logs_no_truncate
  BEFORE TRUNCATE ON public.booking_audit_logs
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_booking_audit_logs_mutation();

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.booking_audit_logs FROM PUBLIC;

ALTER TABLE public.booking_audit_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.booking_audit_logs FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.booking_audit_logs FROM authenticated;
  END IF;
END $$;

-- Down Migration
DROP TRIGGER IF EXISTS booking_audit_logs_no_truncate ON public.booking_audit_logs;
DROP TRIGGER IF EXISTS booking_audit_logs_no_update_delete ON public.booking_audit_logs;
DROP FUNCTION IF EXISTS public.prevent_booking_audit_logs_mutation();
DROP TABLE IF EXISTS public.booking_audit_logs;
