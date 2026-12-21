-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Hardened Rollback for Migration 006
-- Reverts 006_lease_clock_and_deletion_authority.sql safely to Migration 005 state.
--
-- SAFETY INVARIANT:
--   Refuses rollback if unresolved cleanup records exist (`pending_reconcile` or
--   `reconcile_failed` tombstones, unexpired upload authorizations, or projects
--   in `deleting`/`deletion_failed`/`recovery_required`).
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_unresolved_tombstones integer := 0;
  v_open_auths integer := 0;
  v_unresolved_registrations integer := 0;
  v_unresolved_media_deletions integer := 0;
  v_unresolved_retired_cleanups integer := 0;
  v_unresolved_pub_recoveries integer := 0;
  v_unresolved_deletes integer := 0;
BEGIN
  IF to_regclass('public.deleted_project_tombstones') IS NOT NULL THEN
    SELECT COUNT(*)::integer INTO v_unresolved_tombstones
    FROM public.deleted_project_tombstones
    WHERE status <> 'cleaned';
  END IF;

  IF to_regclass('public.project_upload_authorizations') IS NOT NULL THEN
    SELECT COUNT(*)::integer INTO v_open_auths
    FROM public.project_upload_authorizations
    WHERE status IN ('issued', 'registered', 'revoked')
      AND signature_expires_at > pg_catalog.clock_timestamp();

    SELECT COUNT(*)::integer INTO v_unresolved_registrations
    FROM public.project_upload_authorizations
    WHERE status IN ('registering', 'recovery_required');
  END IF;

  IF to_regclass('public.media_deletion_ops') IS NOT NULL THEN
    SELECT COUNT(*)::integer INTO v_unresolved_media_deletions
    FROM public.media_deletion_ops
    WHERE status IN ('in_progress', 'recovery_required');
  END IF;

  IF to_regclass('public.retired_asset_cleanup_ops') IS NOT NULL THEN
    SELECT COUNT(*)::integer INTO v_unresolved_retired_cleanups
    FROM public.retired_asset_cleanup_ops
    WHERE status IN ('in_progress', 'recovery_required');
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'project_publication_ops'
      AND column_name = 'recovery_operation_id'
  ) THEN
    SELECT COUNT(*)::integer INTO v_unresolved_pub_recoveries
    FROM public.project_publication_ops
    WHERE status = 'in_progress' AND mutation_authorized_at IS NOT NULL;
  END IF;

  SELECT COUNT(*)::integer INTO v_unresolved_deletes
  FROM public.projects
  WHERE active_publication_state IN ('deleting', 'deletion_failed', 'recovery_required');

  IF v_unresolved_tombstones > 0
     OR v_open_auths > 0
     OR v_unresolved_registrations > 0
     OR v_unresolved_media_deletions > 0
     OR v_unresolved_retired_cleanups > 0
     OR v_unresolved_pub_recoveries > 0
     OR v_unresolved_deletes > 0 THEN
    RAISE EXCEPTION
      'Rollback blocked to prevent data/cleanup loss (unresolved_tombstones=%, open_upload_auths=%, unresolved_registrations=%, unresolved_media_deletions=%, unresolved_retired_cleanups=%, unresolved_pub_recoveries=%, locked_projects=%). Reconcile or archive records first.',
      v_unresolved_tombstones, v_open_auths, v_unresolved_registrations, v_unresolved_media_deletions, v_unresolved_retired_cleanups, v_unresolved_pub_recoveries, v_unresolved_deletes
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- 1. Drop Migration 006 triggers and helper functions
DROP TRIGGER IF EXISTS trg_cms_maintenance_state_updated_at ON public.cms_maintenance_state;
DROP TRIGGER IF EXISTS trg_retired_asset_cleanup_ops_updated_at ON public.retired_asset_cleanup_ops;
DROP TRIGGER IF EXISTS trg_media_deletion_ops_updated_at ON public.media_deletion_ops;
DROP TRIGGER IF EXISTS trg_guard_project_media_active_deletion ON public.project_media;
DROP TRIGGER IF EXISTS trg_guard_projects_active_deletion ON public.projects;

REVOKE ALL ON FUNCTION public.set_cms_mutation_maintenance(boolean, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.set_cms_mutation_maintenance(boolean, text);

REVOKE ALL ON FUNCTION public._is_cms_maintenance_paused() FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public._is_cms_maintenance_paused();

REVOKE ALL ON FUNCTION public._has_valid_workflow_tx_token(uuid, text) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public._has_valid_workflow_tx_token(uuid, text);

REVOKE ALL ON FUNCTION public._revoke_workflow_tx_token(uuid, text) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public._revoke_workflow_tx_token(uuid, text);

REVOKE ALL ON FUNCTION public._grant_workflow_tx_token(uuid, text) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public._grant_workflow_tx_token(uuid, text);

REVOKE ALL ON FUNCTION public.guard_project_media_during_active_deletion() FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.guard_project_media_during_active_deletion();

REVOKE ALL ON FUNCTION public.guard_projects_during_active_deletion() FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.guard_projects_during_active_deletion();

REVOKE ALL ON FUNCTION public._project_in_deletion_or_recovery_lock(uuid) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public._project_in_deletion_or_recovery_lock(uuid);

REVOKE ALL ON FUNCTION public._has_valid_deletion_authority_token(uuid) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public._has_valid_deletion_authority_token(uuid);

REVOKE ALL ON FUNCTION public._revoke_deletion_authority_token(uuid) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public._revoke_deletion_authority_token(uuid);

REVOKE ALL ON FUNCTION public._grant_deletion_authority_token(uuid) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public._grant_deletion_authority_token(uuid);

-- 2. Drop new Migration 006 RPCs (exact signatures!)
REVOKE ALL ON FUNCTION public.reconcile_deleted_project_tombstone(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.reconcile_deleted_project_tombstone(uuid, uuid, boolean, text);

REVOKE ALL ON FUNCTION public.claim_deleted_project_tombstones_for_sweep(uuid, uuid, boolean, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.claim_deleted_project_tombstones_for_sweep(uuid, uuid, boolean, integer, integer);

REVOKE ALL ON FUNCTION public.complete_project_deletion_op(uuid, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.complete_project_deletion_op(uuid, uuid, jsonb, uuid);

REVOKE ALL ON FUNCTION public.complete_project_deletion_recovery(uuid, boolean, uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.complete_project_deletion_recovery(uuid, boolean, uuid);

REVOKE ALL ON FUNCTION public.release_project_deletion_op(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.release_project_deletion_op(uuid, uuid, text, text);

REVOKE ALL ON FUNCTION public.acquire_project_deletion_op(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.acquire_project_deletion_op(uuid, uuid, integer);

-- 2b. Drop I5 publication recovery & SEC-17a/b/c/d RPCs (exact signatures!)
REVOKE ALL ON FUNCTION public.complete_project_publication_recovery_op(uuid, uuid, uuid, uuid, text, text, bigint, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.complete_project_publication_recovery_op(uuid, uuid, uuid, uuid, text, text, bigint, jsonb, jsonb, text);

REVOKE ALL ON FUNCTION public.acquire_project_publication_recovery_op(uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.acquire_project_publication_recovery_op(uuid, uuid, uuid, integer);

REVOKE ALL ON FUNCTION public.cancel_expired_unstarted_project_publication_op(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.cancel_expired_unstarted_project_publication_op(uuid, uuid, uuid, text);

REVOKE ALL ON FUNCTION public.complete_retired_asset_cleanup_op(uuid, uuid, uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.complete_retired_asset_cleanup_op(uuid, uuid, uuid, text, jsonb, text);

REVOKE ALL ON FUNCTION public.acquire_retired_asset_cleanup_op(uuid, uuid, uuid, text, text, text, text, bigint, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.acquire_retired_asset_cleanup_op(uuid, uuid, uuid, text, text, text, text, bigint, uuid, integer);

REVOKE ALL ON FUNCTION public.complete_media_deletion_recovery_op(uuid, uuid, uuid, uuid, uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.complete_media_deletion_recovery_op(uuid, uuid, uuid, uuid, uuid, text, jsonb, text);

REVOKE ALL ON FUNCTION public.acquire_media_deletion_recovery_op(uuid, uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.acquire_media_deletion_recovery_op(uuid, uuid, uuid, uuid, integer);

REVOKE ALL ON FUNCTION public.cancel_expired_unauthorized_media_deletion_op(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.cancel_expired_unauthorized_media_deletion_op(uuid, uuid, uuid, uuid, text);

REVOKE ALL ON FUNCTION public.complete_project_upload_registration_recovery(uuid, uuid, uuid, uuid, text, jsonb, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.complete_project_upload_registration_recovery(uuid, uuid, uuid, uuid, text, jsonb, boolean, text);

REVOKE ALL ON FUNCTION public.acquire_project_upload_registration_recovery(uuid, uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.acquire_project_upload_registration_recovery(uuid, uuid, uuid, uuid, integer);

REVOKE ALL ON FUNCTION public.mark_media_deletion_recovery_required(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.mark_media_deletion_recovery_required(uuid, uuid, uuid, uuid, text);

REVOKE ALL ON FUNCTION public.complete_media_deletion_op(uuid, uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.complete_media_deletion_op(uuid, uuid, uuid, uuid, jsonb);

REVOKE ALL ON FUNCTION public.authorize_media_deletion_destroy(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.authorize_media_deletion_destroy(uuid, uuid, uuid, uuid);

REVOKE ALL ON FUNCTION public.acquire_media_deletion_op(uuid, uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.acquire_media_deletion_op(uuid, uuid, uuid, uuid, integer);

REVOKE ALL ON FUNCTION public.fence_project_upload_registration(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.fence_project_upload_registration(uuid, uuid, uuid, uuid);

REVOKE ALL ON FUNCTION public.finalize_project_upload_registration(uuid, uuid, uuid, uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.finalize_project_upload_registration(uuid, uuid, uuid, uuid, jsonb, boolean);

REVOKE ALL ON FUNCTION public.authorize_project_publication_mutation(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.authorize_project_publication_mutation(uuid, uuid, uuid, text);

REVOKE ALL ON FUNCTION public.mark_project_upload_registered(uuid, text, text, uuid, text, bigint, text, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.mark_project_upload_registered(uuid, text, text, uuid, text, bigint, text, text, uuid);

REVOKE ALL ON FUNCTION public.mark_project_upload_registered(uuid, text, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.mark_project_upload_registered(uuid, text, text, uuid);

REVOKE ALL ON FUNCTION public.reserve_project_upload_authorization(uuid, text, text, text, text, bigint, uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.reserve_project_upload_authorization(uuid, text, text, text, text, bigint, uuid);

REVOKE ALL ON FUNCTION public.abort_unstarted_project_publication_op(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.abort_unstarted_project_publication_op(uuid, uuid, text);

REVOKE ALL ON FUNCTION public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text, uuid);

-- 3. Drop Migration 006 tables & service helper
DROP TABLE IF EXISTS public.cms_maintenance_state;
DROP TABLE IF EXISTS public.internal_workflow_tx_tokens;
DROP TABLE IF EXISTS public.retired_asset_cleanup_ops;
DROP TABLE IF EXISTS public.media_deletion_ops;
DROP TABLE IF EXISTS public.deleted_project_tombstones;
DROP TABLE IF EXISTS public.project_upload_authorizations;
DROP TABLE IF EXISTS public.deletion_authority_tx_tokens;

-- 4. Clean completed 'Delete' audit rows and restore 004 constraints
DELETE FROM public.project_publication_ops
WHERE target_status = 'Delete'
  AND status <> 'in_progress';

ALTER TABLE public.project_publication_ops
  DROP CONSTRAINT IF EXISTS chk_project_publication_ops_target_status;

ALTER TABLE public.project_publication_ops
  ADD CONSTRAINT chk_project_publication_ops_target_status
  CHECK (target_status IN ('Draft', 'Published'));

ALTER TABLE public.projects
  DROP CONSTRAINT IF EXISTS chk_projects_active_publication_state;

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

-- 5. Restore exact Migration 002 & 005 definitions (must drop internal core after delete_eligible_draft_project)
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
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required to delete studio projects.'
      USING ERRCODE = '42501';
  END IF;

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

  IF v_project.cover_image IS NULL
     OR pg_catalog.jsonb_typeof(v_project.cover_image) <> 'object'
     OR v_project.cover_image <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Only projects with an empty cover_image ({}) may be deleted.'
      USING ERRCODE = '23503';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.project_media AS pm WHERE pm.project_id = p_project_id
  )
  INTO v_has_media;

  IF v_has_media IS NOT FALSE THEN
    RAISE EXCEPTION 'Projects with attached media records cannot be deleted.'
      USING ERRCODE = '23503';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.inquiries AS inq WHERE inq.project_id = p_project_id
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

REVOKE ALL ON FUNCTION public._execute_eligible_draft_project_delete(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public._execute_eligible_draft_project_delete(uuid, uuid);

REVOKE ALL ON FUNCTION public._is_trusted_service_caller() FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public._is_trusted_service_caller();

CREATE OR REPLACE FUNCTION public.assert_project_publication_op_held(
  p_project_id uuid,
  p_operation_id uuid,
  p_extend_seconds integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_op record;
  v_new_expiry timestamptz;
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

  SELECT p.id, p.active_publication_op_id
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
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id
     OR v_op.lock_expires_at <= now() THEN
    RAISE EXCEPTION 'Stale or expired worker fenced before external mutation.'
      USING ERRCODE = '40001';
  END IF;

  v_new_expiry := v_op.lock_expires_at;
  IF COALESCE(p_extend_seconds, 0) > 0 THEN
    v_new_expiry := GREATEST(
      v_op.lock_expires_at,
      now() + pg_catalog.make_interval(secs => LEAST(p_extend_seconds, 120))
    );
    UPDATE public.project_publication_ops
    SET lock_expires_at = v_new_expiry
    WHERE id = p_operation_id;

    UPDATE public.projects
    SET active_publication_expires_at = v_new_expiry
    WHERE id = p_project_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'held', true,
    'operationId', p_operation_id,
    'lockExpiresAt', v_new_expiry
  );
END;
$$;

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
