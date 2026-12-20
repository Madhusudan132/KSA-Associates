-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Phase 12.1.1 Hardened Migration 002
-- Status:  PROPOSED / NOT APPLIED
-- Purpose: Enforce atomic, fail-closed, concurrency-safe deletion of eligible
--          empty Draft projects and eliminate direct PostgREST table DELETEs.
-- Target:  PostgreSQL 15+ / Supabase (South Asia - Mumbai / vztdgecraxzzlkadboxy)
-- Notes:
--   1. Execute manually in Supabase SQL Editor as the schema/table owner
--      (`postgres`) only after review and approval.
--   2. Requires Read Committed transaction isolation (default for PostgREST
--      single-request RPCs) for parent FOR UPDATE + SELECT EXISTS consistency.
--   3. Does not delete remote Cloudinary assets.
-- ============================================================================

BEGIN;

-- 1. Revoke direct table-level DELETE access so administrators cannot bypass
--    empty cover_image, project_media, inquiries, or Draft-only checks via
--    direct PostgREST DELETE calls.
DROP POLICY IF EXISTS projects_admin_delete ON public.projects;
REVOKE DELETE ON public.projects FROM PUBLIC, anon, authenticated;

-- 2. Atomic, locked Draft deletion RPC
--    Must remain owned by the `public.projects` table owner (`postgres` in
--    Supabase) so SECURITY DEFINER retains permission to DELETE the locked row
--    after explicit `public.is_admin()` and eligibility checks succeed.
CREATE OR REPLACE FUNCTION public.delete_eligible_draft_project(p_project_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_has_media boolean := false;
  v_has_inquiries boolean := false;
  v_deleted_id uuid;
BEGIN
  -- Fail closed even if public.is_admin() ever returned NULL instead of false.
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required to delete studio projects.'
      USING ERRCODE = '42501';
  END IF;

  -- Enforce the transaction isolation required for concurrency-safe deletion.
  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION
      'Project deletion requires READ COMMITTED isolation.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'A valid project UUID is required.'
      USING ERRCODE = '22023';
  END IF;

  -- Lock the parent row exclusively (`FOR UPDATE`) before checking eligibility.
  -- This serializes concurrent updates to `public.projects`, simultaneous RPC
  -- delete calls, and concurrent child FK inserts into `public.project_media`
  -- or `public.inquiries` (which acquire `FOR KEY SHARE` on `public.projects`).
  SELECT p.id, p.slug, p.publication_status, p.cover_image
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_project.publication_status IS DISTINCT FROM 'Draft' THEN
    RAISE EXCEPTION 'Only Draft projects may be deleted. Published projects are protected.'
      USING ERRCODE = '42501';
  END IF;

  -- Fail-closed Phase 12 cover check: allow deletion ONLY when `cover_image`
  -- is strictly a non-null empty JSON object (`{}`). Rejects non-empty objects,
  -- unexpected keys, arrays, strings, numbers, booleans, JSON null, and SQL NULL.
  IF v_project.cover_image IS NULL
     OR pg_catalog.jsonb_typeof(v_project.cover_image) <> 'object'
     OR v_project.cover_image <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Only projects with an empty cover_image ({}) may be deleted.'
      USING ERRCODE = '23503';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.project_media AS pm
    WHERE pm.project_id = p_project_id
  )
  INTO v_has_media;

  IF v_has_media IS NOT FALSE THEN
    RAISE EXCEPTION 'Projects with attached media records cannot be deleted.'
      USING ERRCODE = '23503';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.inquiries AS inq
    WHERE inq.project_id = p_project_id
  )
  INTO v_has_inquiries;

  IF v_has_inquiries IS NOT FALSE THEN
    RAISE EXCEPTION 'Projects linked to client inquiries cannot be deleted.'
      USING ERRCODE = '23503';
  END IF;

  DELETE FROM public.projects AS p
  WHERE p.id = p_project_id
    AND p.publication_status = 'Draft'
    AND p.cover_image = '{}'::jsonb
  RETURNING p.id INTO v_deleted_id;

  IF v_deleted_id IS NULL THEN
    RAISE EXCEPTION 'Draft project could not be deleted.'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'deleted', true,
    'id', v_deleted_id,
    'slug', v_project.slug
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_eligible_draft_project(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_eligible_draft_project(uuid) TO authenticated;

COMMIT;
