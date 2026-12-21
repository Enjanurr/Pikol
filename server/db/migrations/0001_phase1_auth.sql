-- Up Migration
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  email TEXT NOT NULL,
  phone TEXT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'BOOKER' CHECK (role IN ('BOOKER', 'OWNER', 'ADMIN')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX users_email_lower_uidx ON public.users (LOWER(email));

CREATE TABLE public.refresh_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  family_id UUID NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ NULL,
  revoke_reason TEXT NULL CHECK (
    revoke_reason IS NULL OR revoke_reason IN ('ROTATED', 'LOGOUT', 'REUSE', 'DISABLED')
  ),
  replaced_by_id UUID NULL REFERENCES public.refresh_tokens(id) ON DELETE RESTRICT
);

CREATE INDEX refresh_tokens_user_family_idx ON public.refresh_tokens (user_id, family_id);
CREATE INDEX refresh_tokens_family_active_idx ON public.refresh_tokens (family_id) WHERE revoked_at IS NULL;

-- Block public Supabase Data API access regardless of project defaults.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refresh_tokens ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.users, public.refresh_tokens FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.users, public.refresh_tokens FROM authenticated;
  END IF;
END $$;

-- Down Migration
DROP TABLE IF EXISTS public.refresh_tokens;
DROP TABLE IF EXISTS public.users;
