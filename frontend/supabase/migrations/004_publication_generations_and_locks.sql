-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Phase 12.5 Publication Generations & Locks
-- Target: PostgreSQL 15+ / Supabase (South Asia - Mumbai / vztdgecraxzzlkadboxy)
-- Purpose:
--   1. Support unique per-publish Cloudinary public identities (never reusing
--      retired public IDs) paired with immutable `cloudinary_asset_id`.
--   2. Store durable `draft_cloudinary_public_id` & `retired_public_ids[]` on
--      `public.project_media` for recovery, reconciliation, and orphan sweep.
--   3. Provide DB-backed distributed operation locking & fencing across Edge
--      Function isolates via `public.project_publication_ops` and atomic RPCs.
--   4. Preserve all existing RLS policies, project/media UUIDs, ordering, and
--      `delete_eligible_draft_project`.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Incremental Columns on public.projects & public.project_media
-- ----------------------------------------------------------------------------
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS publication_generation bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS active_publication_op_id uuid,
  ADD COLUMN IF NOT EXISTS active_publication_state text NOT NULL DEFAULT 'idle',
  ADD COLUMN IF NOT EXISTS active_publication_expires_at timestamptz;

ALTER TABLE public.project_media
  ADD COLUMN IF NOT EXISTS draft_cloudinary_public_id text,
  ADD COLUMN IF NOT EXISTS publication_generation bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS retired_public_ids text[] NOT NULL DEFAULT '{}'::text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_projects_publication_generation'
      AND conrelid = 'public.projects'::regclass
  ) THEN
    ALTER TABLE public.projects
      ADD CONSTRAINT chk_projects_publication_generation
      CHECK (publication_generation >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_projects_active_publication_state'
      AND conrelid = 'public.projects'::regclass
  ) THEN
    ALTER TABLE public.projects
      ADD CONSTRAINT chk_projects_active_publication_state
      CHECK (
        active_publication_state IN (
          'idle',
          'publishing',
          'published',
          'unpublishing',
          'compensating',
          'recovery_required',
          'partial_failure'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_project_media_draft_public_id'
      AND conrelid = 'public.project_media'::regclass
  ) THEN
    ALTER TABLE public.project_media
      ADD CONSTRAINT chk_project_media_draft_public_id
      CHECK (
        draft_cloudinary_public_id IS NULL
        OR char_length(btrim(draft_cloudinary_public_id)) > 0
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_project_media_publication_generation'
      AND conrelid = 'public.project_media'::regclass
  ) THEN
    ALTER TABLE public.project_media
      ADD CONSTRAINT chk_project_media_publication_generation
      CHECK (publication_generation >= 0);
  END IF;
END
$$;

-- Safe idempotent backfill of immutable Draft identities for existing rows
UPDATE public.project_media AS pm
SET draft_cloudinary_public_id = CASE
  WHEN pm.cloudinary_delivery_type = 'authenticated' AND pm.cloudinary_public_id IS NOT NULL
    THEN pm.cloudinary_public_id
  ELSE 'ksa/projects/' || lower(pm.project_id::text) || '/draft/' || pm.id::text
END
WHERE pm.draft_cloudinary_public_id IS NULL
  AND pm.cloudinary_public_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_project_media_draft_public_id
  ON public.project_media (draft_cloudinary_public_id)
  WHERE draft_cloudinary_public_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Durable Distributed Operation Lock & Audit Table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_publication_ops (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  initiated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_status text NOT NULL CHECK (target_status IN ('Draft', 'Published')),
  target_generation bigint NOT NULL DEFAULT 0 CHECK (target_generation >= 0),
  generation_token text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (
      status IN (
        'in_progress',
        'completed',
        'pending_cdn',
        'compensated',
        'failed',
        'expired_recovered'
      )
    ),
  lock_expires_at timestamptz NOT NULL,
  media_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  result_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_project_publication_ops_active
  ON public.project_publication_ops (project_id)
  WHERE status = 'in_progress';

CREATE INDEX IF NOT EXISTS idx_project_publication_ops_project_created
  ON public.project_publication_ops (project_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_project_publication_ops_updated_at ON public.project_publication_ops;
CREATE TRIGGER trg_project_publication_ops_updated_at
  BEFORE UPDATE ON public.project_publication_ops
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.project_publication_ops ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.project_publication_ops FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.project_publication_ops TO authenticated;

DROP POLICY IF EXISTS project_publication_ops_admin_select ON public.project_publication_ops;
CREATE POLICY project_publication_ops_admin_select
  ON public.project_publication_ops
  FOR SELECT
  TO authenticated
  USING (public.is_admin() IS TRUE);

-- ----------------------------------------------------------------------------
-- 3. Durable Lock Acquisition & Generation Allocation RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquire_project_publication_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_target_status text,
  p_ttl_seconds integer DEFAULT 90
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_existing_op record;
  v_active_op record;
  v_recovered_op_id uuid := NULL;
  v_next_gen bigint;
  v_gen_token text;
  v_expires_at timestamptz;
  v_media_rows jsonb;
  v_ttl integer;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required for project visibility transitions.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'Publication operation locking requires READ COMMITTED isolation.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_project_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Valid project UUID and operation UUID are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_target_status IS DISTINCT FROM 'Published'
     AND p_target_status IS DISTINCT FROM 'Draft' THEN
    RAISE EXCEPTION 'Unsupported publication target status.'
      USING ERRCODE = '22023';
  END IF;

  v_ttl := LEAST(GREATEST(COALESCE(p_ttl_seconds, 90), 15), 300);

  SELECT
    p.id,
    p.title,
    p.publication_status,
    p.publication_generation,
    p.cover_image,
    p.active_publication_op_id,
    p.active_publication_state,
    p.active_publication_expires_at,
    p.updated_at
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Idempotency check for repeated requests with the same operation ID
  SELECT *
  INTO v_existing_op
  FROM public.project_publication_ops AS op
  WHERE op.id = p_operation_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_op.project_id <> p_project_id THEN
      RAISE EXCEPTION 'Operation UUID belongs to a different project.'
        USING ERRCODE = '22023';
    END IF;

    IF v_existing_op.status = 'in_progress' THEN
      IF v_existing_op.lock_expires_at > now() THEN
        RETURN pg_catalog.jsonb_build_object(
          'acquired', false,
          'replay', false,
          'conflict', true,
          'reason', 'operation_already_in_progress',
          'activeOpId', v_existing_op.id,
          'activeTargetStatus', v_existing_op.target_status,
          'lockExpiresAt', v_existing_op.lock_expires_at
        );
      END IF;

      UPDATE public.project_publication_ops
      SET
        status = 'expired_recovered',
        error_message = 'Operation lock expired before completion.'
      WHERE id = v_existing_op.id;

      UPDATE public.projects
      SET
        active_publication_op_id = NULL,
        active_publication_state = 'recovery_required',
        active_publication_expires_at = NULL
      WHERE id = p_project_id
        AND active_publication_op_id = v_existing_op.id;

      RETURN pg_catalog.jsonb_build_object(
        'acquired', false,
        'replay', true,
        'conflict', false,
        'opStatus', 'expired_recovered',
        'targetGeneration', v_existing_op.target_generation,
        'generationToken', v_existing_op.generation_token,
        'resultPayload', v_existing_op.result_payload
      );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'acquired', false,
      'replay', true,
      'conflict', false,
      'opStatus', v_existing_op.status,
      'targetGeneration', v_existing_op.target_generation,
      'generationToken', v_existing_op.generation_token,
      'resultPayload', v_existing_op.result_payload
    );
  END IF;

  -- Reject concurrent active operations; recover expired stale locks safely
  SELECT *
  INTO v_active_op
  FROM public.project_publication_ops AS op
  WHERE op.project_id = p_project_id
    AND op.status = 'in_progress'
  FOR UPDATE;

  IF FOUND THEN
    IF v_active_op.lock_expires_at > now() THEN
      RETURN pg_catalog.jsonb_build_object(
        'acquired', false,
        'replay', false,
        'conflict', true,
        'reason', 'concurrent_operation_active',
        'activeOpId', v_active_op.id,
        'activeTargetStatus', v_active_op.target_status,
        'activeGeneration', v_active_op.target_generation,
        'lockExpiresAt', v_active_op.lock_expires_at
      );
    END IF;

    UPDATE public.project_publication_ops
    SET
      status = 'expired_recovered',
      error_message = 'Stale lock expired and recovered by subsequent worker.'
    WHERE id = v_active_op.id;

    v_recovered_op_id := v_active_op.id;
  END IF;

  v_next_gen := CASE
    WHEN p_target_status = 'Published' THEN v_project.publication_generation + 1
    ELSE v_project.publication_generation
  END;

  v_gen_token := 'g' || v_next_gen::text || '-' ||
    pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 8);
  v_expires_at := now() + pg_catalog.make_interval(secs => v_ttl);

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', pm.id,
        'type', pm.type,
        'url', pm.url,
        'thumbnail_url', pm.thumbnail_url,
        'poster_url', pm.poster_url,
        'alt', pm.alt,
        'width', pm.width,
        'height', pm.height,
        'sort_order', pm.sort_order,
        'cloudinary_asset_id', pm.cloudinary_asset_id,
        'cloudinary_public_id', pm.cloudinary_public_id,
        'draft_cloudinary_public_id', pm.draft_cloudinary_public_id,
        'cloudinary_resource_type', pm.cloudinary_resource_type,
        'cloudinary_delivery_type', pm.cloudinary_delivery_type,
        'cloudinary_version', pm.cloudinary_version,
        'cloudinary_format', pm.cloudinary_format,
        'publication_generation', pm.publication_generation,
        'retired_public_ids', COALESCE(pm.retired_public_ids, ARRAY[]::text[])
      )
      ORDER BY pm.sort_order ASC, pm.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_media_rows
  FROM (
    SELECT m.*
    FROM public.project_media AS m
    WHERE m.project_id = p_project_id
    ORDER BY m.sort_order ASC, m.created_at ASC
    FOR UPDATE
  ) AS pm;

  INSERT INTO public.project_publication_ops (
    id,
    project_id,
    initiated_by,
    target_status,
    target_generation,
    generation_token,
    status,
    lock_expires_at,
    media_snapshot
  )
  VALUES (
    p_operation_id,
    p_project_id,
    auth.uid(),
    p_target_status,
    v_next_gen,
    v_gen_token,
    'in_progress',
    v_expires_at,
    v_media_rows
  );

  UPDATE public.projects
  SET
    active_publication_op_id = p_operation_id,
    active_publication_state = CASE
      WHEN p_target_status = 'Published' THEN 'publishing'
      ELSE 'unpublishing'
    END,
    active_publication_expires_at = v_expires_at
  WHERE id = p_project_id;

  RETURN pg_catalog.jsonb_build_object(
    'acquired', true,
    'replay', false,
    'conflict', false,
    'operationId', p_operation_id,
    'projectId', p_project_id,
    'projectTitle', v_project.title,
    'targetStatus', p_target_status,
    'currentStatus', v_project.publication_status,
    'currentGeneration', v_project.publication_generation,
    'targetGeneration', v_next_gen,
    'generationToken', v_gen_token,
    'recoveredStaleOpId', v_recovered_op_id,
    'lockExpiresAt', v_expires_at,
    'coverImage', v_project.cover_image,
    'media', v_media_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_project_publication_op(uuid, uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acquire_project_publication_op(uuid, uuid, text, integer) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Fenced Early Draft Hide RPC (hides Published project immediately on Unpublish)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_project_early_draft_during_op(
  p_project_id uuid,
  p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_op record;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.'
      USING ERRCODE = '0A000';
  END IF;

  SELECT p.id, p.publication_status, p.active_publication_op_id
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT op.id, op.status, op.lock_expires_at
  INTO v_op
  FROM public.project_publication_ops AS op
  WHERE op.id = p_operation_id
    AND op.project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_op.status <> 'in_progress'
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id THEN
    RAISE EXCEPTION 'Stale worker fenced: operation lock no longer held.'
      USING ERRCODE = '40001';
  END IF;

  UPDATE public.projects
  SET publication_status = 'Draft'
  WHERE id = p_project_id;

  RETURN pg_catalog.jsonb_build_object(
    'hidden', true,
    'projectId', p_project_id,
    'operationId', p_operation_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_project_early_draft_during_op(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_project_early_draft_during_op(uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Atomic Fenced Completion & Metadata Synchronization RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_project_publication_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_final_status text,
  p_publication_status text,
  p_project_state text,
  p_new_generation bigint,
  p_cover_image jsonb,
  p_media_updates jsonb DEFAULT '[]'::jsonb,
  p_result_payload jsonb DEFAULT '{}'::jsonb,
  p_error_message text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_op record;
  v_item jsonb;
  v_updated_project record;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_final_status NOT IN ('completed', 'pending_cdn', 'compensated', 'failed') THEN
    RAISE EXCEPTION 'Invalid operation completion status.'
      USING ERRCODE = '22023';
  END IF;

  IF p_publication_status NOT IN ('Draft', 'Published') THEN
    RAISE EXCEPTION 'Invalid publication status.'
      USING ERRCODE = '22023';
  END IF;

  IF p_publication_status = 'Published' AND p_final_status <> 'completed' THEN
    RAISE EXCEPTION 'Published status requires completed operation state.'
      USING ERRCODE = '22023';
  END IF;

  IF p_project_state NOT IN ('idle', 'published', 'recovery_required', 'partial_failure') THEN
    RAISE EXCEPTION 'Invalid active_publication_state.'
      USING ERRCODE = '22023';
  END IF;

  SELECT p.id, p.active_publication_op_id
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT op.id, op.status
  INTO v_op
  FROM public.project_publication_ops AS op
  WHERE op.id = p_operation_id
    AND op.project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_op.status <> 'in_progress'
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id THEN
    RAISE EXCEPTION 'Stale worker fenced: operation lock no longer held by this worker.'
      USING ERRCODE = '40001';
  END IF;

  IF p_media_updates IS NOT NULL AND pg_catalog.jsonb_typeof(p_media_updates) = 'array' THEN
    FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_media_updates)
    LOOP
      UPDATE public.project_media AS pm
      SET
        url = COALESCE(NULLIF(v_item->>'url', ''), pm.url),
        thumbnail_url = COALESCE(v_item->>'thumbnail_url', pm.thumbnail_url),
        poster_url = COALESCE(v_item->>'poster_url', pm.poster_url),
        cloudinary_asset_id = COALESCE(NULLIF(v_item->>'cloudinary_asset_id', ''), pm.cloudinary_asset_id),
        cloudinary_public_id = COALESCE(NULLIF(v_item->>'cloudinary_public_id', ''), pm.cloudinary_public_id),
        draft_cloudinary_public_id = COALESCE(
          NULLIF(v_item->>'draft_cloudinary_public_id', ''),
          pm.draft_cloudinary_public_id
        ),
        cloudinary_delivery_type = COALESCE(
          NULLIF(v_item->>'cloudinary_delivery_type', ''),
          pm.cloudinary_delivery_type
        ),
        cloudinary_version = CASE
          WHEN (v_item->>'cloudinary_version') ~ '^[0-9]+$' AND (v_item->>'cloudinary_version')::bigint > 0
            THEN (v_item->>'cloudinary_version')::bigint
          ELSE pm.cloudinary_version
        END,
        cloudinary_format = COALESCE(v_item->>'cloudinary_format', pm.cloudinary_format),
        publication_generation = CASE
          WHEN (v_item->>'publication_generation') ~ '^[0-9]+$'
            THEN GREATEST(0, (v_item->>'publication_generation')::bigint)
          ELSE pm.publication_generation
        END,
        retired_public_ids = CASE
          WHEN v_item ? 'retired_public_ids' AND pg_catalog.jsonb_typeof(v_item->'retired_public_ids') = 'array'
            THEN (
              SELECT COALESCE(pg_catalog.array_agg(DISTINCT r_val), ARRAY[]::text[])
              FROM (
                SELECT pg_catalog.jsonb_array_elements_text(v_item->'retired_public_ids') AS r_val
              ) sub
              WHERE length(btrim(r_val)) > 0
            )
          ELSE pm.retired_public_ids
        END,
        width = CASE
          WHEN (v_item->>'width') ~ '^[0-9]+$' AND (v_item->>'width')::integer > 0
            THEN (v_item->>'width')::integer
          ELSE pm.width
        END,
        height = CASE
          WHEN (v_item->>'height') ~ '^[0-9]+$' AND (v_item->>'height')::integer > 0
            THEN (v_item->>'height')::integer
          ELSE pm.height
        END
      WHERE pm.id = (v_item->>'id')::uuid
        AND pm.project_id = p_project_id;
    END LOOP;
  END IF;

  UPDATE public.projects
  SET
    publication_status = p_publication_status,
    publication_generation = GREATEST(COALESCE(p_new_generation, 0), 0),
    cover_image = COALESCE(p_cover_image, cover_image),
    active_publication_op_id = NULL,
    active_publication_state = p_project_state,
    active_publication_expires_at = NULL
  WHERE id = p_project_id
  RETURNING id, publication_status, publication_generation, active_publication_state, cover_image, updated_at
  INTO v_updated_project;

  UPDATE public.project_publication_ops
  SET
    status = p_final_status,
    result_payload = COALESCE(p_result_payload, '{}'::jsonb),
    error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500)
  WHERE id = p_operation_id
    AND project_id = p_project_id;

  RETURN pg_catalog.jsonb_build_object(
    'completed', true,
    'operationId', p_operation_id,
    'opStatus', p_final_status,
    'publicationStatus', v_updated_project.publication_status,
    'publicationGeneration', v_updated_project.publication_generation,
    'projectState', v_updated_project.active_publication_state,
    'coverImage', v_updated_project.cover_image,
    'updatedAt', v_updated_project.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text) TO authenticated;

COMMIT;
