-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Rollback Plan for Migration 002
-- Status:  PROPOSED / STANDBY ONLY
-- Purpose: Revert migration 002 and restore Migration 001 table-level DELETE
--          permissions on `public.projects` if 002 must be rolled back.
-- Security Warning:
--   Reverting migration 002 removes atomic DB-side Draft/cover/media/inquiry
--   checks and restores broader Migration 001 administrator DELETE access
--   (`projects_admin_delete`). Keep frontend `ATOMIC_PROJECT_DELETION_ENABLED`
--   set to `false` if this rollback is executed.
-- ============================================================================

BEGIN;

REVOKE ALL ON FUNCTION public.delete_eligible_draft_project(uuid) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.delete_eligible_draft_project(uuid);

GRANT DELETE ON public.projects TO authenticated;

DROP POLICY IF EXISTS projects_admin_delete ON public.projects;
CREATE POLICY projects_admin_delete
  ON public.projects
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

COMMIT;
