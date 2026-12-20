-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Phase 12.2 Cloudinary Media Management
-- Target: PostgreSQL 15+ / Supabase (South Asia - Mumbai / vztdgecraxzzlkadboxy)
-- Purpose:
--   1. Add Cloudinary asset metadata columns, delivery-type constraints, and
--      unique asset indexes to `public.project_media`.
--   2. Preserve all existing RLS policies and `delete_eligible_draft_project`.
--   3. Add atomic, concurrency-safe RPCs for cover selection and reordering.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Incremental Columns & Constraints on public.project_media
-- ----------------------------------------------------------------------------
ALTER TABLE public.project_media
  ADD COLUMN IF NOT EXISTS cloudinary_asset_id text,
  ADD COLUMN IF NOT EXISTS cloudinary_delivery_type text NOT NULL DEFAULT 'authenticated',
  ADD COLUMN IF NOT EXISTS cloudinary_version bigint,
  ADD COLUMN IF NOT EXISTS cloudinary_format text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS file_size_bytes bigint,
  ADD COLUMN IF NOT EXISTS duration_seconds numeric(10,3);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_project_media_cloudinary_asset_id'
      AND conrelid = 'public.project_media'::regclass
  ) THEN
    ALTER TABLE public.project_media
      ADD CONSTRAINT chk_project_media_cloudinary_asset_id
      CHECK (cloudinary_asset_id IS NULL OR char_length(btrim(cloudinary_asset_id)) > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_project_media_delivery_type'
      AND conrelid = 'public.project_media'::regclass
  ) THEN
    ALTER TABLE public.project_media
      ADD CONSTRAINT chk_project_media_delivery_type
      CHECK (cloudinary_delivery_type IN ('authenticated', 'upload'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_project_media_cloudinary_version'
      AND conrelid = 'public.project_media'::regclass
  ) THEN
    ALTER TABLE public.project_media
      ADD CONSTRAINT chk_project_media_cloudinary_version
      CHECK (cloudinary_version IS NULL OR cloudinary_version > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_project_media_cloudinary_format'
      AND conrelid = 'public.project_media'::regclass
  ) THEN
    ALTER TABLE public.project_media
      ADD CONSTRAINT chk_project_media_cloudinary_format
      CHECK (char_length(cloudinary_format) <= 32);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_project_media_file_size_bytes'
      AND conrelid = 'public.project_media'::regclass
  ) THEN
    ALTER TABLE public.project_media
      ADD CONSTRAINT chk_project_media_file_size_bytes
      CHECK (file_size_bytes IS NULL OR file_size_bytes > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_project_media_duration_seconds'
      AND conrelid = 'public.project_media'::regclass
  ) THEN
    ALTER TABLE public.project_media
      ADD CONSTRAINT chk_project_media_duration_seconds
      CHECK (duration_seconds IS NULL OR duration_seconds >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_projects_cover_delivery_type'
      AND conrelid = 'public.projects'::regclass
  ) THEN
    ALTER TABLE public.projects
      ADD CONSTRAINT chk_projects_cover_delivery_type
      CHECK (
        NOT (cover_image ? 'cloudinary_delivery_type')
        OR cover_image->>'cloudinary_delivery_type' IS NULL
        OR cover_image->>'cloudinary_delivery_type' IN ('authenticated', 'upload')
      );
  END IF;
END
$$;

-- Prevent duplicate registration of any Cloudinary asset across rows/projects
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_media_cloudinary_public_id
  ON public.project_media (cloudinary_public_id)
  WHERE cloudinary_public_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_project_media_cloudinary_asset_id
  ON public.project_media (cloudinary_asset_id)
  WHERE cloudinary_asset_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Atomic Cover Image Selection RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_project_cover_media(
  p_project_id uuid,
  p_media_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_media record;
  v_cover jsonb;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required to update project cover media.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'Cover media update requires READ COMMITTED isolation.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'A valid project UUID is required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT p.id, p.title, p.publication_status
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_media_id IS NULL THEN
    UPDATE public.projects AS p
    SET cover_image = '{}'::jsonb
    WHERE p.id = p_project_id;

    RETURN pg_catalog.jsonb_build_object(
      'projectId', p_project_id,
      'cleared', true,
      'coverImage', '{}'::jsonb
    );
  END IF;

  SELECT
    pm.id,
    pm.project_id,
    pm.type,
    pm.url,
    pm.thumbnail_url,
    pm.alt,
    pm.width,
    pm.height,
    pm.cloudinary_asset_id,
    pm.cloudinary_public_id,
    pm.cloudinary_resource_type,
    pm.cloudinary_delivery_type,
    pm.cloudinary_version,
    pm.cloudinary_format
  INTO v_media
  FROM public.project_media AS pm
  WHERE pm.id = p_media_id
    AND pm.project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected media plate does not belong to this project.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_media.type = 'Video' OR v_media.cloudinary_resource_type = 'video' THEN
    RAISE EXCEPTION 'Cover images must reference an architectural still image, render, or drawing.'
      USING ERRCODE = '22023';
  END IF;

  v_cover := pg_catalog.jsonb_strip_nulls(
    pg_catalog.jsonb_build_object(
      'url', v_media.url,
      'thumbnail_url', COALESCE(NULLIF(v_media.thumbnail_url, ''), v_media.url),
      'alt', COALESCE(NULLIF(btrim(v_media.alt), ''), v_project.title),
      'width', COALESCE(v_media.width, 1600),
      'height', COALESCE(v_media.height, 1067),
      'cloudinary_public_id', v_media.cloudinary_public_id,
      'cloudinary_resource_type', COALESCE(v_media.cloudinary_resource_type, 'image'),
      'cloudinary_delivery_type', v_media.cloudinary_delivery_type,
      'cloudinary_asset_id', v_media.cloudinary_asset_id,
      'cloudinary_version', v_media.cloudinary_version,
      'cloudinary_format', NULLIF(v_media.cloudinary_format, ''),
      'source_media_id', v_media.id
    )
  );

  UPDATE public.projects AS p
  SET cover_image = v_cover
  WHERE p.id = p_project_id;

  RETURN pg_catalog.jsonb_build_object(
    'projectId', p_project_id,
    'cleared', false,
    'coverImage', v_cover
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_project_cover_media(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_project_cover_media(uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Atomic Gallery Media Reordering RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reorder_project_media(
  p_project_id uuid,
  p_media_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_existing_ids uuid[];
  v_input_count integer;
  v_distinct_count integer;
  v_match_count integer;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required to reorder project media.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'Media reordering requires READ COMMITTED isolation.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'A valid project UUID is required.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(pm.id ORDER BY pm.id), ARRAY[]::uuid[])
  INTO v_existing_ids
  FROM (
    SELECT m.id
    FROM public.project_media AS m
    WHERE m.project_id = p_project_id
    ORDER BY m.id
    FOR UPDATE
  ) AS pm;

  v_input_count := COALESCE(pg_catalog.array_length(p_media_ids, 1), 0);

  IF v_input_count <> COALESCE(pg_catalog.array_length(v_existing_ids, 1), 0) THEN
    RAISE EXCEPTION 'Reordering payload must include every media item belonging to this project.'
      USING ERRCODE = '22023';
  END IF;

  IF v_input_count = 0 THEN
    RETURN pg_catalog.jsonb_build_object('projectId', p_project_id, 'count', 0);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(p_media_ids) AS u(id) WHERE u.id IS NULL) THEN
    RAISE EXCEPTION 'Reordering payload cannot contain NULL media identifiers.'
      USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(DISTINCT u.id)
  INTO v_distinct_count
  FROM pg_catalog.unnest(p_media_ids) AS u(id);

  IF v_distinct_count <> v_input_count THEN
    RAISE EXCEPTION 'Reordering payload cannot contain duplicate media identifiers.'
      USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(*)
  INTO v_match_count
  FROM pg_catalog.unnest(p_media_ids) AS u(id)
  WHERE u.id = ANY (v_existing_ids);

  IF v_match_count <> v_input_count THEN
    RAISE EXCEPTION 'Reordering payload contains identifiers outside this project.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.project_media AS pm
  SET sort_order = ordered.new_order
  FROM (
    SELECT u.id, u.ordinality::integer AS new_order
    FROM pg_catalog.unnest(p_media_ids) WITH ORDINALITY AS u(id, ordinality)
  ) AS ordered
  WHERE pm.id = ordered.id
    AND pm.project_id = p_project_id;

  RETURN pg_catalog.jsonb_build_object(
    'projectId', p_project_id,
    'count', v_input_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reorder_project_media(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reorder_project_media(uuid, uuid[]) TO authenticated;

COMMIT;
