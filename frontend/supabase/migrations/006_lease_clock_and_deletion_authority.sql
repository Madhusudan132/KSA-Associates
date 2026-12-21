-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Phase 12.6.7 Security-Hardened Migration 006
-- Target: PostgreSQL 15+ / Supabase (South Asia - Mumbai / vztdgecraxzzlkadboxy)
-- Status: PROPOSED / NOT APPLIED
--
-- Security Controls Enforced:
--   SEC-01: `complete_project_deletion_recovery` restricted strictly to `service_role`.
--   SEC-02: `complete_project_deletion_op`, `mark_project_upload_registered`, and
--           `reserve_project_upload_authorization` restricted strictly to `service_role`;
--           `delete_eligible_draft_project(uuid)` invariants preserved via shared core.
--   SEC-03: `claim_deleted_project_tombstones_for_sweep` and
--           `reconcile_deleted_project_tombstone` restricted strictly to `service_role`.
--   SEC-04: Per-tombstone exclusive claim leases (`reconcile_worker_id`,
--           `reconcile_lease_expires_at`, `FOR UPDATE SKIP LOCKED`), stale worker
--           fencing (`40001`), minimum inter-sweep interval (`5 minutes`), DB-enforced
--           `next_retry_at` and `settlement_after_at` (`max_sig + 15m` grace).
--   SEC-06: Eliminates `current_user = 'postgres'` flaw inside `SECURITY DEFINER`
--           via ACL grants (`TO service_role`) + `_is_trusted_service_caller()` supporting
--           both legacy `service_role` JWTs and `sb_secret_...` PostgREST role switches.
--   SEC-07: `complete_project_publication_op` restricted strictly to `service_role`,
--           validating active initiator admin, target/status consistency, generation
--           non-regression, project-scoped paths, and immutable `cloudinary_asset_id`.
--   SEC-08: Trigger-enforced direct write lockdown preventing authenticated clients
--           from bypassing Edge Functions to alter workflow/publication/media columns.
--   SEC-09: Server-enforced `cms_maintenance_state` table + `set_cms_mutation_maintenance`
--           allowing safe cutover pause without blocking reads or public site delivery.
--   SEC-10: Legacy abort RPC disabled pending verified cancellation and recovery.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Extend Project & Operation States to Include Exclusive Deletion Authority
-- ----------------------------------------------------------------------------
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
      'partial_failure',
      'deleting',
      'deletion_failed'
    )
  );

DO $$
DECLARE
  v_cname text;
BEGIN
  FOR v_cname IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint AS c
    WHERE c.conrelid = 'public.project_publication_ops'::regclass
      AND c.contype = 'c'
      AND pg_catalog.pg_get_constraintdef(c.oid) ILIKE '%target_status%'
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER TABLE public.project_publication_ops DROP CONSTRAINT %I',
      v_cname
    );
  END LOOP;
END
$$;

ALTER TABLE public.project_publication_ops
  ADD CONSTRAINT chk_project_publication_ops_target_status
  CHECK (target_status IN ('Draft', 'Published', 'Delete'));

  -- SEC-11: Durable publication mutation authorization marker.
ALTER TABLE public.project_publication_ops
  ADD COLUMN IF NOT EXISTS mutation_authorized_at timestamptz;

-- I5 (SEC-10/11): Durable controlled recovery columns for expired/interrupted publication ops.
ALTER TABLE public.project_publication_ops
  ADD COLUMN IF NOT EXISTS recovery_operation_id uuid,
  ADD COLUMN IF NOT EXISTS recovery_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS recovery_lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS recovery_initiated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recovery_attempts integer NOT NULL DEFAULT 0 CHECK (recovery_attempts >= 0),
  ADD COLUMN IF NOT EXISTS recovery_outcome text
    CHECK (
      recovery_outcome IS NULL OR recovery_outcome IN (
        'cancelled_unstarted',
        'fully_published',
        'fully_unpublished',
        'partial_transition',
        'missing_asset',
        'identity_mismatch',
        'uncertain'
      )
    );

CREATE INDEX IF NOT EXISTS idx_project_publication_ops_recovery
  ON public.project_publication_ops (project_id, status, mutation_authorized_at);

-- Conservatively classify existing in-progress publication operations.
UPDATE public.project_publication_ops
SET mutation_authorized_at = pg_catalog.clock_timestamp()
WHERE status = 'in_progress'
  AND target_status IN ('Draft', 'Published')
  AND mutation_authorized_at IS NULL;

-- ----------------------------------------------------------------------------
-- 2. Unforgeable Internal Execution-Token Table (No Client/Admin Grants)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.deletion_authority_tx_tokens (
  op_id uuid PRIMARY KEY,
  tx_id bigint NOT NULL,
  backend_pid integer NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

ALTER TABLE public.deletion_authority_tx_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.deletion_authority_tx_tokens FROM PUBLIC, anon, authenticated;

-- Unforgeable transaction+backend-scoped token table authorizing sanctioned RPC mutations
CREATE TABLE IF NOT EXISTS public.internal_workflow_tx_tokens (
  tx_id bigint NOT NULL,
  backend_pid integer NOT NULL,
  scope_id uuid NOT NULL,
  action_kind text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tx_id, backend_pid, scope_id, action_kind)
);

ALTER TABLE public.internal_workflow_tx_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.internal_workflow_tx_tokens FROM PUBLIC, anon, authenticated;

-- Server-enforced deployment maintenance gate (readable status, service_role-only toggle)
CREATE TABLE IF NOT EXISTS public.cms_maintenance_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  mutations_paused boolean NOT NULL DEFAULT false,
  cutoff_at timestamptz,
  reason text NOT NULL DEFAULT '',
  updated_by text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.cms_maintenance_state (id, mutations_paused, cutoff_at, reason, updated_by)
VALUES (true, false, NULL, '', 'migration_006')
ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS trg_cms_maintenance_state_updated_at ON public.cms_maintenance_state;
CREATE TRIGGER trg_cms_maintenance_state_updated_at
  BEFORE UPDATE ON public.cms_maintenance_state
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.cms_maintenance_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_maintenance_state FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.cms_maintenance_state TO anon, authenticated;

DROP POLICY IF EXISTS cms_maintenance_state_public_select ON public.cms_maintenance_state;
CREATE POLICY cms_maintenance_state_public_select
  ON public.cms_maintenance_state
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- ----------------------------------------------------------------------------
-- 3. Upload Signature Reservation & Deletion Tombstone Tables
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_upload_authorizations (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  public_id text NOT NULL CHECK (char_length(btrim(public_id)) > 0),
  draft_public_id text NOT NULL CHECK (char_length(btrim(draft_public_id)) > 0),
  resource_type text NOT NULL CHECK (resource_type IN ('image', 'video')),
  delivery_type text NOT NULL CHECK (delivery_type IN ('authenticated', 'upload')),
  signature_timestamp bigint NOT NULL CHECK (signature_timestamp > 0),
  signature_expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'issued'
CHECK (status IN (
  'issued',
  'registering',
  'registered',
  'recovery_required',
  'revoked',
  'cleaned',
  'expired'
)),
  initiated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- SEC-16: Durable registration authority.
registration_operation_id uuid,
registration_started_at timestamptz,
registration_completed_at timestamptz,
registered_media_id uuid,
  registration_asset_id text CHECK (char_length(btrim(registration_asset_id)) > 0),
  registration_asset_version bigint CHECK (registration_asset_version > 0),
  registration_replace_media_id uuid,
  reserved_project_status text NOT NULL CHECK (reserved_project_status IN ('Draft', 'Published')),
  reserved_generation bigint NOT NULL CHECK (reserved_generation >= 0),
  registration_project_status text
    CHECK (
      registration_project_status IN ('Draft', 'Published')
    ),
  registration_generation bigint
    CHECK (registration_generation >= 0),
  -- SEC-17c: Durable recovery authority for fenced/interrupted registrations.
  recovery_operation_id uuid,
  recovery_started_at timestamptz,
  recovery_lease_expires_at timestamptz,
  recovery_initiated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  recovery_attempts integer NOT NULL DEFAULT 0 CHECK (recovery_attempts >= 0),
  recovery_last_error text NOT NULL DEFAULT '',
  recovery_outcome text
    CHECK (
      recovery_outcome IN (
        'matched_completed',
        'identity_mismatch',
        'asset_not_found',
        'uncertain',
        'already_registered'
      )
    ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_project_upload_auth_public_id
  ON public.project_upload_authorizations (public_id);

CREATE INDEX IF NOT EXISTS idx_project_upload_auth_project_status
  ON public.project_upload_authorizations (project_id, status, signature_expires_at);
  -- SEC-16: Only one unresolved registration per project.
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_upload_active_registration
  ON public.project_upload_authorizations (project_id)
  WHERE status IN ('registering', 'recovery_required');

DROP TRIGGER IF EXISTS trg_project_upload_authorizations_updated_at ON public.project_upload_authorizations;
CREATE TRIGGER trg_project_upload_authorizations_updated_at
  BEFORE UPDATE ON public.project_upload_authorizations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.project_upload_authorizations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.project_upload_authorizations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.project_upload_authorizations TO authenticated;

DROP POLICY IF EXISTS project_upload_authorizations_admin_select ON public.project_upload_authorizations;
CREATE POLICY project_upload_authorizations_admin_select
  ON public.project_upload_authorizations
  FOR SELECT
  TO authenticated
  USING (public.is_admin() IS TRUE);

CREATE TABLE IF NOT EXISTS public.deleted_project_tombstones (
  project_id uuid PRIMARY KEY,
  project_slug text NOT NULL DEFAULT '',
  cloudinary_prefix text NOT NULL CHECK (cloudinary_prefix ~ '^ksa/projects/[0-9a-f-]+/$'),
  deletion_op_id uuid,
  outstanding_auth_count integer NOT NULL DEFAULT 0 CHECK (outstanding_auth_count >= 0),
  outstanding_public_ids text[] NOT NULL DEFAULT '{}'::text[],
  max_signature_expires_at timestamptz NOT NULL,
  settlement_after_at timestamptz NOT NULL,
  zero_inventory_passes integer NOT NULL DEFAULT 0 CHECK (zero_inventory_passes >= 0),
  last_zero_pass_at timestamptz,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  next_retry_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  reconcile_worker_id uuid,
  reconcile_lease_expires_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending_reconcile'
    CHECK (status IN ('pending_reconcile', 'cleaned', 'reconcile_failed')),
  last_reconciled_at timestamptz,
  settled_at timestamptz,
  deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_deleted_project_tombstones_pending
  ON public.deleted_project_tombstones (status, next_retry_at, reconcile_lease_expires_at, settlement_after_at);

DROP TRIGGER IF EXISTS trg_deleted_project_tombstones_updated_at ON public.deleted_project_tombstones;
CREATE TRIGGER trg_deleted_project_tombstones_updated_at
  BEFORE UPDATE ON public.deleted_project_tombstones
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.deleted_project_tombstones ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.deleted_project_tombstones FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.deleted_project_tombstones TO authenticated;

DROP POLICY IF EXISTS deleted_project_tombstones_admin_select ON public.deleted_project_tombstones;
CREATE POLICY deleted_project_tombstones_admin_select
  ON public.deleted_project_tombstones
  FOR SELECT
  TO authenticated
  USING (public.is_admin() IS TRUE);

-- SEC-17a: Durable exclusive individual media deletion authority table
CREATE TABLE IF NOT EXISTS public.media_deletion_ops (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  media_id uuid NOT NULL,
  initiated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed', 'failed', 'recovery_required')),
  media_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  cloudinary_asset_id text,
  cloudinary_public_id text,
  draft_cloudinary_public_id text,
  cloudinary_resource_type text
    CHECK (cloudinary_resource_type IS NULL OR cloudinary_resource_type IN ('image', 'video')),
  cloudinary_delivery_type text
    CHECK (cloudinary_delivery_type IS NULL OR cloudinary_delivery_type IN ('authenticated', 'upload')),
  cloudinary_version bigint
    CHECK (cloudinary_version IS NULL OR cloudinary_version > 0),
  external_destroy_authorized_at timestamptz,
  lock_expires_at timestamptz NOT NULL,
  -- SEC-17b: Durable recovery authority for interrupted/expired media deletions.
  recovery_operation_id uuid,
  recovery_started_at timestamptz,
  recovery_lease_expires_at timestamptz,
  recovery_initiated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  recovery_attempts integer NOT NULL DEFAULT 0 CHECK (recovery_attempts >= 0),
  recovery_outcome text
    CHECK (
      recovery_outcome IN (
        'cancelled_unstarted',
        'verified_absent_completed',
        'asset_exists_retry_required',
        'identity_mismatch',
        'uncertain'
      )
    ),
  completed_at timestamptz,
  error_message text NOT NULL DEFAULT '',
  result_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_media_deletion_active_per_project
  ON public.media_deletion_ops (project_id)
  WHERE status IN ('in_progress', 'recovery_required');

CREATE INDEX IF NOT EXISTS idx_media_deletion_ops_project_media
  ON public.media_deletion_ops (project_id, media_id, status);

DROP TRIGGER IF EXISTS trg_media_deletion_ops_updated_at ON public.media_deletion_ops;
CREATE TRIGGER trg_media_deletion_ops_updated_at
  BEFORE UPDATE ON public.media_deletion_ops
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.media_deletion_ops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.media_deletion_ops FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.media_deletion_ops TO authenticated;

DROP POLICY IF EXISTS media_deletion_ops_admin_select ON public.media_deletion_ops;
CREATE POLICY media_deletion_ops_admin_select
  ON public.media_deletion_ops
  FOR SELECT
  TO authenticated
  USING (public.is_admin() IS TRUE);

-- SEC-17d: Durable exclusive retired-asset cleanup authority table
CREATE TABLE IF NOT EXISTS public.retired_asset_cleanup_ops (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  source_media_id uuid,
  initiated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed', 'cancelled_unstarted', 'recovery_required')),
  cloudinary_asset_id text NOT NULL CHECK (char_length(btrim(cloudinary_asset_id)) > 0),
  cloudinary_public_id text NOT NULL CHECK (char_length(btrim(cloudinary_public_id)) > 0),
  cloudinary_resource_type text NOT NULL CHECK (cloudinary_resource_type IN ('image', 'video')),
  cloudinary_delivery_type text NOT NULL CHECK (cloudinary_delivery_type IN ('authenticated', 'upload')),
  cloudinary_version bigint CHECK (cloudinary_version IS NULL OR cloudinary_version > 0),
  external_destroy_authorized_at timestamptz,
  lock_expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  completed_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  result_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_retired_asset_cleanup_active_public_id
  ON public.retired_asset_cleanup_ops (cloudinary_public_id)
  WHERE status IN ('in_progress', 'recovery_required');

CREATE UNIQUE INDEX IF NOT EXISTS uq_retired_asset_cleanup_active_asset_id
  ON public.retired_asset_cleanup_ops (cloudinary_asset_id)
  WHERE status IN ('in_progress', 'recovery_required');

CREATE INDEX IF NOT EXISTS idx_retired_asset_cleanup_project_status
  ON public.retired_asset_cleanup_ops (project_id, status, lock_expires_at);

DROP TRIGGER IF EXISTS trg_retired_asset_cleanup_ops_updated_at ON public.retired_asset_cleanup_ops;
CREATE TRIGGER trg_retired_asset_cleanup_ops_updated_at
  BEFORE UPDATE ON public.retired_asset_cleanup_ops
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.retired_asset_cleanup_ops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retired_asset_cleanup_ops FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.retired_asset_cleanup_ops TO authenticated;

DROP POLICY IF EXISTS retired_asset_cleanup_ops_admin_select ON public.retired_asset_cleanup_ops;
CREATE POLICY retired_asset_cleanup_ops_admin_select
  ON public.retired_asset_cleanup_ops
  FOR SELECT
  TO authenticated
  USING (public.is_admin() IS TRUE);

-- ----------------------------------------------------------------------------
-- 4. Trusted Service-Caller Check + Internal Execution-Token Helpers & Triggers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._is_trusted_service_caller()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, auth, public
AS $$
  -- Reject immediately whenever role or JWT claims reflect client roles (`authenticated` / `anon`).
  -- Accepts `service_role` under both legacy JWT keys (`auth.role()`) and `sb_secret_...` (`role` GUC).
  SELECT CASE
    WHEN COALESCE(pg_catalog.current_setting('role', true), '') IN ('authenticated', 'anon') THEN false
    WHEN COALESCE(pg_catalog.current_setting('request.jwt.claim.role', true), '') IN ('authenticated', 'anon') THEN false
    WHEN COALESCE(pg_catalog.current_setting('role', true), '') = 'service_role' THEN true
    WHEN COALESCE(pg_catalog.current_setting('request.jwt.claim.role', true), '') = 'service_role' THEN true
    WHEN auth.role() = 'service_role' THEN true
    WHEN SESSION_USER IN ('postgres', 'supabase_admin')
         AND COALESCE(NULLIF(pg_catalog.current_setting('role', true), ''), 'none') IN ('none', 'postgres', 'supabase_admin') THEN true
    ELSE false
  END;
$$;

REVOKE ALL ON FUNCTION public._is_trusted_service_caller() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._grant_deletion_authority_token(p_op_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF p_op_id IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.deletion_authority_tx_tokens (op_id, tx_id, backend_pid, granted_at)
  VALUES (p_op_id, pg_catalog.txid_current(), pg_catalog.pg_backend_pid(), pg_catalog.clock_timestamp())
  ON CONFLICT (op_id) DO UPDATE
  SET
    tx_id = EXCLUDED.tx_id,
    backend_pid = EXCLUDED.backend_pid,
    granted_at = EXCLUDED.granted_at;
END;
$$;

REVOKE ALL ON FUNCTION public._grant_deletion_authority_token(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._revoke_deletion_authority_token(p_op_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF p_op_id IS NULL THEN
    RETURN;
  END IF;
  DELETE FROM public.deletion_authority_tx_tokens
  WHERE op_id = p_op_id
    AND tx_id = pg_catalog.txid_current()
    AND backend_pid = pg_catalog.pg_backend_pid();
END;
$$;

REVOKE ALL ON FUNCTION public._revoke_deletion_authority_token(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._has_valid_deletion_authority_token(p_op_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT p_op_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.deletion_authority_tx_tokens AS dt
      WHERE dt.op_id = p_op_id
        AND dt.tx_id = pg_catalog.txid_current()
        AND dt.backend_pid = pg_catalog.pg_backend_pid()
    );
$$;

REVOKE ALL ON FUNCTION public._has_valid_deletion_authority_token(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._grant_workflow_tx_token(
  p_scope_id uuid,
  p_action_kind text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF p_scope_id IS NULL OR p_action_kind IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_action_kind)) = 0 THEN
    RETURN;
  END IF;
  INSERT INTO public.internal_workflow_tx_tokens (tx_id, backend_pid, scope_id, action_kind, granted_at)
  VALUES (
    pg_catalog.txid_current(),
    pg_catalog.pg_backend_pid(),
    p_scope_id,
    p_action_kind,
    pg_catalog.clock_timestamp()
  )
  ON CONFLICT (tx_id, backend_pid, scope_id, action_kind) DO UPDATE
  SET granted_at = EXCLUDED.granted_at;
END;
$$;

REVOKE ALL ON FUNCTION public._grant_workflow_tx_token(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._revoke_workflow_tx_token(
  p_scope_id uuid,
  p_action_kind text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF p_scope_id IS NULL OR p_action_kind IS NULL THEN
    RETURN;
  END IF;
  DELETE FROM public.internal_workflow_tx_tokens
  WHERE tx_id = pg_catalog.txid_current()
    AND backend_pid = pg_catalog.pg_backend_pid()
    AND scope_id = p_scope_id
    AND action_kind = p_action_kind;
END;
$$;

REVOKE ALL ON FUNCTION public._revoke_workflow_tx_token(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._has_valid_workflow_tx_token(
  p_scope_id uuid,
  p_action_kind text
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT p_scope_id IS NOT NULL
    AND p_action_kind IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.internal_workflow_tx_tokens AS wt
      WHERE wt.tx_id = pg_catalog.txid_current()
        AND wt.backend_pid = pg_catalog.pg_backend_pid()
        AND wt.scope_id = p_scope_id
        AND wt.action_kind = p_action_kind
    );
$$;

REVOKE ALL ON FUNCTION public._has_valid_workflow_tx_token(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._is_cms_maintenance_paused()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT ms.mutations_paused FROM public.cms_maintenance_state AS ms WHERE ms.id = true),
    false
  );
$$;

REVOKE ALL ON FUNCTION public._is_cms_maintenance_paused() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.set_cms_mutation_maintenance(
  p_paused boolean,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row record;
  v_now timestamptz;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Trusted backend service_role privileges are required to toggle CMS maintenance state.'
      USING ERRCODE = '42501';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO public.cms_maintenance_state (
    id, mutations_paused, cutoff_at, reason, updated_by
  )
  VALUES (
    true,
    COALESCE(p_paused, false),
    CASE WHEN COALESCE(p_paused, false) THEN v_now ELSE NULL END,
    pg_catalog.left(COALESCE(p_reason, ''), 300),
    COALESCE(NULLIF(pg_catalog.current_setting('role', true), ''), SESSION_USER )
  )
  ON CONFLICT (id) DO UPDATE
  SET
    mutations_paused = EXCLUDED.mutations_paused,
    cutoff_at = EXCLUDED.cutoff_at,
    reason = EXCLUDED.reason,
    updated_by = EXCLUDED.updated_by
  RETURNING id, mutations_paused, cutoff_at, reason, updated_at
  INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'mutationsPaused', v_row.mutations_paused,
    'cutoffAt', v_row.cutoff_at,
    'reason', v_row.reason,
    'updatedAt', v_row.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_cms_mutation_maintenance(boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_cms_mutation_maintenance(boolean, text) TO service_role;

CREATE OR REPLACE FUNCTION public._project_in_deletion_or_recovery_lock(p_project_id uuid)
RETURNS TABLE (blocked boolean, lock_op_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_proj record;
  v_del_op_id uuid;
BEGIN
  SELECT p.active_publication_op_id, p.active_publication_state
  INTO v_proj
  FROM public.projects AS p
  WHERE p.id = p_project_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid;
    RETURN;
  END IF;

  IF v_proj.active_publication_state IN ('deleting', 'deletion_failed', 'recovery_required') THEN
    RETURN QUERY SELECT true, COALESCE(v_proj.active_publication_op_id, p_project_id);
    RETURN;
  END IF;

  SELECT op.id
  INTO v_del_op_id
  FROM public.project_publication_ops AS op
  WHERE op.project_id = p_project_id
    AND op.target_status = 'Delete'
    AND op.status = 'in_progress'
  LIMIT 1;

  IF FOUND THEN
    RETURN QUERY SELECT true, v_del_op_id;
    RETURN;
  END IF;

  RETURN QUERY SELECT false, NULL::uuid;
END;
$$;

REVOKE ALL ON FUNCTION public._project_in_deletion_or_recovery_lock(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.guard_projects_during_active_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_guard record;
  v_project_id uuid;
  v_lock_op_id uuid;
  v_is_trusted boolean;
BEGIN
  v_is_trusted := public._is_trusted_service_caller();

  IF public._is_cms_maintenance_paused() IS TRUE AND v_is_trusted IS NOT TRUE THEN
    RAISE EXCEPTION
      'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    SELECT * INTO v_guard
    FROM public._project_in_deletion_or_recovery_lock(OLD.id);

    IF v_guard.blocked IS TRUE
       AND public._has_valid_deletion_authority_token(v_guard.lock_op_id) IS NOT TRUE THEN
      RAISE EXCEPTION
        'Project deletion or post-deletion recovery lock is active. Ordinary modifications are blocked until deletion or recovery completes.'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  v_project_id := COALESCE(NEW.id, OLD.id);
  v_lock_op_id := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.active_publication_op_id, OLD.id) ELSE NEW.id END;

  -- SEC-17a/b: Block direct project updates while an individual media deletion is active/unresolved.
  IF TG_OP = 'UPDATE'
     AND v_is_trusted IS NOT TRUE
     AND public._has_valid_workflow_tx_token(v_project_id, 'project_workflow') IS NOT TRUE
     AND EXISTS (
       SELECT 1 FROM public.media_deletion_ops AS md
       WHERE md.project_id = v_project_id
         AND md.status IN ('in_progress', 'recovery_required')
     ) THEN
    IF NEW.publication_status IS DISTINCT FROM OLD.publication_status
       OR NEW.publication_generation IS DISTINCT FROM OLD.publication_generation
       OR NEW.cover_image IS DISTINCT FROM OLD.cover_image
       OR NEW.active_publication_op_id IS DISTINCT FROM OLD.active_publication_op_id
       OR NEW.active_publication_state IS DISTINCT FROM OLD.active_publication_state
       OR NEW.active_publication_expires_at IS DISTINCT FROM OLD.active_publication_expires_at THEN
      RAISE EXCEPTION
        'Project workflow/cover updates are blocked during active or unresolved individual media deletion.'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  IF v_is_trusted IS NOT TRUE
     AND public._has_valid_workflow_tx_token(v_project_id, 'project_workflow') IS NOT TRUE
     AND public._has_valid_deletion_authority_token(v_lock_op_id) IS NOT TRUE THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.publication_status IS DISTINCT FROM 'Draft'
         OR COALESCE(NEW.publication_generation, 0) <> 0
         OR NEW.cover_image IS DISTINCT FROM '{}'::jsonb
         OR NEW.active_publication_op_id IS NOT NULL
         OR NEW.active_publication_state IS DISTINCT FROM 'idle'
         OR NEW.active_publication_expires_at IS NOT NULL THEN
        RAISE EXCEPTION
          'Direct project inserts cannot set publication status, generation, cover media, or operation lock state directly.'
          USING ERRCODE = '42501';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.publication_status IS DISTINCT FROM OLD.publication_status
         OR NEW.publication_generation IS DISTINCT FROM OLD.publication_generation
         OR NEW.cover_image IS DISTINCT FROM OLD.cover_image
         OR NEW.active_publication_op_id IS DISTINCT FROM OLD.active_publication_op_id
         OR NEW.active_publication_state IS DISTINCT FROM OLD.active_publication_state
         OR NEW.active_publication_expires_at IS DISTINCT FROM OLD.active_publication_expires_at THEN
        RAISE EXCEPTION
          'Direct updates to publication status, generation, cover media, or operation locks are blocked. Use the verified studio workflow.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_projects_during_active_deletion() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_projects_active_deletion ON public.projects;
CREATE TRIGGER trg_guard_projects_active_deletion
  BEFORE INSERT OR UPDATE ON public.projects
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_projects_during_active_deletion();

CREATE OR REPLACE FUNCTION public.guard_project_media_during_active_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project_id uuid;
  v_guard record;
  v_is_trusted boolean;
BEGIN
  v_is_trusted := public._is_trusted_service_caller();

  IF public._is_cms_maintenance_paused() IS TRUE AND v_is_trusted IS NOT TRUE THEN
    RAISE EXCEPTION
      'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
  END IF;
    -- SEC-16: Media ownership must remain immutable.
  IF TG_OP = 'UPDATE' THEN
    IF NEW.project_id IS DISTINCT FROM OLD.project_id
       OR NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION
        'Media identity and project ownership cannot be changed.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  v_project_id := COALESCE(NEW.project_id, OLD.project_id);
  IF v_project_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  PERFORM 1
  FROM public.projects AS p
  WHERE p.id = v_project_id
  FOR KEY SHARE;
  -- SEC-16: Only the atomic registration workflow may
  -- modify media while registration authority is active.
  IF EXISTS (
    SELECT 1
    FROM public.project_upload_authorizations AS ua
    WHERE ua.project_id = v_project_id
      AND ua.status IN ('registering', 'recovery_required')
  )
  AND public._has_valid_workflow_tx_token(
    v_project_id,
    'upload_registration'
  ) IS NOT TRUE THEN
    RAISE EXCEPTION
      'Media mutations are blocked during unresolved upload registration.'
      USING ERRCODE = '40001';
  END IF;

  -- SEC-17a: Block media mutations during active or unresolved individual media deletion.
  IF EXISTS (
    SELECT 1
    FROM public.media_deletion_ops AS md
    WHERE md.project_id = v_project_id
      AND md.status IN ('in_progress', 'recovery_required')
  )
  AND public._has_valid_workflow_tx_token(
    v_project_id,
    'media_deletion'
  ) IS NOT TRUE THEN
    RAISE EXCEPTION
      'Media mutations are blocked during active or unresolved individual media deletion.'
      USING ERRCODE = '40001';
  END IF;

  SELECT * INTO v_guard
  FROM public._project_in_deletion_or_recovery_lock(v_project_id);

  IF v_guard.blocked IS TRUE
     AND public._has_valid_deletion_authority_token(v_guard.lock_op_id) IS NOT TRUE THEN
    RAISE EXCEPTION
      'Project deletion or post-deletion recovery lock is active. Media mutations are blocked.'
      USING ERRCODE = '40001';
  END IF;

  IF v_is_trusted IS NOT TRUE
     AND public._has_valid_workflow_tx_token(v_project_id, 'media_workflow') IS NOT TRUE
     AND public._has_valid_deletion_authority_token(COALESCE(v_guard.lock_op_id, v_project_id)) IS NOT TRUE THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION
        'Direct project_media inserts are blocked. Upload and verify media through the studio Edge Function.'
        USING ERRCODE = '42501';
    ELSIF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION
        'Direct project_media deletes are blocked. Delete media through cloudinary-delete-asset.'
        USING ERRCODE = '42501';
    ELSIF TG_OP = 'UPDATE' THEN
      IF (OLD.type = 'Video' OR NEW.type = 'Video') AND NEW.type IS DISTINCT FROM OLD.type THEN
        RAISE EXCEPTION
          'Media type cannot be switched to or from Video via direct table update.'
          USING ERRCODE = '42501';
      END IF;

      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.project_id IS DISTINCT FROM OLD.project_id
         OR NEW.url IS DISTINCT FROM OLD.url
         OR NEW.thumbnail_url IS DISTINCT FROM OLD.thumbnail_url
         OR NEW.poster_url IS DISTINCT FROM OLD.poster_url
         OR NEW.cloudinary_asset_id IS DISTINCT FROM OLD.cloudinary_asset_id
         OR NEW.cloudinary_public_id IS DISTINCT FROM OLD.cloudinary_public_id
         OR NEW.draft_cloudinary_public_id IS DISTINCT FROM OLD.draft_cloudinary_public_id
         OR NEW.cloudinary_resource_type IS DISTINCT FROM OLD.cloudinary_resource_type
         OR NEW.cloudinary_delivery_type IS DISTINCT FROM OLD.cloudinary_delivery_type
         OR NEW.cloudinary_version IS DISTINCT FROM OLD.cloudinary_version
         OR NEW.cloudinary_format IS DISTINCT FROM OLD.cloudinary_format
         OR NEW.publication_generation IS DISTINCT FROM OLD.publication_generation
         OR NEW.retired_public_ids IS DISTINCT FROM OLD.retired_public_ids
         OR NEW.file_size_bytes IS DISTINCT FROM OLD.file_size_bytes
         OR NEW.duration_seconds IS DISTINCT FROM OLD.duration_seconds
         OR NEW.width IS DISTINCT FROM OLD.width
         OR NEW.height IS DISTINCT FROM OLD.height
         OR NEW.sort_order IS DISTINCT FROM OLD.sort_order THEN
        RAISE EXCEPTION
          'Direct updates to verified Cloudinary metadata, URLs, generation, or ordering columns are blocked.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public.guard_project_media_during_active_deletion() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_project_media_active_deletion ON public.project_media;
CREATE TRIGGER trg_guard_project_media_active_deletion
  BEFORE INSERT OR UPDATE OR DELETE ON public.project_media
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_project_media_during_active_deletion();

-- ----------------------------------------------------------------------------
-- 5. Wall-Clock Lease & Recovery Enforcement on Visibility & Media RPCs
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
  v_active_op record;
  v_project record;
  v_existing_op record;
  v_recovered_op_id uuid := NULL;
  v_next_gen bigint;
  v_gen_token text;
  v_expires_at timestamptz;
  v_now timestamptz;
  v_media_rows jsonb;
  v_ttl integer;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required for project visibility transitions.'
      USING ERRCODE = '42501';
  END IF;

  IF public._is_cms_maintenance_paused() IS TRUE AND public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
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
    p.id, p.title, p.publication_status, p.publication_generation, p.cover_image,
    p.active_publication_op_id, p.active_publication_state, p.active_publication_expires_at,
    p.updated_at
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;
    -- SEC-16: Publication must not overlap unresolved registration.
  IF EXISTS (
    SELECT 1
    FROM public.project_upload_authorizations AS ua
    WHERE ua.project_id = p_project_id
      AND ua.status IN ('registering', 'recovery_required')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false,
      'replay', false,
      'conflict', true,
      'reason', 'upload_registration_recovery_required',
      'projectId', p_project_id
    );
  END IF;

  -- SEC-17a: Publication must not overlap active or unresolved individual media deletion.
  IF EXISTS (
    SELECT 1
    FROM public.media_deletion_ops AS md
    WHERE md.project_id = p_project_id
      AND md.status IN ('in_progress', 'recovery_required')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false,
      'replay', false,
      'conflict', true,
      'reason', 'media_deletion_active_or_recovery_required',
      'projectId', p_project_id
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();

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
      IF v_existing_op.lock_expires_at > v_now THEN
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

      -- SEC-11: Never automatically recover an authorized mutation.
      IF v_existing_op.mutation_authorized_at IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object(
          'acquired', false,
          'replay', false,
          'conflict', true,
          'reason', 'authorized_mutation_recovery_required',
          'activeOpId', v_existing_op.id,
          'activeTargetStatus', v_existing_op.target_status,
          'mutationAuthorizedAt', v_existing_op.mutation_authorized_at,
          'lockExpiresAt', v_existing_op.lock_expires_at
        );
      END IF;
      PERFORM public._grant_deletion_authority_token(v_existing_op.id);
      PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');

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

      PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');
      PERFORM public._revoke_deletion_authority_token(v_existing_op.id);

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

  SELECT *
  INTO v_active_op
  FROM public.project_publication_ops AS op
  WHERE op.project_id = p_project_id
    AND op.status = 'in_progress'
  FOR UPDATE;

  IF FOUND THEN
    v_now := pg_catalog.clock_timestamp();
    IF v_active_op.lock_expires_at > v_now THEN
      RETURN pg_catalog.jsonb_build_object(
        'acquired', false,
        'replay', false,
        'conflict', true,
        'reason', CASE
          WHEN v_active_op.target_status = 'Delete' THEN 'project_deletion_active'
          ELSE 'concurrent_operation_active'
        END,
        'activeOpId', v_active_op.id,
        'activeTargetStatus', v_active_op.target_status,
        'activeGeneration', v_active_op.target_generation,
        'lockExpiresAt', v_active_op.lock_expires_at
      );
    END IF;

    -- SEC-11: Block takeover of expired authorized publication operations.
    IF v_active_op.mutation_authorized_at IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'acquired', false,
        'replay', false,
        'conflict', true,
        'reason', 'authorized_mutation_recovery_required',
        'activeOpId', v_active_op.id,
        'activeTargetStatus', v_active_op.target_status,
        'mutationAuthorizedAt', v_active_op.mutation_authorized_at,
        'lockExpiresAt', v_active_op.lock_expires_at
      );
    END IF;

    IF v_active_op.target_status = 'Delete' THEN
      PERFORM public._grant_deletion_authority_token(v_active_op.id);
      PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');

      UPDATE public.project_publication_ops
      SET
        status = 'expired_recovered',
        error_message = 'Expired deletion lock moved project to durable recovery_required state.'
      WHERE id = v_active_op.id;

      UPDATE public.projects
      SET
        active_publication_op_id = NULL,
        active_publication_state = 'recovery_required',
        active_publication_expires_at = NULL
      WHERE id = p_project_id;

      PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');
      PERFORM public._revoke_deletion_authority_token(v_active_op.id);

      RETURN pg_catalog.jsonb_build_object(
        'acquired', false,
        'replay', false,
        'conflict', true,
        'reason', 'reconciliation_required_after_deletion_failure',
        'recoveredStaleOpId', v_active_op.id
      );
    END IF;

    UPDATE public.project_publication_ops
    SET
      status = 'expired_recovered',
      error_message = 'Stale lock expired and recovered by subsequent worker.'
    WHERE id = v_active_op.id;

    v_recovered_op_id := v_active_op.id;
  END IF;

  IF v_project.active_publication_state IN ('deleting', 'deletion_failed', 'recovery_required') THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false,
      'replay', false,
      'conflict', true,
      'reason', 'reconciliation_required_after_deletion_failure'
    );
  END IF;

  v_next_gen := CASE
    WHEN p_target_status = 'Published' THEN v_project.publication_generation + 1
    ELSE v_project.publication_generation
  END;

  v_gen_token := 'g' || v_next_gen::text || '-' ||
    pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 8);
  v_expires_at := pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => v_ttl);

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', pm.id, 'type', pm.type, 'url', pm.url, 'thumbnail_url', pm.thumbnail_url,
        'poster_url', pm.poster_url, 'alt', pm.alt, 'width', pm.width, 'height', pm.height,
        'sort_order', pm.sort_order, 'cloudinary_asset_id', pm.cloudinary_asset_id,
        'cloudinary_public_id', pm.cloudinary_public_id, 'draft_cloudinary_public_id', pm.draft_cloudinary_public_id,
        'cloudinary_resource_type', pm.cloudinary_resource_type, 'cloudinary_delivery_type', pm.cloudinary_delivery_type,
        'cloudinary_version', pm.cloudinary_version, 'cloudinary_format', pm.cloudinary_format,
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
    id, project_id, initiated_by, target_status, target_generation, generation_token, status, lock_expires_at, media_snapshot
  )
  VALUES (
    p_operation_id, p_project_id, auth.uid(), p_target_status, v_next_gen, v_gen_token, 'in_progress', v_expires_at, v_media_rows
  );

  PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');

  UPDATE public.projects
  SET
    active_publication_op_id = p_operation_id,
    active_publication_state = CASE
      WHEN p_target_status = 'Published' THEN 'publishing'
      ELSE 'unpublishing'
    END,
    active_publication_expires_at = v_expires_at
  WHERE id = p_project_id;

  PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');

  RETURN pg_catalog.jsonb_build_object(
    'acquired', true, 'replay', false, 'conflict', false, 'operationId', p_operation_id,
    'projectId', p_project_id, 'projectTitle', v_project.title, 'targetStatus', p_target_status,
    'currentStatus', v_project.publication_status, 'currentGeneration', v_project.publication_generation,
    'targetGeneration', v_next_gen, 'generationToken', v_gen_token,
    'recoveredStaleOpId', v_recovered_op_id, 'lockExpiresAt', v_expires_at,
    'coverImage', v_project.cover_image, 'media', v_media_rows
  );
END;
$$;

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
  v_now timestamptz;
  v_new_expiry timestamptz;
  v_remaining_secs numeric;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required.'
      USING ERRCODE = '42501';
  END IF;

  IF public._is_cms_maintenance_paused() IS TRUE AND public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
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

  SELECT op.id, op.status, op.target_status, op.lock_expires_at
  INTO v_op
  FROM public.project_publication_ops AS op
  WHERE op.id = p_operation_id
    AND op.project_id = p_project_id
  FOR UPDATE;

  v_now := pg_catalog.clock_timestamp();

  IF NOT FOUND
     OR v_op.status <> 'in_progress'
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id
     OR v_op.lock_expires_at <= v_now THEN
    RAISE EXCEPTION 'Stale or expired worker fenced before external mutation.'
      USING ERRCODE = '40001';
  END IF;

  v_new_expiry := v_op.lock_expires_at;
  IF COALESCE(p_extend_seconds, 0) > 0 THEN
    v_new_expiry := GREATEST(
      v_op.lock_expires_at,
      v_now + pg_catalog.make_interval(secs => LEAST(p_extend_seconds, 120))
    );

    IF v_op.target_status = 'Delete' THEN
      PERFORM public._grant_deletion_authority_token(p_operation_id);
    END IF;
    PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');

    UPDATE public.project_publication_ops
    SET lock_expires_at = v_new_expiry
    WHERE id = p_operation_id;

    UPDATE public.projects
    SET active_publication_expires_at = v_new_expiry
    WHERE id = p_project_id;

    PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');
    IF v_op.target_status = 'Delete' THEN
      PERFORM public._revoke_deletion_authority_token(p_operation_id);
    END IF;
  END IF;

  v_remaining_secs := EXTRACT(EPOCH FROM (v_new_expiry - v_now));

  RETURN pg_catalog.jsonb_build_object(
    'held', true,
    'operationId', p_operation_id,
    'targetStatus', v_op.target_status,
    'lockExpiresAt', v_new_expiry,
    'remainingSeconds', ROUND(v_remaining_secs::numeric, 3)
  );
END;
$$;


-- SEC-11: Trusted authorization before external publication mutation.
CREATE OR REPLACE FUNCTION public.authorize_project_publication_mutation(
  p_project_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_op record;
  v_now timestamptz;
  v_authorized_at timestamptz;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Trusted backend privileges are required.'
      USING ERRCODE = '42501';
  END IF;

  IF public._is_cms_maintenance_paused() IS TRUE THEN
    RAISE EXCEPTION 'CMS mutations are temporarily paused.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_project_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Valid project and operation UUIDs are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_admin_user_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.admin_users AS au
    WHERE au.user_id = p_admin_user_id
      AND au.is_active = true
  ) THEN
    RAISE EXCEPTION 'Active administrator identity required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.id, p.active_publication_op_id,
         p.active_publication_state
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT op.*
  INTO v_op
  FROM public.project_publication_ops AS op
  WHERE op.id = p_operation_id
    AND op.project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Publication operation not found.'
      USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_op.status IS DISTINCT FROM 'in_progress'
     OR v_op.target_status NOT IN ('Draft', 'Published')
     OR v_project.active_publication_op_id
        IS DISTINCT FROM p_operation_id
     OR v_project.active_publication_state
        IS DISTINCT FROM (
          CASE WHEN v_op.target_status = 'Published'
            THEN 'publishing'
            ELSE 'unpublishing'
          END
        )
     OR v_op.lock_expires_at IS NULL
     OR v_op.lock_expires_at <= v_now + interval '20 seconds'
  THEN
    RAISE EXCEPTION 'Publication mutation fenced: invalid or insufficient lease.'
      USING ERRCODE = '40001';
  END IF;

  IF v_op.initiated_by IS DISTINCT FROM p_admin_user_id THEN
    RAISE EXCEPTION 'Publication operation ownership mismatch.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.project_publication_ops
  SET mutation_authorized_at = COALESCE(
    mutation_authorized_at,
    v_now
  )
  WHERE id = p_operation_id
    AND project_id = p_project_id
  RETURNING mutation_authorized_at INTO v_authorized_at;

  RETURN pg_catalog.jsonb_build_object(
    'authorized', true,
    'projectId', p_project_id,
    'operationId', p_operation_id,
    'mutationAuthorizedAt', v_authorized_at,
    'lockExpiresAt', v_op.lock_expires_at,
    'remainingSeconds',
      EXTRACT(EPOCH FROM (v_op.lock_expires_at - v_now))
  );
END;
$$;

REVOKE ALL ON FUNCTION
  public.authorize_project_publication_mutation(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.authorize_project_publication_mutation(uuid, uuid, uuid)
  TO service_role;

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

  IF public._is_cms_maintenance_paused() IS TRUE AND public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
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

  SELECT op.id, op.status, op.target_status, op.lock_expires_at, op.initiated_by
  INTO v_op
  FROM public.project_publication_ops AS op
  WHERE op.id = p_operation_id
    AND op.project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_op.status <> 'in_progress'
     OR v_op.target_status <> 'Draft'
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id
     OR v_op.lock_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Stale or expired worker fenced: Draft-transition lock no longer held.'
      USING ERRCODE = '40001';
  END IF;

  IF v_op.initiated_by IS NOT NULL AND v_op.initiated_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Early Draft demotion may only be executed by the initiating administrator.'
      USING ERRCODE = '42501';
  END IF;

  -- SEC-11: Record authorization before changing public visibility.
  UPDATE public.project_publication_ops
  SET mutation_authorized_at = COALESCE(
    mutation_authorized_at,
    pg_catalog.clock_timestamp()
  )
  WHERE id = p_operation_id
    AND project_id = p_project_id;

  PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');

  UPDATE public.projects
  SET publication_status = 'Draft'
  WHERE id = p_project_id;

  PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');

  RETURN pg_catalog.jsonb_build_object(
    'hidden', true,
    'projectId', p_project_id,
    'operationId', p_operation_id
  );
END;
$$;

-- SEC-10: Fail-closed interim cancellation lockdown.
-- No caller may release a publication lock through this legacy RPC.
-- A coordinated mutation authorization and recovery design must replace it.
CREATE OR REPLACE FUNCTION public.abort_unstarted_project_publication_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_reason text DEFAULT 'Aborted before external storage mutation.'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Legacy publication abort is disabled; verified recovery is required.'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.abort_unstarted_project_publication_op(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- SEC-07: Trusted backend ONLY (`service_role`), called by cloudinary-verify-asset after authoritative Cloudinary work
DROP FUNCTION IF EXISTS public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text);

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
  p_error_message text DEFAULT '',
  p_admin_user_id uuid DEFAULT NULL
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
  v_pm_row record;
  v_updated_project record;
  v_expected_prefix text;
  v_item_pid text;
  v_item_draft_pid text;
  v_item_dtype text;
  v_item_url text;
  v_item_thumb text;
  v_item_poster text;
  v_item_asset_id text;
  v_item_gen bigint;
  v_retired text[];
  v_ret_el text;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Trusted backend service_role privileges are required to finalize project publication.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_admin_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS au
    WHERE au.user_id = p_admin_user_id AND au.is_active = true
  ) THEN
    RAISE EXCEPTION 'Valid active administrator identity is required to finalize project publication.'
      USING ERRCODE = '42501';
  END IF;

  IF p_project_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Valid project UUID and operation UUID are required.'
      USING ERRCODE = '22023';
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

  IF p_publication_status = 'Published' AND p_project_state <> 'published' THEN
    RAISE EXCEPTION 'Published projects require published operation state.'
      USING ERRCODE = '22023';
  END IF;

  IF p_publication_status = 'Draft' AND p_project_state = 'published' THEN
    RAISE EXCEPTION 'Draft projects cannot terminate in published state.'
      USING ERRCODE = '22023';
  END IF;

  IF p_new_generation IS NULL OR p_new_generation < 0 THEN
    RAISE EXCEPTION 'Publication generation must be non-negative.'
      USING ERRCODE = '22023';
  END IF;

  SELECT p.id, p.publication_status, p.publication_generation, p.active_publication_op_id
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT op.id, op.status, op.target_status, op.target_generation, op.lock_expires_at, op.initiated_by
  INTO v_op
  FROM public.project_publication_ops AS op
  WHERE op.id = p_operation_id
    AND op.project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_op.status <> 'in_progress'
     OR v_op.target_status NOT IN ('Draft', 'Published')
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id
     OR v_op.lock_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Stale worker fenced: operation lock no longer held by this worker.'
      USING ERRCODE = '40001';
  END IF;

  IF v_op.initiated_by IS NOT NULL AND v_op.initiated_by IS DISTINCT FROM p_admin_user_id THEN
    RAISE EXCEPTION 'Publication operation ownership mismatch between initiating and completing administrator.'
      USING ERRCODE = '42501';
  END IF;

  IF p_new_generation < v_project.publication_generation THEN
    RAISE EXCEPTION 'Publication generation cannot regress (% < %).', p_new_generation, v_project.publication_generation
      USING ERRCODE = '22023';
  END IF;

  IF p_final_status = 'completed' THEN
    IF p_publication_status IS DISTINCT FROM v_op.target_status THEN
      RAISE EXCEPTION 'Completed publication status (%) does not match locked operation target (%).', p_publication_status, v_op.target_status
        USING ERRCODE = '22023';
    END IF;
    IF p_publication_status = 'Published' AND p_new_generation < 1 THEN
      RAISE EXCEPTION 'Published projects require generation >= 1.'
        USING ERRCODE = '22023';
    END IF;
    IF v_op.target_generation IS NOT NULL
       AND p_new_generation > GREATEST(v_project.publication_generation, v_op.target_generation) THEN
      RAISE EXCEPTION 'Final publication generation exceeds acquired operation target generation.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_expected_prefix := 'ksa/projects/' || pg_catalog.lower(p_project_id::text) || '/';

  IF p_media_updates IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_media_updates) <> 'array' THEN
      RAISE EXCEPTION 'Media update payload must be a JSON array.'
        USING ERRCODE = '22023';
    END IF;

    PERFORM public._grant_workflow_tx_token(p_project_id, 'media_workflow');

    FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_media_updates)
    LOOP
      IF pg_catalog.jsonb_typeof(v_item) <> 'object'
         OR NULLIF(v_item->>'id', '') IS NULL THEN
        RAISE EXCEPTION 'Each media finalization entry must be an object containing id.'
          USING ERRCODE = '22023';
      END IF;

      SELECT pm.*
      INTO v_pm_row
      FROM public.project_media AS pm
      WHERE pm.id = (v_item->>'id')::uuid
        AND pm.project_id = p_project_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Media finalization record % does not belong to target project.', (v_item->>'id')
          USING ERRCODE = 'P0002';
      END IF;

      v_item_pid := COALESCE(NULLIF(pg_catalog.btrim(v_item->>'cloudinary_public_id'), ''), v_pm_row.cloudinary_public_id);
      v_item_draft_pid := COALESCE(NULLIF(pg_catalog.btrim(v_item->>'draft_cloudinary_public_id'), ''), v_pm_row.draft_cloudinary_public_id);
      v_item_dtype := COALESCE(NULLIF(pg_catalog.btrim(v_item->>'cloudinary_delivery_type'), ''), v_pm_row.cloudinary_delivery_type);
      v_item_asset_id := NULLIF(pg_catalog.btrim(COALESCE(v_item->>'cloudinary_asset_id', '')), '');
      v_item_url := NULLIF(pg_catalog.btrim(COALESCE(v_item->>'url', '')), '');
      v_item_thumb := NULLIF(pg_catalog.btrim(COALESCE(v_item->>'thumbnail_url', '')), '');
      v_item_poster := NULLIF(pg_catalog.btrim(COALESCE(v_item->>'poster_url', '')), '');

      IF v_item_pid IS NULL OR pg_catalog.left(v_item_pid, pg_catalog.char_length(v_expected_prefix)) <> v_expected_prefix THEN
        RAISE EXCEPTION 'Media cloudinary_public_id must stay within target project scope.'
          USING ERRCODE = '22023';
      END IF;

      IF v_item_draft_pid IS NOT NULL
         AND pg_catalog.left(v_item_draft_pid, pg_catalog.char_length(v_expected_prefix)) <> v_expected_prefix THEN
        RAISE EXCEPTION 'Media draft_cloudinary_public_id must stay within target project scope.'
          USING ERRCODE = '22023';
      END IF;

      IF v_item_dtype NOT IN ('authenticated', 'upload') THEN
        RAISE EXCEPTION 'Unsupported cloudinary_delivery_type during publication finalization.'
          USING ERRCODE = '22023';
      END IF;

      IF v_pm_row.cloudinary_asset_id IS NOT NULL
         AND pg_catalog.char_length(pg_catalog.btrim(v_pm_row.cloudinary_asset_id)) > 0
         AND v_item_asset_id IS NOT NULL
         AND v_item_asset_id IS DISTINCT FROM v_pm_row.cloudinary_asset_id THEN
        RAISE EXCEPTION 'Immutable cloudinary_asset_id mismatch during publication finalization.'
          USING ERRCODE = '22023';
      END IF;

      IF v_item_url IS NOT NULL AND v_item_url !~ '^https://res\.cloudinary\.com/' THEN
        RAISE EXCEPTION 'Canonical media url must target res.cloudinary.com over HTTPS.'
          USING ERRCODE = '22023';
      END IF;
      IF v_item_thumb IS NOT NULL AND v_item_thumb !~ '^https://res\.cloudinary\.com/' THEN
        RAISE EXCEPTION 'Canonical thumbnail_url must target res.cloudinary.com over HTTPS.'
          USING ERRCODE = '22023';
      END IF;
      IF v_item_poster IS NOT NULL AND v_item_poster !~ '^https://res\.cloudinary\.com/' THEN
        RAISE EXCEPTION 'Canonical poster_url must target res.cloudinary.com over HTTPS.'
          USING ERRCODE = '22023';
      END IF;

      IF p_publication_status = 'Published' AND p_final_status = 'completed' THEN
        IF v_item_dtype <> 'upload' OR pg_catalog.position('/pub/' IN v_item_pid) = 0 THEN
          RAISE EXCEPTION 'Completed Published media rows must reference generation-scoped /pub/ upload assets.'
            USING ERRCODE = '22023';
        END IF;
      END IF;

      v_item_gen := CASE
        WHEN (v_item->>'publication_generation') ~ '^[0-9]+$'
          THEN GREATEST(0, (v_item->>'publication_generation')::bigint)
        ELSE v_pm_row.publication_generation
      END;

      IF v_item ? 'retired_public_ids' THEN
        IF pg_catalog.jsonb_typeof(v_item->'retired_public_ids') <> 'array' THEN
          RAISE EXCEPTION 'retired_public_ids must be a JSON array.'
            USING ERRCODE = '22023';
        END IF;

        SELECT COALESCE(pg_catalog.array_agg(DISTINCT r_val), ARRAY[]::text[])
        INTO v_retired
        FROM (SELECT pg_catalog.btrim(pg_catalog.jsonb_array_elements_text(v_item->'retired_public_ids')) AS r_val) sub
        WHERE pg_catalog.char_length(r_val) > 0;

        FOREACH v_ret_el IN ARRAY v_retired
        LOOP
          IF pg_catalog.left(v_ret_el, pg_catalog.char_length(v_expected_prefix)) <> v_expected_prefix THEN
            RAISE EXCEPTION 'Retired public_ids must remain strictly scoped to target project.'
              USING ERRCODE = '22023';
          END IF;
        END LOOP;
      ELSE
        v_retired := v_pm_row.retired_public_ids;
      END IF;

      UPDATE public.project_media AS pm
      SET
        url = COALESCE(v_item_url, pm.url),
        thumbnail_url = COALESCE(v_item->>'thumbnail_url', pm.thumbnail_url),
        poster_url = COALESCE(v_item->>'poster_url', pm.poster_url),
        cloudinary_asset_id = COALESCE(v_item_asset_id, pm.cloudinary_asset_id),
        cloudinary_public_id = v_item_pid,
        draft_cloudinary_public_id = v_item_draft_pid,
        cloudinary_delivery_type = v_item_dtype,
        cloudinary_version = CASE
          WHEN (v_item->>'cloudinary_version') ~ '^[0-9]+$' AND (v_item->>'cloudinary_version')::bigint > 0
            THEN (v_item->>'cloudinary_version')::bigint
          ELSE pm.cloudinary_version
        END,
        cloudinary_format = COALESCE(v_item->>'cloudinary_format', pm.cloudinary_format),
        publication_generation = v_item_gen,
        retired_public_ids = v_retired,
        width = CASE
          WHEN (v_item->>'width') ~ '^[0-9]+$' AND (v_item->>'width')::integer > 0 THEN (v_item->>'width')::integer
          ELSE pm.width
        END,
        height = CASE
          WHEN (v_item->>'height') ~ '^[0-9]+$' AND (v_item->>'height')::integer > 0 THEN (v_item->>'height')::integer
          ELSE pm.height
        END
      WHERE pm.id = v_pm_row.id
        AND pm.project_id = p_project_id;
    END LOOP;

    PERFORM public._revoke_workflow_tx_token(p_project_id, 'media_workflow');
  END IF;

  PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');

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

  PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');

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

REVOKE ALL ON FUNCTION public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text, uuid) TO service_role;

-- ----------------------------------------------------------------------------
-- 6. Hardened Cover, Reorder & Shared Atomic Draft Delete Core + Public RPC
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
  v_guard record;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required to update project cover media.'
      USING ERRCODE = '42501';
  END IF;

  IF public._is_cms_maintenance_paused() IS TRUE AND public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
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

  SELECT p.id, p.title, p.publication_status, p.active_publication_op_id, p.active_publication_state
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;
  -- SEC-16: Block independent cover changes during registration.
  IF EXISTS (
    SELECT 1
    FROM public.project_upload_authorizations AS ua
    WHERE ua.project_id = p_project_id
      AND ua.status IN ('registering', 'recovery_required')
  ) THEN
    RAISE EXCEPTION
      'Cover changes are blocked during unresolved upload registration.'
      USING ERRCODE = '40001';
  END IF;

  -- SEC-17a: Block cover changes during active or unresolved individual media deletion.
  IF EXISTS (
    SELECT 1
    FROM public.media_deletion_ops AS md
    WHERE md.project_id = p_project_id
      AND md.status IN ('in_progress', 'recovery_required')
  ) THEN
    RAISE EXCEPTION
      'Cover changes are blocked during active or unresolved individual media deletion.'
      USING ERRCODE = '40001';
  END IF;

  SELECT * INTO v_guard
  FROM public._project_in_deletion_or_recovery_lock(p_project_id);

  IF v_guard.blocked IS TRUE
     AND public._has_valid_deletion_authority_token(v_guard.lock_op_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Project deletion authority or recovery lock is active. Cover updates are blocked.'
      USING ERRCODE = '40001';
  END IF;

  IF p_media_id IS NULL THEN
    PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');

    UPDATE public.projects AS p
    SET cover_image = '{}'::jsonb
    WHERE p.id = p_project_id;

    PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');

    RETURN pg_catalog.jsonb_build_object(
      'projectId', p_project_id,
      'cleared', true,
      'coverImage', '{}'::jsonb
    );
  END IF;

  SELECT
    pm.id, pm.project_id, pm.type, pm.url, pm.thumbnail_url, pm.alt, pm.width, pm.height,
    pm.cloudinary_asset_id, pm.cloudinary_public_id, pm.cloudinary_resource_type,
    pm.cloudinary_delivery_type, pm.cloudinary_version, pm.cloudinary_format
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

  PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');

  UPDATE public.projects AS p
  SET cover_image = v_cover
  WHERE p.id = p_project_id;

  PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');

  RETURN pg_catalog.jsonb_build_object(
    'projectId', p_project_id,
    'cleared', false,
    'coverImage', v_cover
  );
END;
$$;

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
  v_guard record;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required to reorder project media.'
      USING ERRCODE = '42501';
  END IF;

  IF public._is_cms_maintenance_paused() IS TRUE AND public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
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
  -- SEC-16: Block gallery reordering during registration.
  IF EXISTS (
    SELECT 1
    FROM public.project_upload_authorizations AS ua
    WHERE ua.project_id = p_project_id
      AND ua.status IN ('registering', 'recovery_required')
  ) THEN
    RAISE EXCEPTION
      'Gallery reordering is blocked during unresolved upload registration.'
      USING ERRCODE = '40001';
  END IF;

  -- SEC-17a: Block gallery reordering during active or unresolved individual media deletion.
  IF EXISTS (
    SELECT 1
    FROM public.media_deletion_ops AS md
    WHERE md.project_id = p_project_id
      AND md.status IN ('in_progress', 'recovery_required')
  ) THEN
    RAISE EXCEPTION
      'Gallery reordering is blocked during active or unresolved individual media deletion.'
      USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_guard
  FROM public._project_in_deletion_or_recovery_lock(p_project_id);

  IF v_guard.blocked IS TRUE
     AND public._has_valid_deletion_authority_token(v_guard.lock_op_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Project deletion authority or recovery lock is active. Media reordering is blocked.'
      USING ERRCODE = '40001';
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

  PERFORM public._grant_workflow_tx_token(p_project_id, 'media_workflow');

  UPDATE public.project_media AS pm
  SET sort_order = ordered.new_order
  FROM (
    SELECT u.id, u.ordinality::integer AS new_order
    FROM pg_catalog.unnest(p_media_ids) WITH ORDINALITY AS u(id, ordinality)
  ) AS ordered
  WHERE pm.id = ordered.id
    AND pm.project_id = p_project_id;

  PERFORM public._revoke_workflow_tx_token(p_project_id, 'media_workflow');

  RETURN pg_catalog.jsonb_build_object(
    'projectId', p_project_id,
    'count', v_input_count
  );
END;
$$;

-- Internal shared Draft project deletion core (ungranted to clients; called ONLY by
-- delete_eligible_draft_project or service_role-gated complete_project_deletion_op)
CREATE OR REPLACE FUNCTION public._execute_eligible_draft_project_delete(
  p_project_id uuid,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_has_media boolean := false;
  v_has_inquiries boolean := false;
  v_other_active_lock boolean := false;
  v_deleted_id uuid;
  v_now timestamptz;
  v_open_auth_count integer := 0;
  v_open_pids text[] := ARRAY[]::text[];
  v_max_sig_exp timestamptz := NULL;
BEGIN
  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'A valid project UUID is required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    p.id, p.slug, p.publication_status, p.cover_image,
    p.active_publication_op_id, p.active_publication_state
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;
  -- SEC-16: Legacy draft deletion must respect registration authority.
  IF EXISTS (
    SELECT 1
    FROM public.project_upload_authorizations AS ua
    WHERE ua.project_id = p_project_id
      AND ua.status IN ('registering', 'recovery_required')
  ) THEN
    RAISE EXCEPTION
      'Project has an unresolved upload registration.'
      USING ERRCODE = '40001';
  END IF;

  -- SEC-17a: Legacy draft deletion must respect active or unresolved media deletion.
  IF EXISTS (
    SELECT 1
    FROM public.media_deletion_ops AS md
    WHERE md.project_id = p_project_id
      AND md.status IN ('in_progress', 'recovery_required')
  ) THEN
    RAISE EXCEPTION
      'Project has an active or unresolved individual media deletion.'
      USING ERRCODE = '40001';
  END IF;
  v_now := pg_catalog.clock_timestamp();

  IF v_project.active_publication_op_id IS NOT NULL THEN
    IF public._has_valid_deletion_authority_token(v_project.active_publication_op_id) IS NOT TRUE THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.project_publication_ops AS op
        WHERE op.id = v_project.active_publication_op_id
          AND op.project_id = p_project_id
          AND op.status = 'in_progress'
          AND (
  op.target_status = 'Delete'
  OR op.mutation_authorized_at IS NOT NULL
  OR op.lock_expires_at > v_now
)
      )
      INTO v_other_active_lock;

      IF v_other_active_lock IS TRUE
         OR v_project.active_publication_state IN ('deleting', 'deletion_failed', 'recovery_required') THEN
        RAISE EXCEPTION 'Another project operation or deletion lock is active. Wait or recover before deleting.'
          USING ERRCODE = '40001';
      END IF;
    END IF;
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

  UPDATE public.project_upload_authorizations AS ua
  SET status = 'revoked'
  WHERE ua.project_id = p_project_id
    AND ua.status = 'issued';

  SELECT
    COUNT(*)::integer,
    COALESCE(pg_catalog.array_agg(ua.public_id ORDER BY ua.created_at), ARRAY[]::text[]),
    MAX(ua.signature_expires_at)
  INTO v_open_auth_count, v_open_pids, v_max_sig_exp
  FROM public.project_upload_authorizations AS ua
  WHERE ua.project_id = p_project_id
    AND ua.status IN ('issued', 'registered', 'revoked')
    AND ua.signature_expires_at > (v_now - interval '5 minutes');

  IF v_open_auth_count > 0 THEN
    INSERT INTO public.deleted_project_tombstones (
      project_id, project_slug, cloudinary_prefix, deletion_op_id,
      outstanding_auth_count, outstanding_public_ids,
      max_signature_expires_at, settlement_after_at, zero_inventory_passes,
      next_retry_at, status, deleted_by
    )
    VALUES (
      p_project_id,
      v_project.slug,
      'ksa/projects/' || lower(p_project_id::text) || '/',
      v_project.active_publication_op_id,
      v_open_auth_count,
      v_open_pids,
      v_max_sig_exp,
      v_max_sig_exp + interval '15 minutes',
      0,
      LEAST(v_max_sig_exp + interval '1 minute', v_now + interval '15 minutes'),
      'pending_reconcile',
      p_actor_user_id
    )
    ON CONFLICT (project_id) DO UPDATE
    SET
      project_slug = EXCLUDED.project_slug,
      deletion_op_id = COALESCE(EXCLUDED.deletion_op_id, public.deleted_project_tombstones.deletion_op_id),
      outstanding_auth_count = GREATEST(public.deleted_project_tombstones.outstanding_auth_count, EXCLUDED.outstanding_auth_count),
      outstanding_public_ids = (
        SELECT COALESCE(pg_catalog.array_agg(DISTINCT val), ARRAY[]::text[])
        FROM pg_catalog.unnest(
          public.deleted_project_tombstones.outstanding_public_ids || EXCLUDED.outstanding_public_ids
        ) AS val
      ),
      max_signature_expires_at = GREATEST(public.deleted_project_tombstones.max_signature_expires_at, EXCLUDED.max_signature_expires_at),
      settlement_after_at = GREATEST(public.deleted_project_tombstones.settlement_after_at, EXCLUDED.settlement_after_at),
      zero_inventory_passes = 0,
      last_zero_pass_at = NULL,
      reconcile_worker_id = NULL,
      reconcile_lease_expires_at = NULL,
      next_retry_at = EXCLUDED.next_retry_at,
      status = 'pending_reconcile';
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

CREATE OR REPLACE FUNCTION public.delete_eligible_draft_project(p_project_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required to delete studio projects.'
      USING ERRCODE = '42501';
  END IF;

  IF public._is_cms_maintenance_paused() IS TRUE AND public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION
      'Project deletion requires READ COMMITTED isolation.'
      USING ERRCODE = '0A000';
  END IF;

  RETURN public._execute_eligible_draft_project_delete(p_project_id, auth.uid());
END;
$$;

REVOKE ALL ON FUNCTION public.delete_eligible_draft_project(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_eligible_draft_project(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Upload Reservation & Registration Tracking RPCs (service_role ONLY)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reserve_project_upload_authorization(
  p_project_id uuid,
  p_public_id text,
  p_draft_public_id text,
  p_resource_type text,
  p_delivery_type text,
  p_signature_timestamp bigint,
  p_admin_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_now timestamptz;
  v_sig_expires timestamptz;
  v_auth_id uuid;
  v_tombstoned boolean := false;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Trusted backend service_role privileges are required to reserve upload authorizations.'
      USING ERRCODE = '42501';
  END IF;

  IF public._is_cms_maintenance_paused() IS TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'Upload authorization requires READ COMMITTED isolation.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_admin_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS au
    WHERE au.user_id = p_admin_user_id AND au.is_active = true
  ) THEN
    RAISE EXCEPTION 'Valid active administrator identity is required for upload authorization.'
      USING ERRCODE = '42501';
  END IF;

  IF p_project_id IS NULL
     OR p_public_id IS NULL OR char_length(btrim(p_public_id)) = 0
     OR p_draft_public_id IS NULL OR char_length(btrim(p_draft_public_id)) = 0
     OR p_signature_timestamp IS NULL OR p_signature_timestamp <= 0 THEN
    RAISE EXCEPTION 'Valid upload authorization parameters are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_resource_type NOT IN ('image', 'video')
     OR p_delivery_type NOT IN ('authenticated', 'upload') THEN
    RAISE EXCEPTION 'Unsupported resource_type or delivery_type for upload reservation.'
      USING ERRCODE = '22023';
  END IF;

  SELECT p.id, p.publication_status, p.publication_generation, p.active_publication_op_id, p.active_publication_state
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    SELECT EXISTS (
      SELECT 1 FROM public.deleted_project_tombstones AS dt WHERE dt.project_id = p_project_id
    )
    INTO v_tombstoned;

    IF v_tombstoned IS TRUE THEN
      RAISE EXCEPTION 'Project has been deleted and can no longer receive uploads.'
        USING ERRCODE = 'P0002';
    END IF;

    RAISE EXCEPTION 'Target project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_project.active_publication_op_id IS NOT NULL
     OR v_project.active_publication_state IS DISTINCT FROM
       (CASE v_project.publication_status WHEN 'Draft' THEN 'idle' WHEN 'Published' THEN 'published' END)
     OR EXISTS (SELECT 1 FROM public.project_publication_ops op
                WHERE op.project_id = p_project_id AND op.status = 'in_progress')
     OR EXISTS (SELECT 1 FROM public.project_upload_authorizations ua
                WHERE ua.project_id = p_project_id AND ua.status IN ('registering', 'recovery_required'))
     OR EXISTS (SELECT 1 FROM public.media_deletion_ops md
                WHERE md.project_id = p_project_id AND md.status IN ('in_progress', 'recovery_required')) THEN
    RAISE EXCEPTION 'Project workflow must be settled before issuing uploads.' USING ERRCODE = '40001';
  END IF;

  IF p_resource_type IS NULL OR p_delivery_type IS NULL
     OR p_delivery_type IS DISTINCT FROM
       (CASE v_project.publication_status WHEN 'Draft' THEN 'authenticated' WHEN 'Published' THEN 'upload' END)
     OR p_draft_public_id !~ ('^ksa/projects/' || p_project_id::text || '/draft/[0-9a-f-]{36}$')
     OR (p_delivery_type = 'authenticated' AND p_public_id IS DISTINCT FROM p_draft_public_id)
     OR (p_delivery_type = 'upload' AND (
       v_project.publication_generation < 1 OR
       p_public_id !~ ('^ksa/projects/' || p_project_id::text || '/pub/g' || v_project.publication_generation::text || '-[0-9a-f]{8}/' || split_part(p_draft_public_id, '/', 5) || '$')
     )) THEN
    RAISE EXCEPTION 'Upload identity does not match locked project visibility.' USING ERRCODE = '40001';
  END IF;
  v_now := pg_catalog.clock_timestamp();
  IF pg_catalog.to_timestamp(p_signature_timestamp) > v_now + interval '30 seconds'
     OR pg_catalog.to_timestamp(p_signature_timestamp) < v_now - interval '60 seconds' THEN
    RAISE EXCEPTION 'Upload signature timestamp is stale or invalid.' USING ERRCODE = '22023';
  END IF;

  v_sig_expires := pg_catalog.to_timestamp(p_signature_timestamp) + interval '3600 seconds';

  INSERT INTO public.project_upload_authorizations (
    project_id, public_id, draft_public_id, resource_type, delivery_type,
    signature_timestamp, signature_expires_at, status, initiated_by, reserved_project_status, reserved_generation
  )
  VALUES (
    p_project_id, btrim(p_public_id), btrim(p_draft_public_id), p_resource_type, p_delivery_type,
    p_signature_timestamp, v_sig_expires, 'issued', p_admin_user_id, v_project.publication_status, v_project.publication_generation
  )
  RETURNING id INTO v_auth_id;

  RETURN pg_catalog.jsonb_build_object(
    'reserved', true,
    'authorizationId', v_auth_id,
    'projectId', p_project_id,
    'publicId', btrim(p_public_id),
    'signatureExpiresAt', v_sig_expires,
    'publicationStatus', v_project.publication_status,
    'publicationGeneration', v_project.publication_generation
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_project_upload_authorization(uuid, text, text, text, text, bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_project_upload_authorization(uuid, text, text, text, text, bigint, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.mark_project_upload_registered(
  p_project_id uuid,
  p_public_id text,
  p_draft_public_id text,
  p_admin_user_id uuid,
  p_asset_id text,
  p_asset_version bigint,
  p_resource_type text,
  p_delivery_type text,
  p_replace_media_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_auth record;
  v_now timestamptz;
  v_registration_operation_id uuid;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Trusted backend service_role privileges are required to register verified uploads.'
      USING ERRCODE = '42501';
  END IF;
  IF public._is_cms_maintenance_paused() IS TRUE THEN
  RAISE EXCEPTION
    'Studio CMS mutations are temporarily paused during security maintenance.'
    USING ERRCODE = '55000';
END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_admin_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS au
    WHERE au.user_id = p_admin_user_id AND au.is_active = true
  ) THEN
    RAISE EXCEPTION 'Valid active administrator identity is required for upload registration.'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    p.id,
    p.active_publication_op_id,
    p.active_publication_state,
    p.publication_status,
    p.publication_generation
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target project record was not found or was deleted.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_project.active_publication_state IN ('deleting', 'deletion_failed', 'recovery_required') THEN
    RAISE EXCEPTION 'Project deletion or recovery lock is active; upload registration rejected.'
      USING ERRCODE = '40001';
  END IF;

  -- SEC-16: Registration requires a settled publication state.
  IF v_project.active_publication_op_id IS NOT NULL
     OR v_project.active_publication_state IS DISTINCT FROM
       (CASE v_project.publication_status WHEN 'Draft' THEN 'idle' WHEN 'Published' THEN 'published' END)
     OR EXISTS (
       SELECT 1
       FROM public.project_publication_ops AS op
       WHERE op.project_id = p_project_id
         AND op.status = 'in_progress'
     ) THEN
    RAISE EXCEPTION
      'Project operation must be resolved before upload registration.'
      USING ERRCODE = '40001';
  END IF;


    -- SEC-16: Reject concurrent or unresolved registrations.
  IF EXISTS (
    SELECT 1
    FROM public.project_upload_authorizations AS ua
    WHERE ua.project_id = p_project_id
      AND ua.status IN ('registering', 'recovery_required')
  ) THEN
    RAISE EXCEPTION
      'Another upload registration is active or requires recovery.'
      USING ERRCODE = '40001';
  END IF;

  -- SEC-17a: Reject upload registration during active or unresolved individual media deletion.
  IF EXISTS (
    SELECT 1
    FROM public.media_deletion_ops AS md
    WHERE md.project_id = p_project_id
      AND md.status IN ('in_progress', 'recovery_required')
  ) THEN
    RAISE EXCEPTION
      'An individual media deletion is active or requires recovery.'
      USING ERRCODE = '40001';
  END IF;

   -- SEC-14: Require an exact, unused upload authorization.
  IF p_public_id IS NULL
     OR char_length(btrim(p_public_id)) = 0
     OR p_draft_public_id IS NULL
     OR char_length(btrim(p_draft_public_id)) = 0 THEN
    RAISE EXCEPTION 'Valid upload asset identifiers are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    ua.id,
    ua.status,
    ua.initiated_by,
    ua.signature_expires_at,
    ua.resource_type,
    ua.delivery_type,
    ua.reserved_project_status,
    ua.reserved_generation
  INTO v_auth
  FROM public.project_upload_authorizations AS ua
  WHERE ua.project_id = p_project_id
    AND ua.public_id = p_public_id
    AND ua.draft_public_id = p_draft_public_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Matching upload authorization was not found.'
      USING ERRCODE = '40001';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_auth.initiated_by IS DISTINCT FROM p_admin_user_id THEN
    RAISE EXCEPTION 'Upload authorization belongs to another administrator.'
      USING ERRCODE = '42501';
  END IF;

  IF v_auth.status IS DISTINCT FROM 'issued' THEN
    RAISE EXCEPTION 'Upload authorization is no longer available for registration.'
      USING ERRCODE = '40001';
  END IF;

  IF v_auth.signature_expires_at <= v_now THEN
    RAISE EXCEPTION 'Upload authorization has expired.'
      USING ERRCODE = '40001';
  END IF;
    -- SEC-16: Reject stale or incompatible upload reservations.
  IF v_auth.reserved_project_status IS DISTINCT FROM v_project.publication_status
     OR v_auth.reserved_generation IS DISTINCT FROM v_project.publication_generation
     OR v_auth.resource_type IS NULL
     OR v_auth.resource_type NOT IN ('image', 'video')
     OR v_auth.delivery_type IS DISTINCT FROM (
       CASE
         WHEN v_project.publication_status = 'Draft'
           THEN 'authenticated'
         WHEN v_project.publication_status = 'Published'
           THEN 'upload'
         ELSE NULL
       END
     ) THEN
    RAISE EXCEPTION
      'Upload reservation is incompatible with current project visibility.'
      USING ERRCODE = '40001';
  END IF;

  -- SEC-16: Bind the verified origin identity and replacement intent.
  IF p_asset_id IS NULL OR btrim(p_asset_id) = ''
     OR p_asset_version IS NULL OR p_asset_version <= 0
     OR p_resource_type IS DISTINCT FROM v_auth.resource_type
     OR p_delivery_type IS DISTINCT FROM v_auth.delivery_type THEN
    RAISE EXCEPTION 'Verified asset identity does not match reservation.' USING ERRCODE = '22023';
  END IF;
  IF p_replace_media_id IS NOT NULL THEN
    PERFORM 1 FROM public.project_media
      WHERE id = p_replace_media_id AND project_id = p_project_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Replacement media not found.' USING ERRCODE = 'P0002';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.project_media AS m
    WHERE m.cloudinary_asset_id = p_asset_id
       OR m.cloudinary_public_id IN (p_public_id, p_draft_public_id)
       OR m.draft_cloudinary_public_id IN (p_public_id, p_draft_public_id)) THEN
    RAISE EXCEPTION 'Asset identity already registered.' USING ERRCODE = '40001';
  END IF;
  -- SEC-16: Claim registration without declaring completion.
  v_registration_operation_id := pg_catalog.gen_random_uuid();

  UPDATE public.project_upload_authorizations
  SET status = 'registering',
      registration_operation_id = v_registration_operation_id,
      registration_started_at = pg_catalog.clock_timestamp(),
      registration_completed_at = NULL,
      registered_media_id = NULL,
      registration_asset_id = p_asset_id,
      registration_asset_version = p_asset_version,
      registration_replace_media_id = p_replace_media_id,
      registration_project_status = v_project.publication_status,
      registration_generation = v_project.publication_generation
  WHERE id = v_auth.id
    AND status = 'issued';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload authorization could not be claimed.'
      USING ERRCODE = '40001';
  END IF;


  RETURN pg_catalog.jsonb_build_object(
    'allowed', true,
    'projectId', p_project_id,
    'authorizationId', v_auth.id,
    'registrationOperationId', v_registration_operation_id,
    'registrationStatus', 'registering',
    'publicationStatus', v_project.publication_status,
      'publicationGeneration', v_project.publication_generation,
    'reservedPublicId', p_public_id,
    'reservedDraftPublicId', p_draft_public_id,
    'reservedResourceType', v_auth.resource_type,
    'reservedDeliveryType', v_auth.delivery_type,
    'assetId', p_asset_id,
    'assetVersion', p_asset_version,
    'replaceMediaId', p_replace_media_id
  );
  END;
$$;

REVOKE ALL ON FUNCTION public.mark_project_upload_registered(uuid, text, text, uuid, text, bigint, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_project_upload_registered(uuid, text, text, uuid, text, bigint, text, text, uuid) TO service_role;

-- ----------------------------------------------------------------------------
-- 8. Exclusive Project Deletion Authority & Trusted Backend Finalization RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquire_project_deletion_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_ttl_seconds integer DEFAULT 90
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active_op record;
  v_project record;
  v_existing_op record;
  v_recovered_op_id uuid := NULL;
  v_recovered_target text := NULL;
  v_has_inquiries boolean := false;
  v_now timestamptz;
  v_expires_at timestamptz;
  v_ttl integer;
  v_media_rows jsonb;
  v_outstanding_auths integer := 0;
  v_max_sig_expires timestamptz := NULL;
  v_tombstone record;
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Administrator privileges are required to delete projects.'
      USING ERRCODE = '42501';
  END IF;

  IF public._is_cms_maintenance_paused() IS TRUE AND public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'Project deletion locking requires READ COMMITTED isolation.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_project_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Valid project UUID and operation UUID are required.'
      USING ERRCODE = '22023';
  END IF;

  v_ttl := LEAST(GREATEST(COALESCE(p_ttl_seconds, 90), 15), 300);

  SELECT
    p.id, p.slug, p.title, p.publication_status, p.publication_generation,
    p.cover_image, p.active_publication_op_id, p.active_publication_state, p.active_publication_expires_at
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    SELECT *
    INTO v_tombstone
    FROM public.deleted_project_tombstones AS dt
    WHERE dt.project_id = p_project_id;

    IF FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'acquired', false,
        'alreadyDeleted', true,
        'conflict', false,
        'projectId', p_project_id,
        'tombstoneStatus', v_tombstone.status,
        'maxSignatureExpiresAt', v_tombstone.max_signature_expires_at
      );
    END IF;

    RAISE EXCEPTION 'Target project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;
    -- SEC-16: Deletion must not overlap unresolved registration.
  IF EXISTS (
    SELECT 1
    FROM public.project_upload_authorizations AS ua
    WHERE ua.project_id = p_project_id
      AND ua.status IN ('registering', 'recovery_required')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false,
      'replay', false,
      'conflict', true,
      'reason', 'upload_registration_recovery_required',
      'projectId', p_project_id
    );
  END IF;

  -- SEC-17a: Project deletion must not overlap active or unresolved individual media deletion.
  IF EXISTS (
    SELECT 1
    FROM public.media_deletion_ops AS md
    WHERE md.project_id = p_project_id
      AND md.status IN ('in_progress', 'recovery_required')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false,
      'replay', false,
      'conflict', true,
      'reason', 'media_deletion_active_or_recovery_required',
      'projectId', p_project_id
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();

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
      IF v_existing_op.lock_expires_at > v_now THEN
        RETURN pg_catalog.jsonb_build_object(
          'acquired', false,
          'replay', false,
          'conflict', true,
          'reason', 'deletion_already_in_progress',
          'activeOpId', v_existing_op.id,
          'activeTargetStatus', v_existing_op.target_status,
          'lockExpiresAt', v_existing_op.lock_expires_at
        );
      END IF;

      -- SEC-11: Prevent deletion takeover of authorized mutations.
      IF v_existing_op.mutation_authorized_at IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object(
          'acquired', false,
          'replay', false,
          'conflict', true,
          'reason', 'authorized_mutation_recovery_required',
          'activeOpId', v_existing_op.id,
          'activeTargetStatus', v_existing_op.target_status,
          'mutationAuthorizedAt', v_existing_op.mutation_authorized_at,
          'lockExpiresAt', v_existing_op.lock_expires_at
        );
      END IF;

      PERFORM public._grant_deletion_authority_token(v_existing_op.id);

      UPDATE public.project_publication_ops
      SET
        status = 'expired_recovered',
        error_message = 'Deletion operation lock expired before completion.'
      WHERE id = v_existing_op.id;

      UPDATE public.projects
      SET
        active_publication_op_id = NULL,
        active_publication_state = 'recovery_required',
        active_publication_expires_at = NULL
      WHERE id = p_project_id
        AND active_publication_op_id = v_existing_op.id;

      PERFORM public._revoke_deletion_authority_token(v_existing_op.id);

      RETURN pg_catalog.jsonb_build_object(
        'acquired', false,
        'replay', true,
        'conflict', false,
        'opStatus', 'expired_recovered',
        'resultPayload', v_existing_op.result_payload
      );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'acquired', false,
      'replay', true,
      'conflict', false,
      'opStatus', v_existing_op.status,
      'resultPayload', v_existing_op.result_payload
    );
  END IF;

  SELECT *
  INTO v_active_op
  FROM public.project_publication_ops AS op
  WHERE op.project_id = p_project_id
    AND op.status = 'in_progress'
  FOR UPDATE;

  IF FOUND THEN
    v_now := pg_catalog.clock_timestamp();
    IF v_active_op.lock_expires_at > v_now THEN
      RETURN pg_catalog.jsonb_build_object(
        'acquired', false,
        'replay', false,
        'conflict', true,
        'reason', CASE
          WHEN v_active_op.target_status = 'Delete' THEN 'project_deletion_active'
          ELSE 'concurrent_operation_active'
        END,
        'activeOpId', v_active_op.id,
        'activeTargetStatus', v_active_op.target_status,
        'lockExpiresAt', v_active_op.lock_expires_at
      );
    END IF;

    -- SEC-11: Prevent deletion takeover of authorized mutations.
    IF v_active_op.mutation_authorized_at IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'acquired', false,
        'replay', false,
        'conflict', true,
        'reason', 'authorized_mutation_recovery_required',
        'activeOpId', v_active_op.id,
        'activeTargetStatus', v_active_op.target_status,
        'mutationAuthorizedAt', v_active_op.mutation_authorized_at,
        'lockExpiresAt', v_active_op.lock_expires_at
      );
    END IF;

    PERFORM public._grant_deletion_authority_token(v_active_op.id);

    UPDATE public.project_publication_ops
    SET
      status = 'expired_recovered',
      error_message = 'Stale lock expired and recovered before project deletion.'
    WHERE id = v_active_op.id;

    v_recovered_op_id := v_active_op.id;
    v_recovered_target := v_active_op.target_status;

    PERFORM public._revoke_deletion_authority_token(v_active_op.id);
  END IF;

  IF v_project.publication_status IS DISTINCT FROM 'Draft' THEN
    RAISE EXCEPTION 'Published projects must be reverted to Draft before deletion.'
      USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.inquiries AS inq WHERE inq.project_id = p_project_id
  )
  INTO v_has_inquiries;

  IF v_has_inquiries IS NOT FALSE THEN
    RAISE EXCEPTION 'Projects linked to client inquiries cannot be deleted.'
      USING ERRCODE = '23503';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE public.project_upload_authorizations AS ua
  SET status = 'revoked'
  WHERE ua.project_id = p_project_id
    AND ua.status = 'issued';

  SELECT
    COUNT(*)::integer,
    MAX(ua.signature_expires_at)
  INTO v_outstanding_auths, v_max_sig_expires
  FROM public.project_upload_authorizations AS ua
  WHERE ua.project_id = p_project_id
    AND ua.status IN ('issued', 'registered', 'revoked')
    AND ua.signature_expires_at > (v_now - interval '5 minutes');

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', pm.id, 'type', pm.type, 'cloudinary_asset_id', pm.cloudinary_asset_id,
        'cloudinary_public_id', pm.cloudinary_public_id, 'draft_cloudinary_public_id', pm.draft_cloudinary_public_id,
        'cloudinary_resource_type', pm.cloudinary_resource_type, 'cloudinary_delivery_type', pm.cloudinary_delivery_type,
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

  v_expires_at := pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => v_ttl);

  PERFORM public._grant_deletion_authority_token(COALESCE(v_project.active_publication_op_id, p_project_id));
  PERFORM public._grant_deletion_authority_token(p_operation_id);

  INSERT INTO public.project_publication_ops (
    id, project_id, initiated_by, target_status, target_generation, generation_token, status, lock_expires_at, media_snapshot
  )
  VALUES (
    p_operation_id,
    p_project_id,
    auth.uid(),
    'Delete',
    v_project.publication_generation,
    'delete-' || pg_catalog.substr(pg_catalog.replace(p_operation_id::text, '-', ''), 1, 8),
    'in_progress',
    v_expires_at,
    v_media_rows
  );

  UPDATE public.projects
  SET
    active_publication_op_id = p_operation_id,
    active_publication_state = 'deleting',
    active_publication_expires_at = v_expires_at
  WHERE id = p_project_id;

  PERFORM public._revoke_deletion_authority_token(COALESCE(v_project.active_publication_op_id, p_project_id));
  PERFORM public._revoke_deletion_authority_token(p_operation_id);

  RETURN pg_catalog.jsonb_build_object(
    'acquired', true, 'alreadyDeleted', false, 'replay', false, 'conflict', false,
    'operationId', p_operation_id, 'projectId', p_project_id, 'slug', v_project.slug,
    'title', v_project.title, 'publicationStatus', v_project.publication_status,
    'coverImage', v_project.cover_image, 'media', v_media_rows,
    'outstandingAuthCount', v_outstanding_auths, 'maxSignatureExpiresAt', v_max_sig_expires,
    'recoveredStaleOpId', v_recovered_op_id, 'recoveredTargetStatus', v_recovered_target,
    'lockExpiresAt', v_expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_project_deletion_op(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acquire_project_deletion_op(uuid, uuid, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.release_project_deletion_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_final_status text DEFAULT 'failed',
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

  IF p_final_status NOT IN ('failed', 'compensated') THEN
    RAISE EXCEPTION 'Invalid deletion release status.'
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

  SELECT op.id, op.status, op.target_status, op.lock_expires_at
  INTO v_op
  FROM public.project_publication_ops AS op
  WHERE op.id = p_operation_id
    AND op.project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_op.status <> 'in_progress'
     OR v_op.target_status <> 'Delete'
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id
     OR v_op.lock_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Stale or expired worker fenced before releasing deletion authority.'
      USING ERRCODE = '40001';
  END IF;

  PERFORM public._grant_deletion_authority_token(p_operation_id);

  UPDATE public.projects
  SET
    active_publication_op_id = NULL,
    active_publication_state = CASE WHEN p_final_status = 'failed' THEN 'deletion_failed' ELSE 'recovery_required' END,
    active_publication_expires_at = NULL
  WHERE id = p_project_id;

  UPDATE public.project_publication_ops
  SET
    status = p_final_status,
    error_message = pg_catalog.left(COALESCE(p_error_message, ''), 500)
  WHERE id = p_operation_id
    AND project_id = p_project_id;

  PERFORM public._revoke_deletion_authority_token(p_operation_id);

  RETURN pg_catalog.jsonb_build_object(
    'released', true,
    'operationId', p_operation_id,
    'projectId', p_project_id,
    'finalStatus', p_final_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.release_project_deletion_op(uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_project_deletion_op(uuid, uuid, text, text) TO authenticated;

-- SEC-01: Trusted backend ONLY (`service_role`), called after authoritative Edge Cloudinary verification
CREATE OR REPLACE FUNCTION public.complete_project_deletion_recovery(
  p_project_id uuid,
  p_all_media_verified boolean DEFAULT false,
  p_admin_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active_op record;
  v_project record;
  v_now timestamptz;
  v_next_state text;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Trusted backend service_role privileges are required to finalize recovery.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_admin_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS au
    WHERE au.user_id = p_admin_user_id AND au.is_active = true
  ) THEN
    RAISE EXCEPTION 'Valid active administrator identity is required to recover project state.'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.id, p.publication_status, p.active_publication_op_id, p.active_publication_state
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT op.id, op.target_status, op.status,
         op.lock_expires_at, op.mutation_authorized_at
  INTO v_active_op
  FROM public.project_publication_ops AS op
  WHERE op.project_id = p_project_id
    AND op.status = 'in_progress'
  FOR UPDATE;

  v_now := pg_catalog.clock_timestamp();

  IF FOUND THEN
    IF v_active_op.lock_expires_at > v_now THEN
      RAISE EXCEPTION 'Operation lock is currently active and unexpired; recovery cannot override an active worker.'
        USING ERRCODE = '40001';
    END IF;

    -- SEC-11: Preserve authorized publication operations
    -- until dedicated storage reconciliation is available.
    IF v_active_op.mutation_authorized_at IS NOT NULL THEN
      RAISE EXCEPTION
        'Authorized publication mutation requires dedicated storage reconciliation.'
        USING ERRCODE = '40001';
    END IF;

    PERFORM public._grant_deletion_authority_token(v_active_op.id);

    UPDATE public.project_publication_ops
    SET
      status = 'expired_recovered',
      error_message = 'Expired operation recovered during storage reconciliation.'
    WHERE id = v_active_op.id;

    v_next_state := CASE
      WHEN p_all_media_verified IS TRUE THEN
        CASE WHEN v_project.publication_status = 'Published' THEN 'published' ELSE 'idle' END
      ELSE 'recovery_required'
    END;

    UPDATE public.projects
    SET
      active_publication_op_id = NULL,
      active_publication_state = v_next_state,
      active_publication_expires_at = NULL
    WHERE id = p_project_id;

    PERFORM public._revoke_deletion_authority_token(v_active_op.id);

    RETURN pg_catalog.jsonb_build_object(
      'recovered', true,
      'restoredNormalOperation', (v_next_state IN ('idle', 'published')),
      'activePublicationState', v_next_state,
      'recoveredStaleOpId', v_active_op.id
    );
  END IF;

  IF v_project.active_publication_state IN ('deletion_failed', 'recovery_required', 'deleting') THEN
    PERFORM public._grant_deletion_authority_token(COALESCE(v_project.active_publication_op_id, p_project_id));

    v_next_state := CASE
      WHEN p_all_media_verified IS TRUE THEN
        CASE WHEN v_project.publication_status = 'Published' THEN 'published' ELSE 'idle' END
      ELSE 'recovery_required'
    END;

    UPDATE public.projects
    SET
      active_publication_op_id = NULL,
      active_publication_state = v_next_state,
      active_publication_expires_at = NULL
    WHERE id = p_project_id;

    PERFORM public._revoke_deletion_authority_token(COALESCE(v_project.active_publication_op_id, p_project_id));

    RETURN pg_catalog.jsonb_build_object(
      'recovered', true,
      'restoredNormalOperation', (v_next_state IN ('idle', 'published')),
      'activePublicationState', v_next_state
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'recovered', false,
    'restoredNormalOperation', true,
    'activePublicationState', v_project.active_publication_state
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_project_deletion_recovery(uuid, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_project_deletion_recovery(uuid, boolean, uuid) TO service_role;

-- SEC-02: Trusted backend ONLY (`service_role`), called after authoritative 4-bucket paginated post-delete verification
CREATE OR REPLACE FUNCTION public.complete_project_deletion_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_delete_summary jsonb DEFAULT '{}'::jsonb,
  p_admin_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project record;
  v_op record;
  v_has_inquiries boolean := false;
  v_now timestamptz;
  v_open_auth_count integer := 0;
  v_max_sig_exp timestamptz := NULL;
  v_settlement_after timestamptz := NULL;
  v_del_result jsonb;
  v_actor_id uuid;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Trusted backend service_role privileges are required to finalize project deletion.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_admin_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_users AS au
    WHERE au.user_id = p_admin_user_id AND au.is_active = true
  ) THEN
    RAISE EXCEPTION 'Valid active administrator identity is required to finalize deletion.'
      USING ERRCODE = '42501';
  END IF;

  IF p_delete_summary IS NULL
     OR pg_catalog.jsonb_typeof(p_delete_summary) <> 'object'
     OR COALESCE((p_delete_summary->>'postDeleteInventoryVerifiedZero')::boolean, false) IS NOT TRUE
     OR COALESCE((p_delete_summary->>'remainingCloudinaryAssets')::integer, -1) <> 0 THEN
    RAISE EXCEPTION 'Authoritative post-delete zero-inventory verification is required before finalizing deletion.'
      USING ERRCODE = '22023';
  END IF;

  SELECT p.id, p.slug, p.publication_status, p.active_publication_op_id
  INTO v_project
  FROM public.projects AS p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target project record was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT op.id, op.status, op.target_status, op.lock_expires_at, op.initiated_by
  INTO v_op
  FROM public.project_publication_ops AS op
  WHERE op.id = p_operation_id
    AND op.project_id = p_project_id
  FOR UPDATE;

  v_now := pg_catalog.clock_timestamp();

  IF NOT FOUND
     OR v_op.status <> 'in_progress'
     OR v_op.target_status <> 'Delete'
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id
     OR v_op.lock_expires_at <= v_now THEN
    RAISE EXCEPTION 'Stale or expired worker fenced before final database project deletion.'
      USING ERRCODE = '40001';
  END IF;

  IF v_op.initiated_by IS NOT NULL AND v_op.initiated_by IS DISTINCT FROM p_admin_user_id THEN
    RAISE EXCEPTION 'Deletion operation ownership mismatch between initiating and completing administrator.'
      USING ERRCODE = '42501';
  END IF;

  IF v_project.publication_status IS DISTINCT FROM 'Draft' THEN
    RAISE EXCEPTION 'Only Draft projects may be deleted. Published projects are protected.'
      USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.inquiries AS inq WHERE inq.project_id = p_project_id
  )
  INTO v_has_inquiries;

  IF v_has_inquiries IS NOT FALSE THEN
    RAISE EXCEPTION 'Projects linked to client inquiries cannot be deleted.'
      USING ERRCODE = '23503';
  END IF;

  v_actor_id := COALESCE(p_admin_user_id, v_op.initiated_by);

  PERFORM public._grant_deletion_authority_token(p_operation_id);

  DELETE FROM public.project_media AS pm
  WHERE pm.project_id = p_project_id;

  UPDATE public.projects
  SET cover_image = '{}'::jsonb
  WHERE id = p_project_id;

  UPDATE public.project_publication_ops
  SET
    status = 'completed',
    result_payload = COALESCE(p_delete_summary, '{}'::jsonb)
  WHERE id = p_operation_id
    AND project_id = p_project_id;

  v_del_result := public._execute_eligible_draft_project_delete(p_project_id, v_actor_id);

  PERFORM public._revoke_deletion_authority_token(p_operation_id);

  SELECT dt.outstanding_auth_count, dt.max_signature_expires_at, dt.settlement_after_at
  INTO v_open_auth_count, v_max_sig_exp, v_settlement_after
  FROM public.deleted_project_tombstones AS dt
  WHERE dt.project_id = p_project_id;

  RETURN pg_catalog.jsonb_build_object(
    'deleted', COALESCE((v_del_result->>'deleted')::boolean, false),
    'id', v_del_result->>'id',
    'slug', v_del_result->>'slug',
    'operationId', p_operation_id,
    'tombstoneRecorded', FOUND,
    'outstandingAuthCount', COALESCE(v_open_auth_count, 0),
    'maxSignatureExpiresAt', v_max_sig_exp,
    'settlementAfterAt', v_settlement_after
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_project_deletion_op(uuid, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_project_deletion_op(uuid, uuid, jsonb, uuid) TO service_role;

-- SEC-03 & SEC-04: Exclusive Per-Tombstone Lease Claiming + Trusted Settlement RPCs (`service_role` ONLY)
CREATE OR REPLACE FUNCTION public.claim_deleted_project_tombstones_for_sweep(
  p_project_id uuid DEFAULT NULL,
  p_worker_id uuid DEFAULT pg_catalog.gen_random_uuid(),
  p_force boolean DEFAULT false,
  p_limit integer DEFAULT 10,
  p_lease_seconds integer DEFAULT 90
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_now timestamptz;
  v_expires timestamptz;
  v_safe_limit integer;
  v_safe_ttl integer;
  v_claimed jsonb := '[]'::jsonb;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Trusted backend service_role privileges are required to claim tombstones.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_worker_id IS NULL THEN
    RAISE EXCEPTION 'Valid reconciliation worker UUID is required.'
      USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_safe_limit := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 20);
  v_safe_ttl := LEAST(GREATEST(COALESCE(p_lease_seconds, 90), 20), 180);
  v_expires := v_now + pg_catalog.make_interval(secs => v_safe_ttl);

  WITH candidates AS (
    SELECT dt.project_id
    FROM public.deleted_project_tombstones AS dt
    WHERE dt.status IN ('pending_reconcile', 'reconcile_failed')
      AND (p_project_id IS NULL OR dt.project_id = p_project_id)
      AND (p_force IS TRUE OR dt.next_retry_at <= v_now)
      AND (dt.reconcile_lease_expires_at IS NULL OR dt.reconcile_lease_expires_at <= v_now)
    ORDER BY dt.next_retry_at ASC, dt.created_at ASC
    LIMIT v_safe_limit
    FOR UPDATE SKIP LOCKED
  ),
  claimed_rows AS (
    UPDATE public.deleted_project_tombstones AS dt
    SET
      reconcile_worker_id = p_worker_id,
      reconcile_lease_expires_at = v_expires
    FROM candidates
    WHERE dt.project_id = candidates.project_id
    RETURNING
      dt.project_id,
      dt.cloudinary_prefix,
      dt.max_signature_expires_at,
      dt.settlement_after_at,
      dt.zero_inventory_passes,
      dt.retry_count,
      dt.status
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'project_id', cr.project_id,
        'cloudinary_prefix', cr.cloudinary_prefix,
        'max_signature_expires_at', cr.max_signature_expires_at,
        'settlement_after_at', cr.settlement_after_at,
        'zero_inventory_passes', cr.zero_inventory_passes,
        'retry_count', cr.retry_count,
        'status', cr.status,
        'worker_id', p_worker_id,
        'lease_expires_at', v_expires
      )
    ),
    '[]'::jsonb
  )
  INTO v_claimed
  FROM claimed_rows AS cr;

  RETURN pg_catalog.jsonb_build_object(
    'workerId', p_worker_id,
    'leaseExpiresAt', v_expires,
    'tombstones', v_claimed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_deleted_project_tombstones_for_sweep(uuid, uuid, boolean, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_deleted_project_tombstones_for_sweep(uuid, uuid, boolean, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.reconcile_deleted_project_tombstone(
  p_project_id uuid,
  p_worker_id uuid,
  p_zero_assets_verified boolean DEFAULT false,
  p_error_message text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tombstone record;
  v_now timestamptz;
  v_next_passes integer;
  v_next_retry integer;
  v_backoff_mins integer;
  v_min_sweep_interval interval := interval '5 minutes';
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE THEN
    RAISE EXCEPTION 'Trusted backend service_role privileges are required to update tombstones.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation')
     IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_project_id IS NULL OR p_worker_id IS NULL THEN
    RAISE EXCEPTION 'Valid project UUID and worker UUID are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_tombstone
  FROM public.deleted_project_tombstones AS dt
  WHERE dt.project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'found', false,
      'settled', true,
      'projectId', p_project_id
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();

  -- Fence stale or non-owning reconciliation workers
  IF v_tombstone.reconcile_worker_id IS DISTINCT FROM p_worker_id
     OR v_tombstone.reconcile_lease_expires_at IS NULL
     OR v_tombstone.reconcile_lease_expires_at <= v_now THEN
    RAISE EXCEPTION 'Stale or expired tombstone reconciliation worker fenced.'
      USING ERRCODE = '40001';
  END IF;

  -- If sweep reported errors or assets remained: reset zero passes, apply backoff, release claim
  IF p_zero_assets_verified IS NOT TRUE OR length(btrim(COALESCE(p_error_message, ''))) > 0 THEN
    v_next_retry := v_tombstone.retry_count + 1;
    v_backoff_mins := LEAST(60, GREATEST(1, power(2, LEAST(v_next_retry - 1, 5))::integer));

    UPDATE public.deleted_project_tombstones
    SET
      zero_inventory_passes = 0,
      last_zero_pass_at = NULL,
      retry_count = v_next_retry,
      last_error = pg_catalog.left(COALESCE(NULLIF(btrim(p_error_message), ''), 'Residual Cloudinary assets or lookup error detected.'), 400),
      last_reconciled_at = v_now,
      next_retry_at = v_now + pg_catalog.make_interval(mins => v_backoff_mins),
      reconcile_worker_id = NULL,
      reconcile_lease_expires_at = NULL,
      status = CASE WHEN v_next_retry >= 10 THEN 'reconcile_failed' ELSE 'pending_reconcile' END
    WHERE project_id = p_project_id;

    RETURN pg_catalog.jsonb_build_object(
      'found', true,
      'settled', false,
      'projectId', p_project_id,
      'status', CASE WHEN v_next_retry >= 10 THEN 'reconcile_failed' ELSE 'pending_reconcile' END,
      'retryCount', v_next_retry,
      'zeroInventoryPasses', 0
    );
  END IF;

  -- Before max_signature_expires_at: keep zero_inventory_passes = 0 and schedule check after expiry
  IF v_now <= v_tombstone.max_signature_expires_at THEN
    UPDATE public.deleted_project_tombstones
    SET
      zero_inventory_passes = 0,
      last_zero_pass_at = NULL,
      last_reconciled_at = v_now,
      last_error = '',
      next_retry_at = LEAST(v_tombstone.max_signature_expires_at + interval '1 minute', v_now + interval '15 minutes'),
      reconcile_worker_id = NULL,
      reconcile_lease_expires_at = NULL
    WHERE project_id = p_project_id;

    RETURN pg_catalog.jsonb_build_object(
      'found', true,
      'settled', false,
      'projectId', p_project_id,
      'status', 'pending_reconcile',
      'zeroInventoryPasses', 0,
      'maxSignatureExpiresAt', v_tombstone.max_signature_expires_at,
      'settlementAfterAt', v_tombstone.settlement_after_at
    );
  END IF;

  -- DB-enforced minimum interval between consecutive zero-inventory sweeps (prevents back-to-back force calls settling at once)
  IF v_tombstone.last_zero_pass_at IS NOT NULL
     AND v_now < (v_tombstone.last_zero_pass_at + v_min_sweep_interval) THEN
    UPDATE public.deleted_project_tombstones
    SET
      last_reconciled_at = v_now,
      last_error = '',
      next_retry_at = GREATEST(v_tombstone.last_zero_pass_at + v_min_sweep_interval, v_tombstone.settlement_after_at),
      reconcile_worker_id = NULL,
      reconcile_lease_expires_at = NULL
    WHERE project_id = p_project_id;

    RETURN pg_catalog.jsonb_build_object(
      'found', true,
      'settled', false,
      'projectId', p_project_id,
      'status', 'pending_reconcile',
      'zeroInventoryPasses', v_tombstone.zero_inventory_passes,
      'minimumSweepIntervalEnforced', true,
      'nextRetryAt', GREATEST(v_tombstone.last_zero_pass_at + v_min_sweep_interval, v_tombstone.settlement_after_at)
    );
  END IF;

  v_next_passes := v_tombstone.zero_inventory_passes + 1;

  -- Require >= 2 time-separated zero sweeps AND clock >= settlement_after_at
  IF v_next_passes >= 2 AND v_now >= v_tombstone.settlement_after_at THEN
    UPDATE public.deleted_project_tombstones
    SET
      zero_inventory_passes = v_next_passes,
      last_zero_pass_at = v_now,
      last_reconciled_at = v_now,
      last_error = '',
      reconcile_worker_id = NULL,
      reconcile_lease_expires_at = NULL,
      status = 'cleaned',
      settled_at = v_now
    WHERE project_id = p_project_id;

    RETURN pg_catalog.jsonb_build_object(
      'found', true,
      'settled', true,
      'projectId', p_project_id,
      'status', 'cleaned',
      'zeroInventoryPasses', v_next_passes,
      'settledAt', v_now
    );
  END IF;

  UPDATE public.deleted_project_tombstones
  SET
    zero_inventory_passes = v_next_passes,
    last_zero_pass_at = v_now,
    last_reconciled_at = v_now,
    last_error = '',
    next_retry_at = GREATEST(v_now + v_min_sweep_interval, v_tombstone.settlement_after_at),
    reconcile_worker_id = NULL,
    reconcile_lease_expires_at = NULL
  WHERE project_id = p_project_id;

  RETURN pg_catalog.jsonb_build_object(
    'found', true,
    'settled', false,
    'projectId', p_project_id,
    'status', 'pending_reconcile',
    'zeroInventoryPasses', v_next_passes,
    'settlementAfterAt', v_tombstone.settlement_after_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_deleted_project_tombstone(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_deleted_project_tombstone(uuid, uuid, boolean, text) TO service_role;

-- SEC-16: Finalize verified registration without external storage mutations.
CREATE OR REPLACE FUNCTION public.finalize_project_upload_registration(
  p_project_id uuid, p_authorization_id uuid, p_operation_id uuid,
  p_admin_user_id uuid, p_media jsonb, p_make_cover boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_auth public.project_upload_authorizations%ROWTYPE;
  v_old public.project_media%ROWTYPE;
  v_media public.project_media%ROWTYPE;
  v_input public.project_media%ROWTYPE;
  v_cover jsonb;
  v_cover_updated boolean := false;
  v_was_cover boolean := false;
  v_order integer;
  v_retired text[] := ARRAY[]::text[];
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF public._is_cms_maintenance_paused() IS TRUE THEN
    RAISE EXCEPTION 'CMS maintenance active.' USING ERRCODE = '55000'; END IF;
  IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required.' USING ERRCODE = '0A000'; END IF;
  IF p_project_id IS NULL OR p_authorization_id IS NULL OR p_operation_id IS NULL
     OR jsonb_typeof(p_media) IS DISTINCT FROM 'object' OR p_make_cover IS NULL THEN
    RAISE EXCEPTION 'Invalid finalization input.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_auth FROM public.project_upload_authorizations
    WHERE id = p_authorization_id AND project_id = p_project_id FOR UPDATE;
  IF NOT FOUND OR v_auth.status IS DISTINCT FROM 'registering'
     OR v_auth.registration_operation_id IS DISTINCT FROM p_operation_id
     OR v_auth.initiated_by IS DISTINCT FROM p_admin_user_id THEN
    RAISE EXCEPTION 'Registration authority mismatch.' USING ERRCODE = '40001'; END IF;
  IF v_project.active_publication_op_id IS NOT NULL
     OR v_project.active_publication_state IS DISTINCT FROM (CASE v_project.publication_status WHEN 'Draft' THEN 'idle' WHEN 'Published' THEN 'published' END)
     OR v_auth.registration_project_status IS DISTINCT FROM v_project.publication_status
     OR v_auth.registration_generation IS DISTINCT FROM v_project.publication_generation
     OR v_auth.reserved_project_status IS DISTINCT FROM v_project.publication_status
     OR v_auth.reserved_generation IS DISTINCT FROM v_project.publication_generation
     OR EXISTS (SELECT 1 FROM public.project_publication_ops WHERE project_id = p_project_id AND status = 'in_progress')
     OR EXISTS (SELECT 1 FROM public.media_deletion_ops WHERE project_id = p_project_id AND status IN ('in_progress', 'recovery_required')) THEN
    RAISE EXCEPTION 'Project state changed.' USING ERRCODE = '40001'; END IF;
  v_input := jsonb_populate_record(NULL::public.project_media, p_media);
  IF v_auth.registration_asset_id IS NULL OR v_auth.registration_asset_version IS NULL
     OR v_input.cloudinary_asset_id IS DISTINCT FROM v_auth.registration_asset_id
     OR v_input.cloudinary_version IS DISTINCT FROM v_auth.registration_asset_version
     OR v_input.cloudinary_public_id IS DISTINCT FROM v_auth.public_id
     OR v_input.draft_cloudinary_public_id IS DISTINCT FROM v_auth.draft_public_id
     OR v_input.cloudinary_resource_type IS DISTINCT FROM v_auth.resource_type
     OR v_input.cloudinary_delivery_type IS DISTINCT FROM v_auth.delivery_type
     OR v_input.type IS NULL OR v_input.type NOT IN ('Image','Video','Architectural Drawing','Floor Plan','3D Render')
     OR (v_input.type = 'Video') IS DISTINCT FROM (v_auth.resource_type = 'video')
     OR v_input.url IS NULL OR v_input.url NOT LIKE 'https://res.cloudinary.com/%'
     OR v_input.thumbnail_url IS NULL OR v_input.thumbnail_url NOT LIKE 'https://res.cloudinary.com/%'
     OR v_input.poster_url IS NULL OR (v_input.poster_url <> '' AND v_input.poster_url NOT LIKE 'https://res.cloudinary.com/%')
     OR v_input.cloudinary_format IS NULL OR btrim(v_input.cloudinary_format) = ''
     OR v_input.file_size_bytes IS NULL OR v_input.file_size_bytes <= 0
     OR v_input.file_size_bytes > CASE WHEN v_auth.resource_type = 'video' THEN 104857600 ELSE 10485760 END THEN
    RAISE EXCEPTION 'Verified media metadata mismatch.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.project_media AS m WHERE m.cloudinary_asset_id = v_auth.registration_asset_id
     OR m.cloudinary_public_id IN (v_auth.public_id,v_auth.draft_public_id)
     OR m.draft_cloudinary_public_id IN (v_auth.public_id,v_auth.draft_public_id)) THEN
    RAISE EXCEPTION 'Asset already registered.' USING ERRCODE = '40001'; END IF;
  IF v_auth.registration_replace_media_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.project_media WHERE id = v_auth.registration_replace_media_id AND project_id = p_project_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Replacement missing.' USING ERRCODE = 'P0002'; END IF;
    v_was_cover := COALESCE(v_project.cover_image->>'source_media_id' = v_old.id::text OR v_project.cover_image->>'cloudinary_public_id' = v_old.cloudinary_public_id, false);
    v_order := v_old.sort_order;
    v_retired := array_remove(array_cat(v_old.retired_public_ids, ARRAY[v_old.cloudinary_public_id,v_old.draft_cloudinary_public_id]), NULL);
  ELSE
    SELECT COALESCE(max(sort_order),0)+1 INTO v_order FROM public.project_media WHERE project_id = p_project_id;
  END IF;
  IF v_input.type = 'Video' AND (p_make_cover OR v_was_cover) THEN
    RAISE EXCEPTION 'Video cannot replace or become cover.' USING ERRCODE = '22023'; END IF;
  PERFORM public._grant_workflow_tx_token(p_project_id,'upload_registration');
  IF v_auth.registration_replace_media_id IS NULL THEN
    INSERT INTO public.project_media (project_id, type, url, thumbnail_url, poster_url, cloudinary_asset_id, cloudinary_public_id, draft_cloudinary_public_id, cloudinary_resource_type, cloudinary_delivery_type, cloudinary_version, cloudinary_format, file_size_bytes, duration_seconds, width, height, alt, caption, publication_generation, retired_public_ids, sort_order)
    VALUES (p_project_id, v_input.type, v_input.url, v_input.thumbnail_url, v_input.poster_url, v_input.cloudinary_asset_id, v_input.cloudinary_public_id, v_input.draft_cloudinary_public_id, v_input.cloudinary_resource_type, v_input.cloudinary_delivery_type, v_input.cloudinary_version, v_input.cloudinary_format, v_input.file_size_bytes, v_input.duration_seconds, v_input.width, v_input.height, COALESCE(NULLIF(btrim(v_input.alt),''),v_project.title), COALESCE(v_input.caption,''), v_project.publication_generation, v_retired, v_order) RETURNING * INTO v_media;
  ELSE
    UPDATE public.project_media SET
      type = v_input.type,
      url = v_input.url,
      thumbnail_url = v_input.thumbnail_url,
      poster_url = v_input.poster_url,
      cloudinary_asset_id = v_input.cloudinary_asset_id,
      cloudinary_public_id = v_input.cloudinary_public_id,
      draft_cloudinary_public_id = v_input.draft_cloudinary_public_id,
      cloudinary_resource_type = v_input.cloudinary_resource_type,
      cloudinary_delivery_type = v_input.cloudinary_delivery_type,
      cloudinary_version = v_input.cloudinary_version,
      cloudinary_format = v_input.cloudinary_format,
      file_size_bytes = v_input.file_size_bytes,
      duration_seconds = v_input.duration_seconds,
      width = v_input.width,
      height = v_input.height,
      alt = COALESCE(NULLIF(btrim(v_input.alt),''),v_project.title),
      caption = COALESCE(v_input.caption,''),
      publication_generation = v_project.publication_generation,
      retired_public_ids = v_retired,
      sort_order = v_order
    WHERE id = v_old.id AND project_id = p_project_id RETURNING * INTO v_media;
  END IF;
  IF v_input.type <> 'Video' AND (p_make_cover OR v_was_cover OR COALESCE(v_project.cover_image,'{}'::jsonb) = '{}'::jsonb) THEN
    v_cover := jsonb_strip_nulls(jsonb_build_object(
      'url',v_media.url,'thumbnail_url',v_media.thumbnail_url,'alt',v_media.alt,
      'width',COALESCE(v_media.width,1600),'height',COALESCE(v_media.height,1067),
      'cloudinary_public_id',v_media.cloudinary_public_id,'cloudinary_asset_id',v_media.cloudinary_asset_id,
      'cloudinary_resource_type',v_media.cloudinary_resource_type,'cloudinary_delivery_type',v_media.cloudinary_delivery_type,
      'cloudinary_version',v_media.cloudinary_version,'cloudinary_format',v_media.cloudinary_format,
      'publication_generation',v_media.publication_generation,'source_media_id',v_media.id));
    PERFORM public._grant_workflow_tx_token(p_project_id,'project_workflow');
    UPDATE public.projects SET cover_image = v_cover WHERE id = p_project_id;
    PERFORM public._revoke_workflow_tx_token(p_project_id,'project_workflow');
    v_cover_updated := true;
  END IF;
  UPDATE public.project_upload_authorizations SET status = 'registered',
    registered_media_id = v_media.id, registration_completed_at = clock_timestamp()
    WHERE id = p_authorization_id AND status = 'registering' AND registration_operation_id = p_operation_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Registration fenced.' USING ERRCODE = '40001'; END IF;
  PERFORM public._revoke_workflow_tx_token(p_project_id,'upload_registration');
  RETURN jsonb_build_object('ok',true,'projectId',p_project_id,'authorizationId',p_authorization_id,
    'registrationOperationId',p_operation_id,'media',to_jsonb(v_media),'replaced',v_auth.registration_replace_media_id IS NOT NULL,'coverUpdated',v_cover_updated);
END;
$$;
REVOKE ALL ON FUNCTION public.finalize_project_upload_registration(uuid,uuid,uuid,uuid,jsonb,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finalize_project_upload_registration(uuid,uuid,uuid,uuid,jsonb,boolean) TO service_role;

-- SEC-17: Fence an interrupted registration without releasing project authority.
CREATE OR REPLACE FUNCTION public.fence_project_upload_registration(
  p_project_id uuid, p_authorization_id uuid, p_expected_operation_id uuid,
  p_admin_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_auth public.project_upload_authorizations%ROWTYPE;
  v_new_operation_id uuid;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED required.' USING ERRCODE = '0A000'; END IF;
  IF p_project_id IS NULL OR p_authorization_id IS NULL OR p_expected_operation_id IS NULL THEN
    RAISE EXCEPTION 'Invalid recovery identity.' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_auth FROM public.project_upload_authorizations
    WHERE id = p_authorization_id AND project_id = p_project_id FOR UPDATE;
  IF NOT FOUND OR v_auth.status IS DISTINCT FROM 'registering'
     OR v_auth.registration_operation_id IS DISTINCT FROM p_expected_operation_id
     OR v_auth.initiated_by IS DISTINCT FROM p_admin_user_id THEN
    RAISE EXCEPTION 'Registration authority mismatch.' USING ERRCODE = '40001'; END IF;
  IF v_auth.registration_asset_id IS NULL OR v_auth.registration_asset_version IS NULL
     OR v_auth.registration_started_at IS NULL OR v_auth.registered_media_id IS NOT NULL
     OR v_auth.registration_completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Inconsistent registration requires manual investigation.' USING ERRCODE = '40001'; END IF;
  v_new_operation_id := pg_catalog.gen_random_uuid();
  UPDATE public.project_upload_authorizations
    SET status = 'recovery_required', registration_operation_id = v_new_operation_id
    WHERE id = p_authorization_id AND project_id = p_project_id
      AND status = 'registering' AND registration_operation_id = p_expected_operation_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Registration changed.' USING ERRCODE = '40001'; END IF;
  RETURN jsonb_build_object('fenced',true,'projectId',p_project_id,
    'authorizationId',p_authorization_id,'previousOperationId',p_expected_operation_id,
    'recoveryOperationId',v_new_operation_id,'registrationStatus','recovery_required',
    'assetPreserved',true,'projectLockRetained',true);
END;
$$;
REVOKE ALL ON FUNCTION public.fence_project_upload_registration(uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fence_project_upload_registration(uuid,uuid,uuid,uuid) TO service_role;

-- ----------------------------------------------------------------------------
-- SEC-17a: Exclusive Individual Media Deletion Authority RPCs (service_role only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquire_media_deletion_op(
  p_project_id uuid,
  p_media_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid,
  p_ttl_seconds integer DEFAULT 90
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_media public.project_media%ROWTYPE;
  v_existing public.media_deletion_ops%ROWTYPE;
  v_active public.media_deletion_ops%ROWTYPE;
  v_ttl integer;
  v_now timestamptz;
  v_expires_at timestamptz;
  v_was_cover boolean := false;
  v_snapshot jsonb;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF public._is_cms_maintenance_paused() IS TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.' USING ERRCODE = '55000'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_project_id IS NULL OR p_media_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Valid project, media, and operation UUIDs are required.' USING ERRCODE = '22023'; END IF;

  v_ttl := LEAST(GREATEST(COALESCE(p_ttl_seconds, 90), 15), 300);

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Target project record was not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_existing FROM public.media_deletion_ops WHERE id = p_operation_id FOR UPDATE;
  IF FOUND THEN
    IF v_existing.project_id IS DISTINCT FROM p_project_id OR v_existing.media_id IS DISTINCT FROM p_media_id THEN
      RAISE EXCEPTION 'Media deletion operation UUID belongs to a different target.' USING ERRCODE = '22023';
    END IF;
    IF v_existing.status = 'completed' AND v_existing.initiated_by = p_admin_user_id THEN
      RETURN pg_catalog.jsonb_build_object(
        'acquired', false, 'replay', true, 'conflict', false,
        'operationId', v_existing.id, 'status', 'completed',
        'resultPayload', v_existing.result_payload
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'replay', false, 'conflict', true,
      'reason', CASE
        WHEN v_existing.status = 'recovery_required' THEN 'media_deletion_recovery_required'
        ELSE 'media_deletion_already_in_progress'
      END,
      'operationId', v_existing.id, 'status', v_existing.status,
      'lockExpiresAt', v_existing.lock_expires_at
    );
  END IF;

  IF v_project.active_publication_op_id IS NOT NULL
     OR v_project.active_publication_state IS DISTINCT FROM (CASE v_project.publication_status WHEN 'Draft' THEN 'idle' WHEN 'Published' THEN 'published' END)
     OR EXISTS (SELECT 1 FROM public.project_publication_ops WHERE project_id = p_project_id AND status = 'in_progress') THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'replay', false, 'conflict', true,
      'reason', 'project_operation_active', 'projectId', p_project_id
    );
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.project_upload_authorizations
    WHERE project_id = p_project_id AND status IN ('registering', 'recovery_required')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'replay', false, 'conflict', true,
      'reason', 'upload_registration_recovery_required', 'projectId', p_project_id
    );
  END IF;

  SELECT * INTO v_active
  FROM public.media_deletion_ops
  WHERE project_id = p_project_id AND status IN ('in_progress', 'recovery_required')
  FOR UPDATE;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'replay', false, 'conflict', true,
      'reason', CASE
        WHEN v_active.status = 'recovery_required' THEN 'media_deletion_recovery_required'
        WHEN v_active.external_destroy_authorized_at IS NOT NULL THEN 'authorized_media_deletion_recovery_required'
        ELSE 'media_deletion_already_in_progress'
      END,
      'activeOpId', v_active.id, 'activeMediaId', v_active.media_id,
      'status', v_active.status, 'lockExpiresAt', v_active.lock_expires_at
    );
  END IF;

  SELECT * INTO v_media
  FROM public.project_media
  WHERE id = p_media_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Media record was not found for this project.' USING ERRCODE = 'P0002'; END IF;

  IF v_media.cloudinary_asset_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.project_media AS m
    WHERE m.id <> v_media.id
      AND (
        m.cloudinary_asset_id = v_media.cloudinary_asset_id
        OR (v_media.cloudinary_public_id IS NOT NULL AND m.cloudinary_public_id = v_media.cloudinary_public_id)
        OR (v_media.draft_cloudinary_public_id IS NOT NULL AND m.draft_cloudinary_public_id = v_media.draft_cloudinary_public_id)
      )
  ) THEN
    RAISE EXCEPTION 'Asset is shared or referenced by another media record; deletion blocked.' USING ERRCODE = '40001';
  END IF;

  v_was_cover := COALESCE(
    (v_project.cover_image->>'source_media_id') = v_media.id::text
    OR (v_media.cloudinary_public_id IS NOT NULL AND (v_project.cover_image->>'cloudinary_public_id') = v_media.cloudinary_public_id),
    false
  );

  v_snapshot := pg_catalog.jsonb_build_object(
    'id', v_media.id,
    'project_id', v_media.project_id,
    'type', v_media.type,
    'cloudinary_asset_id', v_media.cloudinary_asset_id,
    'cloudinary_public_id', v_media.cloudinary_public_id,
    'draft_cloudinary_public_id', v_media.draft_cloudinary_public_id,
    'cloudinary_resource_type', v_media.cloudinary_resource_type,
    'cloudinary_delivery_type', v_media.cloudinary_delivery_type,
    'cloudinary_version', v_media.cloudinary_version,
    'retired_public_ids', COALESCE(v_media.retired_public_ids, ARRAY[]::text[]),
    'publication_generation', v_media.publication_generation,
    'was_cover', v_was_cover
  );

  v_now := pg_catalog.clock_timestamp();
  v_expires_at := v_now + pg_catalog.make_interval(secs => v_ttl);

  INSERT INTO public.media_deletion_ops (
    id, project_id, media_id, initiated_by, status, media_snapshot,
    cloudinary_asset_id, cloudinary_public_id, draft_cloudinary_public_id,
    cloudinary_resource_type, cloudinary_delivery_type, cloudinary_version,
    lock_expires_at
  ) VALUES (
    p_operation_id, p_project_id, p_media_id, p_admin_user_id, 'in_progress', v_snapshot,
    v_media.cloudinary_asset_id, v_media.cloudinary_public_id, v_media.draft_cloudinary_public_id,
    v_media.cloudinary_resource_type, v_media.cloudinary_delivery_type, v_media.cloudinary_version,
    v_expires_at
  );

  RETURN pg_catalog.jsonb_build_object(
    'acquired', true, 'replay', false, 'conflict', false,
    'operationId', p_operation_id, 'projectId', p_project_id, 'mediaId', p_media_id,
    'status', 'in_progress', 'wasCover', v_was_cover,
    'media', v_snapshot, 'lockExpiresAt', v_expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_media_deletion_op(uuid,uuid,uuid,uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.acquire_media_deletion_op(uuid,uuid,uuid,uuid,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.authorize_media_deletion_destroy(
  p_project_id uuid,
  p_media_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_op public.media_deletion_ops%ROWTYPE;
  v_media public.project_media%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_op
  FROM public.media_deletion_ops
  WHERE id = p_operation_id AND project_id = p_project_id AND media_id = p_media_id
  FOR UPDATE;
  IF NOT FOUND OR v_op.status IS DISTINCT FROM 'in_progress'
     OR v_op.initiated_by IS DISTINCT FROM p_admin_user_id THEN
    RAISE EXCEPTION 'Media deletion authority mismatch.' USING ERRCODE = '40001';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_op.lock_expires_at <= v_now THEN
    RAISE EXCEPTION 'Media deletion lease expired before external destroy authorization.' USING ERRCODE = '40001';
  END IF;

  SELECT * INTO v_media
  FROM public.project_media
  WHERE id = p_media_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_media.cloudinary_asset_id IS DISTINCT FROM v_op.cloudinary_asset_id
     OR v_media.cloudinary_public_id IS DISTINCT FROM v_op.cloudinary_public_id
     OR v_media.draft_cloudinary_public_id IS DISTINCT FROM v_op.draft_cloudinary_public_id
     OR v_media.cloudinary_version IS DISTINCT FROM v_op.cloudinary_version THEN
    RAISE EXCEPTION 'Media identity changed before destroy authorization; fenced.' USING ERRCODE = '40001';
  END IF;

  UPDATE public.media_deletion_ops
  SET external_destroy_authorized_at = COALESCE(external_destroy_authorized_at, v_now)
  WHERE id = p_operation_id;

  RETURN pg_catalog.jsonb_build_object(
    'authorized', true, 'projectId', p_project_id, 'mediaId', p_media_id,
    'operationId', p_operation_id,
    'externalDestroyAuthorizedAt', COALESCE(v_op.external_destroy_authorized_at, v_now)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_media_deletion_destroy(uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.authorize_media_deletion_destroy(uuid,uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_media_deletion_op(
  p_project_id uuid,
  p_media_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid,
  p_destroy_summary jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_op public.media_deletion_ops%ROWTYPE;
  v_media public.project_media%ROWTYPE;
  v_clear_cover boolean := false;
  v_payload jsonb;
  v_now timestamptz;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_destroy_summary IS NULL OR jsonb_typeof(p_destroy_summary) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Verified destroy summary object is required.' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_op
  FROM public.media_deletion_ops
  WHERE id = p_operation_id AND project_id = p_project_id AND media_id = p_media_id
  FOR UPDATE;
  IF NOT FOUND OR v_op.initiated_by IS DISTINCT FROM p_admin_user_id THEN
    RAISE EXCEPTION 'Media deletion authority mismatch.' USING ERRCODE = '40001';
  END IF;

  IF v_op.status = 'completed' THEN
    RETURN pg_catalog.jsonb_build_object(
      'deleted', true, 'idempotentReplay', true,
      'projectId', p_project_id, 'mediaId', p_media_id, 'operationId', p_operation_id,
      'resultPayload', v_op.result_payload
    );
  END IF;

  IF v_op.status IS DISTINCT FROM 'in_progress' OR v_op.external_destroy_authorized_at IS NULL THEN
    RAISE EXCEPTION 'Media deletion is not authorized for completion.' USING ERRCODE = '40001';
  END IF;

  IF COALESCE((p_destroy_summary->>'verified')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'External storage destruction was not verified.' USING ERRCODE = '40001';
  END IF;

  IF v_op.cloudinary_public_id IS NOT NULL
     AND (
       jsonb_typeof(p_destroy_summary->'verifiedVariants') IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_destroy_summary->'verifiedVariants') = 0
     ) THEN
    RAISE EXCEPTION 'Per-variant destruction verification evidence is required.' USING ERRCODE = '22023';
  END IF;

  IF v_op.cloudinary_asset_id IS NOT NULL
     AND (p_destroy_summary->>'assetId') IS DISTINCT FROM v_op.cloudinary_asset_id THEN
    RAISE EXCEPTION 'Verified destroy assetId does not match locked media snapshot.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_media
  FROM public.project_media
  WHERE id = p_media_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND
     OR v_media.cloudinary_asset_id IS DISTINCT FROM v_op.cloudinary_asset_id
     OR v_media.cloudinary_public_id IS DISTINCT FROM v_op.cloudinary_public_id
     OR v_media.draft_cloudinary_public_id IS DISTINCT FROM v_op.draft_cloudinary_public_id
     OR v_media.cloudinary_version IS DISTINCT FROM v_op.cloudinary_version THEN
    RAISE EXCEPTION 'Media record changed or missing before completion; recovery required.' USING ERRCODE = '40001';
  END IF;

  v_clear_cover := COALESCE(
    (v_project.cover_image->>'source_media_id') = p_media_id::text
    OR (v_media.cloudinary_public_id IS NOT NULL AND (v_project.cover_image->>'cloudinary_public_id') = v_media.cloudinary_public_id),
    false
  );

  PERFORM public._grant_workflow_tx_token(p_project_id, 'media_deletion');
  PERFORM public._grant_workflow_tx_token(p_project_id, 'media_workflow');

  IF v_clear_cover THEN
    PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');
    UPDATE public.projects SET cover_image = '{}'::jsonb WHERE id = p_project_id;
    PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');
  END IF;

  DELETE FROM public.project_media WHERE id = p_media_id AND project_id = p_project_id;

  PERFORM public._revoke_workflow_tx_token(p_project_id, 'media_workflow');
  PERFORM public._revoke_workflow_tx_token(p_project_id, 'media_deletion');

  v_now := pg_catalog.clock_timestamp();
  v_payload := pg_catalog.jsonb_build_object(
    'deleted', true, 'projectId', p_project_id, 'mediaId', p_media_id,
    'operationId', p_operation_id, 'coverCleared', v_clear_cover,
    'destroySummary', p_destroy_summary
  );

  UPDATE public.media_deletion_ops
  SET status = 'completed', completed_at = v_now, result_payload = v_payload, error_message = ''
  WHERE id = p_operation_id;

  RETURN v_payload;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_media_deletion_op(uuid,uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_media_deletion_op(uuid,uuid,uuid,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.mark_media_deletion_recovery_required(
  p_project_id uuid,
  p_media_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid,
  p_error_message text DEFAULT ''
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_op public.media_deletion_ops%ROWTYPE;
  v_next_status text;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;

  PERFORM 1 FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_op
  FROM public.media_deletion_ops
  WHERE id = p_operation_id AND project_id = p_project_id AND media_id = p_media_id
  FOR UPDATE;
  IF NOT FOUND OR v_op.status IS DISTINCT FROM 'in_progress'
     OR v_op.initiated_by IS DISTINCT FROM p_admin_user_id THEN
    RAISE EXCEPTION 'Media deletion authority mismatch.' USING ERRCODE = '40001';
  END IF;

  v_next_status := CASE
    WHEN v_op.external_destroy_authorized_at IS NOT NULL THEN 'recovery_required'
    ELSE 'failed'
  END;

  UPDATE public.media_deletion_ops
  SET status = v_next_status,
      error_message = LEFT(COALESCE(p_error_message, ''), 1000)
  WHERE id = p_operation_id;

  RETURN pg_catalog.jsonb_build_object(
    'updated', true, 'projectId', p_project_id, 'mediaId', p_media_id,
    'operationId', p_operation_id, 'status', v_next_status,
    'lockRetained', v_next_status = 'recovery_required'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mark_media_deletion_recovery_required(uuid,uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_media_deletion_recovery_required(uuid,uuid,uuid,uuid,text) TO service_role;

-- ----------------------------------------------------------------------------
-- SEC-17c: Controlled Interrupted Upload Registration Recovery RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquire_project_upload_registration_recovery(
  p_project_id uuid,
  p_authorization_id uuid,
  p_expected_operation_id uuid,
  p_admin_user_id uuid,
  p_ttl_seconds integer DEFAULT 90
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_auth public.project_upload_authorizations%ROWTYPE;
  v_now timestamptz;
  v_expires_at timestamptz;
  v_recovery_op_id uuid;
  v_ttl integer;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_project_id IS NULL OR p_authorization_id IS NULL OR p_expected_operation_id IS NULL THEN
    RAISE EXCEPTION 'Valid project, authorization, and expected operation UUIDs are required.' USING ERRCODE = '22023'; END IF;

  v_ttl := LEAST(GREATEST(COALESCE(p_ttl_seconds, 90), 15), 300);

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_project.active_publication_op_id IS NOT NULL
     OR v_project.active_publication_state IS DISTINCT FROM (CASE v_project.publication_status WHEN 'Draft' THEN 'idle' WHEN 'Published' THEN 'published' END)
     OR EXISTS (SELECT 1 FROM public.project_publication_ops WHERE project_id = p_project_id AND status = 'in_progress')
     OR EXISTS (SELECT 1 FROM public.media_deletion_ops WHERE project_id = p_project_id AND status IN ('in_progress', 'recovery_required')) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true,
      'reason', 'conflicting_project_operation_active', 'projectId', p_project_id
    );
  END IF;

  SELECT * INTO v_auth
  FROM public.project_upload_authorizations
  WHERE id = p_authorization_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload authorization not found for project.' USING ERRCODE = 'P0002'; END IF;
  IF v_auth.initiated_by IS DISTINCT FROM p_admin_user_id
     AND EXISTS (
       SELECT 1 FROM public.admin_users au
       WHERE au.user_id = v_auth.initiated_by AND au.is_active = true
     ) THEN
    RAISE EXCEPTION 'Upload authorization belongs to another active administrator.' USING ERRCODE = '42501';
  END IF;

  IF v_auth.status = 'registered' AND v_auth.registered_media_id IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'alreadyCompleted', true, 'conflict', false,
      'projectId', p_project_id, 'authorizationId', p_authorization_id,
      'registeredMediaId', v_auth.registered_media_id,
      'assetId', v_auth.registration_asset_id,
      'assetVersion', v_auth.registration_asset_version
    );
  END IF;

  IF v_auth.status IS DISTINCT FROM 'recovery_required'
     OR v_auth.registration_operation_id IS DISTINCT FROM p_expected_operation_id THEN
    RAISE EXCEPTION 'Upload authorization is not fenced for this recovery operation.' USING ERRCODE = '40001';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_auth.recovery_operation_id IS NOT NULL AND v_auth.recovery_lease_expires_at > v_now THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true,
      'reason', 'recovery_already_in_progress',
      'activeRecoveryOpId', v_auth.recovery_operation_id,
      'recoveryLeaseExpiresAt', v_auth.recovery_lease_expires_at
    );
  END IF;

  v_recovery_op_id := pg_catalog.gen_random_uuid();
  v_expires_at := v_now + pg_catalog.make_interval(secs => v_ttl);

  UPDATE public.project_upload_authorizations
  SET recovery_operation_id = v_recovery_op_id,
      recovery_started_at = v_now,
      recovery_lease_expires_at = v_expires_at,
      recovery_initiated_by = p_admin_user_id,
      recovery_attempts = recovery_attempts + 1
  WHERE id = p_authorization_id
    AND project_id = p_project_id
    AND status = 'recovery_required'
    AND registration_operation_id = p_expected_operation_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'Recovery authority claim fenced.' USING ERRCODE = '40001'; END IF;

  RETURN pg_catalog.jsonb_build_object(
    'acquired', true, 'conflict', false, 'alreadyCompleted', false,
    'projectId', p_project_id, 'authorizationId', p_authorization_id,
    'recoveryOperationId', v_recovery_op_id,
    'expectedRegistrationOperationId', p_expected_operation_id,
    'recoveryLeaseExpiresAt', v_expires_at,
    'publicId', v_auth.public_id,
    'draftPublicId', v_auth.draft_public_id,
    'resourceType', v_auth.resource_type,
    'deliveryType', v_auth.delivery_type,
    'assetId', v_auth.registration_asset_id,
    'assetVersion', v_auth.registration_asset_version,
    'replaceMediaId', v_auth.registration_replace_media_id,
    'reservedProjectStatus', v_auth.reserved_project_status,
    'reservedGeneration', v_auth.reserved_generation
  );
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_project_upload_registration_recovery(uuid,uuid,uuid,uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.acquire_project_upload_registration_recovery(uuid,uuid,uuid,uuid,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_project_upload_registration_recovery(
  p_project_id uuid,
  p_authorization_id uuid,
  p_recovery_operation_id uuid,
  p_admin_user_id uuid,
  p_outcome text,
  p_media jsonb DEFAULT NULL,
  p_make_cover boolean DEFAULT false,
  p_error_message text DEFAULT ''
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_auth public.project_upload_authorizations%ROWTYPE;
  v_existing public.project_media%ROWTYPE;
  v_old public.project_media%ROWTYPE;
  v_media public.project_media%ROWTYPE;
  v_input public.project_media%ROWTYPE;
  v_now timestamptz;
  v_cover jsonb;
  v_cover_updated boolean := false;
  v_was_cover boolean := false;
  v_order integer;
  v_retired text[] := ARRAY[]::text[];
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('matched_completed', 'identity_mismatch', 'asset_not_found', 'uncertain', 'already_registered') THEN
    RAISE EXCEPTION 'Unsupported recovery outcome.' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_auth
  FROM public.project_upload_authorizations
  WHERE id = p_authorization_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload authorization not found.' USING ERRCODE = 'P0002'; END IF;
  IF v_auth.initiated_by IS DISTINCT FROM p_admin_user_id
     AND EXISTS (
       SELECT 1 FROM public.admin_users au
       WHERE au.user_id = v_auth.initiated_by AND au.is_active = true
     ) THEN
    RAISE EXCEPTION 'Upload authorization belongs to another active administrator.' USING ERRCODE = '42501';
  END IF;

  IF v_auth.status = 'registered' AND v_auth.registered_media_id IS NOT NULL AND p_outcome IN ('matched_completed', 'already_registered') THEN
    SELECT * INTO v_existing FROM public.project_media WHERE id = v_auth.registered_media_id AND project_id = p_project_id;
    IF FOUND
       AND v_existing.cloudinary_asset_id = v_auth.registration_asset_id
       AND v_existing.cloudinary_version = v_auth.registration_asset_version
       AND v_existing.cloudinary_public_id = v_auth.public_id
       AND v_existing.draft_cloudinary_public_id = v_auth.draft_public_id THEN
      RETURN pg_catalog.jsonb_build_object(
        'ok', true, 'idempotentReplay', true, 'outcome', 'already_registered',
        'projectId', p_project_id, 'authorizationId', p_authorization_id,
        'media', pg_catalog.to_jsonb(v_existing)
      );
    END IF;
    RAISE EXCEPTION 'Existing registered media does not match authorization identity.' USING ERRCODE = '40001';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_auth.status IS DISTINCT FROM 'recovery_required'
     OR v_auth.recovery_operation_id IS DISTINCT FROM p_recovery_operation_id
     OR v_auth.recovery_initiated_by IS DISTINCT FROM p_admin_user_id
     OR v_auth.recovery_lease_expires_at IS NULL
     OR v_auth.recovery_lease_expires_at <= v_now THEN
    RAISE EXCEPTION 'Recovery authority token is stale, expired, or invalid.' USING ERRCODE = '40001';
  END IF;

  IF v_project.active_publication_op_id IS NOT NULL
     OR v_project.active_publication_state IS DISTINCT FROM (CASE v_project.publication_status WHEN 'Draft' THEN 'idle' WHEN 'Published' THEN 'published' END)
     OR EXISTS (SELECT 1 FROM public.project_publication_ops WHERE project_id = p_project_id AND status = 'in_progress')
     OR EXISTS (SELECT 1 FROM public.media_deletion_ops WHERE project_id = p_project_id AND status IN ('in_progress', 'recovery_required')) THEN
    RAISE EXCEPTION 'Conflicting project operation active during recovery completion.' USING ERRCODE = '40001';
  END IF;

  -- Non-completing outcomes MUST preserve status = 'recovery_required' and retain lock.
  IF p_outcome IN ('identity_mismatch', 'asset_not_found', 'uncertain') THEN
    UPDATE public.project_upload_authorizations
    SET recovery_outcome = p_outcome,
        recovery_last_error = LEFT(COALESCE(p_error_message, ''), 1000),
        recovery_operation_id = NULL,
        recovery_lease_expires_at = NULL
    WHERE id = p_authorization_id AND recovery_operation_id = p_recovery_operation_id;

    RETURN pg_catalog.jsonb_build_object(
      'ok', false, 'resolved', false, 'outcome', p_outcome,
      'projectId', p_project_id, 'authorizationId', p_authorization_id,
      'registrationStatus', 'recovery_required',
      'assetPreserved', true, 'projectLockRetained', true
    );
  END IF;

  IF p_outcome = 'already_registered' THEN
    SELECT * INTO v_existing
    FROM public.project_media
    WHERE project_id = p_project_id
      AND cloudinary_asset_id = v_auth.registration_asset_id
      AND cloudinary_version = v_auth.registration_asset_version
      AND cloudinary_public_id = v_auth.public_id
      AND draft_cloudinary_public_id = v_auth.draft_public_id;
    IF NOT FOUND THEN
      UPDATE public.project_upload_authorizations
      SET recovery_outcome = 'uncertain',
          recovery_last_error = 'Claimed already_registered but matching media row not found.',
          recovery_operation_id = NULL,
          recovery_lease_expires_at = NULL
      WHERE id = p_authorization_id AND recovery_operation_id = p_recovery_operation_id;
      RAISE EXCEPTION 'Matching registered media row not found; recovery lock retained.' USING ERRCODE = '40001';
    END IF;

    UPDATE public.project_upload_authorizations
    SET status = 'registered',
        registered_media_id = v_existing.id,
        registration_completed_at = v_now,
        recovery_outcome = 'already_registered',
        recovery_last_error = '',
        recovery_operation_id = NULL,
        recovery_lease_expires_at = NULL
    WHERE id = p_authorization_id AND recovery_operation_id = p_recovery_operation_id;

    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'resolved', true, 'idempotentReplay', true, 'outcome', 'already_registered',
      'projectId', p_project_id, 'authorizationId', p_authorization_id,
      'media', pg_catalog.to_jsonb(v_existing)
    );
  END IF;

  -- p_outcome = 'matched_completed': exact atomic completion matching SEC-16 rules
  IF p_media IS NULL OR jsonb_typeof(p_media) IS DISTINCT FROM 'object' OR p_make_cover IS NULL THEN
    RAISE EXCEPTION 'Valid verified media payload is required.' USING ERRCODE = '22023';
  END IF;
  IF v_auth.registration_project_status IS DISTINCT FROM v_project.publication_status
     OR v_auth.registration_generation IS DISTINCT FROM v_project.publication_generation
     OR v_auth.reserved_project_status IS DISTINCT FROM v_project.publication_status
     OR v_auth.reserved_generation IS DISTINCT FROM v_project.publication_generation THEN
    RAISE EXCEPTION 'Project visibility or generation changed; recovery completion blocked.' USING ERRCODE = '40001';
  END IF;

  v_input := jsonb_populate_record(NULL::public.project_media, p_media);
  IF v_auth.registration_asset_id IS NULL OR v_auth.registration_asset_version IS NULL
     OR v_input.cloudinary_asset_id IS DISTINCT FROM v_auth.registration_asset_id
     OR v_input.cloudinary_version IS DISTINCT FROM v_auth.registration_asset_version
     OR v_input.cloudinary_public_id IS DISTINCT FROM v_auth.public_id
     OR v_input.draft_cloudinary_public_id IS DISTINCT FROM v_auth.draft_public_id
     OR v_input.cloudinary_resource_type IS DISTINCT FROM v_auth.resource_type
     OR v_input.cloudinary_delivery_type IS DISTINCT FROM v_auth.delivery_type
     OR v_input.type IS NULL OR v_input.type NOT IN ('Image','Video','Architectural Drawing','Floor Plan','3D Render')
     OR (v_input.type = 'Video') IS DISTINCT FROM (v_auth.resource_type = 'video')
     OR v_input.url IS NULL OR v_input.url NOT LIKE 'https://res.cloudinary.com/%'
     OR v_input.thumbnail_url IS NULL OR v_input.thumbnail_url NOT LIKE 'https://res.cloudinary.com/%'
     OR v_input.poster_url IS NULL OR (v_input.poster_url <> '' AND v_input.poster_url NOT LIKE 'https://res.cloudinary.com/%')
     OR v_input.cloudinary_format IS NULL OR btrim(v_input.cloudinary_format) = ''
     OR v_input.file_size_bytes IS NULL OR v_input.file_size_bytes <= 0
     OR v_input.file_size_bytes > CASE WHEN v_auth.resource_type = 'video' THEN 104857600 ELSE 10485760 END THEN
    RAISE EXCEPTION 'Verified recovery media metadata does not match authorization.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.project_media AS m
    WHERE m.cloudinary_asset_id = v_auth.registration_asset_id
       OR m.cloudinary_public_id IN (v_auth.public_id, v_auth.draft_public_id)
       OR m.draft_cloudinary_public_id IN (v_auth.public_id, v_auth.draft_public_id)
  ) THEN
    RAISE EXCEPTION 'Asset already registered; use already_registered outcome.' USING ERRCODE = '40001';
  END IF;

  IF v_auth.registration_replace_media_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.project_media WHERE id = v_auth.registration_replace_media_id AND project_id = p_project_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Replacement target media missing.' USING ERRCODE = 'P0002'; END IF;
    v_was_cover := COALESCE(v_project.cover_image->>'source_media_id' = v_old.id::text OR v_project.cover_image->>'cloudinary_public_id' = v_old.cloudinary_public_id, false);
    v_order := v_old.sort_order;
    v_retired := array_remove(array_cat(v_old.retired_public_ids, ARRAY[v_old.cloudinary_public_id, v_old.draft_cloudinary_public_id]), NULL);
  ELSE
    SELECT COALESCE(max(sort_order),0)+1 INTO v_order FROM public.project_media WHERE project_id = p_project_id;
  END IF;

  IF v_input.type = 'Video' AND (p_make_cover OR v_was_cover) THEN
    RAISE EXCEPTION 'Video cannot replace or become cover.' USING ERRCODE = '22023';
  END IF;

  PERFORM public._grant_workflow_tx_token(p_project_id, 'upload_registration');
  IF v_auth.registration_replace_media_id IS NULL THEN
    INSERT INTO public.project_media (project_id, type, url, thumbnail_url, poster_url, cloudinary_asset_id, cloudinary_public_id, draft_cloudinary_public_id, cloudinary_resource_type, cloudinary_delivery_type, cloudinary_version, cloudinary_format, file_size_bytes, duration_seconds, width, height, alt, caption, publication_generation, retired_public_ids, sort_order)
    VALUES (p_project_id, v_input.type, v_input.url, v_input.thumbnail_url, v_input.poster_url, v_input.cloudinary_asset_id, v_input.cloudinary_public_id, v_input.draft_cloudinary_public_id, v_input.cloudinary_resource_type, v_input.cloudinary_delivery_type, v_input.cloudinary_version, v_input.cloudinary_format, v_input.file_size_bytes, v_input.duration_seconds, v_input.width, v_input.height, COALESCE(NULLIF(btrim(v_input.alt),''),v_project.title), COALESCE(v_input.caption,''), v_project.publication_generation, v_retired, v_order) RETURNING * INTO v_media;
  ELSE
    UPDATE public.project_media SET
      type = v_input.type, url = v_input.url, thumbnail_url = v_input.thumbnail_url, poster_url = v_input.poster_url,
      cloudinary_asset_id = v_input.cloudinary_asset_id, cloudinary_public_id = v_input.cloudinary_public_id,
      draft_cloudinary_public_id = v_input.draft_cloudinary_public_id, cloudinary_resource_type = v_input.cloudinary_resource_type,
      cloudinary_delivery_type = v_input.cloudinary_delivery_type, cloudinary_version = v_input.cloudinary_version,
      cloudinary_format = v_input.cloudinary_format, file_size_bytes = v_input.file_size_bytes,
      duration_seconds = v_input.duration_seconds, width = v_input.width, height = v_input.height,
      alt = COALESCE(NULLIF(btrim(v_input.alt),''),v_project.title), caption = COALESCE(v_input.caption,''),
      publication_generation = v_project.publication_generation, retired_public_ids = v_retired, sort_order = v_order
    WHERE id = v_old.id AND project_id = p_project_id RETURNING * INTO v_media;
  END IF;

  IF v_input.type <> 'Video' AND (p_make_cover OR v_was_cover OR COALESCE(v_project.cover_image,'{}'::jsonb) = '{}'::jsonb) THEN
    v_cover := jsonb_strip_nulls(jsonb_build_object(
      'url',v_media.url,'thumbnail_url',v_media.thumbnail_url,'alt',v_media.alt,
      'width',COALESCE(v_media.width,1600),'height',COALESCE(v_media.height,1067),
      'cloudinary_public_id',v_media.cloudinary_public_id,'cloudinary_asset_id',v_media.cloudinary_asset_id,
      'cloudinary_resource_type',v_media.cloudinary_resource_type,'cloudinary_delivery_type',v_media.cloudinary_delivery_type,
      'cloudinary_version',v_media.cloudinary_version,'cloudinary_format',v_media.cloudinary_format,
      'publication_generation',v_media.publication_generation,'source_media_id',v_media.id));
    PERFORM public._grant_workflow_tx_token(p_project_id,'project_workflow');
    UPDATE public.projects SET cover_image = v_cover WHERE id = p_project_id;
    PERFORM public._revoke_workflow_tx_token(p_project_id,'project_workflow');
    v_cover_updated := true;
  END IF;

  UPDATE public.project_upload_authorizations
  SET status = 'registered',
      registered_media_id = v_media.id,
      registration_completed_at = v_now,
      recovery_outcome = 'matched_completed',
      recovery_last_error = '',
      recovery_operation_id = NULL,
      recovery_lease_expires_at = NULL
  WHERE id = p_authorization_id AND recovery_operation_id = p_recovery_operation_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'Recovery completion fenced.' USING ERRCODE = '40001'; END IF;
  PERFORM public._revoke_workflow_tx_token(p_project_id,'upload_registration');

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'resolved', true, 'outcome', 'matched_completed',
    'projectId', p_project_id, 'authorizationId', p_authorization_id,
    'recoveryOperationId', p_recovery_operation_id,
    'media', pg_catalog.to_jsonb(v_media),
    'replaced', v_auth.registration_replace_media_id IS NOT NULL,
    'coverUpdated', v_cover_updated
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_project_upload_registration_recovery(uuid,uuid,uuid,uuid,text,jsonb,boolean,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_project_upload_registration_recovery(uuid,uuid,uuid,uuid,text,jsonb,boolean,text) TO service_role;

-- ----------------------------------------------------------------------------
-- SEC-17b (I3): Controlled Media Deletion Recovery RPCs (service_role only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_expired_unauthorized_media_deletion_op(
  p_project_id uuid,
  p_media_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid,
  p_reason text DEFAULT 'Expired before external destruction authorization.'
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_op public.media_deletion_ops%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;

  PERFORM 1 FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_op
  FROM public.media_deletion_ops
  WHERE id = p_operation_id AND project_id = p_project_id AND media_id = p_media_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Media deletion operation not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_op.status = 'failed' AND v_op.external_destroy_authorized_at IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'cancelled', true, 'idempotentReplay', true, 'operationId', p_operation_id, 'status', 'failed'
    );
  END IF;

  IF v_op.status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'Only in-progress unauthorized media deletions may be cancelled.' USING ERRCODE = '40001';
  END IF;

  -- Never cancel an operation that may have already dispatched an external destroy!
  IF v_op.external_destroy_authorized_at IS NOT NULL THEN
    RAISE EXCEPTION 'External destroy was authorized; controlled recovery is required.' USING ERRCODE = '40001';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_op.lock_expires_at > v_now THEN
    RAISE EXCEPTION 'Media deletion lease has not expired yet.' USING ERRCODE = '40001';
  END IF;

  UPDATE public.media_deletion_ops
  SET status = 'failed',
      recovery_outcome = 'cancelled_unstarted',
      error_message = LEFT(COALESCE(p_reason, 'Expired before external destruction authorization.'), 1000)
  WHERE id = p_operation_id AND external_destroy_authorized_at IS NULL AND status = 'in_progress';

  RETURN pg_catalog.jsonb_build_object(
    'cancelled', true, 'idempotentReplay', false,
    'projectId', p_project_id, 'mediaId', p_media_id,
    'operationId', p_operation_id, 'status', 'failed',
    'recoveryOutcome', 'cancelled_unstarted'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_expired_unauthorized_media_deletion_op(uuid,uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_expired_unauthorized_media_deletion_op(uuid,uuid,uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.acquire_media_deletion_recovery_op(
  p_project_id uuid,
  p_media_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid,
  p_ttl_seconds integer DEFAULT 90
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_op public.media_deletion_ops%ROWTYPE;
  v_now timestamptz;
  v_expires_at timestamptz;
  v_recovery_op_id uuid;
  v_ttl integer;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;

  v_ttl := LEAST(GREATEST(COALESCE(p_ttl_seconds, 90), 15), 300);

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_project.active_publication_op_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.project_publication_ops WHERE project_id = p_project_id AND status = 'in_progress')
     OR EXISTS (SELECT 1 FROM public.project_upload_authorizations WHERE project_id = p_project_id AND status IN ('registering', 'recovery_required')) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true, 'reason', 'conflicting_project_operation_active'
    );
  END IF;

  SELECT * INTO v_op
  FROM public.media_deletion_ops
  WHERE id = p_operation_id AND project_id = p_project_id AND media_id = p_media_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Media deletion operation not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_op.status = 'completed' THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'alreadyCompleted', true, 'conflict', false,
      'operationId', p_operation_id, 'resultPayload', v_op.result_payload
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_op.external_destroy_authorized_at IS NULL THEN
    RAISE EXCEPTION 'Unauthorized deletion must use cancel_expired_unauthorized_media_deletion_op.' USING ERRCODE = '40001';
  END IF;

  IF v_op.status = 'in_progress' AND v_op.lock_expires_at > v_now THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true, 'reason', 'media_deletion_lease_still_active',
      'lockExpiresAt', v_op.lock_expires_at
    );
  END IF;

  IF v_op.status NOT IN ('in_progress', 'recovery_required') THEN
    RAISE EXCEPTION 'Media deletion operation is not eligible for recovery.' USING ERRCODE = '40001';
  END IF;

  IF v_op.recovery_operation_id IS NOT NULL AND v_op.recovery_lease_expires_at > v_now THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true, 'reason', 'media_deletion_recovery_already_in_progress',
      'activeRecoveryOpId', v_op.recovery_operation_id,
      'recoveryLeaseExpiresAt', v_op.recovery_lease_expires_at
    );
  END IF;

  v_recovery_op_id := pg_catalog.gen_random_uuid();
  v_expires_at := v_now + pg_catalog.make_interval(secs => v_ttl);

  UPDATE public.media_deletion_ops
  SET status = 'recovery_required',
      recovery_operation_id = v_recovery_op_id,
      recovery_started_at = v_now,
      recovery_lease_expires_at = v_expires_at,
      recovery_initiated_by = p_admin_user_id,
      recovery_attempts = recovery_attempts + 1
  WHERE id = p_operation_id;

  RETURN pg_catalog.jsonb_build_object(
    'acquired', true, 'conflict', false, 'alreadyCompleted', false,
    'operationId', p_operation_id, 'recoveryOperationId', v_recovery_op_id,
    'recoveryLeaseExpiresAt', v_expires_at,
    'projectId', p_project_id, 'mediaId', p_media_id,
    'cloudinaryAssetId', v_op.cloudinary_asset_id,
    'cloudinaryPublicId', v_op.cloudinary_public_id,
    'draftCloudinaryPublicId', v_op.draft_cloudinary_public_id,
    'cloudinaryResourceType', v_op.cloudinary_resource_type,
    'cloudinaryDeliveryType', v_op.cloudinary_delivery_type,
    'cloudinaryVersion', v_op.cloudinary_version,
    'mediaSnapshot', v_op.media_snapshot
  );
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_media_deletion_recovery_op(uuid,uuid,uuid,uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.acquire_media_deletion_recovery_op(uuid,uuid,uuid,uuid,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_media_deletion_recovery_op(
  p_project_id uuid,
  p_media_id uuid,
  p_operation_id uuid,
  p_recovery_operation_id uuid,
  p_admin_user_id uuid,
  p_outcome text,
  p_evidence jsonb DEFAULT '{}'::jsonb,
  p_error_message text DEFAULT ''
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_op public.media_deletion_ops%ROWTYPE;
  v_media public.project_media%ROWTYPE;
  v_now timestamptz;
  v_clear_cover boolean := false;
  v_payload jsonb;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('verified_absent_completed', 'asset_exists_retry_required', 'identity_mismatch', 'uncertain') THEN
    RAISE EXCEPTION 'Unsupported media deletion recovery outcome.' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_op
  FROM public.media_deletion_ops
  WHERE id = p_operation_id AND project_id = p_project_id AND media_id = p_media_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Media deletion operation not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_op.status = 'completed' AND p_outcome = 'verified_absent_completed' THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'idempotentReplay', true, 'outcome', 'verified_absent_completed',
      'operationId', p_operation_id, 'resultPayload', v_op.result_payload
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_op.status IS DISTINCT FROM 'recovery_required'
     OR v_op.external_destroy_authorized_at IS NULL
     OR v_op.recovery_operation_id IS DISTINCT FROM p_recovery_operation_id
     OR v_op.recovery_initiated_by IS DISTINCT FROM p_admin_user_id
     OR v_op.recovery_lease_expires_at IS NULL
     OR v_op.recovery_lease_expires_at <= v_now THEN
    RAISE EXCEPTION 'Media deletion recovery token is stale, expired, or invalid.' USING ERRCODE = '40001';
  END IF;

  -- Unresolved outcomes MUST retain status = 'recovery_required' and lock.
  IF p_outcome IN ('asset_exists_retry_required', 'identity_mismatch', 'uncertain') THEN
    UPDATE public.media_deletion_ops
    SET recovery_outcome = p_outcome,
        recovery_operation_id = NULL,
        recovery_lease_expires_at = NULL,
        error_message = LEFT(COALESCE(p_error_message, ''), 1000)
    WHERE id = p_operation_id AND recovery_operation_id = p_recovery_operation_id;

    RETURN pg_catalog.jsonb_build_object(
      'ok', false, 'resolved', false, 'outcome', p_outcome,
      'status', 'recovery_required', 'projectLockRetained', true
    );
  END IF;

  -- verified_absent_completed requires trusted per-variant absence evidence.
  IF p_evidence IS NULL
     OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object'
     OR COALESCE((p_evidence->>'allVariantsAbsentConfirmed')::boolean, false) IS NOT TRUE
     OR jsonb_typeof(p_evidence->'checkedVariants') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_evidence->'checkedVariants') = 0 THEN
    RAISE EXCEPTION 'Verified per-variant absence evidence is required.' USING ERRCODE = '22023';
  END IF;

  IF v_op.cloudinary_asset_id IS NOT NULL
     AND (p_evidence->>'assetId') IS DISTINCT FROM v_op.cloudinary_asset_id THEN
    RAISE EXCEPTION 'Recovery absence evidence assetId mismatch.' USING ERRCODE = '22023';
  END IF;

  -- Only remove the media row if it STILL matches the exact locked identity (protects replacements!).
  SELECT * INTO v_media
  FROM public.project_media
  WHERE id = p_media_id AND project_id = p_project_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_media.cloudinary_asset_id IS DISTINCT FROM v_op.cloudinary_asset_id
       OR v_media.cloudinary_public_id IS DISTINCT FROM v_op.cloudinary_public_id
       OR v_media.draft_cloudinary_public_id IS DISTINCT FROM v_op.draft_cloudinary_public_id
       OR v_media.cloudinary_version IS DISTINCT FROM v_op.cloudinary_version THEN
      UPDATE public.media_deletion_ops
      SET recovery_outcome = 'identity_mismatch',
          recovery_operation_id = NULL,
          recovery_lease_expires_at = NULL,
          error_message = 'Replacement or modified media detected; preserved.'
      WHERE id = p_operation_id AND recovery_operation_id = p_recovery_operation_id;
      RAISE EXCEPTION 'Media row identity changed; replacement preserved.' USING ERRCODE = '40001';
    END IF;

    v_clear_cover := COALESCE(
      (v_project.cover_image->>'source_media_id') = p_media_id::text
      OR (v_media.cloudinary_public_id IS NOT NULL AND (v_project.cover_image->>'cloudinary_public_id') = v_media.cloudinary_public_id),
      false
    );

    PERFORM public._grant_workflow_tx_token(p_project_id, 'media_deletion');
    PERFORM public._grant_workflow_tx_token(p_project_id, 'media_workflow');
    IF v_clear_cover THEN
      PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');
      UPDATE public.projects SET cover_image = '{}'::jsonb WHERE id = p_project_id;
      PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');
    END IF;
    DELETE FROM public.project_media WHERE id = p_media_id AND project_id = p_project_id;
    PERFORM public._revoke_workflow_tx_token(p_project_id, 'media_workflow');
    PERFORM public._revoke_workflow_tx_token(p_project_id, 'media_deletion');
  END IF;

  v_payload := pg_catalog.jsonb_build_object(
    'ok', true, 'resolved', true, 'outcome', 'verified_absent_completed',
    'projectId', p_project_id, 'mediaId', p_media_id, 'operationId', p_operation_id,
    'coverCleared', v_clear_cover, 'evidence', p_evidence
  );

  UPDATE public.media_deletion_ops
  SET status = 'completed',
      recovery_outcome = 'verified_absent_completed',
      recovery_operation_id = NULL,
      recovery_lease_expires_at = NULL,
      completed_at = v_now,
      result_payload = v_payload,
      error_message = ''
  WHERE id = p_operation_id AND recovery_operation_id = p_recovery_operation_id;

  RETURN v_payload;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_media_deletion_recovery_op(uuid,uuid,uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_media_deletion_recovery_op(uuid,uuid,uuid,uuid,uuid,text,jsonb,text) TO service_role;

-- ----------------------------------------------------------------------------
-- SEC-17d (I4): Safe Retired Asset Cleanup Authority RPCs (service_role only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquire_retired_asset_cleanup_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid,
  p_cloudinary_asset_id text,
  p_cloudinary_public_id text,
  p_resource_type text,
  p_delivery_type text,
  p_cloudinary_version bigint DEFAULT NULL,
  p_source_media_id uuid DEFAULT NULL,
  p_ttl_seconds integer DEFAULT 90
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_existing public.retired_asset_cleanup_ops%ROWTYPE;
  v_now timestamptz;
  v_expires_at timestamptz;
  v_ttl integer;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF public._is_cms_maintenance_paused() IS TRUE THEN
    RAISE EXCEPTION 'Studio CMS mutations are temporarily paused during security maintenance.' USING ERRCODE = '55000'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_project_id IS NULL OR p_operation_id IS NULL
     OR p_cloudinary_asset_id IS NULL OR btrim(p_cloudinary_asset_id) = ''
     OR p_cloudinary_public_id IS NULL OR btrim(p_cloudinary_public_id) = ''
     OR p_resource_type NOT IN ('image', 'video')
     OR p_delivery_type NOT IN ('authenticated', 'upload') THEN
    RAISE EXCEPTION 'Invalid retired asset cleanup identity input.' USING ERRCODE = '22023'; END IF;

  -- Strictly scope public ID to target project prefix
  IF p_cloudinary_public_id NOT LIKE ('ksa/projects/' || p_project_id::text || '/%')
     OR p_cloudinary_public_id LIKE '%..%' THEN
    RAISE EXCEPTION 'Retired asset public ID is outside project scope.' USING ERRCODE = '22023';
  END IF;

  v_ttl := LEAST(GREATEST(COALESCE(p_ttl_seconds, 90), 15), 300);

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_existing FROM public.retired_asset_cleanup_ops WHERE id = p_operation_id FOR UPDATE;
  IF FOUND THEN
    IF v_existing.status = 'completed'
       AND v_existing.project_id = p_project_id
       AND v_existing.cloudinary_asset_id = p_cloudinary_asset_id
       AND v_existing.cloudinary_public_id = p_cloudinary_public_id THEN
      RETURN pg_catalog.jsonb_build_object(
        'acquired', false, 'alreadyCompleted', true, 'operationId', p_operation_id, 'resultPayload', v_existing.result_payload
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true, 'reason', 'cleanup_op_id_exists', 'status', v_existing.status
    );
  END IF;

  -- Project must be completely settled with no active publication, registration, or deletion
  IF v_project.active_publication_op_id IS NOT NULL
     OR v_project.active_publication_state IS DISTINCT FROM (CASE v_project.publication_status WHEN 'Draft' THEN 'idle' WHEN 'Published' THEN 'published' END)
     OR EXISTS (SELECT 1 FROM public.project_publication_ops WHERE project_id = p_project_id AND status = 'in_progress')
     OR EXISTS (SELECT 1 FROM public.project_upload_authorizations WHERE project_id = p_project_id AND status IN ('registering', 'recovery_required'))
     OR EXISTS (SELECT 1 FROM public.media_deletion_ops WHERE project_id = p_project_id AND status IN ('in_progress', 'recovery_required')) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true, 'reason', 'project_operation_active'
    );
  END IF;

  -- Reject if referenced by ANY project_media row (cross-project shared asset protection!)
  IF EXISTS (
    SELECT 1 FROM public.project_media AS m
    WHERE m.cloudinary_asset_id = p_cloudinary_asset_id
       OR m.cloudinary_public_id = p_cloudinary_public_id
       OR m.draft_cloudinary_public_id = p_cloudinary_public_id
  ) THEN
    RAISE EXCEPTION 'Asset is actively referenced by project_media; cleanup blocked.' USING ERRCODE = '40001';
  END IF;

  -- Reject if referenced by ANY project's cover_image (cross-project protection!)
  IF EXISTS (
    SELECT 1 FROM public.projects AS p
    WHERE (p.cover_image->>'cloudinary_asset_id') = p_cloudinary_asset_id
       OR (p.cover_image->>'cloudinary_public_id') = p_cloudinary_public_id
  ) THEN
    RAISE EXCEPTION 'Asset is actively referenced by a cover image; cleanup blocked.' USING ERRCODE = '40001';
  END IF;

  -- Reject if an unexpired upload authorization can still recreate/attach the same public ID
  v_now := pg_catalog.clock_timestamp();
  IF EXISTS (
    SELECT 1 FROM public.project_upload_authorizations AS ua
    WHERE (ua.public_id = p_cloudinary_public_id OR ua.draft_public_id = p_cloudinary_public_id)
      AND ua.status IN ('issued', 'registering', 'recovery_required')
      AND (ua.status <> 'issued' OR ua.signature_expires_at > v_now)
  ) THEN
    RAISE EXCEPTION 'Outstanding upload authorization overlaps retired asset identity.' USING ERRCODE = '40001';
  END IF;

  -- Reject if already claimed by another active/unresolved cleanup op
  IF EXISTS (
    SELECT 1 FROM public.retired_asset_cleanup_ops AS rc
    WHERE (rc.cloudinary_public_id = p_cloudinary_public_id OR rc.cloudinary_asset_id = p_cloudinary_asset_id)
      AND rc.status IN ('in_progress', 'recovery_required')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true, 'reason', 'retired_cleanup_already_active'
    );
  END IF;

  v_expires_at := v_now + pg_catalog.make_interval(secs => v_ttl);
  INSERT INTO public.retired_asset_cleanup_ops (
    id, project_id, source_media_id, initiated_by, status,
    cloudinary_asset_id, cloudinary_public_id, cloudinary_resource_type,
    cloudinary_delivery_type, cloudinary_version, lock_expires_at
  ) VALUES (
    p_operation_id, p_project_id, p_source_media_id, p_admin_user_id, 'in_progress',
    p_cloudinary_asset_id, p_cloudinary_public_id, p_resource_type,
    p_delivery_type, p_cloudinary_version, v_expires_at
  );

  RETURN pg_catalog.jsonb_build_object(
    'acquired', true, 'conflict', false, 'operationId', p_operation_id,
    'projectId', p_project_id, 'cloudinaryAssetId', p_cloudinary_asset_id,
    'cloudinaryPublicId', p_cloudinary_public_id, 'lockExpiresAt', v_expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_retired_asset_cleanup_op(uuid,uuid,uuid,text,text,text,text,bigint,uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.acquire_retired_asset_cleanup_op(uuid,uuid,uuid,text,text,text,text,bigint,uuid,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_retired_asset_cleanup_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid,
  p_outcome text,
  p_evidence jsonb DEFAULT '{}'::jsonb,
  p_error_message text DEFAULT ''
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_op public.retired_asset_cleanup_ops%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('completed', 'cancelled_unstarted', 'recovery_required') THEN
    RAISE EXCEPTION 'Unsupported retired asset cleanup outcome.' USING ERRCODE = '22023'; END IF;

  PERFORM 1 FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_op
  FROM public.retired_asset_cleanup_ops
  WHERE id = p_operation_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Retired asset cleanup operation not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_op.status = 'completed' AND p_outcome = 'completed' THEN
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'idempotentReplay', true, 'operationId', p_operation_id, 'status', 'completed'
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_op.status NOT IN ('in_progress', 'recovery_required') THEN
    RAISE EXCEPTION 'Retired asset cleanup operation is no longer active.' USING ERRCODE = '40001';
  END IF;

  IF p_outcome = 'cancelled_unstarted' THEN
    IF v_op.external_destroy_authorized_at IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot cancel retired cleanup after external destroy authorization.' USING ERRCODE = '40001';
    END IF;
    UPDATE public.retired_asset_cleanup_ops
    SET status = 'cancelled_unstarted', last_error = LEFT(COALESCE(p_error_message, ''), 1000)
    WHERE id = p_operation_id;
    RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'cancelled_unstarted', 'operationId', p_operation_id);
  END IF;

  IF p_outcome = 'recovery_required' THEN
    UPDATE public.retired_asset_cleanup_ops
    SET status = 'recovery_required', last_error = LEFT(COALESCE(p_error_message, ''), 1000)
    WHERE id = p_operation_id;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'status', 'recovery_required', 'operationId', p_operation_id, 'identityReserved', true);
  END IF;

  -- completed requires unexpired lease (or recovery_required) + exact assetId verification
  IF v_op.status = 'in_progress' AND v_op.lock_expires_at <= v_now THEN
    RAISE EXCEPTION 'Retired asset cleanup lease expired.' USING ERRCODE = '40001';
  END IF;
  IF COALESCE((p_evidence->>'verified')::boolean, false) IS NOT TRUE
     OR (p_evidence->>'assetId') IS DISTINCT FROM v_op.cloudinary_asset_id THEN
    RAISE EXCEPTION 'Verified retired asset cleanup evidence mismatch.' USING ERRCODE = '22023';
  END IF;

  -- Remove retired_public_id from owning media row only after verified removal
  IF v_op.source_media_id IS NOT NULL THEN
    PERFORM public._grant_workflow_tx_token(p_project_id, 'media_workflow');
    UPDATE public.project_media
    SET retired_public_ids = array_remove(retired_public_ids, v_op.cloudinary_public_id)
    WHERE id = v_op.source_media_id AND project_id = p_project_id;
    PERFORM public._revoke_workflow_tx_token(p_project_id, 'media_workflow');
  END IF;

  UPDATE public.retired_asset_cleanup_ops
  SET status = 'completed', completed_at = v_now, last_error = '',
      result_payload = pg_catalog.jsonb_build_object('verified', true, 'evidence', p_evidence)
  WHERE id = p_operation_id;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'status', 'completed', 'operationId', p_operation_id);
END;
$$;

REVOKE ALL ON FUNCTION public.complete_retired_asset_cleanup_op(uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_retired_asset_cleanup_op(uuid,uuid,uuid,text,jsonb,text) TO service_role;

-- ----------------------------------------------------------------------------
-- I5 (SEC-10 / SEC-11): Controlled Publication & Unpublication Recovery RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_expired_unstarted_project_publication_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid,
  p_reason text DEFAULT 'Expired before external publication mutation authorization.'
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_op public.project_publication_ops%ROWTYPE;
  v_now timestamptz;
  v_settled_state text;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_project_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Valid project and operation UUIDs are required.' USING ERRCODE = '22023'; END IF;

  -- Deterministic lock order: parent project first, then operation row.
  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_op
  FROM public.project_publication_ops
  WHERE id = p_operation_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publication operation not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_op.target_status NOT IN ('Draft', 'Published') THEN
    RAISE EXCEPTION 'Only Draft or Published operations may use pre-mutation cancellation.' USING ERRCODE = '22023'; END IF;

  IF v_op.status = 'failed' AND v_op.recovery_outcome = 'cancelled_unstarted' AND v_op.mutation_authorized_at IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'cancelled', true, 'idempotentReplay', true,
      'projectId', p_project_id, 'operationId', p_operation_id,
      'status', 'failed', 'recoveryOutcome', 'cancelled_unstarted'
    );
  END IF;

  IF v_op.status IS DISTINCT FROM 'in_progress'
     OR v_project.active_publication_op_id IS DISTINCT FROM p_operation_id THEN
    RAISE EXCEPTION 'Publication operation is not the current active operation.' USING ERRCODE = '40001'; END IF;

  -- SEC-11: NEVER cancel after external mutation authorization has been stamped.
  IF v_op.mutation_authorized_at IS NOT NULL THEN
    RAISE EXCEPTION 'External publication mutation was authorized; controlled recovery is required.' USING ERRCODE = '40001'; END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_op.lock_expires_at > v_now THEN
    RAISE EXCEPTION 'Publication operation lease has not expired yet.' USING ERRCODE = '40001'; END IF;

  IF EXISTS (SELECT 1 FROM public.project_upload_authorizations WHERE project_id = p_project_id AND status IN ('registering', 'recovery_required'))
     OR EXISTS (SELECT 1 FROM public.media_deletion_ops WHERE project_id = p_project_id AND status IN ('in_progress', 'recovery_required')) THEN
    RAISE EXCEPTION 'Conflicting unresolved operation active on project.' USING ERRCODE = '40001'; END IF;

  v_settled_state := CASE v_project.publication_status WHEN 'Draft' THEN 'idle' WHEN 'Published' THEN 'published' ELSE 'recovery_required' END;

  UPDATE public.project_publication_ops
  SET status = 'failed',
      recovery_outcome = 'cancelled_unstarted',
      error_message = LEFT(COALESCE(p_reason, 'Expired before external publication mutation authorization.'), 1000)
  WHERE id = p_operation_id AND mutation_authorized_at IS NULL AND status = 'in_progress';

  PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');
  UPDATE public.projects
  SET active_publication_op_id = NULL,
      active_publication_state = v_settled_state,
      active_publication_expires_at = NULL
  WHERE id = p_project_id AND active_publication_op_id = p_operation_id;
  PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');

  RETURN pg_catalog.jsonb_build_object(
    'cancelled', true, 'idempotentReplay', false,
    'projectId', p_project_id, 'operationId', p_operation_id,
    'status', 'failed', 'recoveryOutcome', 'cancelled_unstarted',
    'projectState', v_settled_state
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_expired_unstarted_project_publication_op(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_expired_unstarted_project_publication_op(uuid,uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.acquire_project_publication_recovery_op(
  p_project_id uuid,
  p_operation_id uuid,
  p_admin_user_id uuid,
  p_ttl_seconds integer DEFAULT 90
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_project public.projects%ROWTYPE;
  v_op public.project_publication_ops%ROWTYPE;
  v_now timestamptz;
  v_expires_at timestamptz;
  v_recovery_op_id uuid;
  v_ttl integer;
BEGIN
  IF public._is_trusted_service_caller() IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_admin_user_id AND is_active = true
  ) THEN RAISE EXCEPTION 'Trusted active administrator required.' USING ERRCODE = '42501'; END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'READ COMMITTED isolation required.' USING ERRCODE = '0A000'; END IF;
  IF p_project_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Valid project and operation UUIDs are required.' USING ERRCODE = '22023'; END IF;

  v_ttl := LEAST(GREATEST(COALESCE(p_ttl_seconds, 90), 15), 300);

  SELECT * INTO v_project FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found.' USING ERRCODE = 'P0002'; END IF;

  IF EXISTS (SELECT 1 FROM public.project_upload_authorizations WHERE project_id = p_project_id AND status IN ('registering', 'recovery_required'))
     OR EXISTS (SELECT 1 FROM public.media_deletion_ops WHERE project_id = p_project_id AND status IN ('in_progress', 'recovery_required')) THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true, 'reason', 'conflicting_project_operation_active'
    );
  END IF;

  SELECT * INTO v_op
  FROM public.project_publication_ops
  WHERE id = p_operation_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publication operation not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_op.target_status NOT IN ('Draft', 'Published') THEN
    RAISE EXCEPTION 'Only Draft or Published operations may use publication recovery.' USING ERRCODE = '22023'; END IF;

  IF v_op.status = 'completed' THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'alreadyCompleted', true, 'conflict', false,
      'projectId', p_project_id, 'operationId', p_operation_id,
      'recoveryOutcome', v_op.recovery_outcome
    );
  END IF;

  IF v_op.mutation_authorized_at IS NULL THEN
    RAISE EXCEPTION 'Unstarted publication op must use cancel_expired_unstarted_project_publication_op.' USING ERRCODE = '40001'; END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_op.status = 'in_progress' AND v_op.lock_expires_at > v_now THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true, 'reason', 'publication_lease_still_active',
      'lockExpiresAt', v_op.lock_expires_at
    );
  END IF;

  IF v_op.recovery_operation_id IS NOT NULL AND v_op.recovery_lease_expires_at > v_now THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false, 'conflict', true, 'reason', 'publication_recovery_already_in_progress',
      'activeRecoveryOpId', v_op.recovery_operation_id,
      'recoveryLeaseExpiresAt', v_op.recovery_lease_expires_at
    );
  END IF;

  IF v_op.status NOT IN ('in_progress', 'failed') THEN
    RAISE EXCEPTION 'Publication operation is not eligible for recovery.' USING ERRCODE = '40001'; END IF;

  v_recovery_op_id := pg_catalog.gen_random_uuid();
  v_expires_at := v_now + pg_catalog.make_interval(secs => v_ttl);

  UPDATE public.project_publication_ops
  SET recovery_operation_id = v_recovery_op_id,
      recovery_started_at = v_now,
      recovery_lease_expires_at = v_expires_at,
      recovery_initiated_by = p_admin_user_id,
      recovery_attempts = recovery_attempts + 1
  WHERE id = p_operation_id;

  PERFORM public._grant_workflow_tx_token(p_project_id, 'project_workflow');
  UPDATE public.projects
  SET active_publication_op_id = p_operation_id,
      active_publication_state = 'recovery_required',
      active_publication_expires_at = v_expires_at
  WHERE id = p_project_id;
  PERFORM public._revoke_workflow_tx_token(p_project_id, 'project_workflow');

  RETURN pg_catalog.jsonb_build_object(
    'acquired', true, 'conflict', false, 'alreadyCompleted', false,
    'projectId', p_project_id, 'operationId', p_operation_id,
    'recoveryOperationId', v_recovery_op_id,
    'recoveryLeaseExpiresAt', v_expires_at,
    'targetStatus', v_op.target_status,
    'targetGeneration', v_op.target_generation,
    'mutationAuthorizedAt', v_op.mutation_authorized_at,
    'mediaSnapshot', COALESCE(v_op.media_snapshot, '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_project_publication_recovery_op(uuid,uuid,uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.acquire_project_publication_recovery_op(uuid,uuid,uuid,integer) TO service_role;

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

  SELECT * INTO v_op
  FROM public.project_publication_ops
  WHERE id = p_operation_id AND project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publication operation not found.' USING ERRCODE = 'P0002'; END IF;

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
     OR v_op.recovery_lease_expires_at <= v_now THEN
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

  UPDATE public.project_publication_ops
  SET status = 'completed',
      recovery_outcome = p_outcome,
      recovery_operation_id = NULL,
      recovery_lease_expires_at = NULL,
      completed_at = v_now,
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
