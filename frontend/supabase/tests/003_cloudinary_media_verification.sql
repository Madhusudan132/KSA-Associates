-- ============================================================================
-- Phase 12.2 Migration 003 Verification Suite (Rollback-Safe)
-- ============================================================================

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TEMP TABLE _m003_results (
  seq integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  test_id text NOT NULL UNIQUE,
  passed boolean NOT NULL,
  detail text NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
  v_schema text;
  v_admin_uid uuid;
  v_admin_email text;
  v_non_admin_uid uuid := gen_random_uuid();
  v_proj_id uuid := gen_random_uuid();
  v_img1_id uuid := gen_random_uuid();
  v_img2_id uuid := gen_random_uuid();
  v_vid_id uuid := gen_random_uuid();
  v_cover_res jsonb;
  v_reorder_res jsonb;
  v_cnt integer;
  v_order1 integer;
  v_order2 integer;
  v_err text;
BEGIN
  SELECT nspname INTO v_schema FROM pg_namespace WHERE oid = pg_my_temp_schema();
  IF v_schema IS NULL THEN
    RAISE EXCEPTION 'Temporary schema was not initialized.';
  END IF;

  SELECT user_id, email INTO v_admin_uid, v_admin_email
  FROM public.admin_users
  WHERE is_active = true
  ORDER BY created_at
  LIMIT 1;

  IF v_admin_uid IS NULL THEN
    RAISE EXCEPTION 'Active administrator row required for test.';
  END IF;

  -- Check columns & unique indexes
  SELECT COUNT(*) INTO v_cnt
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'project_media'
    AND column_name IN (
      'cloudinary_asset_id', 'cloudinary_delivery_type', 'cloudinary_version',
      'cloudinary_format', 'file_size_bytes', 'duration_seconds'
    );
  INSERT INTO _m003_results (test_id, passed, detail)
  VALUES ('M003-01_COLUMNS', v_cnt = 6, format('Found %s/6 new columns on project_media', v_cnt));

  SELECT COUNT(*) INTO v_cnt
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename = 'project_media'
    AND indexname IN ('uq_project_media_cloudinary_public_id', 'uq_project_media_cloudinary_asset_id');
  INSERT INTO _m003_results (test_id, passed, detail)
  VALUES ('M003-02_UNIQUE_INDEXES', v_cnt = 2, format('Found %s/2 unique Cloudinary indexes', v_cnt));

  -- Check anon cannot execute RPCs
  INSERT INTO _m003_results (test_id, passed, detail)
  VALUES (
    'M003-03_ANON_EXEC_DENIED',
    (NOT has_function_privilege('anon', 'public.set_project_cover_media(uuid, uuid)', 'EXECUTE'))
      AND (NOT has_function_privilege('anon', 'public.reorder_project_media(uuid, uuid[])', 'EXECUTE')),
    'anon EXECUTE revoked on both RPCs'
  );

  -- Insert isolated temporary project + media as postgres before role simulation
  INSERT INTO public.projects (id, slug, title, sector, publication_status)
  VALUES (v_proj_id, 'tmp-m003-' || replace(v_proj_id::text, '-', ''), 'Tmp M003 Project', 'Residential', 'Draft');

  INSERT INTO public.project_media (
    id, project_id, type, url, thumbnail_url, cloudinary_asset_id, cloudinary_public_id,
    cloudinary_resource_type, cloudinary_delivery_type, cloudinary_version, cloudinary_format,
    file_size_bytes, width, height, sort_order
  ) VALUES
    (v_img1_id, v_proj_id, 'Architectural Drawing', 'https://res.cloudinary.com/psau0jgt/image/authenticated/v1/tmp1.webp', 'https://res.cloudinary.com/psau0jgt/image/authenticated/v1/tmp1.webp', 'asset_' || replace(v_img1_id::text, '-', ''), 'ksa/projects/' || v_proj_id::text || '/tmp1', 'image', 'authenticated', 1, 'webp', 120000, 1600, 1067, 1),
    (v_img2_id, v_proj_id, '3D Render', 'https://res.cloudinary.com/psau0jgt/image/authenticated/v1/tmp2.webp', 'https://res.cloudinary.com/psau0jgt/image/authenticated/v1/tmp2.webp', 'asset_' || replace(v_img2_id::text, '-', ''), 'ksa/projects/' || v_proj_id::text || '/tmp2', 'image', 'authenticated', 1, 'webp', 150000, 1600, 1067, 2),
    (v_vid_id, v_proj_id, 'Video', 'https://res.cloudinary.com/psau0jgt/video/authenticated/v1/tmp3.mp4', '', 'asset_' || replace(v_vid_id::text, '-', ''), 'ksa/projects/' || v_proj_id::text || '/tmp3', 'video', 'authenticated', 1, 'mp4', 950000, 1920, 1080, 3);

  -- Duplicate cloudinary_public_id rejected
  BEGIN
    INSERT INTO public.project_media (id, project_id, type, url, cloudinary_public_id)
    VALUES (gen_random_uuid(), v_proj_id, 'Image', 'https://res.cloudinary.com/psau0jgt/image/authenticated/v1/dup.webp', 'ksa/projects/' || v_proj_id::text || '/tmp1');
    INSERT INTO _m003_results (test_id, passed, detail) VALUES ('M003-04_DUP_PUBLIC_ID', false, 'Duplicate public_id unexpectedly allowed');
  EXCEPTION WHEN unique_violation THEN
    INSERT INTO _m003_results (test_id, passed, detail) VALUES ('M003-04_DUP_PUBLIC_ID', true, 'Duplicate public_id rejected (23505)');
  END;

  -- Simulate authenticated non-admin calling RPCs
  EXECUTE format('SET LOCAL request.jwt.claims = %L', json_build_object('sub', v_non_admin_uid::text, 'role', 'authenticated')::text);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.set_project_cover_media(v_proj_id, v_img1_id);
    RESET ROLE;
    INSERT INTO _m003_results (test_id, passed, detail) VALUES ('M003-05_NONADMIN_COVER_DENIED', false, 'Non-admin set cover succeeded');
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    INSERT INTO _m003_results (test_id, passed, detail) VALUES ('M003-05_NONADMIN_COVER_DENIED', true, 'Non-admin set cover rejected (42501)');
  END;

  EXECUTE format('SET LOCAL request.jwt.claims = %L', json_build_object('sub', v_non_admin_uid::text, 'role', 'authenticated')::text);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.reorder_project_media(v_proj_id, ARRAY[v_img2_id, v_img1_id, v_vid_id]);
    RESET ROLE;
    INSERT INTO _m003_results (test_id, passed, detail) VALUES ('M003-06_NONADMIN_REORDER_DENIED', false, 'Non-admin reorder succeeded');
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    INSERT INTO _m003_results (test_id, passed, detail) VALUES ('M003-06_NONADMIN_REORDER_DENIED', true, 'Non-admin reorder rejected (42501)');
  END;

  -- Simulate active admin calling RPCs
  EXECUTE format('SET LOCAL request.jwt.claims = %L', json_build_object('sub', v_admin_uid::text, 'email', v_admin_email, 'role', 'authenticated')::text);
  SET LOCAL ROLE authenticated;

  -- Video cannot be set as cover
  BEGIN
    PERFORM public.set_project_cover_media(v_proj_id, v_vid_id);
    RESET ROLE;
    INSERT INTO _m003_results (test_id, passed, detail) VALUES ('M003-07_VIDEO_COVER_REJECTED', false, 'Video cover unexpectedly allowed');
  EXCEPTION WHEN invalid_parameter_value THEN
    RESET ROLE;
    INSERT INTO _m003_results (test_id, passed, detail) VALUES ('M003-07_VIDEO_COVER_REJECTED', true, 'Video cover rejected (22023)');
  END;

  -- Active admin sets valid image cover
  EXECUTE format('SET LOCAL request.jwt.claims = %L', json_build_object('sub', v_admin_uid::text, 'email', v_admin_email, 'role', 'authenticated')::text);
  SET LOCAL ROLE authenticated;
  v_cover_res := public.set_project_cover_media(v_proj_id, v_img2_id);
  v_reorder_res := public.reorder_project_media(v_proj_id, ARRAY[v_img2_id, v_vid_id, v_img1_id]);
  RESET ROLE;

  INSERT INTO _m003_results (test_id, passed, detail)
  VALUES (
    'M003-08_ADMIN_SET_COVER',
    (v_cover_res->>'cleared') = 'false' AND (v_cover_res->'coverImage'->>'source_media_id') = v_img2_id::text,
    'Admin cover selection persisted atomically'
  );

  SELECT sort_order INTO v_order1 FROM public.project_media WHERE id = v_img2_id;
  SELECT sort_order INTO v_order2 FROM public.project_media WHERE id = v_img1_id;
  INSERT INTO _m003_results (test_id, passed, detail)
  VALUES (
    'M003-09_ADMIN_REORDER',
    v_order1 = 1 AND v_order2 = 3 AND (v_reorder_res->>'count')::integer = 3,
    format('Admin reorder persisted (img2=%s, img1=%s)', v_order1, v_order2)
  );
END
$$;

SELECT seq, test_id, passed, detail FROM _m003_results ORDER BY seq;
SELECT count(*) AS total_tests, count(*) FILTER (WHERE passed) AS passed_tests, count(*) FILTER (WHERE NOT passed) AS failed_tests FROM _m003_results;

ROLLBACK;
