# KSA Associates — Safe Cutover & Rollback Runbook (Migration 006 + Hardened Edge Functions)

Target project: South Asia (Mumbai) / `vztdgecraxzzlkadboxy`  
Scope: Transition from Phase 12.6 (`001`–`005`) to Migration `006_lease_clock_and_deletion_authority.sql` + updated Edge Functions without breaking the public portfolio site or leaving silent upload/publication races during cutover.

> **IMPORTANT:** Do NOT execute any live database or Edge deployment commands without explicit approval.  
> **HONEST ACCOUNTING RULE:** Before Migration `006` applies, PostgreSQL does NOT have `project_upload_authorizations` rows for Cloudinary signatures issued under Migration `005` or earlier (`< cutoff_at`). Those legacy direct upload signatures remain valid at Cloudinary until their 1-hour TTL expires; therefore, wait/drain AND verify Cloudinary's `draft/` inventory rather than claiming DB-only zero residue for pre-006 signatures.

---

## Pre-Cutover Maintenance Gate (Two Layers)

1. **Old-Runtime Cutover Protection (`supabase/maintenance/`):**  
   Prior to Migration `006`, already-deployed Edge Functions do not inspect `public.cms_maintenance_state`. To pause CMS writes reliably against an old Edge runtime without altering database schemas first:
   - Deploy the minimal self-contained maintenance stubs in `frontend/supabase/maintenance/` (`cloudinary-sign-upload`, `cloudinary-verify-asset`, `cloudinary-delete-asset`), **OR** if current Edge code already supports `KSA_CMS_MUTATION_MAINTENANCE`, set `KSA_CMS_MUTATION_MAINTENANCE=true` via `supabase secrets set`.
   - These stubs immediately return **HTTP `503`** (`Cache-Control: no-store`) for all upload signing, asset verification, publication sync, and project/media deletions while leaving public `SELECT` queries, portfolio browsing (`/projects`, `/projects/:slug`), and read-only admin views untouched.

2. **Server-Enforced Post-006 Maintenance Gate (`public.cms_maintenance_state`):**  
   Once Migration `006` is installed, `trg_guard_projects_active_deletion`, `trg_guard_project_media_active_deletion`, and all authenticated CMS mutation RPCs enforce `cms_maintenance_state.mutations_paused = true` (`SQLSTATE 55000`), blocking even direct client PostgREST bypass attempts during ongoing maintenance while allowing `service_role` reconciliation/recovery to proceed.

---

## 11-Step Ordered Cutover Runbook

1. **Record pre-cutover timestamp (`cutoff_at`):**  
   Note the exact UTC timestamp (`SELECT pg_catalog.clock_timestamp();`).
2. **Pause CMS Edge mutations (Maintenance Deploy):**  
   Deploy maintenance stubs (`supabase/maintenance/cloudinary-sign-upload`, `cloudinary-verify-asset`, `cloudinary-delete-asset`) to stop all new upload signature issuance, asset registrations, publication transitions, and deletions.
3. **Allow active short-lived Edge calls to quiesce & inspect active DB locks:**  
   Wait >= 60 seconds, then query `public.project_publication_ops` for `status = 'in_progress'`. Resolve or wait for expiry (`lock_expires_at <= clock_timestamp()`) of any active operations before schema swap.
4. **Drain pre-cutover Cloudinary upload signatures (Legacy Gap Handling):**  
   - **Pre-006 limitation:** Signatures minted by the pre-006 `cloudinary-sign-upload` function expire 1 hour (`3600s`) after minting and were not recorded in `public.project_upload_authorizations`.
   - Either wait up to **60 minutes** after step 2 (`cutoff_at + 1h`) OR inspect recent Cloudinary `authenticated` & `upload` assets under `ksa/projects/` via Admin API for any untracked uploads created near `cutoff_at` before resuming normal writes.
5. **Apply Migration `006_lease_clock_and_deletion_authority.sql` in SQL Editor:**  
   Creates `cms_maintenance_state`, `internal_workflow_tx_tokens`, `project_upload_authorizations`, `deleted_project_tombstones`, direct-write guard triggers (`SEC-08`), `service_role`-only completion RPCs (`SEC-01/02/03/07`), and `clock_timestamp()` leases.
6. **Verify Migration `006` transactionally:**  
   Run `frontend/supabase/tests/006_lease_clock_and_deletion_authority_verification.sql` in SQL Editor (wrapped in `BEGIN ISOLATION LEVEL READ COMMITTED ... ROLLBACK`). Confirm `NOTICE: ALL Migration 006 Phase 12.6.7 SEC-01..10 SQL verification checks PASSED.`
7. **Enable DB maintenance flag while deploying real Edge Functions:**  
   Execute `SELECT public.set_cms_mutation_maintenance(true, 'Deploying Phase 12.6.7 Edge Functions');` so direct client table writes remain blocked until Edge rollout completes.
8. **Deploy hardened Edge Functions:**  
   Ensure `KSA_CMS_MUTATION_MAINTENANCE=false` (unset) and `TOMBSTONE_RECONCILE_SECRET` (random 32-byte hex) are set in Edge secrets, then deploy `cloudinary-sign-upload`, `cloudinary-verify-asset`, `cloudinary-delete-asset`, `cloudinary-delivery-url`, and `cloudinary-health`.
9. **Deploy/verify updated Frontend build (`vite build`) if needed:**  
   Confirm frontend build has no regressions and admin UI communicates with the updated Edge contracts.
10. **Lift DB maintenance flag & run live isolated smoke test:**  
    Execute `SELECT public.set_cms_mutation_maintenance(false, 'Cutover verified');`, run isolated non-destructive smoke checks, and confirm public `/`, `/projects`, and admin login behave normally.
11. **Enable Automatic Tombstone Reconciliation Cron (ONLY after approval):**  
    Follow `frontend/supabase/manual/setup_tombstone_reconcile_cron.sql` to store Vault secrets and schedule `ksa-reconcile-deleted-tombstones`.

---

## Safe Rollback Procedure

1. **Pre-rollback safety check:** Confirm `rollbacks/006_lease_clock_and_deletion_authority_rollback.sql` passes its guard (`unresolved_tombstones = 0`, unexpired `open_upload_auths = 0`, locked projects = 0). Resolve any pending tombstones or expired locks first.
2. **Pause writes first:** Enable `set_cms_mutation_maintenance(true)` or deploy maintenance stubs before reverting Edge Functions and SQL.
3. **Revert Edge Functions to Phase 12.6 tag/snapshot** if reverting below Migration `006`, because updated Edge Functions fail closed (`42883`/`PGRST202`) if 11-arg `complete_project_publication_op` or `mark_project_upload_registered` is missing.
4. **Execute `rollbacks/006_lease_clock_and_deletion_authority_rollback.sql`** to cleanly drop 006 tables/triggers and restore Migration `004`/`005` functions (including 10-arg `complete_project_publication_op`).
5. **Clear maintenance mode** once reverted components pass verification.
