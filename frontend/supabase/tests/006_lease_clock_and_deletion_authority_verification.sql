-- ============================================================================
-- Phase 12.6.6 Migration 006 Verification Suite (Transactional / Zero Mutation)
-- Execute manually in Supabase SQL Editor AFTER applying
-- 006_lease_clock_and_deletion_authority.sql. Ends in ROLLBACK.
-- ============================================================================

BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
DECLARE
  v_admin_id uuid;
  v_non_admin_id uuid := gen_random_uuid();
  v_proj_id uuid := gen_random_uuid();
  v_proj2_id uuid := gen_random_uuid();
  v_media_id uuid := gen_random_uuid();
  v_media2_id uuid := gen_random_uuid();
  v_op_pub uuid := gen_random_uuid();
  v_op_pub2 uuid := gen_random_uuid();
  v_op_del uuid := gen_random_uuid();
  v_op_del2 uuid := gen_random_uuid();
  v_worker1 uuid := gen_random_uuid();
  v_worker2 uuid := gen_random_uuid();
  v_txn_start timestamptz := now();
  v_res jsonb;
  v_claim jsonb;
  v_err_caught text;
  v_rem integer;
BEGIN
  SELECT user_id INTO v_admin_id
  FROM public.admin_users
  WHERE is_active = true
  LIMIT 1;

  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'No active administrator found in public.admin_users.';
  END IF;

  -- 1. SEC-01/02/03/07/09 ACL Verification: trusted backend RPCs MUST be revoked from PUBLIC/anon/authenticated and granted ONLY to service_role!
  IF has_table_privilege('authenticated', 'public.deletion_authority_tx_tokens', 'SELECT')
     OR has_table_privilege('authenticated', 'public.deletion_authority_tx_tokens', 'INSERT')
     OR has_table_privilege('authenticated', 'public.internal_workflow_tx_tokens', 'SELECT')
     OR has_table_privilege('authenticated', 'public.internal_workflow_tx_tokens', 'INSERT')
     OR has_table_privilege('authenticated', 'public.cms_maintenance_state', 'INSERT')
     OR has_table_privilege('authenticated', 'public.cms_maintenance_state', 'UPDATE')
     OR has_function_privilege('authenticated', 'public.complete_project_publication_op(uuid,uuid,text,text,text,bigint,jsonb,jsonb,jsonb,text,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.set_cms_mutation_maintenance(boolean,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.complete_project_deletion_recovery(uuid,boolean,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.complete_project_deletion_op(uuid,uuid,jsonb,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.claim_deleted_project_tombstones_for_sweep(uuid,uuid,boolean,integer,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.reconcile_deleted_project_tombstone(uuid,uuid,boolean,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.reserve_project_upload_authorization(uuid,text,text,text,text,bigint,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.mark_project_upload_registered(uuid,text,text,uuid,text,bigint,text,text,uuid)', 'EXECUTE')
     OR to_regprocedure('public.mark_project_upload_registered(uuid,text,text,uuid)') IS NOT NULL
     OR NOT has_function_privilege('service_role', 'public.mark_project_upload_registered(uuid,text,text,uuid,text,bigint,text,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.complete_project_publication_op(uuid,uuid,text,text,text,bigint,jsonb,jsonb,jsonb,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.set_cms_mutation_maintenance(boolean,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.complete_project_deletion_recovery(uuid,boolean,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.complete_project_deletion_op(uuid,uuid,jsonb,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.reconcile_deleted_project_tombstone(uuid,uuid,boolean,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Trusted service_role ACL boundary is misconfigured on Migration 006 RPCs.';
  END IF;

  -- Insert test media fixture via trusted service_role (direct authenticated media insert is blocked by SEC-08)
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  INSERT INTO public.projects (id, slug, title, sector, publication_status)
  VALUES (v_proj_id, 'tmp-mig006-clock-' || substr(v_proj_id::text, 1, 8), 'Mig 006 Study', 'Residential', 'Draft');

  -- Insert test media fixture as session owner (direct client inserts are blocked by SEC-08;
  -- automatic API grants are disabled so service_role uses SECURITY DEFINER RPCs instead).
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);

  INSERT INTO public.project_media (
    id, project_id, type, url, cloudinary_asset_id, cloudinary_public_id, draft_cloudinary_public_id,
    cloudinary_resource_type, cloudinary_delivery_type, cloudinary_version, cloudinary_format
  )
  VALUES (
    v_media_id, v_proj_id, 'Image',
    'https://res.cloudinary.com/psau0jgt/image/authenticated/v1/ksa/projects/' || v_proj_id::text || '/draft/p1.webp',
    'asset-fixed-' || substr(v_media_id::text, 1, 8),
    'ksa/projects/' || v_proj_id::text || '/draft/p1',
    'ksa/projects/' || v_proj_id::text || '/draft/p1',
    'image', 'authenticated', 1, 'webp'
  );

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  -- SEC-08: Direct client workflow/media bypasses MUST be rejected with 42501; safe editorial edits MUST succeed
  v_err_caught := '';
  BEGIN
    INSERT INTO public.projects (id, slug, title, sector, publication_status)
    VALUES (gen_random_uuid(), 'tmp-direct-pub-' || substr(v_proj_id::text, 1, 6), 'Bypass', 'Residential', 'Published');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-08: Direct Published project insert was not blocked!'; END IF;

  v_err_caught := '';
  BEGIN
    UPDATE public.projects SET publication_status = 'Published' WHERE id = v_proj_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-08: Direct publication_status update was not blocked!'; END IF;

  v_err_caught := '';
  BEGIN
    UPDATE public.projects SET cover_image = '{"url":"https://evil.example/x.jpg"}'::jsonb WHERE id = v_proj_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-08: Direct cover_image update was not blocked!'; END IF;

  v_err_caught := '';
  BEGIN
    INSERT INTO public.project_media (id, project_id, type, url)
    VALUES (gen_random_uuid(), v_proj_id, 'Image', 'https://evil.example/x.jpg');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-08: Direct project_media insert was not blocked!'; END IF;

  v_err_caught := '';
  BEGIN
    UPDATE public.project_media SET url = 'https://evil.example/x.jpg' WHERE id = v_media_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-08: Direct project_media url update was not blocked!'; END IF;

  v_err_caught := '';
  BEGIN
    DELETE FROM public.project_media WHERE id = v_media_id;
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-08: Direct project_media delete was not blocked!'; END IF;

  -- Legitimate editorial metadata updates MUST still work cleanly for authenticated admins
  UPDATE public.projects SET title = 'Mig 006 Editorial Study' WHERE id = v_proj_id;
  UPDATE public.project_media SET alt = 'Architectural courtyard view', caption = 'South elevation' WHERE id = v_media_id;

  -- 2. SEC-01/02/03 Direct authenticated admin RPC bypass MUST be blocked (42501)
  v_err_caught := '';
  BEGIN
    PERFORM public.complete_project_deletion_recovery(v_proj_id, true, v_admin_id);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-01: Authenticated admin directly executed complete_project_deletion_recovery!'; END IF;

  v_err_caught := '';
  BEGIN
    PERFORM public.complete_project_deletion_op(v_proj_id, gen_random_uuid(), '{"postDeleteInventoryVerifiedZero":true,"remainingCloudinaryAssets":0}'::jsonb, v_admin_id);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-02: Authenticated admin directly executed complete_project_deletion_op!'; END IF;

  v_err_caught := '';
  BEGIN
    PERFORM public.reconcile_deleted_project_tombstone(v_proj_id, v_worker1, true, '');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-03: Authenticated admin directly executed reconcile_deleted_project_tombstone!'; END IF;

  -- 3. Deterministic clock_timestamp() expiry test
  v_res := public.acquire_project_publication_op(v_proj_id, v_op_pub, 'Published', 90);
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.project_publication_ops SET lock_expires_at = v_txn_start + interval '0.15 seconds' WHERE id = v_op_pub;
  UPDATE public.projects SET active_publication_expires_at = v_txn_start + interval '0.15 seconds' WHERE id = v_proj_id;
  PERFORM pg_catalog.pg_sleep(0.25);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  v_err_caught := '';
  BEGIN
    PERFORM public.assert_project_publication_op_held(v_proj_id, v_op_pub, 0);
  EXCEPTION WHEN SQLSTATE '40001' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '40001' THEN RAISE EXCEPTION 'Expired lease accepted via stale now()!'; END IF;

  v_err_caught := '';
  BEGIN
    PERFORM public.assert_project_publication_op_held(v_proj_id, v_op_pub, 45);
  EXCEPTION WHEN SQLSTATE '40001' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '40001' THEN RAISE EXCEPTION 'Stale worker was allowed to renew expired lease!'; END IF;

  v_res := public.acquire_project_publication_op(v_proj_id, v_op_pub2, 'Published', 90);
  IF (v_res->>'acquired')::boolean IS NOT TRUE OR (v_res->>'recoveredStaleOpId')::uuid <> v_op_pub THEN
    RAISE EXCEPTION 'Failed to recover clock-expired op: %', v_res;
  END IF;

  -- SEC-07: Authenticated admin direct call to complete_project_publication_op MUST be blocked (42501)
  v_err_caught := '';
  BEGIN
    PERFORM public.complete_project_publication_op(v_proj_id, v_op_pub2, 'completed', 'Published', 'published', 1, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '', v_admin_id);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'SEC-07: Authenticated admin directly executed complete_project_publication_op!'; END IF;

  -- SEC-10: Legacy abort_unstarted_project_publication_op MUST be locked down (42501).
  v_err_caught := '';
  BEGIN
    PERFORM public.abort_unstarted_project_publication_op(v_proj_id, v_op_pub2, 'Verification abort check');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN
    RAISE EXCEPTION 'SEC-10: Legacy abort RPC was not locked down with 42501!';
  END IF;

  -- I5 (SEC-10): Cancel expired unstarted op cleanly via service_role replacement RPC.
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.project_publication_ops
  SET lock_expires_at = pg_catalog.clock_timestamp() - interval '2 seconds'
  WHERE id = v_op_pub2;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';
  v_res := public.cancel_expired_unstarted_project_publication_op(v_proj_id, v_op_pub2, v_admin_id, 'Verification unstarted cancel');
  IF (v_res->>'cancelled')::boolean IS NOT TRUE OR (v_res->>'recoveryOutcome') <> 'cancelled_unstarted' THEN
    RAISE EXCEPTION 'SEC-10/I5: Safe unstarted cancel failed: %', v_res;
  END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  -- SEC-07: Trusted service_role validation of complete_project_publication_op (reject tampered asset_id, accept valid completion)
  v_op_pub2 := gen_random_uuid();
  v_res := public.acquire_project_publication_op(v_proj_id, v_op_pub2, 'Published', 90);
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';

  v_err_caught := '';
  BEGIN
    PERFORM public.complete_project_publication_op(
      v_proj_id, v_op_pub2, 'completed', 'Published', 'published', 1, '{}'::jsonb,
      jsonb_build_array(jsonb_build_object(
        'id', v_media_id,
        'cloudinary_asset_id', 'tampered-other-asset',
        'cloudinary_public_id', 'ksa/projects/' || v_proj_id::text || '/pub/g1/p1',
        'cloudinary_delivery_type', 'upload',
        'url', 'https://res.cloudinary.com/psau0jgt/image/upload/v1/ksa/projects/' || v_proj_id::text || '/pub/g1/p1.webp'
      )),
      '{}'::jsonb, '', v_admin_id
    );
  EXCEPTION WHEN SQLSTATE '22023' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '22023' THEN RAISE EXCEPTION 'SEC-07: complete_project_publication_op failed to reject immutable asset_id mismatch!'; END IF;

  PERFORM public.complete_project_publication_op(
    v_proj_id, v_op_pub2, 'completed', 'Published', 'published', 1, '{}'::jsonb,
    jsonb_build_array(jsonb_build_object(
      'id', v_media_id,
      'cloudinary_asset_id', 'asset-fixed-' || substr(v_media_id::text, 1, 8),
      'cloudinary_public_id', 'ksa/projects/' || v_proj_id::text || '/pub/g1/p1',
      'cloudinary_delivery_type', 'upload',
      'publication_generation', 1,
      'url', 'https://res.cloudinary.com/psau0jgt/image/upload/v1/ksa/projects/' || v_proj_id::text || '/pub/g1/p1.webp'
    )),
    '{}'::jsonb, '', v_admin_id
  );

  -- Generation regression MUST be blocked by SEC-07
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_op_pub2 := gen_random_uuid();
  PERFORM public.acquire_project_publication_op(v_proj_id, v_op_pub2, 'Draft', 90);
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';

  v_err_caught := '';
  BEGIN
    PERFORM public.complete_project_publication_op(v_proj_id, v_op_pub2, 'completed', 'Draft', 'idle', 0, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '', v_admin_id);
  EXCEPTION WHEN SQLSTATE '22023' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '22023' THEN RAISE EXCEPTION 'SEC-07: Publication generation regression (0 < 1) was not rejected!'; END IF;

  PERFORM public.complete_project_publication_op(
    v_proj_id, v_op_pub2, 'completed', 'Draft', 'idle', 1, '{}'::jsonb,
    jsonb_build_array(jsonb_build_object(
      'id', v_media_id,
      'cloudinary_public_id', 'ksa/projects/' || v_proj_id::text || '/draft/p1',
      'cloudinary_delivery_type', 'authenticated',
      'publication_generation', 1,
      'retired_public_ids', jsonb_build_array('ksa/projects/' || v_proj_id::text || '/pub/g1/p1'),
      'url', 'https://res.cloudinary.com/psau0jgt/image/authenticated/v1/ksa/projects/' || v_proj_id::text || '/draft/p1.webp'
    )),
    '{}'::jsonb, '', v_admin_id
  );

  -- SEC-09: Server-enforced maintenance gate blocks client/RPC mutations with 55000 while keeping reads active
  PERFORM public.set_cms_mutation_maintenance(true, 'SEC-09 cutover test');
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  v_err_caught := '';
  BEGIN
    UPDATE public.projects SET title = 'Blocked during maintenance' WHERE id = v_proj_id;
  EXCEPTION WHEN SQLSTATE '55000' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '55000' THEN RAISE EXCEPTION 'SEC-09: Maintenance gate did not block direct project update!'; END IF;

  v_err_caught := '';
  BEGIN
    PERFORM public.acquire_project_publication_op(v_proj_id, gen_random_uuid(), 'Published', 90);
  EXCEPTION WHEN SQLSTATE '55000' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '55000' THEN RAISE EXCEPTION 'SEC-09: Maintenance gate did not block publication lock acquisition!'; END IF;

  PERFORM 1 FROM public.projects WHERE id = v_proj_id;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM public.set_cms_mutation_maintenance(false, '');

  -- 4. Switch to service_role (simulating Edge backend after admin check) to reserve & register uploads
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';

  PERFORM public.reserve_project_upload_authorization(
    v_proj_id,
    'ksa/projects/' || v_proj_id::text || '/draft/00000000-0000-4000-8000-000000000001',
    'ksa/projects/' || v_proj_id::text || '/draft/00000000-0000-4000-8000-000000000001',
    'image', 'authenticated',
    EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::bigint,
    v_admin_id
  );
  PERFORM public.reserve_project_upload_authorization(
    v_proj_id,
    'ksa/projects/' || v_proj_id::text || '/draft/00000000-0000-4000-8000-000000000002',
    'ksa/projects/' || v_proj_id::text || '/draft/00000000-0000-4000-8000-000000000002',
    'image', 'authenticated',
    EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::bigint,
    v_admin_id
  );
  PERFORM public.mark_project_upload_registered(
    v_proj_id,
    'ksa/projects/' || v_proj_id::text || '/draft/00000000-0000-4000-8000-000000000002',
    'ksa/projects/' || v_proj_id::text || '/draft/00000000-0000-4000-8000-000000000002',
    v_admin_id,
    'verify-asset-p1',
    1,
    'image',
    'authenticated',
    NULL
  );
  -- Settle auth to 'registered' in test setup so acquire_project_deletion_op verifies outstandingAuthCount=2
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.project_upload_authorizations
  SET status = 'registered', registration_completed_at = pg_catalog.clock_timestamp()
  WHERE project_id = v_proj_id
    AND public_id = 'ksa/projects/' || v_proj_id::text || '/draft/00000000-0000-4000-8000-000000000002';

  -- 5. Acquire exclusive deletion authority as admin + adversarial trigger forgery test
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  v_res := public.acquire_project_deletion_op(v_proj_id, v_op_del, 90);
  IF (v_res->>'acquired')::boolean IS NOT TRUE OR (v_res->>'outstandingAuthCount')::integer <> 2 THEN
    RAISE EXCEPTION 'Expected exclusive deletion authority + 2 replayable auths, got: %', v_res;
  END IF;

  PERFORM set_config('ksa.active_delete_op_id', v_op_del::text, true);
  v_err_caught := '';
  BEGIN
    UPDATE public.projects SET title = 'Forged GUC' WHERE id = v_proj_id;
  EXCEPTION WHEN SQLSTATE '40001' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '40001' THEN RAISE EXCEPTION 'Forged GUC bypassed project update trigger!'; END IF;

  -- 6. Expired deletion lock stays blocked -> failed recovery preserves recovery_required -> complete deletion as service_role
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.project_publication_ops SET lock_expires_at = pg_catalog.clock_timestamp() - interval '10 seconds' WHERE id = v_op_del;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';

  v_res := public.complete_project_deletion_recovery(v_proj_id, false, v_admin_id);
  IF (v_res->>'restoredNormalOperation')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'Damaged project restored normal operation without verification!';
  END IF;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_res := public.acquire_project_deletion_op(v_proj_id, v_op_del2, 90);
  IF (v_res->>'acquired')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'Retry delete lock failed: %', v_res; END IF;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';

  v_res := public.complete_project_deletion_op(
    v_proj_id, v_op_del2,
    jsonb_build_object('postDeleteInventoryVerifiedZero', true, 'remainingCloudinaryAssets', 0),
    v_admin_id
  );
  IF (v_res->>'deleted')::boolean IS NOT TRUE OR (v_res->>'tombstoneRecorded')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'complete_project_deletion_op failed: %', v_res;
  END IF;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  SELECT COUNT(*) INTO v_rem FROM public.projects WHERE id = v_proj_id;
  IF v_rem <> 0 THEN RAISE EXCEPTION 'Deleted project row still exists!'; END IF;

  -- 7. SEC-04 Concurrent tombstone claiming + stale worker fence + minimum interval + 2-pass grace settlement
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.deleted_project_tombstones
  SET max_signature_expires_at = pg_catalog.clock_timestamp() - interval '2 minutes',
      settlement_after_at = pg_catalog.clock_timestamp() + interval '13 minutes',
      next_retry_at = pg_catalog.clock_timestamp() - interval '1 minute'
  WHERE project_id = v_proj_id;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';

  v_claim := public.claim_deleted_project_tombstones_for_sweep(v_proj_id, v_worker1, false, 10, 90);
  IF pg_catalog.jsonb_array_length(v_claim->'tombstones') <> 1 THEN
    RAISE EXCEPTION 'Worker 1 failed to claim tombstone: %', v_claim;
  END IF;

  -- Overlapping Worker 2 MUST get 0 claimed rows while Worker 1 holds lease!
  v_claim := public.claim_deleted_project_tombstones_for_sweep(v_proj_id, v_worker2, false, 10, 90);
  IF pg_catalog.jsonb_array_length(v_claim->'tombstones') <> 0 THEN
    RAISE EXCEPTION 'Overlapping worker claimed already-locked tombstone!';
  END IF;

  -- Non-owning Worker 2 attempting completion MUST be fenced with 40001
  v_err_caught := '';
  BEGIN
    PERFORM public.reconcile_deleted_project_tombstone(v_proj_id, v_worker2, true, '');
  EXCEPTION WHEN SQLSTATE '40001' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '40001' THEN RAISE EXCEPTION 'Non-owning worker was not fenced with 40001!'; END IF;

  -- Worker 1 Pass 1 succeeds (`zero_inventory_passes = 1`, unsettled)
  v_res := public.reconcile_deleted_project_tombstone(v_proj_id, v_worker1, true, '');
  IF (v_res->>'settled')::boolean IS NOT FALSE OR (v_res->>'zeroInventoryPasses')::integer <> 1 THEN
    RAISE EXCEPTION 'Expected Pass 1 unsettled: %', v_res;
  END IF;

  -- Immediate forced retry inside 5-minute interval MUST NOT settle (even if settlement_after_at forced)
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.deleted_project_tombstones SET settlement_after_at = pg_catalog.clock_timestamp() - interval '1 minute' WHERE project_id = v_proj_id;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';

  PERFORM public.claim_deleted_project_tombstones_for_sweep(v_proj_id, v_worker2, true, 10, 90);
  v_res := public.reconcile_deleted_project_tombstone(v_proj_id, v_worker2, true, '');
  IF (v_res->>'settled')::boolean IS NOT FALSE OR (v_res->>'minimumSweepIntervalEnforced')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Back-to-back sweep bypassed minimum 5-minute interval!';
  END IF;

  -- Advance `last_zero_pass_at` past minimum 5-minute interval -> Pass 2 cleanly settles!
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.deleted_project_tombstones SET last_zero_pass_at = pg_catalog.clock_timestamp() - interval '6 minutes' WHERE project_id = v_proj_id;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  EXECUTE 'SET LOCAL ROLE service_role';

  PERFORM public.claim_deleted_project_tombstones_for_sweep(v_proj_id, v_worker2, true, 10, 90);
  v_res := public.reconcile_deleted_project_tombstone(v_proj_id, v_worker2, true, '');
  IF (v_res->>'settled')::boolean IS NOT TRUE OR (v_res->>'status') <> 'cleaned' THEN
    RAISE EXCEPTION 'Tombstone failed 2nd-pass settlement past interval & grace: %', v_res;
  END IF;

  -- 8. Non-admin check on authenticated RPC
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  INSERT INTO public.projects (id, slug, title, sector, publication_status) VALUES (v_proj2_id, 'tmp-na-006', 'NA Test', 'Residential', 'Draft');
  PERFORM set_config('request.jwt.claim.sub', v_non_admin_id::text, true);
  v_err_caught := '';
  BEGIN
    PERFORM public.acquire_project_deletion_op(v_proj2_id, gen_random_uuid(), 90);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'Non-admin was not rejected with 42501!'; END IF;

  RAISE NOTICE 'ALL Migration 006 Phase 12.6.7 SEC-01..10 SQL verification checks PASSED.';

  -- 9. SEC-17a (I1) Media Deletion Authority & SEC-17c (I2) Registration Recovery contract checks
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  -- Unauthorized caller cannot execute media deletion authority RPCs
  v_err_caught := '';
  BEGIN
    PERFORM public.acquire_media_deletion_op(v_proj2_id, gen_random_uuid(), gen_random_uuid(), v_admin_id, 90);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'Authenticated caller bypassed acquire_media_deletion_op ACL!'; END IF;

  -- Unauthorized caller cannot execute registration recovery RPCs
  v_err_caught := '';
  BEGIN
    PERFORM public.acquire_project_upload_registration_recovery(v_proj2_id, gen_random_uuid(), gen_random_uuid(), v_admin_id, 90);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'Authenticated caller bypassed acquire_project_upload_registration_recovery ACL!'; END IF;

  -- Legacy abort RPC must remain locked down (SEC-10)
  v_err_caught := '';
  BEGIN
    PERFORM public.abort_unstarted_project_publication_op(v_proj2_id, gen_random_uuid(), 'test');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'Legacy abort RPC was not locked down with 42501!'; END IF;

  -- Service-role verification of SEC-17a/c tables and indexes
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  IF to_regclass('public.media_deletion_ops') IS NULL THEN
    RAISE EXCEPTION 'public.media_deletion_ops table missing!';
  END IF;
  IF to_regclass('public.uq_media_deletion_active_per_project') IS NULL THEN
    RAISE EXCEPTION 'uq_media_deletion_active_per_project unique index missing!';
  END IF;

  -- 10. SEC-17b (I3) & SEC-17d (I4) tables, unique indexes & ACL rejection checks
  IF to_regclass('public.retired_asset_cleanup_ops') IS NULL THEN
    RAISE EXCEPTION 'public.retired_asset_cleanup_ops table missing!';
  END IF;
  IF to_regclass('public.uq_retired_asset_cleanup_active_public_id') IS NULL
     OR to_regclass('public.uq_retired_asset_cleanup_active_asset_id') IS NULL THEN
    RAISE EXCEPTION 'retired_asset_cleanup_ops unique active indexes missing!';
  END IF;

  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  v_err_caught := '';
  BEGIN
    PERFORM public.acquire_media_deletion_recovery_op(v_proj2_id, gen_random_uuid(), gen_random_uuid(), v_admin_id, 90);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'Authenticated caller bypassed acquire_media_deletion_recovery_op ACL!'; END IF;

  v_err_caught := '';
  BEGIN
    PERFORM public.acquire_retired_asset_cleanup_op(v_proj2_id, gen_random_uuid(), v_admin_id, 'asset-x', 'ksa/projects/' || v_proj2_id::text || '/draft/x', 'image', 'authenticated', 1, NULL, 90);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'Authenticated caller bypassed acquire_retired_asset_cleanup_op ACL!'; END IF;

  -- 11. I5 (SEC-10/11) publication recovery ACL rejection checks
  v_err_caught := '';
  BEGIN
    PERFORM public.cancel_expired_unstarted_project_publication_op(v_proj2_id, gen_random_uuid(), v_admin_id, 'test');
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'Authenticated caller bypassed cancel_expired_unstarted_project_publication_op ACL!'; END IF;

  v_err_caught := '';
  BEGIN
    PERFORM public.acquire_project_publication_recovery_op(v_proj2_id, gen_random_uuid(), v_admin_id, 90);
  EXCEPTION WHEN SQLSTATE '42501' THEN v_err_caught := SQLSTATE;
  END;
  IF v_err_caught <> '42501' THEN RAISE EXCEPTION 'Authenticated caller bypassed acquire_project_publication_recovery_op ACL!'; END IF;

  RAISE NOTICE 'ALL Migration 006 Phase 12.7.1 I1..I5 SEC-10..17d SQL verification checks PASSED.';
END
$$;

ROLLBACK;
