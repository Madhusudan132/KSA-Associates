-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Phase 12.6 Pre-Mutation Lease Guard
-- Target: PostgreSQL 15+ / Supabase (South Asia - Mumbai / vztdgecraxzzlkadboxy)
-- Purpose:
--   Prevent expired or displaced Edge Function workers from executing external
--   Cloudinary mutations after lock expiration or newer lock acquisition.
-- ============================================================================

BEGIN;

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

REVOKE ALL ON FUNCTION public.assert_project_publication_op_held(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_project_publication_op_held(uuid, uuid, integer) TO authenticated;

COMMIT;
