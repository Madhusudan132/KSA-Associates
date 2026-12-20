-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Phase 10.4.2 Hardened RLS Verification
-- Target: PostgreSQL 15+ / Supabase (South Asia - Mumbai / vztdgecraxzzlkadboxy)
-- Safety: Executes atomically inside BEGIN ... ROLLBACK with unique UUID-tagged
--         temporary fixtures. Zero test rows are committed; real admin_users
--         accounts and production records are never modified.
-- Scope:  Uses SET LOCAL ROLE + JWT claim settings to simulate database roles
--         at the PostgreSQL session layer (distinct from GoTrue HTTP JWT auth).
-- ============================================================================

BEGIN;

-- Create without pg_temp. qualification so PostgreSQL initializes pg_temp_<N>
-- lazily via InitTempTableNamespace().
CREATE TEMP TABLE _rls_results (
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

  -- GRANT ... ON SCHEMA does not resolve the "pg_temp" alias; target the resolved
  -- physical schema name (pg_temp_<N>) only if effective USAGE is ever absent.
  IF NOT has_schema_privilege('anon', v_temp_oid, 'USAGE')
     OR NOT has_schema_privilege('authenticated', v_temp_oid, 'USAGE') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated', v_temp_schema);
  END IF;
END $$;

-- SECURITY DEFINER recorder ensures test recording never fails when current role
-- is anon/authenticated and never gets swallowed by test EXCEPTION handlers.
CREATE FUNCTION pg_temp._ksa_rec(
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
  INSERT INTO pg_temp._rls_results (test_id, category, scenario, status, detail)
  VALUES (p_id, p_cat, p_scen, CASE WHEN p_ok THEN 'PASS' ELSE 'FAIL' END, COALESCE(p_det, ''));

  RAISE NOTICE '[%] % (%) - % | %',
    CASE WHEN p_ok THEN 'PASS' ELSE 'FAIL' END,
    p_id,
    p_cat,
    p_scen,
    COALESCE(p_det, '');
END;
$$;

CREATE FUNCTION pg_temp._ksa_set_ctx(p_role text, p_uid uuid)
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

CREATE FUNCTION pg_temp._ksa_reset_ctx()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END;
$$;

-- Grant EXECUTE using the resolved physical temp schema name (pg_temp_<N>)
-- and record schema + function privilege verification for anon and authenticated.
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
    'GRANT EXECUTE ON FUNCTION %I._ksa_rec(text, text, text, boolean, text) TO anon, authenticated',
    v_temp_schema
  );
  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION %I._ksa_set_ctx(text, uuid) TO anon, authenticated',
    v_temp_schema
  );
  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION %I._ksa_reset_ctx() TO anon, authenticated',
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
    AND p.proname IN ('_ksa_rec', '_ksa_set_ctx', '_ksa_reset_ctx');

  PERFORM pg_temp._ksa_rec(
    'SETUP-01', 'Temp Setup', 'Temp schema initialized and helper grants verified for anon/authenticated',
    v_temp_oid <> 0
      AND v_temp_schema ~ '^pg_temp_[0-9]+$'
      AND v_func_count = 3
      AND v_schema_ok
      AND v_exec_anon_ok
      AND v_exec_auth_ok,
    'schema=' || v_temp_schema || ', oid=' || v_temp_oid || ', helpers=' || v_func_count
      || ', usage_ok=' || v_schema_ok
      || ', exec_anon=' || v_exec_anon_ok
      || ', exec_auth=' || v_exec_auth_ok
  );
END $$;

DO $$
DECLARE
  v_run_tag text := replace(gen_random_uuid()::text, '-', '');
  v_short_tag text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);

  v_nonadmin_id uuid := gen_random_uuid();
  v_inactive_id uuid := gen_random_uuid();
  v_active_id uuid := gen_random_uuid();

  v_pub_proj_id uuid := gen_random_uuid();
  v_draft_proj_id uuid := gen_random_uuid();
  v_admin_proj_id uuid := gen_random_uuid();

  v_pub_slug text := 'rls-pub-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  v_draft_slug text := 'rls-draft-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  v_admin_slug text := 'rls-admin-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);

  v_pub_media_1 uuid := gen_random_uuid();
  v_pub_media_2 uuid := gen_random_uuid();
  v_draft_media uuid := gen_random_uuid();
  v_admin_media uuid := gen_random_uuid();

  v_inq_id uuid := gen_random_uuid();

  v_count integer;
  v_rows integer;
  v_bool boolean;
  v_denied boolean;
  v_detail text;
  v_who text;
  v_uid uuid;
  v_ts_before timestamptz;
  v_ts_after timestamptz;
  v_ordered_ids uuid[];
  v_stale_ts timestamptz := now() - interval '7 days';
  v_inq_fk_before uuid;
  v_media_before integer;
  v_pub_acl_has_exec boolean;
  v_secdef_search_ok boolean;
  v_outer_role text;
  v_restored_role text;
  v_temp_schema text;
BEGIN
  -- --------------------------------------------------------------------------
  -- 0. Verify Runtime Helper Execution Under Simulated Roles & Seed Fixtures
  -- --------------------------------------------------------------------------
  SELECT nspname INTO v_temp_schema
  FROM pg_catalog.pg_namespace
  WHERE oid = pg_my_temp_schema();

  SELECT current_user INTO v_outer_role;

  PERFORM pg_temp._ksa_set_ctx('anon', NULL);
  SELECT current_user INTO v_who;
  PERFORM pg_temp._ksa_rec(
    'SETUP-02', 'Temp Setup', 'Temporary helper functions execute under anon role',
    v_who = 'anon',
    'executed_as=' || v_who || ', temp_schema=' || COALESCE(v_temp_schema, 'NULL')
  );
  PERFORM pg_temp._ksa_reset_ctx();

  SELECT current_user INTO v_restored_role;
  PERFORM pg_temp._ksa_set_ctx('authenticated', v_nonadmin_id);
  SELECT current_user INTO v_who;
  PERFORM pg_temp._ksa_rec(
    'SETUP-03', 'Temp Setup', 'Temporary helper functions execute under authenticated role and reset restores caller role',
    v_restored_role = v_outer_role AND v_who = 'authenticated',
    'restored_role=' || v_restored_role || ', executed_as=' || v_who
  );
  PERFORM pg_temp._ksa_reset_ctx();

  INSERT INTO auth.users (id, aud, role, email, created_at, updated_at)
  VALUES
    (v_nonadmin_id, 'authenticated', 'authenticated', 'rls-nonadmin-' || v_run_tag || '@example.invalid', now(), now()),
    (v_inactive_id, 'authenticated', 'authenticated', 'rls-inactive-' || v_run_tag || '@example.invalid', now(), now()),
    (v_active_id,   'authenticated', 'authenticated', 'rls-active-'   || v_run_tag || '@example.invalid', now(), now());

  INSERT INTO public.admin_users (user_id, email, role, is_active)
  VALUES
    (v_inactive_id, 'rls-inactive-' || v_run_tag || '@example.invalid', 'admin', false),
    (v_active_id,   'rls-active-'   || v_run_tag || '@example.invalid', 'admin', true);

  INSERT INTO public.projects (
    id, slug, title, short_description, description, sector, services, location, year,
    project_status, cover_image, publication_status, sort_order, created_at, updated_at
  )
  VALUES
    (
      v_pub_proj_id, v_pub_slug, 'RLS Test Published Project', 'Public study', 'Full description',
      'Residential', ARRAY['architectural-design'], 'Mumbai', '2026', 'Completed',
      '{"url":"https://res.cloudinary.com/demo/image/upload/pub.jpg","cloudinary_resource_type":"image"}'::jsonb,
      'Published', 1, now(), now()
    ),
    (
      v_draft_proj_id, v_draft_slug, 'RLS Test Draft Project', 'Confidential draft', 'Draft text',
      'Commercial', ARRAY['interior-design'], 'Mumbai', '2026', 'Concept',
      '{"url":"https://res.cloudinary.com/demo/image/upload/draft.jpg","cloudinary_resource_type":"image"}'::jsonb,
      'Draft', 2, v_stale_ts, v_stale_ts
    );

  INSERT INTO public.project_media (
    id, project_id, type, url, thumbnail_url, poster_url,
    cloudinary_public_id, cloudinary_resource_type, alt, caption, width, height, sort_order
  )
  VALUES
    (
      v_pub_media_2, v_pub_proj_id, 'Floor Plan',
      'https://res.cloudinary.com/demo/image/upload/plan.jpg',
      'https://res.cloudinary.com/demo/image/upload/plan-t.jpg', '',
      'ksa/rls-plan', 'image', 'Ground floor plan', 'Ground plan', 1400, 960, 20
    ),
    (
      v_pub_media_1, v_pub_proj_id, 'Image',
      'https://res.cloudinary.com/demo/image/upload/hero.jpg',
      'https://res.cloudinary.com/demo/image/upload/hero-t.jpg', '',
      'ksa/rls-hero', 'image', 'Exterior plate', 'Main facade', 1600, 1000, 10
    ),
    (
      v_draft_media, v_draft_proj_id, 'Image',
      'https://res.cloudinary.com/demo/image/upload/draft-m.jpg',
      'https://res.cloudinary.com/demo/image/upload/draft-m-t.jpg', '',
      'ksa/rls-draft', 'image', 'Draft view', 'Unpublished', 1600, 1000, 10
    );

  INSERT INTO public.inquiries (
    id, name, email, phone, sector, project_id, project_title, message, status, source
  )
  VALUES (
    v_inq_id, 'RLS Test Visitor', 'visitor-' || v_run_tag || '@example.invalid', '',
    'Residential', v_pub_proj_id, 'RLS Test Published Project',
    'Temporary rollback-only inquiry verification record.', 'New', 'website'
  );

  -- ==========================================================================
  -- 1. ANONYMOUS VISITOR TESTS
  -- ==========================================================================
  PERFORM pg_temp._ksa_set_ctx('anon', NULL);

  SELECT current_user, auth.uid() INTO v_who, v_uid;
  PERFORM pg_temp._ksa_rec(
    'ANON-00', 'Anonymous', 'Effective role is anon and auth.uid() is NULL',
    v_who = 'anon' AND v_uid IS NULL,
    'current_user=' || v_who || ', auth.uid=' || COALESCE(v_uid::text, 'NULL')
  );

  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_pub_proj_id;
  PERFORM pg_temp._ksa_rec('ANON-01', 'Anonymous', 'Can read published project', v_count = 1, 'rows=' || v_count);

  SELECT array_agg(id ORDER BY sort_order ASC) INTO v_ordered_ids
  FROM public.project_media WHERE project_id = v_pub_proj_id;
  PERFORM pg_temp._ksa_rec(
    'ANON-02', 'Anonymous', 'Can read published media ordered by sort_order',
    v_ordered_ids = ARRAY[v_pub_media_1, v_pub_media_2],
    'ordered_count=' || COALESCE(array_length(v_ordered_ids, 1), 0)
  );

  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_draft_proj_id;
  PERFORM pg_temp._ksa_rec('ANON-03', 'Anonymous', 'Cannot read draft project', v_count = 0, 'rows=' || v_count);

  SELECT count(*) INTO v_count FROM public.project_media WHERE id = v_draft_media;
  PERFORM pg_temp._ksa_rec('ANON-04', 'Anonymous', 'Cannot read draft project media', v_count = 0, 'rows=' || v_count);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.projects (
      slug, title, short_description, description, sector, services, location, year,
      project_status, cover_image, publication_status, sort_order
    ) VALUES (
      'anon-deny-' || v_short_tag, 'Valid Test Title', 'Short desc', 'Description',
      'Residential', ARRAY['architectural-design'], 'Mumbai', '2026', 'Concept',
      '{"url":"https://res.cloudinary.com/demo/image/upload/v.jpg","cloudinary_resource_type":"image"}'::jsonb,
      'Published', 10
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ANON-05', 'Anonymous', 'Cannot INSERT projects', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.projects SET title = 'AnonMutated' WHERE id = v_pub_proj_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE modified ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ANON-06', 'Anonymous', 'Cannot UPDATE projects', v_denied, v_detail);

  v_denied := false; v_detail := 'DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.projects WHERE id = v_pub_proj_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized DELETE removed ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ANON-07', 'Anonymous', 'Cannot DELETE projects', v_denied, v_detail);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.project_media (
      project_id, type, url, cloudinary_public_id, cloudinary_resource_type, alt, caption, width, height, sort_order
    ) VALUES (
      v_pub_proj_id, 'Image', 'https://res.cloudinary.com/demo/image/upload/v.jpg',
      'ksa/anon-m', 'image', 'Alt text', 'Caption', 1600, 1000, 5
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ANON-08a', 'Anonymous', 'Cannot INSERT project_media', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.project_media SET caption = 'AnonMutated' WHERE id = v_pub_media_1;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE modified ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ANON-08b', 'Anonymous', 'Cannot UPDATE project_media', v_denied, v_detail);

  v_denied := false; v_detail := 'DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.project_media WHERE id = v_pub_media_1;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized DELETE removed ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ANON-08c', 'Anonymous', 'Cannot DELETE project_media', v_denied, v_detail);

  v_denied := false; v_detail := 'SELECT unexpectedly succeeded';
  BEGIN
    PERFORM count(*) FROM public.admin_users;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
  END;
  PERFORM pg_temp._ksa_rec('ANON-09', 'Anonymous', 'Cannot access admin_users', v_denied, v_detail);

  v_denied := false; v_detail := 'SELECT unexpectedly succeeded';
  BEGIN
    PERFORM count(*) FROM public.inquiries;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
  END;
  PERFORM pg_temp._ksa_rec('ANON-10a', 'Anonymous', 'Cannot SELECT inquiries', v_denied, v_detail);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.inquiries (
      name, email, phone, sector, project_id, project_title, message, status, source
    ) VALUES (
      'Valid Visitor', 'anon-' || v_short_tag || '@example.invalid', '', 'Residential',
      v_pub_proj_id, 'RLS Test Published Project',
      'Valid enquiry payload of sufficient length to pass all CHECK constraints.', 'New', 'website'
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ANON-10b', 'Anonymous', 'Cannot INSERT inquiries', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.inquiries SET status = 'Archived' WHERE id = v_inq_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE modified ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ANON-10c', 'Anonymous', 'Cannot UPDATE inquiries', v_denied, v_detail);

  v_denied := false; v_detail := 'DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.inquiries WHERE id = v_inq_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized DELETE removed ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ANON-10d', 'Anonymous', 'Cannot DELETE inquiries', v_denied, v_detail);

  PERFORM pg_temp._ksa_reset_ctx();

  -- ==========================================================================
  -- 2. AUTHENTICATED NON-ADMIN USER TESTS
  -- ==========================================================================
  PERFORM pg_temp._ksa_set_ctx('authenticated', v_nonadmin_id);

  SELECT current_user, auth.uid() INTO v_who, v_uid;
  PERFORM pg_temp._ksa_rec(
    'AUTH-00', 'Non-Admin', 'Effective role is authenticated and auth.uid() matches v_nonadmin_id',
    v_who = 'authenticated' AND v_uid = v_nonadmin_id,
    'current_user=' || v_who || ', auth.uid=' || COALESCE(v_uid::text, 'NULL')
  );

  SELECT public.is_admin() INTO v_bool;
  PERFORM pg_temp._ksa_rec('AUTH-01', 'Non-Admin', 'is_admin() returns false', v_bool = false, 'is_admin=' || COALESCE(v_bool::text, 'NULL'));

  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_pub_proj_id;
  PERFORM pg_temp._ksa_rec('AUTH-02a', 'Non-Admin', 'Can read published project', v_count = 1, 'rows=' || v_count);

  SELECT count(*) INTO v_count FROM public.project_media WHERE project_id = v_pub_proj_id;
  PERFORM pg_temp._ksa_rec('AUTH-02b', 'Non-Admin', 'Can read published media', v_count = 2, 'rows=' || v_count);

  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_draft_proj_id;
  PERFORM pg_temp._ksa_rec('AUTH-03a', 'Non-Admin', 'Cannot read draft project', v_count = 0, 'rows=' || v_count);

  SELECT count(*) INTO v_count FROM public.project_media WHERE id = v_draft_media;
  PERFORM pg_temp._ksa_rec('AUTH-03b', 'Non-Admin', 'Cannot read draft media', v_count = 0, 'rows=' || v_count);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.projects (
      slug, title, short_description, description, sector, services, location, year,
      project_status, cover_image, publication_status, sort_order
    ) VALUES (
      'nonadmin-' || v_short_tag, 'Valid Test Title', 'Short desc', 'Description',
      'Residential', ARRAY['architectural-design'], 'Mumbai', '2026', 'Concept',
      '{"url":"https://res.cloudinary.com/demo/image/upload/v.jpg","cloudinary_resource_type":"image"}'::jsonb,
      'Published', 10
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-04a', 'Non-Admin', 'Cannot INSERT projects', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.projects SET title = 'MutatedByNonAdmin' WHERE id = v_pub_proj_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE modified ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-04b', 'Non-Admin', 'Cannot UPDATE projects (0 rows affected)', v_denied, v_detail);

  v_denied := false; v_detail := 'DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.projects WHERE id = v_pub_proj_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized DELETE removed ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-04c', 'Non-Admin', 'Cannot DELETE projects (0 rows affected)', v_denied, v_detail);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.project_media (
      project_id, type, url, cloudinary_public_id, cloudinary_resource_type, alt, caption, width, height, sort_order
    ) VALUES (
      v_pub_proj_id, 'Image', 'https://res.cloudinary.com/demo/image/upload/v.jpg',
      'ksa/na-m', 'image', 'Alt text', 'Caption', 1600, 1000, 5
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-05a', 'Non-Admin', 'Cannot INSERT project_media', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.project_media SET caption = 'Mutated' WHERE id = v_pub_media_1;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE modified ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-05b', 'Non-Admin', 'Cannot UPDATE project_media (0 rows affected)', v_denied, v_detail);

  v_denied := false; v_detail := 'DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.project_media WHERE id = v_pub_media_1;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized DELETE removed ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-05c', 'Non-Admin', 'Cannot DELETE project_media (0 rows affected)', v_denied, v_detail);

  SELECT count(*) INTO v_count FROM public.admin_users;
  PERFORM pg_temp._ksa_rec('AUTH-06a', 'Non-Admin', 'Cannot view admin_users', v_count = 0, 'visible_rows=' || v_count);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.admin_users (user_id, email, role, is_active)
    VALUES (v_nonadmin_id, 'self-promote-' || v_short_tag || '@example.invalid', 'owner', true);
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-06b', 'Non-Admin', 'Cannot self-assign admin privileges', v_denied, v_detail);

  SELECT count(*) INTO v_count FROM public.inquiries WHERE id = v_inq_id;
  PERFORM pg_temp._ksa_rec('AUTH-07a', 'Non-Admin', 'Cannot read inquiries', v_count = 0, 'visible_rows=' || v_count);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.inquiries (
      name, email, phone, sector, project_id, project_title, message, status, source
    ) VALUES (
      'Valid Visitor', 'auth-' || v_short_tag || '@example.invalid', '', 'Residential',
      v_pub_proj_id, 'RLS Test Published Project',
      'Valid enquiry payload of sufficient length to pass all CHECK constraints.', 'New', 'website'
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-07b', 'Non-Admin', 'Cannot INSERT inquiries', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.inquiries SET status = 'Archived' WHERE id = v_inq_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE modified ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-07c', 'Non-Admin', 'Cannot UPDATE inquiries (0 rows affected)', v_denied, v_detail);

  v_denied := false; v_detail := 'DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.inquiries WHERE id = v_inq_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized DELETE removed ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('AUTH-07d', 'Non-Admin', 'Cannot DELETE inquiries (0 rows affected)', v_denied, v_detail);

  PERFORM pg_temp._ksa_reset_ctx();

  -- ==========================================================================
  -- 3. ACTIVE ADMINISTRATOR TESTS
  -- ==========================================================================
  PERFORM pg_temp._ksa_set_ctx('authenticated', v_active_id);

  SELECT current_user, auth.uid() INTO v_who, v_uid;
  PERFORM pg_temp._ksa_rec(
    'ADMIN-00', 'Active Admin', 'Effective role is authenticated and auth.uid() matches v_active_id',
    v_who = 'authenticated' AND v_uid = v_active_id,
    'current_user=' || v_who || ', auth.uid=' || COALESCE(v_uid::text, 'NULL')
  );

  SELECT public.is_admin() INTO v_bool;
  PERFORM pg_temp._ksa_rec('ADMIN-01', 'Active Admin', 'is_admin() returns true', v_bool = true, 'is_admin=' || COALESCE(v_bool::text, 'NULL'));

  SELECT count(*) INTO v_count FROM public.projects WHERE id IN (v_pub_proj_id, v_draft_proj_id);
  PERFORM pg_temp._ksa_rec('ADMIN-02a', 'Active Admin', 'Read both Published and Draft projects', v_count = 2, 'rows=' || v_count);

  SELECT count(*) INTO v_count FROM public.project_media WHERE id IN (v_pub_media_1, v_draft_media);
  PERFORM pg_temp._ksa_rec('ADMIN-02b', 'Active Admin', 'Read Published and Draft media', v_count = 2, 'rows=' || v_count);

  INSERT INTO public.projects (
    id, slug, title, short_description, description, sector, services, location, year,
    project_status, cover_image, publication_status, sort_order
  ) VALUES (
    v_admin_proj_id, v_admin_slug, 'RLS Admin Created Study', 'Admin study', 'Detailed body',
    'Commercial', ARRAY['interior-design'], 'Mumbai', '2026', 'Design Development',
    '{"url":"https://res.cloudinary.com/demo/image/upload/adm.jpg","cloudinary_resource_type":"image"}'::jsonb,
    'Draft', 5
  );
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM pg_temp._ksa_rec('ADMIN-03a', 'Active Admin', 'Can INSERT project', v_rows = 1, 'inserted_rows=' || v_rows);

  UPDATE public.projects SET publication_status = 'Published', title = 'RLS Admin Updated Study' WHERE id = v_admin_proj_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM pg_temp._ksa_rec('ADMIN-03b', 'Active Admin', 'Can UPDATE project', v_rows = 1, 'updated_rows=' || v_rows);

  INSERT INTO public.project_media (
    id, project_id, type, url, cloudinary_public_id, cloudinary_resource_type, alt, caption, width, height, sort_order
  ) VALUES (
    v_admin_media, v_admin_proj_id, 'Architectural Drawing',
    'https://res.cloudinary.com/demo/image/upload/sec.jpg', 'ksa/sec-1', 'image',
    'Section drawing', 'Section plate', 1400, 880, 1
  );
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM pg_temp._ksa_rec('ADMIN-04a', 'Active Admin', 'Can INSERT project_media with Cloudinary metadata', v_rows = 1, 'inserted_rows=' || v_rows);

  UPDATE public.project_media SET caption = 'Updated section drawing' WHERE id = v_admin_media;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM pg_temp._ksa_rec('ADMIN-04b', 'Active Admin', 'Can UPDATE project_media', v_rows = 1, 'updated_rows=' || v_rows);

  DELETE FROM public.project_media WHERE id = v_admin_media;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM pg_temp._ksa_rec('ADMIN-04c', 'Active Admin', 'Can DELETE project_media', v_rows = 1, 'deleted_rows=' || v_rows);

  DELETE FROM public.projects WHERE id = v_admin_proj_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM pg_temp._ksa_rec('ADMIN-03c', 'Active Admin', 'Can DELETE project', v_rows = 1, 'deleted_rows=' || v_rows);

  SELECT count(*) INTO v_count FROM public.inquiries WHERE id = v_inq_id;
  PERFORM pg_temp._ksa_rec('ADMIN-05a', 'Active Admin', 'Can SELECT inquiries', v_count = 1, 'rows=' || v_count);

  UPDATE public.inquiries SET status = 'Reviewed' WHERE id = v_inq_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM pg_temp._ksa_rec('ADMIN-05b', 'Active Admin', 'Can UPDATE inquiry status', v_rows = 1, 'updated_rows=' || v_rows);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.inquiries (
      name, email, phone, sector, project_id, project_title, message, status, source
    ) VALUES (
      'Valid Visitor', 'admin-inq-' || v_short_tag || '@example.invalid', '', 'Residential',
      v_pub_proj_id, 'RLS Test Published Project',
      'Valid enquiry payload of sufficient length to pass all CHECK constraints.', 'New', 'website'
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ADMIN-05c', 'Active Admin', 'Inquiries INSERT remains disabled', v_denied, v_detail);

  DELETE FROM public.inquiries WHERE id = v_inq_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM pg_temp._ksa_rec('ADMIN-05d', 'Active Admin', 'Can DELETE inquiry', v_rows = 1, 'deleted_rows=' || v_rows);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.admin_users SET role = 'owner' WHERE user_id = v_active_id;
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ADMIN-06a', 'Active Admin', 'Cannot self-escalate role in admin_users', v_denied, v_detail);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.admin_users (user_id, email, role, is_active)
    VALUES (v_nonadmin_id, 'admin-add-' || v_short_tag || '@example.invalid', 'admin', true);
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('ADMIN-06b', 'Active Admin', 'Cannot insert into admin_users via API', v_denied, v_detail);

  PERFORM pg_temp._ksa_reset_ctx();

  -- Re-seed inquiry with explicit FK reference to v_pub_proj_id for Inactive Admin & ON DELETE SET NULL checks
  INSERT INTO public.inquiries (
    id, name, email, phone, sector, project_id, project_title, message, status, source
  )
  VALUES (
    v_inq_id, 'RLS Test Visitor 2', 'visitor2-' || v_run_tag || '@example.invalid', '',
    'Residential', v_pub_proj_id, 'RLS Test Published Project',
    'Inactive admin denial and ON DELETE SET NULL verification.', 'New', 'website'
  );

  -- ==========================================================================
  -- 4. INACTIVE ADMINISTRATOR TESTS (COMPLETE COVERAGE)
  -- ==========================================================================
  PERFORM pg_temp._ksa_set_ctx('authenticated', v_inactive_id);

  SELECT current_user, auth.uid() INTO v_who, v_uid;
  PERFORM pg_temp._ksa_rec(
    'INACT-00', 'Inactive Admin', 'Effective role is authenticated and auth.uid() matches v_inactive_id',
    v_who = 'authenticated' AND v_uid = v_inactive_id,
    'current_user=' || v_who || ', auth.uid=' || COALESCE(v_uid::text, 'NULL')
  );

  SELECT public.is_admin() INTO v_bool;
  PERFORM pg_temp._ksa_rec('INACT-01', 'Inactive Admin', 'is_admin() returns false', v_bool = false, 'is_admin=' || COALESCE(v_bool::text, 'NULL'));

  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_draft_proj_id;
  PERFORM pg_temp._ksa_rec('INACT-02a', 'Inactive Admin', 'Cannot read draft project', v_count = 0, 'rows=' || v_count);

  SELECT count(*) INTO v_count FROM public.project_media WHERE project_id = v_pub_proj_id;
  PERFORM pg_temp._ksa_rec('INACT-02b', 'Inactive Admin', 'Can read published project media', v_count = 2, 'rows=' || v_count);

  SELECT count(*) INTO v_count FROM public.projects WHERE id = v_pub_proj_id;
  PERFORM pg_temp._ksa_rec('INACT-02c', 'Inactive Admin', 'Retains public read of published project', v_count = 1, 'rows=' || v_count);

  SELECT count(*) INTO v_count FROM public.project_media WHERE id = v_draft_media;
  PERFORM pg_temp._ksa_rec('INACT-02d', 'Inactive Admin', 'Cannot read draft media', v_count = 0, 'rows=' || v_count);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.projects (
      slug, title, short_description, description, sector, services, location, year,
      project_status, cover_image, publication_status, sort_order
    ) VALUES (
      'inact-' || v_short_tag, 'Valid Test Title', 'Short desc', 'Description',
      'Residential', ARRAY['architectural-design'], 'Mumbai', '2026', 'Concept',
      '{"url":"https://res.cloudinary.com/demo/image/upload/v.jpg","cloudinary_resource_type":"image"}'::jsonb,
      'Draft', 10
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-03a', 'Inactive Admin', 'Cannot INSERT projects', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.projects SET title = 'InactiveEdit' WHERE id = v_pub_proj_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE modified ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-03b', 'Inactive Admin', 'Cannot UPDATE projects (0 rows affected)', v_denied, v_detail);

  v_denied := false; v_detail := 'DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.projects WHERE id = v_pub_proj_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized DELETE removed ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-03c', 'Inactive Admin', 'Cannot DELETE projects (0 rows affected)', v_denied, v_detail);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.project_media (
      project_id, type, url, cloudinary_public_id, cloudinary_resource_type, alt, caption, width, height, sort_order
    ) VALUES (
      v_pub_proj_id, 'Image', 'https://res.cloudinary.com/demo/image/upload/v.jpg',
      'ksa/inact-m', 'image', 'Alt text', 'Caption', 1600, 1000, 5
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-03d', 'Inactive Admin', 'Cannot INSERT project_media', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.project_media SET caption = 'InactiveMediaEdit' WHERE id = v_pub_media_1;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE modified ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-03e', 'Inactive Admin', 'Cannot UPDATE project_media (0 rows affected)', v_denied, v_detail);

  v_denied := false; v_detail := 'DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.project_media WHERE id = v_pub_media_1;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized DELETE removed ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-03f', 'Inactive Admin', 'Cannot DELETE project_media (0 rows affected)', v_denied, v_detail);

  SELECT count(*) INTO v_count FROM public.inquiries WHERE id = v_inq_id;
  PERFORM pg_temp._ksa_rec('INACT-04a', 'Inactive Admin', 'Cannot read inquiries', v_count = 0, 'rows=' || v_count);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.inquiries SET status = 'Archived' WHERE id = v_inq_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE modified ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-04b', 'Inactive Admin', 'Cannot UPDATE inquiries (0 rows affected)', v_denied, v_detail);

  v_denied := false; v_detail := 'DELETE unexpectedly succeeded';
  BEGIN
    DELETE FROM public.inquiries WHERE id = v_inq_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      v_denied := true; v_detail := 'affected_rows=0';
    ELSE
      RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized DELETE removed ' || v_rows || ' row(s)';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-04c', 'Inactive Admin', 'Cannot DELETE inquiries (0 rows affected)', v_denied, v_detail);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.inquiries (
      name, email, phone, sector, project_id, project_title, message, status, source
    ) VALUES (
      'Valid Visitor', 'inact-inq-' || v_short_tag || '@example.invalid', '', 'Residential',
      v_pub_proj_id, 'RLS Test Published Project',
      'Valid enquiry payload of sufficient length to pass all CHECK constraints.', 'New', 'website'
    );
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-04d', 'Inactive Admin', 'Cannot INSERT inquiries', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.admin_users SET is_active = true WHERE user_id = v_inactive_id;
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-05a', 'Inactive Admin', 'Cannot reactivate self in admin_users', v_denied, v_detail);

  v_denied := false; v_detail := 'UPDATE unexpectedly succeeded';
  BEGIN
    UPDATE public.admin_users SET role = 'owner' WHERE user_id = v_inactive_id;
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized UPDATE succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-05b', 'Inactive Admin', 'Cannot promote self to owner in admin_users', v_denied, v_detail);

  v_denied := false; v_detail := 'INSERT unexpectedly succeeded';
  BEGIN
    INSERT INTO public.admin_users (user_id, email, role, is_active)
    VALUES (v_nonadmin_id, 'inact-add-' || v_short_tag || '@example.invalid', 'admin', true);
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'Unauthorized INSERT succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
    WHEN SQLSTATE 'P9999' THEN
      v_denied := false; v_detail := SQLERRM;
    WHEN OTHERS THEN
      v_denied := false; v_detail := 'Unexpected SQLSTATE ' || SQLSTATE || ': ' || SQLERRM;
  END;
  PERFORM pg_temp._ksa_rec('INACT-05c', 'Inactive Admin', 'Cannot insert admin_users records', v_denied, v_detail);

  PERFORM pg_temp._ksa_reset_ctx();

  -- ==========================================================================
  -- 5. DATABASE INTEGRITY, CONSTRAINTS, TRIGGERS, EFFECTIVE GRANTS & ACLS
  -- ==========================================================================
  v_denied := false; v_detail := 'Duplicate slug unexpectedly allowed';
  BEGIN
    INSERT INTO public.projects (slug, title) VALUES (v_pub_slug, 'Duplicate Slug');
  EXCEPTION WHEN unique_violation THEN
    v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
  END;
  PERFORM pg_temp._ksa_rec('INT-01', 'Integrity', 'Unique slug constraint enforced', v_denied, v_detail);

  v_denied := false; v_detail := 'Orphan media unexpectedly allowed';
  BEGIN
    INSERT INTO public.project_media (project_id, type, url)
    VALUES (gen_random_uuid(), 'Image', 'https://res.cloudinary.com/demo/image/upload/orphan.jpg');
  EXCEPTION WHEN foreign_key_violation THEN
    v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
  END;
  PERFORM pg_temp._ksa_rec('INT-02a', 'Integrity', 'Foreign key project_id enforced', v_denied, v_detail);

  -- Verify pre-delete links exist before deleting v_pub_proj_id
  SELECT project_id INTO v_inq_fk_before FROM public.inquiries WHERE id = v_inq_id;
  SELECT count(*) INTO v_media_before FROM public.project_media WHERE project_id = v_pub_proj_id;

  DELETE FROM public.projects WHERE id = v_pub_proj_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  SELECT count(*) INTO v_count FROM public.project_media WHERE project_id = v_pub_proj_id;

  PERFORM pg_temp._ksa_rec(
    'INT-02b', 'Integrity', 'ON DELETE CASCADE (media) & ON DELETE SET NULL (inquiries)',
    v_inq_fk_before = v_pub_proj_id
      AND v_media_before = 2
      AND v_rows = 1
      AND v_count = 0
      AND EXISTS (SELECT 1 FROM public.inquiries WHERE id = v_inq_id AND project_id IS NULL),
    'inq_fk_before=' || COALESCE(v_inq_fk_before::text, 'NULL')
      || ', media_before=' || v_media_before
      || ', deleted_proj=' || v_rows
      || ', media_after=' || v_count
  );

  v_denied := false; v_detail := 'Invalid publication_status unexpectedly allowed';
  BEGIN
    INSERT INTO public.projects (slug, title, publication_status)
    VALUES ('bad-status-' || v_short_tag, 'Invalid Status', 'Archived');
  EXCEPTION WHEN check_violation THEN
    v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
  END;
  PERFORM pg_temp._ksa_rec('INT-03a', 'Integrity', 'publication_status CHECK constraint enforced', v_denied, v_detail);

  v_denied := false; v_detail := 'Invalid cloudinary_resource_type unexpectedly allowed';
  BEGIN
    INSERT INTO public.project_media (project_id, type, url, cloudinary_resource_type)
    VALUES (v_draft_proj_id, 'Image', 'https://res.cloudinary.com/demo/image/upload/x.jpg', 'executable');
  EXCEPTION WHEN check_violation THEN
    v_denied := true; v_detail := 'Rejected with SQLSTATE ' || SQLSTATE;
  END;
  PERFORM pg_temp._ksa_rec('INT-03b', 'Integrity', 'cloudinary_resource_type CHECK constraint enforced', v_denied, v_detail);

  -- Stale timestamp (-7 days) was inserted on v_draft_proj_id; verify set_updated_at() replaces with now()
  SELECT updated_at INTO v_ts_before FROM public.projects WHERE id = v_draft_proj_id;
  UPDATE public.projects SET title = 'RLS Trigger Advance Check' WHERE id = v_draft_proj_id;
  SELECT updated_at INTO v_ts_after FROM public.projects WHERE id = v_draft_proj_id;
  PERFORM pg_temp._ksa_rec(
    'INT-04', 'Integrity', 'set_updated_at() trigger replaces stale updated_at with now()',
    v_ts_before = v_stale_ts AND v_ts_after = now() AND v_ts_after > v_ts_before,
    'before=' || v_ts_before || ', after=' || v_ts_after
  );

  -- Effective table & column privileges (direct + inherited roles)
  PERFORM pg_temp._ksa_rec(
    'INT-05a', 'Effective Privileges', 'anon effective table privileges strictly read-only on Published portfolio',
    NOT has_table_privilege('anon', 'public.admin_users', 'SELECT')
      AND NOT has_table_privilege('anon', 'public.admin_users', 'INSERT')
      AND NOT has_table_privilege('anon', 'public.admin_users', 'UPDATE')
      AND NOT has_table_privilege('anon', 'public.admin_users', 'DELETE')
      AND NOT has_table_privilege('anon', 'public.inquiries', 'SELECT')
      AND NOT has_table_privilege('anon', 'public.inquiries', 'INSERT')
      AND NOT has_table_privilege('anon', 'public.inquiries', 'UPDATE')
      AND NOT has_table_privilege('anon', 'public.inquiries', 'DELETE')
      AND has_table_privilege('anon', 'public.projects', 'SELECT')
      AND NOT has_table_privilege('anon', 'public.projects', 'INSERT')
      AND NOT has_table_privilege('anon', 'public.projects', 'UPDATE')
      AND NOT has_table_privilege('anon', 'public.projects', 'DELETE')
      AND has_table_privilege('anon', 'public.project_media', 'SELECT')
      AND NOT has_table_privilege('anon', 'public.project_media', 'INSERT')
      AND NOT has_table_privilege('anon', 'public.project_media', 'UPDATE')
      AND NOT has_table_privilege('anon', 'public.project_media', 'DELETE'),
    'checked all 4 tables across SELECT/INSERT/UPDATE/DELETE'
  );

  PERFORM pg_temp._ksa_rec(
    'INT-05b', 'Effective Privileges', 'authenticated effective privileges forbid admin_users writes & inquiries INSERT',
    has_table_privilege('authenticated', 'public.admin_users', 'SELECT')
      AND NOT has_table_privilege('authenticated', 'public.admin_users', 'INSERT')
      AND NOT has_table_privilege('authenticated', 'public.admin_users', 'UPDATE')
      AND NOT has_table_privilege('authenticated', 'public.admin_users', 'DELETE')
      AND NOT has_column_privilege('authenticated', 'public.admin_users', 'role', 'UPDATE')
      AND NOT has_column_privilege('authenticated', 'public.admin_users', 'is_active', 'UPDATE')
      AND NOT has_table_privilege('authenticated', 'public.inquiries', 'INSERT')
      AND has_column_privilege('authenticated', 'public.projects', 'publication_status', 'SELECT'),
    'verified table + sensitive column privileges for authenticated'
  );

  -- Inspect public.is_admin() catalog ACL (including PUBLIC pseudo-role OID 0 and default ACL), signature & search_path
  SELECT
    count(*),
    bool_and(prosecdef),
    bool_and(
      proconfig IS NOT NULL
      AND 'search_path=pg_catalog, public' = ANY(proconfig)
      AND pg_get_function_identity_arguments(p.oid) = ''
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
  INTO v_count, v_bool, v_secdef_search_ok, v_pub_acl_has_exec
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'is_admin';

  PERFORM pg_temp._ksa_rec(
    'INT-06', 'Function ACL',
    'Single parameterless SECURITY DEFINER is_admin() with restricted search_path and no PUBLIC/anon EXECUTE',
    v_count = 1
      AND v_bool = true
      AND v_secdef_search_ok = true
      AND v_pub_acl_has_exec = false
      AND NOT has_function_privilege('anon', 'public.is_admin()', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.is_admin()', 'EXECUTE'),
    'overloads=' || v_count
      || ', secdef=' || COALESCE(v_bool::text, 'false')
      || ', search_path_ok=' || COALESCE(v_secdef_search_ok::text, 'false')
      || ', public_exec=' || v_pub_acl_has_exec
  );
END $$;

DO $$
DECLARE
  v_expected_count constant integer := 81;
  v_total_count integer;
  v_distinct_count integer;
  v_fail_count integer;
BEGIN
  SELECT count(*), count(DISTINCT test_id), count(*) FILTER (WHERE status = 'FAIL')
  INTO v_total_count, v_distinct_count, v_fail_count
  FROM pg_temp._rls_results;

  IF v_total_count <> v_expected_count OR v_distinct_count <> v_expected_count THEN
    RAISE EXCEPTION 'RLS verification count mismatch: recorded %, distinct %, expected %.',
      v_total_count, v_distinct_count, v_expected_count;
  END IF;

  IF v_fail_count > 0 THEN
    RAISE EXCEPTION 'RLS verification FAILED: % of % checks failed (see NOTICE log).',
      v_fail_count, v_total_count;
  END IF;

  RAISE NOTICE 'RLS verification SUMMARY: % / % unique checks PASSED (0 FAIL). Rolling back transaction.',
    v_total_count, v_expected_count;
END $$;

-- Displays full PASS/FAIL matrix in CLI tools; in Supabase SQL Editor check Messages tab too.
SELECT seq, test_id, category, scenario, status, detail
FROM pg_temp._rls_results
ORDER BY seq;

ROLLBACK;
