-- ============================================================================
-- Rollback for Migration 004: Publication Generations & Distributed Locks
-- ============================================================================

BEGIN;

REVOKE ALL ON FUNCTION public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text);

REVOKE ALL ON FUNCTION public.set_project_early_draft_during_op(uuid, uuid) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.set_project_early_draft_during_op(uuid, uuid);

REVOKE ALL ON FUNCTION public.acquire_project_publication_op(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.acquire_project_publication_op(uuid, uuid, text, integer);

DROP POLICY IF EXISTS project_publication_ops_admin_select ON public.project_publication_ops;
DROP TRIGGER IF EXISTS trg_project_publication_ops_updated_at ON public.project_publication_ops;
DROP INDEX IF EXISTS public.idx_project_publication_ops_project_created;
DROP INDEX IF EXISTS public.uq_project_publication_ops_active;
DROP TABLE IF EXISTS public.project_publication_ops;

DROP INDEX IF EXISTS public.uq_project_media_draft_public_id;
ALTER TABLE public.project_media
  DROP CONSTRAINT IF EXISTS chk_project_media_publication_generation,
  DROP CONSTRAINT IF EXISTS chk_project_media_draft_public_id,
  DROP COLUMN IF EXISTS retired_public_ids,
  DROP COLUMN IF EXISTS publication_generation,
  DROP COLUMN IF EXISTS draft_cloudinary_public_id;

ALTER TABLE public.projects
  DROP CONSTRAINT IF EXISTS chk_projects_active_publication_state,
  DROP CONSTRAINT IF EXISTS chk_projects_publication_generation,
  DROP COLUMN IF EXISTS active_publication_expires_at,
  DROP COLUMN IF EXISTS active_publication_state,
  DROP COLUMN IF EXISTS active_publication_op_id,
  DROP COLUMN IF EXISTS publication_generation;

COMMIT;
