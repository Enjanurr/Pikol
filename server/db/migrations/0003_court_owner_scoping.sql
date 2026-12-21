-- Up Migration
ALTER TABLE public.courts
  ADD COLUMN owner_id UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT;

UPDATE public.courts
SET owner_id = (
  SELECT id
  FROM public.users
  WHERE role IN ('OWNER', 'ADMIN')
  ORDER BY CASE WHEN role = 'OWNER' THEN 0 ELSE 1 END, created_at ASC
  LIMIT 1
)
WHERE owner_id IS NULL;

ALTER TABLE public.courts
  ALTER COLUMN owner_id SET NOT NULL;

CREATE INDEX courts_owner_id_idx ON public.courts (owner_id);

-- Down Migration
DROP INDEX IF EXISTS public.courts_owner_id_idx;
ALTER TABLE public.courts DROP COLUMN IF EXISTS owner_id;
