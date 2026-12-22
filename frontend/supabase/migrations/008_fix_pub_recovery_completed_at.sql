-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Migration 008 (PROPOSED / NOT APPLIED)
-- Purpose: Replace nonexistent `completed_at` reference in
--   `public.complete_project_publication_recovery_op` with canonical `updated_at`
--   from Migration 004 `public.project_publication_ops`.
--
-- Consolidated Audit Result:
--   Scanned all 12 reconstructed public tables across Migrations 001–007.
--   `public.project_publication_ops.completed_at` was the ONLY missing INSERT/UPDATE
--   column in Migrations 006 and 007.
--   Preserves all Migration 007 recovery authority, deletion-lock refusal,
--   token scoping, SECURITY DEFINER, and service_role ACL protections unchanged.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.complete_project_publication_recovery_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_recovery_operation_id uuid,
  p_admin_user_id uuid,
  p_outcome text,
  p_publication_status text DEFAULT NULL,
  p_new_generation bigint DEFAULT NULL,
  p_cover_image jsonb DEFAULT NULL,
  p_evidence jsonb DEFAULT '{}'::jsonb,
  p_error_message text DEFAULT ''
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_op public.project_publication_ops%ROWTYPE;
  v_now timestamptz;
  v_final_state text;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN (
    'fully_published', 'fully_unpublished', 'partial_transition',
    'missing_asset', 'identity_mismatch', 'uncertain'
  ) THEN RAISE EXCEPTION 'Unsupported publication recovery outcome.' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_project.active_publication_state IN ('deleting', 'deletion_failed') THEN
    RAISE EXCEPTION 'Project deletion lock active; publication recovery blocked.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_op
  FROM public.project_publication_ops
  WHERE id = p_operation_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publication operation not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_op.target_status NOT IN ('Draft', 'Published') THEN
    RAISE EXCEPTION 'Only Draft or Published operations may use publication recovery.' USING ERRCODE = '22023'; END IF;

  IF v_op.status = 'completed' AND p_outcome IN ('fully_published', 'fully_unpublished') THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'idempotentReplay', true, 'outcome', v_op.recovery_outcome,
      'projectId', p_project_id, 'operationId', p_operation_id
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_op.mutation_authorized_at IS NULL
     OR v_op.recovery_operation_id IS DISTINCT FROM p_recovery_operation_id
     OR v_op.recovery_initiated_by IS DISTINCT FROM p_admin_user_id
     OR v_op.recovery_lease_expires_at IS NULL
     OR v_op.recovery_lease_expires_at <= v_now
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id THEN
    RAISE EXCEPTION 'Publication recovery token is stale, expired, or invalid.' USING ERRCODE = '40001'; END IF;

  -- Non-completing outcomes MUST preserve recovery_required and keep active_publication_op_id locked.
  IF p_outcome IN ('partial_transition', 'missing_asset', 'identity_mismatch', 'uncertain') THEN
    UPDATE public.project_publication_ops
    SET recovery_outcome = p_outcome,
        recovery_operation_id = NULL,
        recovery_lease_expires_at = NULL,
        error_message = LEFT(COALESCE(p_error_message, ''), 1000)
    WHERE id = p_operation_id AND recovery_operation_id = p_recovery_operation_id;

    RETURN pg_catalog.jsonb_build_object(
      'ok', false, 'resolved', false, 'outcome', p_outcome,
      'projectState', 'recovery_required', 'projectLockRetained', true
    );
  END IF;

  -- Completing outcomes require verified per-asset evidence & non-regressing generation.
  IF p_evidence IS NULL
     OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object'
     OR COALESCE((p_evidence->>'allAssetsVerified')::boolean, false) IS NOT TRUE
     OR jsonb_typeof(p_evidence->'checkedAssets') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_evidence->'checkedAssets') = 0 THEN
    RAISE EXCEPTION 'Verified per-asset evidence is required for publication recovery completion.' USING ERRCODE = '22023'; END IF;

  IF p_outcome = 'fully_published' AND p_publication_status IS DISTINCT FROM 'Published' THEN
    RAISE EXCEPTION 'fully_published outcome requires Published status.' USING ERRCODE = '22023'; END IF;
  IF p_outcome = 'fully_unpublished' AND p_publication_status IS DISTINCT FROM 'Draft' THEN
    RAISE EXCEPTION 'fully_unpublished outcome requires Draft status.' USING ERRCODE = '22023'; END IF;
  IF p_new_generation IS NULL OR p_new_generation < v_project.publication_generation THEN
    RAISE EXCEPTION 'Publication generation cannot regress during recovery.' USING ERRCODE = '22023'; END IF;

  v_final_state := CASE p_publication_status WHEN 'Published' THEN 'published' ELSE 'idle' END;

  -- Narrow transaction-local token strictly for this verified publication recovery completion.
  PERFORM public._grant_deletion_authority_token(p_operation_id);
  PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');
  UPDATE public.projects
  SET publication_status = p_publication_status,
      publication_generation = p_new_generation,
      cover_image = COALESCE(p_cover_image, cover_image),
      active_publication_op_id = NULL,
      active_publication_state = v_final_state,
      active_publication_expires_at = NULL
  WHERE id = p_project_id;
  PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');
  PERFORM public._revoke_deletion_authority_token(p_operation_id);

  UPDATE public.project_publication_ops
  SET status = 'completed',
      recovery_outcome = p_outcome,
      recovery_operation_id = NULL,
      recovery_lease_expires_at = NULL,
      updated_at = v_now,
      result_payload = pg_catalog.jsonb_build_object('outcome', p_outcome, 'evidence', p_evidence),
      error_message = ''
  WHERE id = p_operation_id AND recovery_operation_id = p_recovery_operation_id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'resolved', true, 'outcome', p_outcome,
    'projectId', p_project_id, 'operationId', p_operation_id,
    'publicationStatus', p_publication_status,
    'publicationGeneration', p_new_generation,
    'projectState', v_final_state
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_project_publication_recovery_op(uuid,uuid,uuid,uuid,text,text,bigint,jsonb,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_project_publication_recovery_op(uuid,uuid,uuid,uuid,text,text,bigint,jsonb,jsonb,text) TO service_role;

COMMIT;
