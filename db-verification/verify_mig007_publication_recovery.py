"""Standalone targeted Migration 007 regression verifier (Phase 12.7.2).

Strictly targets `hswbwjxedrvqybczfvyw` only (refuses `vztdgecraxzzlkadboxy`).
Runs ONLY isolated publication-recovery tests (no STG-01..09 rerun required).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import uuid
from getpass import getpass
from pathlib import Path
from typing import Any

import psycopg

FORBIDDEN_REF = "vztdgecraxzzlkadboxy"
EXPECTED_REF = "hswbwjxedrvqybczfvyw"
DEFAULT_HOST = "aws-0-ap-south-1.pooler.supabase.com"
DEFAULT_CA = Path(__file__).resolve().parent / "supabase-ca.crt"


def _clear_role(cur: psycopg.Cursor[Any]) -> None:
    cur.execute("RESET ROLE;")
    cur.execute("SELECT set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true);")


def _as_admin(cur: psycopg.Cursor[Any], admin_id: str) -> None:
    cur.execute(
        "SELECT set_config('request.jwt.claim.sub', %s, true), set_config('request.jwt.claim.role', 'authenticated', true);",
        (admin_id,),
    )
    cur.execute("SET LOCAL ROLE authenticated;")


def _as_service(cur: psycopg.Cursor[Any]) -> None:
    cur.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true);")
    cur.execute("SET LOCAL ROLE service_role;")


def main() -> int:
    parser = argparse.ArgumentParser(description="Targeted Migration 007 publication recovery verifier.")
    parser.add_argument("--project-ref", default=EXPECTED_REF)
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--user", default=f"postgres.{EXPECTED_REF}")
    parser.add_argument("--sslrootcert", default=None)
    parser.add_argument("--offline-validate-only", action="store_true")
    args = parser.parse_args()

    combined = " ".join([args.project_ref, args.host, args.user]).lower()
    if FORBIDDEN_REF in combined:
        raise SystemExit(f"ABORTED: Forbidden production ref `{FORBIDDEN_REF}`.")
    if args.project_ref.lower() != EXPECTED_REF or args.user.lower() != f"postgres.{EXPECTED_REF}":
        raise SystemExit(f"ABORTED: Must target `{EXPECTED_REF}` / `postgres.{EXPECTED_REF}`.")

    ca = args.sslrootcert or os.environ.get("PGSSLROOTCERT") or (str(DEFAULT_CA) if DEFAULT_CA.is_file() else None)
    if args.offline_validate_only:
        print(f"OFFLINE_VALIDATE=PASS ref={args.project_ref} ca={Path(ca).name if ca else 'system'}")
        return 0

    if input("Type ISOLATED_STAGING to run targeted Migration 007 verification: ").strip() != "ISOLATED_STAGING":
        raise SystemExit("ABORTED: Confirmation mismatch.")
    pw = getpass("Staging database password (hidden): ")
    if not pw:
        raise SystemExit("ABORTED: Empty password.")

    kwargs: dict[str, Any] = {
        "host": args.host, "port": 5432, "dbname": "postgres",
        "user": args.user, "password": pw, "sslmode": "verify-full", "connect_timeout": 15,
    }
    if ca:
        kwargs["sslrootcert"] = ca

    proj_id = str(uuid.uuid4())
    pub_op = str(uuid.uuid4())
    passed, failed = 0, 0

    def report(name: str, ok: bool, detail: str) -> None:
        nonlocal passed, failed
        if ok:
            passed += 1
        else:
            failed += 1
        print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}", flush=True)

    with psycopg.connect(**kwargs, autocommit=False) as conn:
        try:
            with conn.cursor() as cur:
                # 1. Read-only residual fixture check
                cur.execute("SELECT COUNT(*) FROM public.projects WHERE slug LIKE 'tmp-stg-%';")
                residual = cur.fetchone()[0]
                report("M007-00_RESIDUAL_CHECK", True, f"existing_tmp_stg_projects={residual}")

                cur.execute("SELECT user_id FROM public.admin_users WHERE is_active = true LIMIT 1;")
                admin_row = cur.fetchone()
                if not admin_row:
                    raise SystemExit("ABORTED: No active admin in staging.")
                admin_id = str(admin_row[0])

                # 2. Setup fixture + expired authorized publication op
                cur.execute(
                    "INSERT INTO public.projects (id, slug, title, sector, publication_status) VALUES (%s::uuid, %s, 'M007 Test', 'Residential', 'Draft');",
                    (proj_id, f"tmp-stg-m007-{proj_id[:8]}"),
                )
                conn.commit()

                _as_admin(cur, admin_id)
                cur.execute("SELECT public.acquire_project_publication_op(%s::uuid, %s::uuid, 'Published', 90);", (proj_id, pub_op))
                _clear_role(cur)
                _as_service(cur)
                cur.execute("SELECT public.authorize_project_publication_mutation(%s::uuid, %s::uuid, %s::uuid);", (proj_id, pub_op, admin_id))
                _clear_role(cur)
                cur.execute("UPDATE public.project_publication_ops SET lock_expires_at = pg_catalog.clock_timestamp() - interval '2 seconds' WHERE id = %s::uuid;", (pub_op,))
                conn.commit()

                # 3. First recovery acquire
                _as_service(cur)
                cur.execute("SELECT public.acquire_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, 90);", (proj_id, pub_op, admin_id))
                r1 = cur.fetchone()[0]
                conn.commit()
                rec1_id = str(r1.get("recoveryOperationId", ""))
                report("M007-01_ACQUIRE_RECOVERY", bool(r1.get("acquired")) and bool(rec1_id), f"acquired={r1.get('acquired')}")

                # 4. Duplicate recovery rejected
                _as_service(cur)
                cur.execute("SELECT public.acquire_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, 90);", (proj_id, pub_op, admin_id))
                dup = cur.fetchone()[0]
                conn.commit()
                report("M007-02_DUPLICATE_REJECTED", dup.get("reason") == "publication_recovery_already_in_progress", f"reason={dup.get('reason')}")

                # 5. Partial transition retains recovery_required
                _as_service(cur)
                cur.execute(
                    "SELECT public.complete_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'partial_transition', NULL, NULL, NULL, '{}'::jsonb, 'partial');",
                    (proj_id, pub_op, rec1_id, admin_id),
                )
                part = cur.fetchone()[0]
                conn.commit()
                report("M007-03_PARTIAL_RETAINS_LOCK", part.get("projectState") == "recovery_required", f"state={part.get('projectState')}")

                # 6. Direct authenticated UPDATE blocked during recovery_required
                direct_err = ""
                try:
                    _as_admin(cur, admin_id)
                    cur.execute("UPDATE public.projects SET publication_status = 'Published' WHERE id = %s::uuid;", (proj_id,))
                except psycopg.Error as exc:
                    direct_err = exc.sqlstate or "PY_ERR"
                    conn.rollback()
                else:
                    conn.rollback()
                report("M007-04_DIRECT_UPDATE_BLOCKED", direct_err in ("40001", "42501"), f"sqlstate={direct_err}")

                # 7. Reacquisition after partial_transition succeeds (THE Migration 007 fix!)
                _as_service(cur)
                cur.execute("SELECT public.acquire_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, 90);", (proj_id, pub_op, admin_id))
                r2 = cur.fetchone()[0]
                conn.commit()
                rec2_id = str(r2.get("recoveryOperationId", ""))
                report("M007-05_REACQUIRE_AFTER_PARTIAL", bool(r2.get("acquired")) and rec2_id != rec1_id, f"acquired={r2.get('acquired')}")

                # 8. Stale recovery token rejected (40001)
                stale_err = ""
                try:
                    _as_service(cur)
                    cur.execute(
                        "SELECT public.complete_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'fully_published', 'Published', 1, NULL, %s::jsonb, '');",
                        (proj_id, pub_op, rec1_id, admin_id, json.dumps({"allAssetsVerified": True, "checkedAssets": ["a1"]})),
                    )
                except psycopg.Error as exc:
                    stale_err = exc.sqlstate or "PY_ERR"
                    conn.rollback()
                else:
                    conn.rollback()
                report("M007-06_STALE_TOKEN_REJECTED", stale_err == "40001", f"sqlstate={stale_err}")

                # 9. Valid completion clears lock and leaves 0 residual authority tokens
                _as_service(cur)
                cur.execute(
                    "SELECT public.complete_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'fully_published', 'Published', 1, NULL, %s::jsonb, '');",
                    (proj_id, pub_op, rec2_id, admin_id, json.dumps({"allAssetsVerified": True, "checkedAssets": ["a1"]})),
                )
                done = cur.fetchone()[0]
                _clear_role(cur)
                cur.execute("SELECT COUNT(*) FROM public.deletion_authority_tx_tokens WHERE op_id = %s::uuid;", (pub_op,))
                tok_rem = cur.fetchone()[0]
                cur.execute(
                    "SELECT status, recovery_outcome, updated_at IS NOT NULL, result_payload->>'outcome' FROM public.project_publication_ops WHERE id = %s::uuid;",
                    (pub_op,),
                )
                op_status, op_outcome, has_updated_at, payload_outcome = cur.fetchone()
                cur.execute(
                    "SELECT publication_status, publication_generation, active_publication_op_id FROM public.projects WHERE id = %s::uuid;",
                    (proj_id,),
                )
                p_status, p_gen, p_op = cur.fetchone()
                conn.commit()
                report(
                    "M007-07_COMPLETE_AND_TOKEN_CLEARED",
                    bool(done.get("ok"))
                    and tok_rem == 0
                    and op_status == "completed"
                    and op_outcome == "fully_published"
                    and bool(has_updated_at)
                    and payload_outcome == "fully_published"
                    and p_status == "Published"
                    and p_gen == 1
                    and p_op is None,
                    f"ok={done.get('ok')}, status={op_status}, outcome={op_outcome}, updated_at={has_updated_at}, gen={p_gen}, op_cleared={p_op is None}, residual_tokens={tok_rem}",
                )
        finally:
            conn.rollback()
            with conn.cursor() as cur:
                _clear_role(cur)
                cur.execute("DELETE FROM public.project_publication_ops WHERE project_id = %s::uuid;", (proj_id,))
                cur.execute("DELETE FROM public.projects WHERE id = %s::uuid;", (proj_id,))
                cur.execute("SELECT COUNT(*) FROM public.projects WHERE id = %s::uuid;", (proj_id,))
                rem = cur.fetchone()[0]
            conn.commit()
            print(f"[CLEANUP] remaining_fixture_projects={rem}", flush=True)

    print(f"\nMigration 007 Targeted Verification: {passed}/{passed + failed} passed.")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
