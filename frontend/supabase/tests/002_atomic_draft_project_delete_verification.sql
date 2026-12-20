-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Migration 002 Verification Suite
-- Verifies: frontend/supabase/migrations/002_atomic_draft_project_delete.sql
-- Target:   PostgreSQL 15+ / Supabase (South Asia - Mumbai / vztdgecraxzzlkadboxy)
-- Safety:   Executes atomically inside BEGIN ... ROLLBACK using isolated UUID
--           fixtures. Zero test rows are committed; real admin_users accounts
--           and existing production records are never modified.
-- Note:     Tests role & privilege behavior in a single session (`SET LOCAL ROLE`
--           + JWT claim settings). True multi-session `FOR UPDATE` / `FOR KEY
--           SHARE` lock blocking requires the two-session concurrency procedure.
-- ============================================================================

BEGIN ISOLATION LEVEL READ COMMITTED;

-- Initialize temporary schema lazily via InitTempTableNamespace() without
-- qualifying the table name with `pg_temp.`.
CREATE TEMP TABLE _mig002_results (
  seq serial PRIMARY KEY,
  test_id text NOT NULL UNIQUE,
  category text NOT NULL,
  scenario text NOT NULL,
  status text NOT NULL CHECK (status IN ('PASS', 'FAIL')),
  detail text NOT NULL
);

DO $$
DECLARE
  v_temp_oid oid := pg_my_temp_schema();
  v_temp_schema text;
BEGIN
  IF v_temp_oid = 0 THEN
    RAISE EXCEPTION 'Temporary schema was not initialized (pg_my_temp_schema() = 0).';
  END IF;

  SELECT nspname INTO v_temp_schema
  FROM pg_catalog.pg_namespace
  WHERE oid = v_temp_oid;

  IF v_temp_schema IS NULL THEN
    RAISE EXCEPTION 'Temporary schema OID % was not found in pg_catalog.pg_namespace.', v_temp_oid;
  END IF;

  IF NOT has_schema_privilege('anon', v_temp_oid, 'USAGE')
     OR NOT has_schema_privilege('authenticated', v_temp_oid, 'USAGE') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated', v_temp_schema);
  END IF;
END $$;

CREATE FUNCTION pg_temp._ksa002_rec(
  p_id text,
  p_cat text,
  p_scen text,
  p_ok boolean,
  p_det text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO pg_temp._mig002_results (test_id, category, scenario, status, detail)
  VALUES (p_id, p_cat, p_scen, CASE WHEN p_ok THEN 'PASS' ELSE 'FAIL' END, COALESCE(p_det, ''));

  RAISE NOTICE '[%] % (%) - % | %',
    CASE WHEN p_ok THEN 'PASS' ELSE 'FAIL' END,
    p_id,
    p_cat,
    p_scen,
    COALESCE(p_det, '');
END;
$$;

CREATE FUNCTION pg_temp._ksa002_set_ctx(p_role text, p_uid uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_role = 'anon' OR p_uid IS NULL THEN
    EXECUTE 'SET LOCAL ROLE anon';
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  ELSE
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
    PERFORM set_config(
      'request.jwt.claims',
      jsonb_build_object('sub', p_uid::text, 'role', 'authenticated')::text,
      true
    );
  END IF;
END;
$$;

CREATE FUNCTION pg_temp._ksa002_reset_ctx()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END;
$$;

-- Grant EXECUTE using resolved physical temp schema name (pg_temp_<N>)
DO $$
DECLARE
  v_temp_oid oid := pg_my_temp_schema();
  v_temp_schema text;
  v_func_count integer;
  v_schema_ok boolean;
  v_exec_anon_ok boolean;
  v_exec_auth_ok boolean;
BEGIN
  IF v_temp_oid = 0 THEN
    RAISE EXCEPTION 'Temporary schema missing before helper grants (pg_my_temp_schema() = 0).';
  END IF;

  SELECT nspname INTO v_temp_schema
  FROM pg_catalog.pg_namespace
  WHERE oid = v_temp_oid;

  IF v_temp_schema IS NULL THEN
    RAISE EXCEPTION 'Temporary schema OID % missing from pg_catalog.pg_namespace.', v_temp_oid;
  END IF;

  IF NOT has_schema_privilege('anon', v_temp_oid, 'USAGE')
     OR NOT has_schema_privilege('authenticated', v_temp_oid, 'USAGE') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated', v_temp_schema);
  END IF;

  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION %I._ksa002_rec(text, text, text, boolean, text) TO anon, authenticated',
    v_temp_schema
  );
  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION %I._ksa002_set_ctx(text, uuid) TO anon, authenticated',
    v_temp_schema
  );
  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION %I._ksa002_reset_ctx() TO anon, authenticated',
    v_temp_schema
  );

  v_schema_ok :=
    has_schema_privilege('anon', v_temp_oid, 'USAGE')
    AND has_schema_privilege('authenticated', v_temp_oid, 'USAGE');

  SELECT
    count(*),
    COALESCE(bool_and(has_function_privilege('anon', p.oid, 'EXECUTE')), false),
    COALESCE(bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE')), false)
  INTO v_func_count, v_exec_anon_ok, v_exec_auth_ok
  FROM pg_catalog.pg_proc p
  WHERE p.pronamespace = v_temp_oid
    AND p.proname IN ('_ksa002_rec', '_ksa002_set_ctx', '_ksa002_reset_ctx');

  PERFORM pg_temp._ksa002_rec(
    'SETUP-01', 'Temp Setup', 'Temp schema initialized and helper grants verified for anon/authenticated',
    v_temp_oid <> 0
      AND v_temp_schema ~ '^pg_temp_[0-9]+$'
      AND v_func_count = 3
      AND v_schema_ok
      AND v_exec_anon_ok
      AND v_exec_auth_ok,
    'schema=' || COALESCE(v_temp_schema, 'NULL') || ', helpers=' || v_func_count
  );
END $$;

DO $$
DECLARE
  v_run_tag text := replace(gen_random_uuid()::text, '-', '');
  v_short_tag text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);

  v_nonadmin_id uuid := gen_random_uuid();
  v_inactive_id uuid := gen_random_uuid();
  v_active_id uuid := gen_random_uuid();

  v_clean_draft_id uuid := gen_random_uuid();
  v_pub_id uuid := gen_random_uuid();
  v_nonempty_cover_id uuid := gen_random_uuid();
  v_unexpected_cover_id uuid := gen_random_uuid();
  v_meta_cover_id uuid := gen_random_uuid();
  v_media_draft_id uuid := gen_random_uuid();
  v_inq_draft_id uuid := gen_random_uuid();
  v_created_draft_id uuid;

  v_media_id uuid := gen_random_uuid();
  v_inq_id uuid := gen_random_uuid();

  v_outer_role text;
  v_restored_role text;
  v_who text;
  v_uid uuid;
  v_count integer;
  v_policy_count integer;
  v_del_policy_count integer;
  v_bool boolean;
  v_secdef_ok boolean;
  v_search_ok boolean;
  v_pub_acl_exec boolean;
  v_proj_pub_del boolean;
  v_owner_match boolean;
  v_owner_perms boolean;
  v_is_admin_ok boolean;
  v_res jsonb;
  v_denied boolean;
  v_detail text;
  v_ts_before timestamptz;
  v_ts_after timestamptz;
BEGIN
  -- --------------------------------------------------------------------------
  -- 0. Verify Runtime Role Switching & Seed Isolated Fixtures
  -- --------------------------------------------------------------------------
  SELECT current_user INTO v_outer_role;

  PERFORM pg_temp._ksa002_set_ctx('anon', NULL);
  SELECT current_user INTO v_who;
  PERFORM pg_temp._ksa002_rec(
    'SETUP-02', 'Temp Setup', 'Context switcher enters anon cleanly',
    v_who = 'anon',
    'current_user=' || v_who
  );
  PERFORM pg_temp._ksa002_reset_ctx();

  SELECT current_user INTO v_restored_role;
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_nonadmin_id);
  SELECT current_user INTO v_who;
  PERFORM pg_temp._ksa002_rec(
    'SETUP-03', 'Temp Setup', 'Context switcher enters authenticated and resets caller role',
    v_restored_role = v_outer_role AND v_who = 'authenticated',
    'restored=' || v_restored_role || ', current_user=' || v_who
  );
  PERFORM pg_temp._ksa002_reset_ctx();

  -- --------------------------------------------------------------------------
  -- 1. Catalog ACL, Owner Permissions, Search Path & Direct DELETE Removal
  -- --------------------------------------------------------------------------
  SELECT
    count(*),
    COALESCE(bool_and(p.prosecdef), false),
    COALESCE(
      bool_and(
        p.proconfig IS NOT NULL
        AND 'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig)
        AND pg_get_function_identity_arguments(p.oid) = 'p_project_id uuid'
      ),
      false
    ),
    COALESCE(
      bool_or(
        EXISTS (
          SELECT 1
          FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS a
          WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
        )
      ),
      false
    )
  INTO v_count, v_secdef_ok, v_search_ok, v_pub_acl_exec
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'delete_eligible_draft_project';

  PERFORM pg_temp._ksa002_rec(
    'PRIV-01', 'Function Hardening',
    'delete_eligible_draft_project(uuid) is SECURITY DEFINER with pg_temp last and no PUBLIC/anon EXECUTE',
    v_count = 1
      AND v_secdef_ok
      AND v_search_ok
      AND NOT v_pub_acl_exec
      AND NOT has_function_privilege('anon', 'public.delete_eligible_draft_project(uuid)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.delete_eligible_draft_project(uuid)', 'EXECUTE'),
    'count=' || v_count
      || ', secdef=' || v_secdef_ok
      || ', search_path_ok=' || v_search_ok
      || ', public_exec=' || v_pub_acl_exec
      || ', anon_exec=' || has_function_privilege('anon', 'public.delete_eligible_draft_project(uuid)', 'EXECUTE')
      || ', auth_exec=' || has_function_privilege('authenticated', 'public.delete_eligible_draft_project(uuid)', 'EXECUTE')
  );

  SELECT
    (p.proowner = c.relowner),
    (
      has_table_privilege(p.proowner, 'public.projects'::regclass, 'SELECT')
      AND has_table_privilege(p.proowner, 'public.projects'::regclass, 'DELETE')
      AND has_table_privilege(p.proowner, 'public.project_media'::regclass, 'SELECT')
      AND has_table_privilege(p.proowner, 'public.inquiries'::regclass, 'SELECT')
    )
  INTO v_owner_match, v_owner_perms
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS np ON np.oid = p.pronamespace
  JOIN pg_catalog.pg_class AS c ON c.relname = 'projects'
  JOIN pg_catalog.pg_namespace AS nc ON nc.oid = c.relnamespace AND nc.nspname = 'public'
  WHERE np.nspname = 'public'
    AND p.proname = 'delete_eligible_draft_project';

  PERFORM pg_temp._ksa002_rec(
    'PRIV-02', 'Function Hardening',
    'Function owner matches public.projects owner and holds required SELECT/DELETE privileges',
    COALESCE(v_owner_match, false) AND COALESCE(v_owner_perms, false),
    'owner_match=' || COALESCE(v_owner_match::text, 'false')
      || ', owner_perms=' || COALESCE(v_owner_perms::text, 'false')
  );

  SELECT
    count(*) FILTER (WHERE policyname = 'projects_admin_delete'),
    count(*) FILTER (
      WHERE policyname IN (
        'projects_anon_select_published',
        'projects_auth_select_published_or_admin',
        'projects_admin_insert',
        'projects_admin_update'
      )
    )
  INTO v_del_policy_count, v_policy_count
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public' AND tablename = 'projects';

  PERFORM pg_temp._ksa002_rec(
    'PRIV-03', 'Direct Delete Removal',
    'projects_admin_delete policy removed while SELECT/INSERT/UPDATE policies remain intact',
    v_del_policy_count = 0 AND v_policy_count = 4,
    'delete_policies=' || v_del_policy_count || ', remaining_core_policies=' || v_policy_count
  );

  SELECT EXISTS (
    SELECT 1
    FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) AS a
    WHERE a.grantee = 0 AND a.privilege_type = 'DELETE'
  )
  INTO v_proj_pub_del
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'projects';

  PERFORM pg_temp._ksa002_rec(
    'PRIV-04', 'Effective Privileges',
    'Effective DELETE privilege on public.projects revoked for PUBLIC/anon/authenticated while CRUD SELECT/INSERT/UPDATE remain',
    NOT COALESCE(v_proj_pub_del, true)
      AND NOT has_table_privilege('anon', 'public.projects', 'DELETE')
      AND NOT has_table_privilege('authenticated', 'public.projects', 'DELETE')
      AND has_table_privilege('authenticated', 'public.projects', 'SELECT')
      AND has_table_privilege('authenticated', 'public.projects', 'INSERT')
      AND has_table_privilege('authenticated', 'public.projects', 'UPDATE'),
    'public_del=' || COALESCE(v_proj_pub_del::text, 'true')
      || ', anon_del=' || has_table_privilege('anon', 'public.projects', 'DELETE')
      || ', auth_del=' || has_table_privilege('authenticated', 'public.projects', 'DELETE')
  );

  SELECT
    count(*) = 1
    AND bool_and(p.prosecdef)
    AND bool_and(
      p.proconfig IS NOT NULL
      AND 'search_path=pg_catalog, public' = ANY(p.proconfig)
      AND pg_get_function_identity_arguments(p.oid) = ''
    )
    AND NOT has_function_privilege('anon', 'public.is_admin()', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.is_admin()', 'EXECUTE')
  INTO v_is_admin_ok
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'is_admin';

  PERFORM pg_temp._ksa002_rec(
    'PRIV-05', 'Function Hardening',
    'public.is_admin() integrity and execution permissions remain hardened',
    COALESCE(v_is_admin_ok, false),
    'is_admin_hardened=' || COALESCE(v_is_admin_ok::text, 'false')
  );

  -- --------------------------------------------------------------------------
  -- 2. Seed Isolated Test Identities & Projects
  -- --------------------------------------------------------------------------
  INSERT INTO auth.users (id, aud, role, email, created_at, updated_at)
  VALUES
    (v_nonadmin_id, 'authenticated', 'authenticated', 'm002-nonadmin-' || v_run_tag || '@example.invalid', now(), now()),
    (v_inactive_id, 'authenticated', 'authenticated', 'm002-inactive-' || v_run_tag || '@example.invalid', now(), now()),
    (v_active_id,   'authenticated', 'authenticated', 'm002-active-'   || v_run_tag || '@example.invalid', now(), now());

  INSERT INTO public.admin_users (user_id, email, role, is_active)
  VALUES
    (v_inactive_id, 'm002-inactive-' || v_run_tag || '@example.invalid', 'admin', false),
    (v_active_id,   'm002-active-'   || v_run_tag || '@example.invalid', 'admin', true);

  INSERT INTO public.projects (
    id, slug, title, short_description, description, sector, services, location, year,
    project_status, cover_image, publication_status, sort_order
  )
  VALUES
    (
      v_clean_draft_id, 'm002-clean-' || v_short_tag, 'M002 Clean Draft',
      'Eligible empty draft', '', 'Residential', ARRAY['architectural-design'], 'Mumbai', '2026',
      'Concept', '{}'::jsonb, 'Draft', 10
    ),
    (
      v_pub_id, 'm002-pub-' || v_short_tag, 'M002 Published Project',
      'Protected published project', '', 'Commercial', ARRAY['architectural-design'], 'Pune', '2026',
      'Completed', '{}'::jsonb, 'Published', 20
    ),
    (
      v_nonempty_cover_id, 'm002-cov-' || v_short_tag, 'M002 Asset Cover Draft',
      'Draft with URL cover', '', 'Residential', ARRAY['interior-design'], 'Mumbai', '2026',
      'Concept', '{"url":"https://res.cloudinary.com/demo/image/upload/c.jpg","cloudinary_resource_type":"image"}'::jsonb, 'Draft', 30
    ),
    (
      v_unexpected_cover_id, 'm002-unexp-' || v_short_tag, 'M002 Unexpected Cover Key Draft',
      'Draft with unexpected JSON key', '', 'Residential', ARRAY['interior-design'], 'Mumbai', '2026',
      'Concept', '{"unexpectedKey":"non-empty"}'::jsonb, 'Draft', 40
    ),
    (
      v_meta_cover_id, 'm002-meta-' || v_short_tag, 'M002 Metadata Cover Draft',
      'Draft with metadata-only JSON key', '', 'Commercial', ARRAY['interior-design'], 'Mumbai', '2026',
      'Concept', '{"alt":""}'::jsonb, 'Draft', 50
    ),
    (
      v_media_draft_id, 'm002-media-' || v_short_tag, 'M002 Media Draft',
      'Draft linked to project_media', '', 'Residential', ARRAY['3d-visualization-rendering'], 'Mumbai', '2026',
      'Concept', '{}'::jsonb, 'Draft', 60
    ),
    (
      v_inq_draft_id, 'm002-inq-' || v_short_tag, 'M002 Inquiry Draft',
      'Draft linked to inquiries', '', 'Commercial', ARRAY['planning-working-drawings'], 'Mumbai', '2026',
      'Concept', '{}'::jsonb, 'Draft', 70
    );

  INSERT INTO public.project_media (
    id, project_id, type, url, thumbnail_url, poster_url,
    cloudinary_public_id, cloudinary_resource_type, alt, caption, sort_order
  )
  VALUES (
    v_media_id, v_media_draft_id, 'Image',
    'https://res.cloudinary.com/demo/image/upload/m002.jpg',
    'https://res.cloudinary.com/demo/image/upload/m002-t.jpg', '',
    'ksa/m002-test', 'image', 'Test plate', 'Linked media', 10
  );

  INSERT INTO public.inquiries (
    id, name, email, phone, sector, project_id, project_title, message, status, source
  )
  VALUES (
    v_inq_id, 'M002 Test Client', 'client-' || v_run_tag || '@example.invalid', '',
    'Commercial', v_inq_draft_id, 'M002 Inquiry Draft',
    'Temporary rollback-only linked inquiry fixture.', 'New', 'website'
  );

  -- --------------------------------------------------------------------------
  -- 3. Anonymous Visitor Tests
  -- --------------------------------------------------------------------------
  PERFORM pg_temp._ksa002_set_ctx('anon', NULL);
  SELECT current_user, auth.uid() INTO v_who, v_uid;

  v_denied := false; v_detail := 'anon RPC unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_clean_draft_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '42501' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 42501';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_clean_draft_id;
  PERFORM pg_temp._ksa002_rec(
    'ANON-01', 'Anonymous', 'Anonymous RPC execution denied and draft preserved',
    v_who = 'anon' AND v_uid IS NULL AND v_denied AND v_count = 1,
    v_detail || ', rows_remaining=' || v_count
  );

  PERFORM pg_temp._ksa002_set_ctx('anon', NULL);
  v_denied := false; v_detail := 'anon direct DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.projects WHERE id = v_pub_id;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '42501' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 42501';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_pub_id;
  PERFORM pg_temp._ksa002_rec(
    'ANON-02', 'Anonymous', 'Anonymous direct table DELETE denied and record preserved',
    v_denied AND v_count = 1,
    v_detail || ', rows_remaining=' || v_count
  );

  PERFORM pg_temp._ksa002_set_ctx('anon', NULL);
  SELECT
    count(*) FILTER (WHERE id = v_pub_id),
    count(*) FILTER (WHERE id IN (v_clean_draft_id, v_nonempty_cover_id, v_media_draft_id))
  INTO v_count, v_policy_count
  FROM public.projects
  WHERE id IN (v_pub_id, v_clean_draft_id, v_nonempty_cover_id, v_media_draft_id);
  PERFORM pg_temp._ksa002_reset_ctx();
  PERFORM pg_temp._ksa002_rec(
    'ANON-03', 'Anonymous', 'Public SELECT shows Published projects and hides Drafts',
    v_count = 1 AND v_policy_count = 0,
    'pub_visible=' || v_count || ', drafts_visible=' || v_policy_count
  );

  -- --------------------------------------------------------------------------
  -- 4. Authenticated Non-Admin Tests
  -- --------------------------------------------------------------------------
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_nonadmin_id);
  SELECT current_user, auth.uid() INTO v_who, v_uid;

  v_denied := false; v_detail := 'non-admin RPC unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_clean_draft_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '42501' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 42501';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_clean_draft_id;
  PERFORM pg_temp._ksa002_rec(
    'NADM-01', 'Non-Admin', 'Authenticated non-admin RPC deletion denied and draft preserved',
    v_who = 'authenticated' AND v_uid = v_nonadmin_id AND v_denied AND v_count = 1,
    v_detail || ', rows_remaining=' || v_count
  );

  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_nonadmin_id);
  v_denied := false; v_detail := 'non-admin direct DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.projects WHERE id = v_clean_draft_id;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '42501' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 42501';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_clean_draft_id;
  PERFORM pg_temp._ksa002_rec(
    'NADM-02', 'Non-Admin', 'Authenticated non-admin direct table DELETE denied',
    v_denied AND v_count = 1,
    v_detail || ', rows_remaining=' || v_count
  );

  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_nonadmin_id);
  SELECT
    count(*) FILTER (WHERE id = v_pub_id),
    count(*) FILTER (WHERE id = v_clean_draft_id)
  INTO v_count, v_policy_count
  FROM public.projects
  WHERE id IN (v_pub_id, v_clean_draft_id);
  PERFORM pg_temp._ksa002_reset_ctx();
  PERFORM pg_temp._ksa002_rec(
    'NADM-03', 'Non-Admin', 'Non-admin SELECT sees Published and cannot see Drafts',
    v_count = 1 AND v_policy_count = 0,
    'pub_visible=' || v_count || ', draft_visible=' || v_policy_count
  );

  -- --------------------------------------------------------------------------
  -- 5. Inactive Administrator Tests
  -- --------------------------------------------------------------------------
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_inactive_id);
  SELECT current_user, auth.uid(), public.is_admin() INTO v_who, v_uid, v_bool;

  v_denied := false; v_detail := 'inactive admin RPC unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_clean_draft_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '42501' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 42501';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_clean_draft_id;
  PERFORM pg_temp._ksa002_rec(
    'IADM-01', 'Inactive Admin', 'Inactive administrator RPC deletion denied and draft preserved',
    v_who = 'authenticated' AND v_uid = v_inactive_id AND v_bool IS NOT TRUE AND v_denied AND v_count = 1,
    'is_admin=' || COALESCE(v_bool::text, 'NULL') || ', ' || v_detail || ', rows=' || v_count
  );

  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_inactive_id);
  v_denied := false; v_detail := 'inactive admin direct DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.projects WHERE id = v_clean_draft_id;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '42501' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 42501';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  PERFORM pg_temp._ksa002_rec(
    'IADM-02', 'Inactive Admin', 'Inactive administrator direct table DELETE denied',
    v_denied,
    v_detail
  );

  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_inactive_id);
  SELECT count(*) INTO v_policy_count FROM public.projects WHERE id = v_clean_draft_id;
  PERFORM pg_temp._ksa002_reset_ctx();
  PERFORM pg_temp._ksa002_rec(
    'IADM-03', 'Inactive Admin', 'Inactive administrator SELECT still hides Drafts',
    v_policy_count = 0,
    'draft_visible=' || v_policy_count
  );

  -- --------------------------------------------------------------------------
  -- 6. Active Administrator Guardrail Rejections & Existing Record Integrity
  -- --------------------------------------------------------------------------
  -- ADM-REJ-01: Published project denied
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'Published project delete unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_pub_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '42501' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 42501';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_pub_id AND publication_status = 'Published';
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-01', 'Active Admin Guardrails', 'Published project deletion denied and record unchanged',
    v_denied AND v_count = 1,
    v_detail || ', published_rows=' || v_count
  );

  -- ADM-REJ-02: Non-empty asset cover_image denied
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'Non-empty cover draft delete unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_nonempty_cover_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '23503' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 23503';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_nonempty_cover_id;
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-02', 'Active Admin Guardrails', 'Draft with asset keys in cover_image denied and record unchanged',
    v_denied AND v_count = 1,
    v_detail || ', rows=' || v_count
  );

  -- ADM-REJ-03: Unexpected cover_image key denied (fail-closed)
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'Unexpected cover key draft delete unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_unexpected_cover_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '23503' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 23503';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_unexpected_cover_id;
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-03', 'Active Admin Guardrails', 'Draft with unexpected cover_image key denied and record unchanged',
    v_denied AND v_count = 1,
    v_detail || ', rows=' || v_count
  );

  -- ADM-REJ-04: Metadata-only non-empty cover_image key denied (strict {} only)
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'Metadata-key cover draft delete unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_meta_cover_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '23503' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 23503';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_meta_cover_id;
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-04', 'Active Admin Guardrails', 'Draft with non-empty metadata-only cover_image denied and record unchanged',
    v_denied AND v_count = 1,
    v_detail || ', rows=' || v_count
  );

  -- ADM-REJ-05: Linked project_media denied
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'Linked project_media draft delete unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_media_draft_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '23503' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 23503';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT
    (SELECT count(*) FROM public.projects WHERE id = v_media_draft_id),
    (SELECT count(*) FROM public.project_media WHERE id = v_media_id AND project_id = v_media_draft_id)
  INTO v_count, v_policy_count;
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-05', 'Active Admin Guardrails', 'Draft with linked project_media denied and both records unchanged',
    v_denied AND v_count = 1 AND v_policy_count = 1,
    v_detail || ', proj=' || v_count || ', media=' || v_policy_count
  );

  -- ADM-REJ-06: Linked inquiry denied
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'Linked inquiry draft delete unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_inq_draft_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '23503' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 23503';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT
    (SELECT count(*) FROM public.projects WHERE id = v_inq_draft_id),
    (SELECT count(*) FROM public.inquiries WHERE id = v_inq_id AND project_id = v_inq_draft_id)
  INTO v_count, v_policy_count;
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-06', 'Active Admin Guardrails', 'Draft with linked inquiry denied and both records unchanged',
    v_denied AND v_count = 1 AND v_policy_count = 1,
    v_detail || ', proj=' || v_count || ', inq=' || v_policy_count
  );

  -- ADM-REJ-07: Missing UUID handled
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'Missing UUID delete unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = 'P0002' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE P0002';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-07', 'Active Admin Guardrails', 'Missing project UUID rejected cleanly with P0002',
    v_denied,
    v_detail
  );

  -- ADM-REJ-08: NULL UUID handled
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'NULL UUID delete unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(NULL::uuid);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '22023' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 22023';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-08', 'Active Admin Guardrails', 'NULL project UUID rejected cleanly with 22023',
    v_denied,
    v_detail
  );

  -- ADM-REJ-09: Direct table DELETE denied even for active administrator
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'Active admin direct DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.projects WHERE id = v_clean_draft_id;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '42501' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE 42501';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_clean_draft_id;
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-09', 'Active Admin Guardrails', 'Active administrator direct table DELETE denied and draft preserved',
    v_denied AND v_count = 1,
    v_detail || ', rows=' || v_count
  );

  -- ADM-REJ-10: Schema prevents arrays, strings, JSON null, and SQL NULL in cover_image
  v_bool := true;
  BEGIN
    UPDATE public.projects SET cover_image = '[]'::jsonb WHERE id = v_clean_draft_id;
    v_bool := false;
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  BEGIN
    UPDATE public.projects SET cover_image = '"bad"'::jsonb WHERE id = v_clean_draft_id;
    v_bool := false;
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  BEGIN
    UPDATE public.projects SET cover_image = 'null'::jsonb WHERE id = v_clean_draft_id;
    v_bool := false;
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  BEGIN
    UPDATE public.projects SET cover_image = NULL WHERE id = v_clean_draft_id;
    v_bool := false;
  EXCEPTION WHEN not_null_violation THEN
    NULL;
  END;
  PERFORM pg_temp._ksa002_rec(
    'ADM-REJ-10', 'Schema Defense', '001 table constraints reject non-object JSON and SQL NULL cover_image values',
    v_bool,
    'non_object_and_null_rejected=' || v_bool
  );

  -- --------------------------------------------------------------------------
  -- 7. Active Administrator Normal CRUD & Eligible Empty Draft Deletion
  -- --------------------------------------------------------------------------
  -- ADM-OK-01: Create & Update remain functional for active admin
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  SELECT current_user, auth.uid(), public.is_admin() INTO v_who, v_uid, v_bool;

  INSERT INTO public.projects (
    slug, title, short_description, sector, services, location, year,
    project_status, cover_image, publication_status, sort_order, updated_at
  )
  VALUES (
    'm002-crud-' || v_short_tag, 'M002 CRUD Draft', 'Created as active admin',
    'Residential', ARRAY['architectural-design'], 'Mumbai', '2026',
    'Concept', '{}'::jsonb, 'Draft', 80, now() - interval '2 days'
  )
  RETURNING id, updated_at INTO v_created_draft_id, v_ts_before;

  UPDATE public.projects
  SET title = 'M002 CRUD Draft Updated', location = 'Alibaug'
  WHERE id = v_created_draft_id
  RETURNING updated_at INTO v_ts_after;
  PERFORM pg_temp._ksa002_reset_ctx();

  PERFORM pg_temp._ksa002_rec(
    'ADM-OK-01', 'Active Admin CRUD', 'Active administrator INSERT and UPDATE remain functional',
    v_who = 'authenticated'
      AND v_uid = v_active_id
      AND v_bool = true
      AND v_created_draft_id IS NOT NULL
      AND v_ts_after > v_ts_before,
    'created_id=' || COALESCE(v_created_draft_id::text, 'NULL') || ', updated_at_advanced=' || (v_ts_after > v_ts_before)
  );

  -- ADM-OK-02: Active admin reads both Published and Draft rows
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  SELECT count(*) INTO v_count
  FROM public.projects
  WHERE id IN (v_pub_id, v_clean_draft_id, v_created_draft_id);
  PERFORM pg_temp._ksa002_reset_ctx();
  PERFORM pg_temp._ksa002_rec(
    'ADM-OK-02', 'Active Admin CRUD', 'Active administrator SELECT reads Published and Draft projects',
    v_count = 3,
    'visible_count=' || v_count
  );

  -- ADM-OK-03: Active admin deletes eligible empty Draft via RPC
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_res := public.delete_eligible_draft_project(v_clean_draft_id);
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_clean_draft_id;
  PERFORM pg_temp._ksa002_rec(
    'ADM-OK-03', 'Active Admin RPC', 'Active administrator deletes eligible empty Draft via RPC and result matches',
    (v_res->>'deleted')::boolean IS TRUE
      AND (v_res->>'id')::uuid = v_clean_draft_id
      AND v_res->>'slug' = ('m002-clean-' || v_short_tag)
      AND v_count = 0,
    'rpc_result=' || COALESCE(v_res::text, 'NULL') || ', rows_after=' || v_count
  );

  -- ADM-OK-04: Re-deleting same Draft fails closed with P0002
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_denied := false; v_detail := 'Re-delete unexpectedly succeeded';
  BEGIN
    v_res := public.delete_eligible_draft_project(v_clean_draft_id);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = 'P0002' THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE P0002';
    ELSE
      v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
    END IF;
  END;
  PERFORM pg_temp._ksa002_reset_ctx();
  PERFORM pg_temp._ksa002_rec(
    'ADM-OK-04', 'Active Admin RPC', 'Re-running RPC on already-deleted Draft rejects cleanly with P0002',
    v_denied,
    v_detail
  );

  -- ADM-OK-05: Second eligible Draft deletes cleanly without touching protected projects
  PERFORM pg_temp._ksa002_set_ctx('authenticated', v_active_id);
  v_res := public.delete_eligible_draft_project(v_created_draft_id);
  PERFORM pg_temp._ksa002_reset_ctx();
  SELECT
    (SELECT count(*) FROM public.projects WHERE id = v_created_draft_id),
    (SELECT count(*) FROM public.projects WHERE id IN (
      v_pub_id, v_nonempty_cover_id, v_unexpected_cover_id, v_meta_cover_id, v_media_draft_id, v_inq_draft_id
    ))
  INTO v_count, v_policy_count;
  PERFORM pg_temp._ksa002_rec(
    'ADM-OK-05', 'Active Admin RPC', 'Eligible CRUD Draft deletes cleanly while all 6 protected fixtures remain intact',
    (v_res->>'deleted')::boolean IS TRUE
      AND (v_res->>'id')::uuid = v_created_draft_id
      AND v_count = 0
      AND v_policy_count = 6,
    'deleted_rows_after=' || v_count || ', protected_intact=' || v_policy_count
  );
END $$;

DO $$
DECLARE
  v_expected_count constant integer := 32;
  v_total_count integer;
  v_distinct_count integer;
  v_fail_count integer;
BEGIN
  SELECT count(*), count(DISTINCT test_id), count(*) FILTER (WHERE status = 'FAIL')
  INTO v_total_count, v_distinct_count, v_fail_count
  FROM pg_temp._mig002_results;

  IF v_total_count <> v_expected_count OR v_distinct_count <> v_expected_count THEN
    RAISE EXCEPTION 'Migration 002 verification count mismatch: recorded %, distinct %, expected %.',
      v_total_count, v_distinct_count, v_expected_count;
  END IF;

  IF v_fail_count > 0 THEN
    RAISE EXCEPTION 'Migration 002 verification FAILED: % of % assertions failed (see NOTICE log).',
      v_fail_count, v_total_count;
  END IF;

  RAISE NOTICE 'Migration 002 verification SUMMARY: % / % unique assertions PASSED (0 FAIL). Rolling back transaction.',
    v_total_count, v_expected_count;
END $$;

SELECT seq, test_id, category, scenario, status, detail
FROM pg_temp._mig002_results
ORDER BY seq;

ROLLBACK;
