-- Up Migration
CREATE TABLE public.venues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  location TEXT NOT NULL DEFAULT '' CHECK (char_length(trim(location)) <= 200),
  payment_instructions TEXT NULL CHECK (
    payment_instructions IS NULL OR char_length(trim(payment_instructions)) <= 1000
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Block public Supabase Data API access regardless of project defaults.
ALTER TABLE public.venues ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.venues FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.venues FROM authenticated;
  END IF;
END $$;

ALTER TABLE public.courts
  ADD COLUMN venue_id UUID NULL REFERENCES public.venues(id) ON DELETE RESTRICT;

ALTER TABLE public.venue_settings
  ADD COLUMN venue_id UUID NULL REFERENCES public.venues(id) ON DELETE RESTRICT;

DO $$
DECLARE
  v_courts_count INTEGER;
  v_settings_count INTEGER;
  v_seeded_owner_id UUID;
  v_seeded_venue_id UUID;
BEGIN
  SELECT COUNT(*)::int INTO v_courts_count FROM public.courts;
  SELECT COUNT(*)::int INTO v_settings_count FROM public.venue_settings;

  SELECT id INTO v_seeded_owner_id
  FROM public.users
  WHERE role = 'OWNER'
  ORDER BY created_at ASC, id ASC
  LIMIT 1;

  IF (v_courts_count > 0 OR v_settings_count > 0) AND v_seeded_owner_id IS NULL THEN
    RAISE EXCEPTION 'Migration 0004 aborted: existing courts or venue_settings require at least one OWNER user to receive existing data.';
  END IF;

  IF v_seeded_owner_id IS NOT NULL THEN
    -- Create one venue per existing OWNER user (earliest OWNER receives "Pickle Court").
    INSERT INTO public.venues (owner_id, name, location)
    SELECT
      u.id,
      CASE
        WHEN u.id = v_seeded_owner_id THEN 'Pickle Court'
        ELSE COALESCE(NULLIF(trim(u.name), ''), 'Owner') || '''s Venue'
      END,
      ''
    FROM public.users u
    WHERE u.role = 'OWNER'
    ON CONFLICT (owner_id) DO NOTHING;

    SELECT id INTO v_seeded_venue_id
    FROM public.venues
    WHERE owner_id = v_seeded_owner_id;

    -- Assign courts owned by an OWNER user to that owner's venue.
    UPDATE public.courts c
    SET venue_id = v.id
    FROM public.venues v
    WHERE c.owner_id = v.owner_id
      AND c.venue_id IS NULL;

    -- Courts with no owner_id or owned by a non-OWNER user go to the seeded owner's venue.
    UPDATE public.courts
    SET venue_id = v_seeded_venue_id
    WHERE venue_id IS NULL;

    -- Move existing venue_settings row to the seeded owner's venue without data loss.
    UPDATE public.venue_settings
    SET venue_id = v_seeded_venue_id
    WHERE venue_id IS NULL;
  END IF;
END $$;

ALTER TABLE public.venue_settings
  DROP CONSTRAINT IF EXISTS venue_settings_pkey,
  DROP CONSTRAINT IF EXISTS venue_settings_id_check,
  DROP COLUMN IF EXISTS id;

-- Ensure every venue has a settings row.
INSERT INTO public.venue_settings (venue_id)
SELECT v.id
FROM public.venues v
LEFT JOIN public.venue_settings s ON s.venue_id = v.id
WHERE s.venue_id IS NULL;

ALTER TABLE public.venue_settings
  ALTER COLUMN venue_id SET NOT NULL,
  ADD CONSTRAINT venue_settings_pkey PRIMARY KEY (venue_id);

ALTER TABLE public.courts
  ALTER COLUMN venue_id SET NOT NULL,
  DROP CONSTRAINT IF EXISTS courts_name_key,
  ADD CONSTRAINT courts_venue_name_unique UNIQUE (venue_id, name);

CREATE INDEX courts_venue_id_idx ON public.courts (venue_id);

DROP INDEX IF EXISTS public.courts_owner_id_idx;
ALTER TABLE public.courts DROP COLUMN IF EXISTS owner_id;

-- Down Migration
ALTER TABLE public.courts
  ADD COLUMN IF NOT EXISTS owner_id UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT;

UPDATE public.courts c
SET owner_id = v.owner_id
FROM public.venues v
WHERE c.venue_id = v.id;

ALTER TABLE public.courts
  DROP CONSTRAINT IF EXISTS courts_venue_name_unique,
  DROP COLUMN IF EXISTS venue_id;

DROP INDEX IF EXISTS public.courts_venue_id_idx;

ALTER TABLE public.courts
  ALTER COLUMN owner_id SET NOT NULL,
  ADD CONSTRAINT courts_name_key UNIQUE (name);

CREATE INDEX IF NOT EXISTS courts_owner_id_idx ON public.courts (owner_id);

DELETE FROM public.venue_settings s
WHERE s.ctid NOT IN (
  SELECT min(ctid) FROM public.venue_settings
);

ALTER TABLE public.venue_settings
  DROP CONSTRAINT IF EXISTS venue_settings_pkey,
  DROP COLUMN IF EXISTS venue_id,
  ADD COLUMN id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1);

DROP TABLE IF EXISTS public.venues;
