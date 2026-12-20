# Phase 12.6.7 — Isolated Staging Runtime Verification Guide

Use `db-verification/verify_phase12_6_staging.py` against a **disposable Supabase branch or isolated PostgreSQL 15+ staging instance** ONLY.

> **Hard Safety Guard:** The script immediately aborts if `vztdgecraxzzlkadboxy` appears in `--project-ref`, `--host`, `--user`, or `--functions-url`, and requires typing `ISOLATED_STAGING` before creating any fixture.

## 1. Offline Contract Check (Safe Locally Without Staging DB)

```powershell
D:\KSA-Associates\.db-verification\Scripts\python.exe D:\KSA-Associates\db-verification\verify_phase12_6_staging.py --dry-run-schema-check
```

## 2. Live Isolated Staging Execution

Prerequisites on the isolated staging database:
- Migrations `001` through `005` already applied (plus optionally `--apply-006` if testing fresh `006` apply).
- At least one active row in `public.admin_users`.
- Trusted Supabase/Postgres CA certificate (`PGSSLROOTCERT`, `--sslrootcert`, or system trust store) for `sslmode=verify-full`.

Run:

```powershell
D:\KSA-Associates\.db-verification\Scripts\python.exe D:\KSA-Associates\db-verification\verify_phase12_6_staging.py `
  --execute-staging `
  --project-ref <STAGING_PROJECT_REF> `
  --host <STAGING_POOLER_HOST> `
  --user postgres.<STAGING_PROJECT_REF> `
  --apply-006 `
  --functions-url https://<STAGING_PROJECT_REF>.supabase.co/functions/v1
```

Checks verified:
1. `STG-00_LOCAL_ARTIFACT_MANIFEST` & `STG-00_MIG006_CONTRACT_MARKERS`
2. `STG-01_INDEPENDENT_BACKENDS` (2 separate Postgres backend PIDs under `READ COMMITTED`)
3. `STG-02_TRANSACTIONAL_SQL_006_SUITE` (`006_lease_clock_and_deletion_authority_verification.sql` in rolled-back tx)
4. `STG-03_TWO_SESSION_CLOCK_EXPIRY` (real 2-session `FOR UPDATE` wait crossing `clock_timestamp()` lease expiry -> `40001`)
5. `STG-04_ABORT_UNSTARTED_NO_MUTATION` (`abort_unstarted_project_publication_op` releases lock with generation unchanged)
6. `STG-05_DELETION_AND_TWO_SESSION_TOMBSTONE_CLAIM` (`service_role` deletion finalization + 2-session `SKIP LOCKED` tombstone claiming)
7. `STG-HTTP_*` (optional staging Edge Function anonymous `401` / maintenance `503` check)

## 3. Deno Type-Check Command (When `deno` CLI Is Available)

```powershell
cd D:\KSA-Associates\frontend\supabase\functions
deno check cloudinary-sign-upload/index.ts cloudinary-verify-asset/index.ts cloudinary-delete-asset/index.ts cloudinary-delivery-url/index.ts cloudinary-health/index.ts
cd D:\KSA-Associates\frontend\supabase\maintenance
deno check cloudinary-sign-upload/index.ts cloudinary-verify-asset/index.ts cloudinary-delete-asset/index.ts
```
