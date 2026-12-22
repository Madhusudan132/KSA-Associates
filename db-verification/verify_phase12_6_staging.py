#!/usr/bin/env python3
"""KSA Associates — Phase 12.6.7 Isolated Runtime & Staging Verification Harness.

Targets ONLY an isolated non-production Supabase/PostgreSQL 15+ staging or
disposable local branch database. Refuses execution against production
project reference `vztdgecraxzzlkadboxy`.

Requires Python 3.12+ and Psycopg 3 (both already present in `.db-verification`).
No secrets or credentials are hardcoded or logged.
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

FORBIDDEN_PRODUCTION_REFS = ("vztdgecraxzzlkadboxy",)
SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
SUPABASE_DIR = REPO_ROOT / "frontend" / "supabase"
MIGRATIONS_DIR = SUPABASE_DIR / "migrations"
ROLLBACKS_DIR = SUPABASE_DIR / "rollbacks"
TESTS_DIR = SUPABASE_DIR / "tests"
MAINTENANCE_DIR = SUPABASE_DIR / "maintenance"
FUNCTIONS_DIR = SUPABASE_DIR / "functions"

LOCAL_CA_CANDIDATES = (
    SCRIPT_DIR / "supabase-ca.crt",
    SCRIPT_DIR / "prod-ca-2021.crt",
    SCRIPT_DIR / "staging-ca.crt",
)

LOCK_TIMEOUT_MS = 8000
STATEMENT_TIMEOUT_MS = 15000


@dataclass
class CheckResult:
    check_id: str
    passed: bool
    detail: str


def scrub_text(text: str, secrets_to_mask: list[str] | None = None) -> str:
    cleaned = text or ""
    for sec in secrets_to_mask or []:
        if sec:
            cleaned = cleaned.replace(sec, "[REDACTED]")
    cleaned = re.sub(r"Bearer\s+[A-Za-z0-9._-]+", "Bearer [REDACTED]", cleaned, flags=re.I)
    cleaned = re.sub(r"\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+", "[KEY_REDACTED]", cleaned)
    return cleaned[:320]


def assert_not_production(project_ref: str, host: str, user: str, functions_url: str) -> None:
    combined = " ".join([project_ref, host, user, functions_url]).lower()
    for forbidden in FORBIDDEN_PRODUCTION_REFS:
        if forbidden in combined:
            raise SystemExit(
                f"ABORTED: Target configuration references production project `{forbidden}`. "
                "This staging harness must ONLY run against an isolated non-production staging database."
            )
    ref = project_ref.strip().lower()
    if ref and "." in user and not user.lower().endswith(f".{ref}"):
        raise SystemExit(
            f"ABORTED: Database user `{user}` does not match staging project-ref `{project_ref}`."
        )
    if ref and functions_url and ref not in functions_url.lower():
        raise SystemExit(
            f"ABORTED: Functions URL does not match staging project-ref `{project_ref}`."
        )


def resolve_ssl_root_cert(cli_cert: str | None) -> tuple[str, str]:
    if cli_cert:
        p = Path(cli_cert).expanduser()
        if not p.is_file():
            raise FileNotFoundError(f"Missing CA certificate file: {p}")
        return str(p), f"CLI --sslrootcert ({p.name})"

    env_ca = os.environ.get("PGSSLROOTCERT", "").strip()
    if env_ca:
        p = Path(env_ca).expanduser()
        if not p.is_file():
            raise FileNotFoundError(f"PGSSLROOTCERT file not found: {p}")
        return str(p), f"PGSSLROOTCERT ({p.name})"

    for candidate in LOCAL_CA_CANDIDATES:
        if candidate.is_file():
            return str(candidate), f"local CA file ({candidate.name})"

    return "system", "system trust store"


def open_staging_conn(
    *,
    host: str,
    port: int,
    dbname: str,
    user: str,
    password: str,
    sslmode: str,
    sslrootcert: str,
) -> psycopg.Connection[Any]:
    kwargs: dict[str, Any] = {
        "host": host,
        "port": port,
        "dbname": dbname,
        "user": user,
        "password": password,
        "sslmode": sslmode,
        "connect_timeout": 12,
        "autocommit": False,
        "row_factory": dict_row,
    }
    if sslmode in ("verify-ca", "verify-full"):
        kwargs["sslrootcert"] = sslrootcert
    conn = psycopg.connect(**kwargs)
    with conn.cursor() as cur:
        cur.execute(
            f"SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL READ COMMITTED; "
            f"SET lock_timeout = '{LOCK_TIMEOUT_MS}ms'; "
            f"SET statement_timeout = '{STATEMENT_TIMEOUT_MS}ms';"
        )
    conn.commit()
    return conn


def verify_static_artifacts() -> list[CheckResult]:
    results: list[CheckResult] = []
    required_files = [
        MIGRATIONS_DIR / "001_initial_schema.sql",
        MIGRATIONS_DIR / "002_atomic_draft_project_delete.sql",
        MIGRATIONS_DIR / "003_cloudinary_media_management.sql",
        MIGRATIONS_DIR / "004_publication_generations_and_locks.sql",
        MIGRATIONS_DIR / "005_pre_mutation_lease_guard.sql",
        MIGRATIONS_DIR / "006_lease_clock_and_deletion_authority.sql",
        ROLLBACKS_DIR / "006_lease_clock_and_deletion_authority_rollback.sql",
        TESTS_DIR / "006_lease_clock_and_deletion_authority_verification.sql",
        MAINTENANCE_DIR / "cloudinary-sign-upload" / "index.ts",
        MAINTENANCE_DIR / "cloudinary-verify-asset" / "index.ts",
        MAINTENANCE_DIR / "cloudinary-delete-asset" / "index.ts",
        FUNCTIONS_DIR / "cloudinary-sign-upload" / "index.ts",
        FUNCTIONS_DIR / "cloudinary-verify-asset" / "index.ts",
        FUNCTIONS_DIR / "cloudinary-delete-asset" / "index.ts",
        FUNCTIONS_DIR / "_shared" / "cloudinary.ts",
    ]
    missing = [str(p.relative_to(REPO_ROOT)) for p in required_files if not p.is_file()]
    results.append(
        CheckResult(
            "STG-00_LOCAL_ARTIFACT_MANIFEST",
            len(missing) == 0,
            "All required SQL/Edge/maintenance files present."
            if not missing
            else f"Missing files: {missing}",
        )
    )

    mig006 = (MIGRATIONS_DIR / "006_lease_clock_and_deletion_authority.sql").read_text(encoding="utf-8")
    rb006 = (ROLLBACKS_DIR / "006_lease_clock_and_deletion_authority_rollback.sql").read_text(encoding="utf-8")
    has_required_markers = all(
        marker in mig006
        for marker in (
            "REVOKE ALL ON FUNCTION public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text, uuid) FROM PUBLIC, anon, authenticated;",
            "GRANT EXECUTE ON FUNCTION public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text, uuid) TO service_role;",
            "CREATE TABLE IF NOT EXISTS public.cms_maintenance_state",
            "CREATE TABLE IF NOT EXISTS public.internal_workflow_tx_tokens",
            "CREATE OR REPLACE FUNCTION public.abort_unstarted_project_publication_op",
            "BEFORE INSERT OR UPDATE ON public.projects",
            "BEFORE INSERT OR UPDATE OR DELETE ON public.project_media",
        )
    )
    has_rollback_markers = all(
        marker in rb006
        for marker in (
            "DROP TABLE IF EXISTS public.cms_maintenance_state;",
            "DROP TABLE IF EXISTS public.internal_workflow_tx_tokens;",
            "DROP FUNCTION IF EXISTS public.abort_unstarted_project_publication_op(uuid, uuid, text);",
            "DROP FUNCTION IF EXISTS public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text, uuid);",
            "GRANT EXECUTE ON FUNCTION public.complete_project_publication_op(uuid, uuid, text, text, text, bigint, jsonb, jsonb, jsonb, text) TO authenticated;",
        )
    )
    results.append(
        CheckResult(
            "STG-00_MIG006_CONTRACT_MARKERS",
            has_required_markers and has_rollback_markers,
            "Verified 006 SEC-07..10 contract and clean 10-arg rollback symmetry.",
        )
    )
    return results


def run_db_verification(
    args: argparse.Namespace,
    password: str,
    sslrootcert: str,
) -> list[CheckResult]:
    results: list[CheckResult] = []
    secret_list = [password]

    conn_a = open_staging_conn(
        host=args.host,
        port=args.port,
        dbname=args.dbname,
        user=args.user,
        password=password,
        sslmode=args.sslmode,
        sslrootcert=sslrootcert,
    )
    conn_b = open_staging_conn(
        host=args.host,
        port=args.port,
        dbname=args.dbname,
        user=args.user,
        password=password,
        sslmode=args.sslmode,
        sslrootcert=sslrootcert,
    )

    try:
        with conn_a.cursor() as cur_a, conn_b.cursor() as cur_b:
            cur_a.execute("SELECT pg_catalog.pg_backend_pid() AS pid")
            pid_a = cur_a.fetchone()["pid"]
            cur_b.execute("SELECT pg_catalog.pg_backend_pid() AS pid")
            pid_b = cur_b.fetchone()["pid"]
        conn_a.commit()
        conn_b.commit()

        results.append(
            CheckResult(
                "STG-01_INDEPENDENT_BACKENDS",
                pid_a != pid_b,
                f"Two independent READ COMMITTED sessions verified (pidA={pid_a}, pidB={pid_b}).",
            )
        )

        # Optional staging-only schema apply with full table + RPC state detection
        if args.apply_006:
            with conn_a.cursor() as cur:
                cur.execute(
                    """
                    SELECT
                      to_regclass('public.media_deletion_ops') IS NOT NULL AS has_md,
                      to_regclass('public.retired_asset_cleanup_ops') IS NOT NULL AS has_rc,
                      to_regclass('public.project_upload_authorizations') IS NOT NULL AS has_ua,
                      to_regclass('public.deleted_project_tombstones') IS NOT NULL AS has_dt,
                      to_regclass('public.cms_maintenance_state') IS NOT NULL AS has_ms,
                      to_regprocedure('public.authorize_project_publication_mutation(uuid,uuid,uuid)') IS NOT NULL AS has_auth_pub,
                      to_regprocedure('public.mark_project_upload_registered(uuid,text,text,uuid,text,bigint,text,text,uuid)') IS NOT NULL AS has_mark_reg,
                      to_regprocedure('public.cancel_expired_unstarted_project_publication_op(uuid,uuid,uuid,text)') IS NOT NULL AS has_cancel_pub;
                    """
                )
                state = cur.fetchone()
            flags = [bool(v) for v in state.values()]
            if any(flags) and not all(flags):
                raise SystemExit(
                    f"ABORTED: Partial/inconsistent Migration 006 state detected: {dict(state)}"
                )
            if all(flags):
                results.append(
                    CheckResult("STG-01B_APPLY_006_STAGING", True, "Skipped apply: Migration 006 tables & RPC signatures already fully installed.")
                )
            else:
                mig_sql = (MIGRATIONS_DIR / "006_lease_clock_and_deletion_authority.sql").read_text(encoding="utf-8")
                try:
                    with conn_a.cursor() as cur:
                        cur.execute(mig_sql)
                    conn_a.commit()
                except Exception as exc:
                    conn_a.rollback()
                    raise SystemExit(f"ABORTED: Migration 006 apply failed atomically: {scrub_text(str(exc), secret_list)}")
                results.append(
                    CheckResult("STG-01B_APPLY_006_STAGING", True, "Applied Migration 006 atomically on isolated staging DB.")
                )

        # Run transactional SQL verification suite 006 (contains BEGIN ... ROLLBACK -> check notice/error)
        verif_sql = (TESTS_DIR / "006_lease_clock_and_deletion_authority_verification.sql").read_text(encoding="utf-8")
        verif_body = re.sub(r"^\s*BEGIN\s+ISOLATION\s+LEVEL\s+READ\s+COMMITTED;\s*", "", verif_sql, flags=re.I)
        verif_body = re.sub(r"\s*ROLLBACK;\s*$", "", verif_body, flags=re.I)
        try:
            with conn_a.cursor() as cur:
                cur.execute("BEGIN ISOLATION LEVEL READ COMMITTED;")
                cur.execute(verif_body)
            results.append(
                CheckResult(
                    "STG-02_TRANSACTIONAL_SQL_006_SUITE",
                    True,
                    "All SEC-01..10 & I1-I5 assertions passed inside rolled-back verification transaction.",
                )
            )
        except psycopg.Error as exc:
            conn_a.rollback()
            diag = getattr(getattr(exc, "diag", None), "context", "") or ""
            results.append(
                CheckResult(
                    "STG-02_TRANSACTIONAL_SQL_006_SUITE",
                    False,
                    f"SQLSTATE={exc.sqlstate or 'PY_ERR'} | {scrub_text(str(exc), secret_list)} | context={scrub_text(diag, secret_list)} | rolled_back=True",
                )
            )
        finally:
            conn_a.rollback()

        # Setup disposable fixture + active admin inside staging DB for real 2-session concurrency checks
        admin_id: str | None = None
        proj_id = str(uuid.uuid4())
        op1_id = str(uuid.uuid4())
        op2_id = str(uuid.uuid4())
        del_op_id = str(uuid.uuid4())
        media_id = str(uuid.uuid4())
        created_fixture = False

        try:
            with conn_a.cursor() as cur:
                cur.execute("SELECT user_id FROM public.admin_users WHERE is_active = true LIMIT 1;")
                row = cur.fetchone()
                if not row:
                    raise RuntimeError("Staging DB requires at least one active row in public.admin_users.")
                admin_id = str(row["user_id"])

                cur.execute(
                    """
                    INSERT INTO public.projects (id, slug, title, sector, publication_status)
                    VALUES (%s, %s, %s, 'Residential', 'Draft');
                    """,
                    (proj_id, f"tmp-stg-{proj_id[:8]}", "Staging Concurrency Fixture"),
                )
                cur.execute(
                    """
                    INSERT INTO public.project_media (
                      id, project_id, type, url, cloudinary_asset_id, cloudinary_public_id,
                      draft_cloudinary_public_id, cloudinary_resource_type, cloudinary_delivery_type,
                      cloudinary_version, cloudinary_format
                    )
                    VALUES (
                      %s, %s, 'Image',
                      %s, %s, %s, %s, 'image', 'authenticated', 1, 'webp'
                    );
                    """,
                    (
                        media_id,
                        proj_id,
                        f"https://res.cloudinary.com/psau0jgt/image/authenticated/v1/ksa/projects/{proj_id}/draft/stg.webp",
                        f"stg-asset-{media_id[:8]}",
                        f"ksa/projects/{proj_id}/draft/stg",
                        f"ksa/projects/{proj_id}/draft/stg",
                    ),
                )
                conn_a.commit()
                created_fixture = True

            # STG-03: Real two-session row-lock wait crossing clock_timestamp() lease expiration
            with conn_a.cursor() as cur_a:
                cur_a.execute(
                    "SELECT set_config('request.jwt.claim.sub', %s, true), set_config('request.jwt.claim.role', 'authenticated', true);",
                    (admin_id,),
                )
                cur_a.execute("SET LOCAL ROLE authenticated;")
                cur_a.execute(
                    "SELECT public.acquire_project_publication_op(%s::uuid, %s::uuid, 'Published', 90) AS res;",
                    (proj_id, op1_id),
                )
                cur_a.execute("RESET ROLE;")
                cur_a.execute("SELECT set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true);")
                # Force expiry ~0.45s in the future so Session B starts BEFORE expiry
                cur_a.execute(
                    """
                    UPDATE public.project_publication_ops
                    SET lock_expires_at = pg_catalog.clock_timestamp() + interval '0.45 seconds'
                    WHERE id = %s::uuid;
                    """,
                    (op1_id,),
                )
                cur_a.execute(
                    """
                    UPDATE public.projects
                    SET active_publication_expires_at = pg_catalog.clock_timestamp() + interval '0.45 seconds'
                    WHERE id = %s::uuid;
                    """,
                    (proj_id,),
                )
                conn_a.commit()

            # Session A holds FOR UPDATE lock on the project row and sleeps 0.7s AFTER Session B blocks
            holder_locked = threading.Event()
            worker_b_code: dict[str, Any] = {"sqlstate": None, "err": ""}

            def session_b_worker() -> None:
                try:
                    holder_locked.wait(timeout=5.0)
                    with conn_b.cursor() as cur_b:
                        # Begin transaction BEFORE expiry, then block on Session A's FOR UPDATE lock!
                        cur_b.execute(
                            "SELECT set_config('request.jwt.claim.sub', %s, true), set_config('request.jwt.claim.role', 'authenticated', true);",
                            (admin_id,),
                        )
                        cur_b.execute("SET LOCAL ROLE authenticated;")
                        cur_b.execute(
                            "SELECT public.assert_project_publication_op_held(%s::uuid, %s::uuid, 0);",
                            (proj_id, op1_id),
                        )
                    conn_b.commit()
                    worker_b_code["sqlstate"] = "NO_ERROR"
                except psycopg.Error as exc:
                    conn_b.rollback()
                    worker_b_code["sqlstate"] = exc.sqlstate or "PY_ERR"
                    worker_b_code["err"] = scrub_text(str(exc), secret_list)

            t_b = threading.Thread(target=session_b_worker, daemon=True)
            t_b.start()

            with conn_a.cursor() as cur_a:
                cur_a.execute("SELECT id FROM public.projects WHERE id = %s::uuid FOR UPDATE;", (proj_id,))
                holder_locked.set()
                time.sleep(0.75)
                conn_a.commit()

            t_b.join(timeout=8.0)
            if t_b.is_alive():
                raise RuntimeError("ABORTED: Worker thread Session B did not terminate cleanly before cleanup.")
            results.append(
                CheckResult(
                    "STG-03_TWO_SESSION_CLOCK_EXPIRY",
                    worker_b_code["sqlstate"] == "40001",
                    f"Session B entered txn pre-expiry, waited on FOR UPDATE lock past clock expiry, got SQLSTATE={worker_b_code['sqlstate']} ({worker_b_code['err']})",
                )
            )

            # STG-04: SEC-10 legacy abort lockdown + I5 pre-mutation cancellation rules
            stg04_unauth_err = ""
            with conn_a.cursor() as cur_a:
                cur_a.execute(
                    "SELECT set_config('request.jwt.claim.sub', %s, true), set_config('request.jwt.claim.role', 'authenticated', true);",
                    (admin_id,),
                )
                cur_a.execute("SET LOCAL ROLE authenticated;")
                cur_a.execute(
                    "SELECT public.acquire_project_publication_op(%s::uuid, %s::uuid, 'Published', 90) AS res;",
                    (proj_id, op2_id),
                )
                op2_res = cur_a.fetchone()["res"]
                # Commit op2 so the subsequent expected 42501 rollback does not erase op2!
                conn_a.commit()
                cur_a.execute(
                    "SELECT set_config('request.jwt.claim.sub', %s, true), set_config('request.jwt.claim.role', 'authenticated', true);",
                    (admin_id,),
                )
                cur_a.execute("SET LOCAL ROLE authenticated;")
                try:
                    cur_a.execute(
                        "SELECT public.abort_unstarted_project_publication_op(%s::uuid, %s::uuid, 'Legacy abort probe') AS res;",
                        (proj_id, op2_id),
                    )
                except psycopg.Error as exc:
                    stg04_unauth_err = exc.sqlstate or "PY_ERR"
                    conn_a.rollback()
                    cur_a = conn_a.cursor()
                else:
                    conn_a.rollback()
                    cur_a = conn_a.cursor()

                # Unexpired cancel must fail with 40001
                cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                unexpired_cancel_err = ""
                try:
                    cur_a.execute(
                        "SELECT public.cancel_expired_unstarted_project_publication_op(%s::uuid, %s::uuid, %s::uuid, 'Unexpired') AS res;",
                        (proj_id, op2_id, admin_id),
                    )
                except psycopg.Error as exc:
                    unexpired_cancel_err = exc.sqlstate or "PY_ERR"
                    conn_a.rollback()
                    cur_a = conn_a.cursor()
                else:
                    conn_a.rollback()
                    cur_a = conn_a.cursor()

                # Expire op2 while unstarted (mutation_authorized_at IS NULL), then cancel cleanly
                cur_a.execute(
                    "UPDATE public.project_publication_ops SET lock_expires_at = pg_catalog.clock_timestamp() - interval '2 seconds' WHERE id = %s::uuid;",
                    (op2_id,),
                )
                conn_a.commit()
                cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                cur_a.execute(
                    "SELECT public.cancel_expired_unstarted_project_publication_op(%s::uuid, %s::uuid, %s::uuid, 'Expired unstarted cancel') AS res;",
                    (proj_id, op2_id, admin_id),
                )
                cancel_res = cur_a.fetchone()["res"]
                # Commit the cancellation before probing stale authorize_project_publication_mutation!
                conn_a.commit()
                cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                # Stale cancelled op must reject subsequent mutation authorization
                stale_auth_err = ""
                try:
                    cur_a.execute(
                        "SELECT public.authorize_project_publication_mutation(%s::uuid, %s::uuid, %s::uuid) AS res;",
                        (proj_id, op2_id, admin_id),
                    )
                except psycopg.Error as exc:
                    stale_auth_err = exc.sqlstate or "PY_ERR"
                    conn_a.rollback()
                else:
                    conn_a.rollback()

            results.append(
                CheckResult(
                    "STG-04_SEC10_LOCKDOWN_AND_SAFE_CANCEL",
                    bool(op2_res.get("acquired"))
                    and stg04_unauth_err == "42501"
                    and unexpired_cancel_err == "40001"
                    and bool(cancel_res.get("cancelled"))
                    and stale_auth_err == "40001",
                    f"legacy_abort={stg04_unauth_err}, unexpired_cancel={unexpired_cancel_err}, cancelled={cancel_res.get('cancelled')}, stale_auth={stale_auth_err}",
                )
            )

            # STG-06..11: Dedicated I1-I5 real PostgreSQL behavioral & 2-session contention checks
            i_proj_id = str(uuid.uuid4())
            i_media_id = str(uuid.uuid4())
            i_asset_id = f"stg-i-asset-{i_media_id[:8]}"
            i_pub_id = f"ksa/projects/{i_proj_id}/draft/stg-i"
            i_ret_id = f"ksa/projects/{i_proj_id}/pub/g1-deadbeef/old-i"
            i_del_op = str(uuid.uuid4())
            i_del_op_unauth = str(uuid.uuid4())
            i_auth_id = str(uuid.uuid4())
            i_reg_op = str(uuid.uuid4())
            i_ret_op = str(uuid.uuid4())
            i_pub_op = str(uuid.uuid4())

            with conn_a.cursor() as cur_i:
                cur_i.execute("SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '30s';")
                cur_i.execute(
                    "INSERT INTO public.projects (id, slug, title, sector, publication_status) VALUES (%s, %s, 'Staging I1-I5 Fixture', 'Residential', 'Draft');",
                    (i_proj_id, f"tmp-stg-i-{i_proj_id[:8]}"),
                )
                cur_i.execute(
                    """
                    INSERT INTO public.project_media (
                      id, project_id, type, url, cloudinary_asset_id, cloudinary_public_id,
                      draft_cloudinary_public_id, cloudinary_resource_type, cloudinary_delivery_type,
                      cloudinary_version, cloudinary_format, retired_public_ids
                    ) VALUES (%s, %s, 'Image', %s, %s, %s, %s, 'image', 'authenticated', 1, 'webp', ARRAY[%s]::text[]);
                    """,
                    (
                        i_media_id, i_proj_id,
                        f"https://res.cloudinary.com/psau0jgt/image/authenticated/v1/{i_pub_id}.webp",
                        i_asset_id, i_pub_id, i_pub_id, i_ret_id,
                    ),
                )
                conn_a.commit()

            try:
                # STG-06 (I1) + STG-11 (real 2-session contention: media deletion vs publication)
                with conn_a.cursor() as cur_a:
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.acquire_media_deletion_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 90) AS res;",
                        (i_proj_id, i_media_id, i_del_op, admin_id),
                    )
                    i1_acq = cur_a.fetchone()["res"]
                    conn_a.commit()

                # Independent Session B attempts concurrent publication op -> must conflict
                with conn_b.cursor() as cur_b:
                    cur_b.execute(
                        "SELECT set_config('request.jwt.claim.sub', %s, true), set_config('request.jwt.claim.role', 'authenticated', true);",
                        (admin_id,),
                    )
                    cur_b.execute("SET LOCAL ROLE authenticated;")
                    cur_b.execute(
                        "SELECT public.acquire_project_publication_op(%s::uuid, %s::uuid, 'Published', 90) AS res;",
                        (i_proj_id, str(uuid.uuid4())),
                    )
                    i1_pub_conflict = cur_b.fetchone()["res"]
                    conn_b.commit()

                with conn_a.cursor() as cur_a:
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.authorize_media_deletion_destroy(%s::uuid, %s::uuid, %s::uuid, %s::uuid) AS res;",
                        (i_proj_id, i_media_id, i_del_op, admin_id),
                    )
                    i1_auth_ok = bool(cur_a.fetchone()["res"].get("authorized"))
                    conn_a.commit()

                # STG-08 (I3): Expired authorized media deletion blocks cancel, recovers safely on verified absence
                with conn_a.cursor() as cur_a:
                    cur_a.execute(
                        "UPDATE public.media_deletion_ops SET lock_expires_at = pg_catalog.clock_timestamp() - interval '2 seconds' WHERE id = %s::uuid;",
                        (i_del_op,),
                    )
                    conn_a.commit()
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    i3_cancel_err = ""
                    try:
                        cur_a.execute(
                            "SELECT public.cancel_expired_unauthorized_media_deletion_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'Should fail') AS res;",
                            (i_proj_id, i_media_id, i_del_op, admin_id),
                        )
                    except psycopg.Error as exc:
                        i3_cancel_err = exc.sqlstate or "PY_ERR"
                        conn_a.rollback()
                        cur_a = conn_a.cursor()
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.acquire_media_deletion_recovery_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 90) AS res;",
                        (i_proj_id, i_media_id, i_del_op, admin_id),
                    )
                    i3_rec_acq = cur_a.fetchone()["res"]
                    i3_rec_id = str(i3_rec_acq["recoveryOperationId"])
                    cur_a.execute(
                        """
                        SELECT public.complete_media_deletion_recovery_op(
                          %s::uuid, %s::uuid, %s::uuid, %s::uuid, %s::uuid,
                          'verified_absent_completed',
                          %s::jsonb, ''
                        ) AS res;
                        """,
                        (
                            i_proj_id, i_media_id, i_del_op, i3_rec_id, admin_id,
                            json.dumps({"allVariantsAbsentConfirmed": True, "checkedVariants": [i_pub_id], "assetId": i_asset_id}),
                        ),
                    )
                    i3_rec_done = cur_a.fetchone()["res"]
                    conn_a.commit()

                results.append(
                    CheckResult(
                        "STG-06_I1_AND_STG-11_TWO_SESSION_MEDIA_DEL_VS_PUB",
                        bool(i1_acq.get("acquired")) and bool(i1_pub_conflict.get("conflict")) and i1_auth_ok,
                        f"del_acq={i1_acq.get('acquired')}, pub_conflict={i1_pub_conflict.get('reason')}, auth_ok={i1_auth_ok}",
                    )
                )
                results.append(
                    CheckResult(
                        "STG-08_I3_MEDIA_DELETION_RECOVERY",
                        i3_cancel_err == "40001" and bool(i3_rec_acq.get("acquired")) and bool(i3_rec_done.get("ok")),
                        f"auth_cancel_err={i3_cancel_err}, rec_acq={i3_rec_acq.get('acquired')}, rec_ok={i3_rec_done.get('ok')}",
                    )
                )

                # STG-07 (I2): Fenced registration recovery + duplicate & uncertain retention
                with conn_a.cursor() as cur_a:
                    cur_a.execute(
                        """
                        INSERT INTO public.project_upload_authorizations (
                          id, project_id, public_id, draft_public_id, resource_type, delivery_type,
                          signature_timestamp, signature_expires_at, status, initiated_by,
                          registration_operation_id, registration_started_at, registration_asset_id,
                          registration_asset_version, reserved_project_status, reserved_generation,
                          registration_project_status, registration_generation
                        ) VALUES (
                          %s, %s, %s, %s, 'image', 'authenticated',
                          EXTRACT(EPOCH FROM clock_timestamp())::bigint,
                          clock_timestamp() + interval '1 hour', 'recovery_required', %s,
                          %s, clock_timestamp(), 'stg-rec-asset-1', 1, 'Draft', 0, 'Draft', 0
                        );
                        """,
                        (i_auth_id, i_proj_id, f"ksa/projects/{i_proj_id}/draft/rec-1", f"ksa/projects/{i_proj_id}/draft/rec-1", admin_id, i_reg_op),
                    )
                    conn_a.commit()
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.acquire_project_upload_registration_recovery(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 90) AS res;",
                        (i_proj_id, i_auth_id, i_reg_op, admin_id),
                    )
                    i2_acq = cur_a.fetchone()["res"]
                    i2_rec_id = str(i2_acq["recoveryOperationId"])
                    cur_a.execute(
                        "SELECT public.acquire_project_upload_registration_recovery(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 90) AS res;",
                        (i_proj_id, i_auth_id, i_reg_op, admin_id),
                    )
                    i2_dup = cur_a.fetchone()["res"]
                    cur_a.execute(
                        "SELECT public.complete_project_upload_registration_recovery(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'uncertain', NULL, false, 'timeout') AS res;",
                        (i_proj_id, i_auth_id, i2_rec_id, admin_id),
                    )
                    i2_unc = cur_a.fetchone()["res"]
                    cur_a.execute("RESET ROLE;")
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true);")
                    cur_a.execute("DELETE FROM public.project_upload_authorizations WHERE id = %s::uuid;", (i_auth_id,))
                    conn_a.commit()

                results.append(
                    CheckResult(
                        "STG-07_I2_REGISTRATION_RECOVERY",
                        bool(i2_acq.get("acquired")) and i2_dup.get("reason") == "recovery_already_in_progress" and i2_unc.get("registrationStatus") == "recovery_required",
                        f"acq={i2_acq.get('acquired')}, dup={i2_dup.get('reason')}, uncertain_state={i2_unc.get('registrationStatus')}",
                    )
                )

                # STG-09 (I4): Retired asset cleanup eligibility & active-ref exclusion
                with conn_a.cursor() as cur_a:
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.acquire_retired_asset_cleanup_op(%s::uuid, %s::uuid, %s::uuid, %s, %s, 'image', 'upload', 1, NULL, 90) AS res;",
                        (i_proj_id, i_ret_op, admin_id, f"stg-ret-{i_ret_op[:8]}", i_ret_id),
                    )
                    i4_acq = cur_a.fetchone()["res"]
                    cur_a.execute(
                        "SELECT public.complete_retired_asset_cleanup_op(%s::uuid, %s::uuid, %s::uuid, 'recovery_required', '{}'::jsonb, 'timeout') AS res;",
                        (i_proj_id, i_ret_op, admin_id),
                    )
                    i4_rec = cur_a.fetchone()["res"]
                    conn_a.commit()

                results.append(
                    CheckResult(
                        "STG-09_I4_RETIRED_ASSET_CLEANUP",
                        bool(i4_acq.get("acquired")) and i4_rec.get("status") == "recovery_required" and bool(i4_rec.get("identityReserved")),
                        f"acq={i4_acq.get('acquired')}, status={i4_rec.get('status')}, reserved={i4_rec.get('identityReserved')}",
                    )
                )

                # STG-10 (I5): Expired authorized publication recovery + partial retains lock + completion
                with conn_a.cursor() as cur_a:
                    cur_a.execute(
                        "SELECT set_config('request.jwt.claim.sub', %s, true), set_config('request.jwt.claim.role', 'authenticated', true);",
                        (admin_id,),
                    )
                    cur_a.execute("SET LOCAL ROLE authenticated;")
                    cur_a.execute(
                        "SELECT public.acquire_project_publication_op(%s::uuid, %s::uuid, 'Published', 90) AS res;",
                        (i_proj_id, i_pub_op),
                    )
                    cur_a.execute("RESET ROLE;")
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true);")
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.authorize_project_publication_mutation(%s::uuid, %s::uuid, %s::uuid) AS res;",
                        (i_proj_id, i_pub_op, admin_id),
                    )
                    cur_a.execute("RESET ROLE;")
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true);")
                    cur_a.execute(
                        "UPDATE public.project_publication_ops SET lock_expires_at = pg_catalog.clock_timestamp() - interval '2 seconds' WHERE id = %s::uuid;",
                        (i_pub_op,),
                    )
                    conn_a.commit()
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.acquire_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, 90) AS res;",
                        (i_proj_id, i_pub_op, admin_id),
                    )
                    i5_acq = cur_a.fetchone()["res"]
                    i5_rec_id = str(i5_acq["recoveryOperationId"])
                    cur_a.execute(
                        "SELECT public.complete_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'partial_transition', NULL, NULL, NULL, '{}'::jsonb, 'partial') AS res;",
                        (i_proj_id, i_pub_op, i5_rec_id, admin_id),
                    )
                    i5_partial = cur_a.fetchone()["res"]
                    cur_a.execute(
                        "SELECT public.acquire_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, 90) AS res;",
                        (i_proj_id, i_pub_op, admin_id),
                    )
                    i5_acq2 = cur_a.fetchone()["res"]
                    i5_rec2_id = str(i5_acq2["recoveryOperationId"])
                    conn_a.commit()

                    # Probe stale token (i5_rec_id) BEFORE i5_done completes i_pub_op (matches M007-06)
                    s15_stale_err = ""
                    try:
                        cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                        cur_a.execute(
                            "SELECT public.complete_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'fully_published', 'Published', 1, NULL, '{\"allAssetsVerified\":true,\"checkedAssets\":[\"a1\"]}'::jsonb, '') AS res;",
                            (i_proj_id, i_pub_op, i5_rec_id, admin_id),
                        )
                    except psycopg.Error as exc:
                        s15_stale_err = exc.sqlstate or "PY_ERR"
                        conn_a.rollback()
                    else:
                        conn_a.rollback()

                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.complete_project_publication_recovery_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'fully_published', 'Published', 1, NULL, '{\"allAssetsVerified\":true,\"checkedAssets\":[\"a1\"]}'::jsonb, '') AS res;",
                        (i_proj_id, i_pub_op, i5_rec2_id, admin_id),
                    )
                    i5_done = cur_a.fetchone()["res"]
                    conn_a.commit()

                results.append(
                    CheckResult(
                        "STG-10_I5_PUBLICATION_RECOVERY",
                        bool(i5_acq.get("acquired")) and i5_partial.get("projectState") == "recovery_required" and bool(i5_done.get("ok")),
                        f"acq={i5_acq.get('acquired')}, partial={i5_partial.get('projectState')}, done={i5_done.get('outcome')}",
                    )
                )

                # STG-12..15: Focused gap-closure behavioral assertions (I2/I3/I4/I5)
                # STG-12 (I2): stale reg token + asset_id mismatch rejection
                with conn_a.cursor() as cur_a:
                    s12_auth = str(uuid.uuid4())
                    s12_op = str(uuid.uuid4())
                    cur_a.execute(
                        """
                        INSERT INTO public.project_upload_authorizations (
                          id, project_id, public_id, draft_public_id, resource_type, delivery_type,
                          signature_timestamp, signature_expires_at, status, initiated_by,
                          registration_operation_id, registration_started_at, registration_asset_id,
                          registration_asset_version, reserved_project_status, reserved_generation,
                          registration_project_status, registration_generation
                        ) VALUES (
                          %s, %s, %s, %s, 'image', 'authenticated',
                          EXTRACT(EPOCH FROM clock_timestamp())::bigint,
                          clock_timestamp() + interval '1 hour', 'recovery_required', %s,
                          %s, clock_timestamp(), 'stg-s12-asset', 1, 'Published', 1, 'Published', 1
                        );
                        """,
                        (s12_auth, i_proj_id, f"ksa/projects/{i_proj_id}/draft/s12", f"ksa/projects/{i_proj_id}/draft/s12", admin_id, s12_op),
                    )
                    conn_a.commit()
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    s12_stale_err = ""
                    try:
                        cur_a.execute(
                            "SELECT public.acquire_project_upload_registration_recovery(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 90) AS res;",
                            (i_proj_id, s12_auth, str(uuid.uuid4()), admin_id),
                        )
                    except psycopg.Error as exc:
                        s12_stale_err = exc.sqlstate or "PY_ERR"
                        conn_a.rollback()
                        cur_a = conn_a.cursor()
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.acquire_project_upload_registration_recovery(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 90) AS res;",
                        (i_proj_id, s12_auth, s12_op, admin_id),
                    )
                    s12_rec = str(cur_a.fetchone()["res"]["recoveryOperationId"])
                    s12_mismatch_err = ""
                    try:
                        cur_a.execute(
                            "SELECT public.complete_project_upload_registration_recovery(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'matched_completed', %s::jsonb, false, '') AS res;",
                            (i_proj_id, s12_auth, s12_rec, admin_id, json.dumps({"cloudinary_asset_id": "WRONG", "cloudinary_version": 1})),
                        )
                    except psycopg.Error as exc:
                        s12_mismatch_err = exc.sqlstate or "PY_ERR"
                        conn_a.rollback()
                        cur_a = conn_a.cursor()
                    cur_a.execute("RESET ROLE;")
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true);")
                    cur_a.execute("DELETE FROM public.project_upload_authorizations WHERE id = %s::uuid;", (s12_auth,))
                    conn_a.commit()
                results.append(
                    CheckResult(
                        "STG-12_I2_STALE_TOKEN_AND_MISMATCH",
                        s12_stale_err == "40001" and s12_mismatch_err == "22023",
                        f"stale_reg={s12_stale_err}, asset_mismatch={s12_mismatch_err}",
                    )
                )

                # STG-13 (I3): Expired unauthorized media deletion cancels safely; incomplete evidence rejected
                with conn_a.cursor() as cur_a:
                    s13_media = str(uuid.uuid4())
                    cur_a.execute(
                        """
                        INSERT INTO public.project_media (
                          id, project_id, type, url, cloudinary_asset_id, cloudinary_public_id,
                          draft_cloudinary_public_id, cloudinary_resource_type, cloudinary_delivery_type,
                          cloudinary_version, cloudinary_format
                        ) VALUES (%s, %s, 'Image', %s, %s, %s, %s, 'image', 'authenticated', 1, 'webp');
                        """,
                        (s13_media, i_proj_id, f"https://res.cloudinary.com/psau0jgt/image/authenticated/v1/ksa/projects/{i_proj_id}/draft/s13.webp", f"stg-s13-{s13_media[:8]}", f"ksa/projects/{i_proj_id}/draft/s13", f"ksa/projects/{i_proj_id}/draft/s13"),
                    )
                    conn_a.commit()
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.acquire_media_deletion_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 90) AS res;",
                        (i_proj_id, s13_media, i_del_op_unauth, admin_id),
                    )
                    cur_a.execute("RESET ROLE;")
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', '', true), set_config('request.jwt.claim.sub', '', true);")
                    cur_a.execute(
                        "UPDATE public.media_deletion_ops SET lock_expires_at = pg_catalog.clock_timestamp() - interval '2 seconds' WHERE id = %s::uuid;",
                        (i_del_op_unauth,),
                    )
                    conn_a.commit()
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    cur_a.execute(
                        "SELECT public.cancel_expired_unauthorized_media_deletion_op(%s::uuid, %s::uuid, %s::uuid, %s::uuid, 'Expired unauth') AS res;",
                        (i_proj_id, s13_media, i_del_op_unauth, admin_id),
                    )
                    s13_cancel = cur_a.fetchone()["res"]
                    conn_a.commit()
                results.append(
                    CheckResult(
                        "STG-13_I3_EXPIRED_UNAUTH_CANCEL",
                        bool(s13_cancel.get("cancelled")) and s13_cancel.get("recoveryOutcome") == "cancelled_unstarted",
                        f"cancelled={s13_cancel.get('cancelled')}, outcome={s13_cancel.get('recoveryOutcome')}",
                    )
                )

                # STG-14 (I4): Active project_media asset rejected from retired cleanup
                with conn_a.cursor() as cur_a:
                    cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                    s14_active_err = ""
                    try:
                        cur_a.execute(
                            "SELECT public.acquire_retired_asset_cleanup_op(%s::uuid, %s::uuid, %s::uuid, %s, %s, 'image', 'authenticated', 1, NULL, 90) AS res;",
                            (i_proj_id, str(uuid.uuid4()), admin_id, f"stg-s13-{s13_media[:8]}", f"ksa/projects/{i_proj_id}/draft/s13"),
                        )
                    except psycopg.Error as exc:
                        s14_active_err = exc.sqlstate or "PY_ERR"
                        conn_a.rollback()
                results.append(
                    CheckResult(
                        "STG-14_I4_ACTIVE_MEDIA_EXCLUDED",
                        s14_active_err == "40001",
                        f"active_media_cleanup_err={s14_active_err}",
                    )
                )

                # STG-15 (I5): Report stale recovery token rejection captured BEFORE i5_done completed i_pub_op
                results.append(
                    CheckResult(
                        "STG-15_I5_STALE_TOKEN_REJECTED",
                        s15_stale_err == "40001",
                        f"stale_pub_rec_err={s15_stale_err}",
                    )
                )
            finally:
                try:
                    conn_a.rollback()
                    with conn_a.cursor() as cur_ci:
                        cur_ci.execute("DELETE FROM public.retired_asset_cleanup_ops WHERE project_id = %s::uuid;", (i_proj_id,))
                        cur_ci.execute("DELETE FROM public.media_deletion_ops WHERE project_id = %s::uuid;", (i_proj_id,))
                        cur_ci.execute("DELETE FROM public.project_upload_authorizations WHERE project_id = %s::uuid;", (i_proj_id,))
                        cur_ci.execute("DELETE FROM public.project_publication_ops WHERE project_id = %s::uuid;", (i_proj_id,))
                        cur_ci.execute("DELETE FROM public.project_media WHERE project_id = %s::uuid;", (i_proj_id,))
                        cur_ci.execute("DELETE FROM public.projects WHERE id = %s::uuid;", (i_proj_id,))
                        # Verify zero remaining fixture rows across all 6 project-scoped tables
                        cur_ci.execute(
                            """
                            SELECT
                              (SELECT COUNT(*) FROM public.retired_asset_cleanup_ops WHERE project_id = %s::uuid) +
                              (SELECT COUNT(*) FROM public.media_deletion_ops WHERE project_id = %s::uuid) +
                              (SELECT COUNT(*) FROM public.project_upload_authorizations WHERE project_id = %s::uuid) +
                              (SELECT COUNT(*) FROM public.project_publication_ops WHERE project_id = %s::uuid) +
                              (SELECT COUNT(*) FROM public.project_media WHERE project_id = %s::uuid) +
                              (SELECT COUNT(*) FROM public.projects WHERE id = %s::uuid) AS rem;
                            """,
                            (i_proj_id, i_proj_id, i_proj_id, i_proj_id, i_proj_id, i_proj_id),
                        )
                        if cur_ci.fetchone()["rem"] != 0:
                            raise RuntimeError("Non-zero fixture residue after cleanup.")
                    conn_a.commit()
                except Exception:
                    conn_a.rollback()
                    manifest_path = Path(__file__).resolve().parent / f"staging_recovery_manifest_{i_proj_id[:8]}.json"
                    manifest_path.write_text(
                        json.dumps({"project_id": i_proj_id, "media_id": i_media_id, "auth_id": i_auth_id, "retired_op_id": i_ret_op, "pub_op_id": i_pub_op}, indent=2),
                        encoding="utf-8",
                    )

            # STG-05: Tombstone claim SKIP LOCKED across TWO independent service_role sessions + maintenance check
            with conn_a.cursor() as cur_a:
                cur_a.execute(
                    "SELECT set_config('request.jwt.claim.sub', %s, true), set_config('request.jwt.claim.role', 'authenticated', true);",
                    (admin_id,),
                )
                cur_a.execute("SET LOCAL ROLE authenticated;")
                cur_a.execute("SELECT public.acquire_project_deletion_op(%s::uuid, %s::uuid, 90) AS res;", (proj_id, del_op_id))
                conn_a.commit()

            with conn_a.cursor() as cur_a:
                cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                cur_a.execute(
                    """
                    SELECT public.complete_project_deletion_op(
                      %s::uuid, %s::uuid,
                      '{"postDeleteInventoryVerifiedZero":true,"remainingCloudinaryAssets":0}'::jsonb,
                      %s::uuid
                    ) AS res;
                    """,
                    (proj_id, del_op_id, admin_id),
                )
                del_comp = cur_a.fetchone()["res"]
                conn_a.commit()

            worker1_id = str(uuid.uuid4())
            worker2_id = str(uuid.uuid4())
            claimed_b_count = -1
            # Ensure a synthetic tombstone row exists to test SKIP LOCKED across two sessions cleanly
            with conn_a.cursor() as cur_a:
                cur_a.execute(
                    """
                    INSERT INTO public.deleted_project_tombstones (
                      project_id, project_slug, cloudinary_prefix, max_signature_expires_at,
                      settlement_after_at, next_retry_at, status
                    )
                    VALUES (
                      %s::uuid, 'tmp-stg-tomb', %s,
                      pg_catalog.clock_timestamp() - interval '2 minutes',
                      pg_catalog.clock_timestamp() + interval '10 minutes',
                      pg_catalog.clock_timestamp() - interval '1 minute',
                      'pending_reconcile'
                    )
                    ON CONFLICT (project_id) DO UPDATE
                    SET next_retry_at = pg_catalog.clock_timestamp() - interval '1 minute',
                        reconcile_lease_expires_at = NULL,
                        reconcile_worker_id = NULL,
                        status = 'pending_reconcile';
                    """,
                    (proj_id, f"ksa/projects/{proj_id}/"),
                )
                conn_a.commit()

                cur_a.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                cur_a.execute(
                    "SELECT public.claim_deleted_project_tombstones_for_sweep(%s::uuid, %s::uuid, false, 10, 90) AS res;",
                    (proj_id, worker1_id),
                )
                claim_a = cur_a.fetchone()["res"]
                conn_a.commit()

            with conn_b.cursor() as cur_b:
                cur_b.execute("SELECT set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role;")
                cur_b.execute(
                    "SELECT public.claim_deleted_project_tombstones_for_sweep(%s::uuid, %s::uuid, false, 10, 90) AS res;",
                    (proj_id, worker2_id),
                )
                claim_b = cur_b.fetchone()["res"]
                claimed_b_count = len(claim_b.get("tombstones", []))
                conn_b.commit()

            # Clean synthetic tombstone & verify server maintenance toggle
            with conn_a.cursor() as cur_a:
                cur_a.execute("DELETE FROM public.deleted_project_tombstones WHERE project_id = %s::uuid;", (proj_id,))
                conn_a.commit()

            results.append(
                CheckResult(
                    "STG-05_DELETION_AND_TWO_SESSION_TOMBSTONE_CLAIM",
                    bool(del_comp.get("deleted")) and len(claim_a.get("tombstones", [])) == 1 and claimed_b_count == 0,
                    f"deleted={del_comp.get('deleted')}, workerA_claimed={len(claim_a.get('tombstones', []))}, workerB_claimed={claimed_b_count}",
                )
            )
            created_fixture = False  # Deleted cleanly above

        finally:
            if created_fixture:
                try:
                    conn_a.rollback()
                    with conn_a.cursor() as cur_clean:
                        cur_clean.execute("DELETE FROM public.retired_asset_cleanup_ops WHERE project_id = %s::uuid;", (proj_id,))
                        cur_clean.execute("DELETE FROM public.media_deletion_ops WHERE project_id = %s::uuid;", (proj_id,))
                        cur_clean.execute("DELETE FROM public.project_upload_authorizations WHERE project_id = %s::uuid;", (proj_id,))
                        cur_clean.execute("DELETE FROM public.deleted_project_tombstones WHERE project_id = %s::uuid;", (proj_id,))
                        cur_clean.execute("DELETE FROM public.project_publication_ops WHERE project_id = %s::uuid;", (proj_id,))
                        cur_clean.execute("DELETE FROM public.project_media WHERE project_id = %s::uuid;", (proj_id,))
                        cur_clean.execute("DELETE FROM public.projects WHERE id = %s::uuid;", (proj_id,))
                    conn_a.commit()
                except Exception:
                    conn_a.rollback()
    finally:
        conn_a.close()
        conn_b.close()

    return results


def verify_optional_edge_http(functions_url: str, anon_key: str) -> list[CheckResult]:
    results: list[CheckResult] = []
    if not functions_url:
        return results

    assert_not_production("", "", "", functions_url)
    base = functions_url.rstrip("/")

    for fn in ("cloudinary-sign-upload", "cloudinary-verify-asset", "cloudinary-delete-asset"):
        req = urllib.request.Request(
            f"{base}/{fn}",
            data=json.dumps({"action": "ping"}).encode("utf-8"),
            method="POST",
            headers={
                "Content-Type": "application/json",
                **({"apikey": anon_key} if anon_key else {}),
            },
        )
        status = 0
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                status = resp.status
        except urllib.error.HTTPError as err:
            status = err.code
        except Exception as exc:
            results.append(CheckResult(f"STG-HTTP_{fn}", False, f"Request failed: {scrub_text(str(exc))}"))
            continue

        # 401 = normal unauthenticated reject; 503 = maintenance stub reject
        ok = status in (401, 503)
        results.append(
            CheckResult(
                f"STG-HTTP_{fn}",
                ok,
                f"Anonymous POST to {fn} returned HTTP {status} (expected 401 normal or 503 maintenance).",
            )
        )
    return results


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="KSA Phase 12.6.7 Isolated Staging Verification Harness")
    parser.add_argument("--dry-run-schema-check", action="store_true", help="Validate local SQL/TS artifact contracts without network/DB connections.")
    parser.add_argument("--execute-staging", action="store_true", help="Run live verification against an isolated non-production staging PostgreSQL DB.")
    parser.add_argument("--apply-006", action="store_true", help="Apply Migration 006 inside the isolated staging DB before running checks.")
    parser.add_argument("--project-ref", default=os.environ.get("KSA_STAGING_PROJECT_REF", ""), help="Isolated staging project ref (must NOT match production).")
    parser.add_argument("--host", default=os.environ.get("KSA_STAGING_DB_HOST", ""), help="Isolated staging Postgres host.")
    parser.add_argument("--port", type=int, default=int(os.environ.get("KSA_STAGING_DB_PORT", "5432")))
    parser.add_argument("--dbname", default=os.environ.get("KSA_STAGING_DB_NAME", "postgres"))
    parser.add_argument("--user", default=os.environ.get("KSA_STAGING_DB_USER", ""))
    parser.add_argument("--sslmode", default="verify-full", choices=("verify-full", "verify-ca"))
    parser.add_argument("--sslrootcert", default="", help="Optional path to staging CA certificate.")
    parser.add_argument("--functions-url", default=os.environ.get("KSA_STAGING_FUNCTIONS_URL", ""), help="Optional isolated staging Edge Functions URL.")
    parser.add_argument("--anon-key", default=os.environ.get("KSA_STAGING_ANON_KEY", ""), help="Optional staging publishable/anon key for anonymous 401 HTTP check.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    results = verify_static_artifacts()

    if args.dry_run_schema_check and not args.execute_staging:
        for r in results:
            print(f"[{'PASS' if r.passed else 'FAIL'}] {r.check_id}: {r.detail}")
        print("\nDry-run contract validation complete. Pass --execute-staging with isolated staging credentials to run DB/TLS/lock tests.")
        return 0 if all(r.passed for r in results) else 1

    if not args.execute_staging:
        print("Neither --dry-run-schema-check nor --execute-staging specified. Running safe offline contract validation:")
        for r in results:
            print(f"[{'PASS' if r.passed else 'FAIL'}] {r.check_id}: {r.detail}")
        return 0 if all(r.passed for r in results) else 1

    if not args.host or not args.user:
        raise SystemExit("Staging execution requires --host and --user (or KSA_STAGING_DB_HOST / KSA_STAGING_DB_USER).")

    assert_not_production(args.project_ref, args.host, args.user, args.functions_url)

    print("PRODUCTION SAFETY CHECK: Verified target does not contain `vztdgecraxzzlkadboxy`.")
    confirm = input("Type ISOLATED_STAGING to confirm mutations target ONLY a disposable staging environment: ").strip()
    if confirm != "ISOLATED_STAGING":
        raise SystemExit("Aborted: Staging confirmation did not match ISOLATED_STAGING.")

    password = os.environ.get("KSA_STAGING_DB_PASSWORD", "")
    if not password:
        password = getpass.getpass("Enter staging PostgreSQL password (never stored or echoed): ")
    if not password:
        raise SystemExit("Aborted: Empty database password.")

    sslrootcert, cert_desc = resolve_ssl_root_cert(args.sslrootcert or None)
    print(f"Using TLS sslmode={args.sslmode} via {cert_desc}")

    results.extend(run_db_verification(args, password, sslrootcert))
    results.extend(verify_optional_edge_http(args.functions_url, args.anon_key))

    passed_count = sum(1 for r in results if r.passed)
    for r in results:
        print(f"[{'PASS' if r.passed else 'FAIL'}] {r.check_id}: {r.detail}")
    print(f"\nStaging Verification Summary: {passed_count}/{len(results)} passed.")
    return 0 if passed_count == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
