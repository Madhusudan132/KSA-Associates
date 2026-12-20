BEGIN;

REVOKE ALL ON FUNCTION public.assert_project_publication_op_held(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.assert_project_publication_op_held(uuid, uuid, integer);

COMMIT;
