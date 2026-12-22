"""Staging-only sequential baseline migration applier for Migrations 001–005 (V2.2.1B).

Strictly locked to `hswbwjxedrvqybczfvyw`. Refuses production ref `vztdgecraxzzlkadboxy`.
Never applies Migration 006. Enforces `sslmode=verify-full` and empty-baseline pre-check.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from getpass import getpass
from pathlib import Path
from typing import Any

import psycopg

FORBIDDEN_PRODUCTION_REFS = ("vztdgecraxzzlkadboxy",)
EXPECTED_STAGING_REF = "hswbwjxedrvqybczfvyw"
DEFAULT_STAGING_HOST = "aws-0-ap-south-1.pooler.supabase.com"
DEFAULT_CA_PATH = Path(__file__).resolve().parent / "supabase-ca.crt"
MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "frontend" / "supabase" / "migrations"

MIGRATION_PLAN: list[tuple[str, list[str], list[str]]] = [
    (
        "001_initial_schema.sql",
        ["public.admin_users", "public.projects", "public.project_media", "public.inquiries"],
        ["admin_users", "projects", "project_media", "inquiries"],
    ),
    ("002_atomic_draft_project_delete.sql", [], []),
    ("003_cloudinary_media_management.sql", [], []),
    ("004_publication_generations_and_locks.sql", ["public.project_publication_ops"], ["project_publication_ops"]),
    ("005_pre_mutation_lease_guard.sql", [], []),
]


def scrub(text: str, password: str) -> str:
    cleaned = (text or "").replace(password, "[REDACTED]") if password else (text or "")
    cleaned = re.sub(r"Bearer\s+[A-Za-z0-9._-]+", "Bearer [REDACTED]", cleaned, flags=re.I)
    return cleaned[:320]


def validate_target(project_ref: str, host: str, user: str) -> None:
    combined = " ".join([project_ref, host, user]).lower()
    for forbidden in FORBIDDEN_PRODUCTION_REFS:
        if forbidden in combined:
            raise SystemExit(f"ABORTED: Forbidden production reference `{forbidden}` detected.")
    if project_ref.strip().lower() != EXPECTED_STAGING_REF:
        raise SystemExit(f"ABORTED: Expected staging ref `{EXPECTED_STAGING_REF}`, got `{project_ref}`.")
    expected_user = f"postgres.{EXPECTED_STAGING_REF}"
    if user.strip().lower() != expected_user:
        raise SystemExit(f"ABORTED: Expected user `{expected_user}`, got `{user}`.")
    if not host.strip().lower().endswith((".pooler.supabase.com", ".supabase.co")):
        raise SystemExit(f"ABORTED: Unexpected non-Supabase host `{host}`.")


def resolve_ca_cert(cli_cert: str | None) -> tuple[str | None, str]:
    if cli_cert:
        p = Path(cli_cert).expanduser()
        if not p.is_file():
            raise SystemExit(f"ABORTED: Missing CA certificate: {p}")
        return str(p), f"CLI ({p.name})"
    env_ca = os.environ.get("PGSSLROOTCERT", "").strip()
    if env_ca:
        p = Path(env_ca).expanduser()
        if not p.is_file():
            raise SystemExit(f"ABORTED: PGSSLROOTCERT missing: {p}")
        return str(p), f"PGSSLROOTCERT ({p.name})"
    if DEFAULT_CA_PATH.is_file():
        return str(DEFAULT_CA_PATH), f"local ({DEFAULT_CA_PATH.name})"
    return None, "system trust store"


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Migrations 001–005 to KSA Staging only.")
    parser.add_argument("--project-ref", default=EXPECTED_STAGING_REF)
    parser.add_argument("--host", default=DEFAULT_STAGING_HOST)
    parser.add_argument("--port", type=int, default=5432)
    parser.add_argument("--user", default=f"postgres.{EXPECTED_STAGING_REF}")
    parser.add_argument("--sslrootcert", default=None)
    parser.add_argument("--offline-validate-only", action="store_true")
    args = parser.parse_args()

    validate_target(args.project_ref, args.host, args.user)
    ca_path, ca_desc = resolve_ca_cert(args.sslrootcert)

    for fname, _, _ in MIGRATION_PLAN:
        fpath = MIGRATIONS_DIR / fname
        if not fpath.is_file():
            raise SystemExit(f"ABORTED: Missing migration file: {fpath}")

    if args.offline_validate_only:
        names = [f for f, _, _ in MIGRATION_PLAN]
        print(f"OFFLINE_VALIDATE=PASS ref={args.project_ref} ca={ca_desc} plan={','.join(names)}")
        return 0

    confirm_phrase = f"APPLY_STAGING_001_005_{EXPECTED_STAGING_REF}"
    print("=== KSA Associates — Staging Baseline Migrations 001–005 (V2.2.1B) ===")
    print(f"Target: {args.project_ref} | {args.host}:{args.port} | {args.user} | verify-full ({ca_desc})")
    if input(f"Type {confirm_phrase} to apply Migrations 001–005: ").strip() != confirm_phrase:
        raise SystemExit("ABORTED: Confirmation phrase mismatch.")

    password = getpass("Staging database password (hidden): ")
    if not password:
        raise SystemExit("ABORTED: Empty password.")

    conn_kwargs: dict[str, Any] = {
        "host": args.host,
        "port": args.port,
        "dbname": "postgres",
        "user": args.user,
        "password": password,
        "sslmode": "verify-full",
        "connect_timeout": 15,
    }
    if ca_path:
        conn_kwargs["sslrootcert"] = ca_path

    # autocommit=True so each migration's internal BEGIN; ... COMMIT; controls its own tx boundary.
    with psycopg.connect(**conn_kwargs, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT COUNT(*)
                FROM information_schema.tables
                WHERE table_schema = 'public' AND table_type = 'BASE TABLE';
                """
            )
            existing_count = cur.fetchone()[0]
            if existing_count != 0:
                raise SystemExit(
                    f"ABORTED: Staging public schema is not empty ({existing_count} base tables found). "
                    "Refusing to run baseline 001–005 to prevent partial overwrite."
                )

        for fname, req_objects, req_rls_tables in MIGRATION_PLAN:
            sql_text = (MIGRATIONS_DIR / fname).read_text(encoding="utf-8")
            print(f"\nApplying {fname}...")
            try:
                with conn.cursor() as cur:
                    cur.execute(sql_text)
            except psycopg.Error as exc:
                print(f"FAILED on {fname}: SQLSTATE={exc.sqlstate or 'Unavailable'}")
                print("Details:", scrub(str(exc), password))
                print("Stopped immediately. Migration transaction rolled back if wrapped in BEGIN/COMMIT.")
                return 1

            with conn.cursor() as cur:
                for regname in req_objects:
                    cur.execute("SELECT to_regclass(%s) IS NOT NULL;", (regname,))
                    if not cur.fetchone()[0]:
                        raise SystemExit(f"FAILED POST-CHECK after {fname}: missing {regname}")
                for tname in req_rls_tables:
                    cur.execute(
                        """
                        SELECT c.relrowsecurity
                        FROM pg_catalog.pg_class c
                        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND c.relname = %s;
                        """,
                        (tname,),
                    )
                    row = cur.fetchone()
                    if not row or not row[0]:
                        raise SystemExit(f"FAILED POST-CHECK after {fname}: RLS disabled on public.{tname}")

            print(f"  PASS: {fname} applied and verified.")

        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT COUNT(*)
                FROM pg_catalog.pg_proc p
                JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname IN (
                  'is_admin', 'delete_eligible_draft_project',
                  'acquire_project_publication_op', 'complete_project_publication_op',
                  'assert_project_publication_op_held'
                );
                """
            )
            fn_count = cur.fetchone()[0]
            print(f"\nBaseline 001–005 COMPLETE. Core RPC count present: {fn_count}/5 (Migration 006 NOT applied).")

    return 0


if __name__ == "__main__":
    sys.exit(main())
