-- ============================================================================
-- KSA Associates — Server-Enforced CMS Maintenance Mode Helpers (Post-Mig 006)
-- Use in privileged SQL Editor (`postgres` / `service_role` context only).
-- Does NOT affect public site SELECT queries or anonymous portfolio viewing.
-- ============================================================================

-- Check current server maintenance status:
-- SELECT id, mutations_paused, cutoff_at, reason, updated_by, updated_at
-- FROM public.cms_maintenance_state;

-- Pause CMS mutations cleanly (blocks direct authenticated table mutations & CMS RPCs):
-- SELECT public.set_cms_mutation_maintenance(true, 'Scheduled security maintenance rollout');

-- Inspect active in-progress publication/deletion operations before cutover:
-- SELECT id, project_id, target_status, status, lock_expires_at, created_at
-- FROM public.project_publication_ops
-- WHERE status = 'in_progress'
-- ORDER BY created_at DESC;

-- Resume normal CMS mutations after verification completes:
-- SELECT public.set_cms_mutation_maintenance(false, 'Maintenance complete');
