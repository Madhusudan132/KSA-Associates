# KSA Associates — Project Handover

**Last Updated:** 2026-12-20  
**Workspace:** `D:\KSA-Associates` (Frontend: `D:\KSA-Associates\frontend`)  
**Supabase Target (Mumbai / ap-south-1):** Project Ref `vztdgecraxzzlkadboxy` (`https://vztdgecraxzzlkadboxy.supabase.co`)  
**Cloudinary Environment:** Cloud Name `psau0jgt` (Free Plan; credentials stored strictly in Supabase Edge secrets / local untracked `.env`)  
**Python Verification Env:** `D:\KSA-Associates\.db-verification\Scripts\python.exe` (Python `3.12.4`, Psycopg `3.3.10`)

---

## 1. Current Project Status & Completed Phases

- **Phases 1–9 (3D Architecture, Real-Time WebGL Hero/Explosion, Public Site & Portfolio Galleries):** Completed. Blender `5.3.1` model (`ksa-villa.glb`), Three.js/R3F single-canvas scroll-driven explosion, Services/Sectors imagery, `/projects`, and `/projects/:slug` are integrated.
- **Phase 10 / 10.1 / 10.4 (Supabase Foundation & Security):** Completed and live-verified. Migrations `001`–`005` applied in Mumbai Supabase; `001` 81-assertion RLS suite passed with zero residue.
- **Phase 11 / 11.1 (Admin Authentication & Protected Routes):** Completed. Admin login, active admin checks via `is_admin()`, route guards, and logout/Back protection verified.
- **Phase 12 / 12.1–12.1.5 (Admin CMS & Atomic Draft Deletion):** Completed. Dashboard stats, dirty-form navigation protection, and 9/9 live Psycopg concurrency tests for `delete_eligible_draft_project` passed (`ATOMIC_PROJECT_DELETION_ENABLED = true`).
- **Phase 12.2–12.5 (Cloudinary Media Management & Publication Generations):** Completed at Phase 12.5 live E2E (`20/20` passed; immutable `asset_id`, `/draft/` + `/pub/gN/` generation workflow).
- **Phase 12.6 – 12.6.7 (Publication Lock, Clock Expiry, Exclusive Deletion Authority & Direct Write Lockdown):**
  - Migrations `001`–`005` remain **active and untouched** in Mumbai production.
  - **Migration `006` + updated Edge Functions + maintenance cutover artifacts are prepared locally and NOT YET applied/deployed to production.**
  - Phase 12.6.7 source review package built at `D:\KSA-Associates\verification\phase12_6_7_review.zip` (`113,832` bytes, SHA-256 `a20c15899d106d5dedf975362ade315a8d80e2064e0aef1271fd971dffbc7204`).
- **Phase 13+:** Not started.

---

## 2. Latest Changed & Added Files (Phase 12.6.7)

- `D:\KSA-Associates\frontend\supabase\migrations\006_lease_clock_and_deletion_authority.sql` — Hardened `complete_project_publication_op` (11-arg, `service_role`-only, generation/identity checks), direct client write lockdown triggers (`guard_projects_during_active_deletion`, `guard_project_media_during_active_deletion`), `internal_workflow_tx_tokens`, `cms_maintenance_state` + `set_cms_mutation_maintenance`, and `abort_unstarted_project_publication_op`.
- `D:\KSA-Associates\frontend\supabase\rollbacks\006_lease_clock_and_deletion_authority_rollback.sql` — Drops 006 objects safely and restores Migration `004` 10-arg `complete_project_publication_op`.
- `D:\KSA-Associates\frontend\supabase\tests\006_lease_clock_and_deletion_authority_verification.sql` — Added transactional `SEC-07` through `SEC-10` verification assertions (`BEGIN ISOLATION LEVEL READ COMMITTED ... ROLLBACK`).
- `D:\KSA-Associates\frontend\supabase\functions\cloudinary-verify-asset\index.ts` — Moved `project_media` insert/update and `complete_project_publication_op` calls to `auth.serviceClient` with `p_admin_user_id`.
- `D:\KSA-Associates\frontend\supabase\functions\cloudinary-delete-asset\index.ts` — Moved `project_media` deletion to `auth.serviceClient` after admin & ownership checks.
- `D:\KSA-Associates\frontend\supabase\maintenance\cloudinary-sign-upload\index.ts` — Standalone HTTP `503` maintenance stub.
- `D:\KSA-Associates\frontend\supabase\maintenance\cloudinary-verify-asset\index.ts` — Standalone HTTP `503` maintenance stub.
- `D:\KSA-Associates\frontend\supabase\maintenance\cloudinary-delete-asset\index.ts` — Standalone HTTP `503` maintenance stub.
- `D:\KSA-Associates\frontend\supabase\manual\toggle_db_maintenance.sql` — SQL helper queries for `cms_maintenance_state`.
- `D:\KSA-Associates\frontend\supabase\manual\ROLLOUT_RUNBOOK.md` — 11-step safe cutover & rollback procedure.
- `D:\KSA-Associates\db-verification\verify_phase12_6_acceptance.mjs` — Updated `CONC-01A` and `SEC-NONADMIN_REJECT` to assert direct `complete_project_publication_op` rejection and release test locks via `abort_unstarted_project_publication_op`.
- `D:\KSA-Associates\db-verification\test_recovery_and_cleanup.mjs` — Updated `REC-MOCK-01` assertion.
- `D:\KSA-Associates\db-verification\test_lease_and_deletion_security.mjs` — Added `SEC-BEH-06` through `SEC-BEH-09`.
- `D:\KSA-Associates\db-verification\verify_phase12_6_staging.py` — Isolated staging PostgreSQL verification harness (Python + Psycopg, refuses `vztdgecraxzzlkadboxy`).
- `D:\KSA-Associates\db-verification\STAGING_VERIFICATION.md` — Usage guide for staging and Deno checks.
- `D:\KSA-Associates\verification\phase12_6_7_review\` and `D:\KSA-Associates\verification\phase12_6_7_review.zip` — Review package + `REVIEW_MANIFEST.txt`.

---

## 3. Pending Security Corrections from Phase 12.7.1 Prompt

- **No Phase 12.7.1 prompt has been supplied in this session yet.** Do not assume or invent Phase 12.7.1 requirements before reading the user's explicit Phase 12.7.1 instructions upon resume.
- Prior Phase 12.6.7 work already resolved all previously identified Phase 12.6.6 findings (`complete_project_publication_op` restriction, direct client table/column write lockdown, safe `CONC-01A` test abort, old-runtime maintenance stubs + DB maintenance gate, and isolated staging Python harness).

---

## 4. Existing Verification Scripts & Paths

### Database & End-to-End Scripts (`D:\KSA-Associates\db-verification\`)
- `D:\KSA-Associates\db-verification\test_lease_and_deletion_security.mjs`
- `D:\KSA-Associates\db-verification\test_recovery_and_cleanup.mjs`
- `D:\KSA-Associates\db-verification\test_concurrency_acceptance.mjs`
- `D:\KSA-Associates\db-verification\test_generation_architecture.mjs`
- `D:\KSA-Associates\db-verification\test_visibility_contract.mjs`
- `D:\KSA-Associates\db-verification\verify_phase12_6_staging.py` (with `D:\KSA-Associates\db-verification\STAGING_VERIFICATION.md`)
- `D:\KSA-Associates\db-verification\verify_phase12_6_acceptance.mjs`
- `D:\KSA-Associates\db-verification\verify_phase12_5_e2e.mjs`
- `D:\KSA-Associates\db-verification\verify_phase12_1_cloudinary.mjs`
- `D:\KSA-Associates\db-verification\probe_generation_capability.mjs`
- `D:\KSA-Associates\db-verification\recover_phase12_6_temp.mjs`
- `D:\KSA-Associates\db-verification\recover_concurrency_fixtures.py`
- `D:\KSA-Associates\db-verification\test_atomic_concurrency.py`
- `D:\KSA-Associates\db-verification\test_connection.py`
- `D:\KSA-Associates\db-verification\e2eVisibilityHelpers.mjs`
- `D:\KSA-Associates\db-verification\supabase-ca.crt`

### SQL Verification Suites (`D:\KSA-Associates\frontend\supabase\tests\`)
- `D:\KSA-Associates\frontend\supabase\tests\001_rls_verification.sql`
- `D:\KSA-Associates\frontend\supabase\tests\002_atomic_draft_project_delete_verification.sql`
- `D:\KSA-Associates\frontend\supabase\tests\003_cloudinary_media_verification.sql`
- `D:\KSA-Associates\frontend\supabase\tests\004_publication_generations_verification.sql`
- `D:\KSA-Associates\frontend\supabase\tests\006_lease_clock_and_deletion_authority_verification.sql`

---

## 5. Latest Observed Test & Build Results (Phase 12.6.7 Checkpoint)

- **Migrations `001`–`005` Status:** Unmodified on disk.
- **Node Syntax Checks (`node --check`):** Passed on `verify_phase12_6_acceptance.mjs`, `test_recovery_and_cleanup.mjs`, `test_lease_and_deletion_security.mjs`.
- **Mocked & Behavioral Security Suites:** **73 / 73 Passed**:
  - `test_lease_and_deletion_security.mjs`: `29/29 passed`
  - `test_recovery_and_cleanup.mjs`: `8/8 passed`
  - `test_concurrency_acceptance.mjs`: `9/9 passed`
  - `test_generation_architecture.mjs`: `14/14 passed`
  - `test_visibility_contract.mjs`: `13/13 passed`
- **Python Staging Script:**
  - `py_compile` & `--dry-run-schema-check`: Passed (`STG-00_LOCAL_ARTIFACT_MANIFEST`, `STG-00_MIG006_CONTRACT_MARKERS`).
  - Production safety guard check targeting `vztdgecraxzzlkadboxy`: Passed (aborted cleanly with exit code `1`).
- **Frontend & Edge Linting (`D:\KSA-Associates\frontend`):**
  - `npm run lint` (`eslint .`): Passed (`0` errors).
  - `npm run lint:ox` (`oxlint`): `0` warnings, `0` errors across `86` files.
  - `npx oxlint supabase\functions supabase\maintenance`: `0` warnings, `0` errors across `9` files.
- **Production Frontend Build:** `npm run build` (`vite build`) succeeded in `2.03s`.
- **Secret Scan (`verification/phase12_6_7_review/` + `frontend/dist/`):** `0` credential/token matches.
- **Disk Space:** `C:\` `10.05 GB` free; `D:\` `59.15 GB` free.

---

## 6. Pending Staging & Production Tasks

1. **Review / Approval:** User review of `D:\KSA-Associates\verification\phase12_6_7_review.zip` and any incoming **Phase 12.7.1** security corrections prompt.
2. **Deno Type-Checking (Not Run Here):** Run `deno check` on `frontend/supabase/functions/*/index.ts` and `frontend/supabase/maintenance/*/index.ts` in an environment with Deno installed.
3. **Isolated Staging Execution (Not Run Here):** Run `verify_phase12_6_staging.py --execute-staging` against a disposable non-production Supabase/PostgreSQL 15+ staging DB (two-session `FOR UPDATE` expiry, direct bypass blocks, tombstone `SKIP LOCKED`, rollback test).
4. **Controlled Production Cutover (Await Explicit Approval):** Follow `D:\KSA-Associates\frontend\supabase\manual\ROLLOUT_RUNBOOK.md` (maintenance deploy -> pre-006 signature drain -> apply Migration `006` -> run transactional `006_..._verification.sql` -> set `TOMBSTONE_RECONCILE_SECRET` -> deploy hardened Edge Functions -> smoke check -> enable `setup_tombstone_reconcile_cron.sql` only after explicit sign-off).
5. **Phase 12.6 Final Acceptance / Browser Verification (Post-Deploy):** Re-run live `verify_phase12_6_acceptance.mjs` and browser UI checks across required viewports before advancing to Phase 13.

---

## 7. Exact Instructions for Resuming Development

1. Open a fresh conversation in workspace `D:\KSA-Associates`.
2. Attach or point the new agent to `D:\KSA-Associates\PROJECT_HANDOVER.md` along with the **Phase 12.7.1 prompt** (or explicit approval instructions for staging/production cutover).
3. Instruct the agent to:
   - Read `D:\KSA-Associates\PROJECT_HANDOVER.md` first.
   - Preserve Migrations `001`–`005` untouched and do **not** apply Migration `006`, deploy Edge Functions, or run live production mutations until approved.
   - Apply any Phase 12.7.1 corrections locally first, re-run the 5 JS suites + ESLint/Oxlint/`vite build`, rebuild any updated review archive if requested, and verify before executing staging or production steps.



## Phase 12.7.1 — Pending Security Corrections

### 1. Safe Publication Operation Abort
- Fix `abort_unstarted_project_publication_op`.
- Prevent cancellation after external Cloudinary mutations have started.
- Remove client-accessible abort authority or implement a durable external-mutation-started marker.
- Preserve stale-worker fencing and recovery requirements.
- Update concurrency tests accordingly.

### 2. Production Rollout Runbook
- Establish Edge Function and database maintenance protection before recording the cutoff timestamp.
- Verify mutation blocking while preserving public reads.
- Resolve active operations and in-flight requests.
- Require both legacy signature drainage and storage reconciliation.
- Keep maintenance active throughout migration and deployment.
- Enable and verify automatic tombstone reconciliation before reopening CMS mutations.

### 3. Isolated Staging Verification
- Use separate Supabase and Cloudinary test resources.
- Verify migrations 001–006 using actual PostgreSQL execution.
- Run real multi-session concurrency tests.
- Test service-role media writes racing against publication and deletion locks.
- Verify Edge Function types, RPC permissions, cron execution and fixture cleanup.

### Resume Checkpoint
Phase 12.7.1 has not been implemented.

Latest reported local regression results: 73/73 passed.

Migration 006 remains unapplied to production.

Do not execute production migrations, deploy production Edge Functions, enable production cron, repair migration history or begin Phase 13 until staging verification and rollout approval are complete.