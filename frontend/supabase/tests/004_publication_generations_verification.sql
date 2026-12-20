-- ============================================================================
-- Phase 12.5 Migration 004 Verification Suite (Transactional / Zero Mutation)
-- Execute manually in Supabase SQL Editor after applying 004_publication_generations_and_locks.sql
-- ============================================================================

BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
DECLARE
  v_admin_id uuid;
  v_non_admin_id uuid := gen_random_uuid();
  v_proj_id uuid := gen_random_uuid();
  v_media_id uuid := gen_random_uuid();
  v_op1 uuid := gen_random_uuid();
  v_op2 uuid := gen_random_uuid();
  v_op3 uuid := gen_random_uuid();
  v_res1 jsonb;
  v_res2 jsonb;
  v_res3 jsonb;
  v_fenced boolean := false;
  v_anon_blocked boolean := false;
BEGIN
  SELECT user_id INTO v_admin_id
  FROM public.admin_users
  WHERE is_active = true
  LIMIT 1;

  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'No active administrator found in public.admin_users.';
  END IF;

  -- Check PUBLIC / anon execute privileges revoked on all 3 new RPCs
  IF has_function_privilege('anon', 'public.acquire_project_publication_op(uuid,uuid,text,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.set_project_early_draft_during_op(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.complete_project_publication_op(uuid,uuid,text,text,text,bigint,jsonb,jsonb,jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon unexpectedly holds EXECUTE on publication RPCs.';
  END IF;

  -- Simulate active admin session
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  INSERT INTO public.projects (id, slug, title, sector, publication_status)
  VALUES (v_proj_id, 'tmp-mig004-verify-' || substr(v_proj_id::text, 1, 8), 'Migration 004 Verify', 'Residential', 'Draft');

  INSERT INTO public.project_media (
    id, project_id, type, url, cloudinary_public_id, draft_cloudinary_public_id,
    cloudinary_resource_type, cloudinary_delivery_type, cloudinary_version, cloudinary_format
  )
  VALUES (
    v_media_id, v_proj_id, 'Image',
    'https://res.cloudinary.com/psau0jgt/image/authenticated/v1/ksa/projects/' || v_proj_id::text || '/draft/p1.webp',
    'ksa/projects/' || v_proj_id::text || '/draft/p1',
    'ksa/projects/' || v_proj_id::text || '/draft/p1',
    'image', 'authenticated', 1, 'webp'
  );

  -- 1. Acquire G1 lock
  v_res1 := public.acquire_project_publication_op(v_proj_id, v_op1, 'Published', 90);
  IF (v_res1->>'acquired')::boolean IS NOT TRUE OR (v_res1->>'targetGeneration')::bigint <> 1 THEN
    RAISE EXCEPTION 'Expected G1 lock acquisition, got: %', v_res1;
  END IF;

  -- 2. Concurrent acquire must conflict while op1 is active
  v_res2 := public.acquire_project_publication_op(v_proj_id, v_op2, 'Published', 90);
  IF (v_res2->>'acquired')::boolean IS NOT FALSE OR (v_res2->>'conflict')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected concurrent lock conflict, got: %', v_res2;
  END IF;

  -- 3. Complete op1 -> generation 1 Published + sync retired/public fields
  v_res3 := public.complete_project_publication_op(
    v_proj_id,
    v_op1,
    'completed',
    'Published',
    'published',
    1,
    '{"url":"https://res.cloudinary.com/psau0jgt/image/upload/v1/p1.webp"}'::jsonb,
    jsonb_build_array(
      jsonb_build_object(
        'id', v_media_id,
        'cloudinary_public_id', 'ksa/projects/' || v_proj_id::text || '/pub/g1/p1',
        'cloudinary_delivery_type', 'upload',
        'publication_generation', 1,
        'retired_public_ids', '[]'::jsonb
      )
    ),
    jsonb_build_object('ok', true, 'publicationStatus', 'Published'),
    ''
  );
  IF (v_res3->>'publicationGeneration')::bigint <> 1 THEN
    RAISE EXCEPTION 'Expected generation=1 after completion, got: %', v_res3;
  END IF;

  -- 4. Replaying completed op1 must be idempotent without allocating generation 2
  v_res1 := public.acquire_project_publication_op(v_proj_id, v_op1, 'Published', 90);
  IF (v_res1->>'replay')::boolean IS NOT TRUE OR (v_res1->>'targetGeneration')::bigint <> 1 THEN
    RAISE EXCEPTION 'Expected idempotent replay for op1, got: %', v_res1;
  END IF;

  -- 5. Simulate crashed stale lock (expired) & fencing of stale worker
  v_res2 := public.acquire_project_publication_op(v_proj_id, v_op2, 'Draft', 90);
  RESET ROLE;
  UPDATE public.project_publication_ops
  SET lock_expires_at = now() - interval '5 seconds'
  WHERE id = v_op2;
  EXECUTE 'SET LOCAL ROLE authenticated';

  v_res3 := public.acquire_project_publication_op(v_proj_id, v_op3, 'Draft', 90);
  IF (v_res3->>'acquired')::boolean IS NOT TRUE OR (v_res3->>'recoveredStaleOpId')::uuid <> v_op2 THEN
    RAISE EXCEPTION 'Expected stale lock recovery of op2, got: %', v_res3;
  END IF;

  -- Stale worker op2 attempting completion MUST be fenced with SQLSTATE 40001
  BEGIN
    PERFORM public.complete_project_publication_op(
      v_proj_id, v_op2, 'completed', 'Draft', 'idle', 1, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, ''
    );
  EXCEPTION WHEN SQLSTATE '40001' THEN
    v_fenced := true;
  END;
  IF NOT v_fenced THEN
    RAISE EXCEPTION 'Stale worker op2 was not fenced by 40001.';
  END IF;

  -- Non-admin must be denied
  PERFORM set_config('request.jwt.claim.sub', v_non_admin_id::text, true);
  BEGIN
    PERFORM public.acquire_project_publication_op(v_proj_id, gen_random_uuid(), 'Published', 60);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_anon_blocked := true;
  END;
  IF NOT v_anon_blocked THEN
    RAISE EXCEPTION 'Non-admin was not blocked from acquire_project_publication_op.';
  END IF;

  RAISE NOTICE 'MIG004_VERIFICATION_PASS: all assertions succeeded cleanly (rolling back).';
END
$$;

ROLLBACK;
