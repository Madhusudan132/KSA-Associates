"""Staging-only applier for forward-only Migration 008 (completed_at -> updated_at).

Strictly locked to `hswbwjxedrvqybczfvyw`. Refuses production ref `vztdgecraxzzlkadboxy`.
Enforces `sslmode=verify-full`, interactive confirmation, and hidden password entry.
"""

from __future__ import annotations

import argparse
import os
import sys
from getpass import getpass
from pathlib import Path
from typing import Any

import psycopg

FORBIDDEN_REF = "vztdgecraxzzlkadboxy"
EXPECTED_REF = "hswbwjxedrvqybczfvyw"
DEFAULT_HOST = "aws-0-ap-south-1.pooler.supabase.com"
DEFAULT_CA = Path(__file__).resolve().parent / "supabase-ca.crt"
MIG_008 = Path(__file__).resolve().parent.parent / "frontend" / "supabase" / "migrations" / "008_fix_pub_recovery_completed_at.sql"


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Migration 008 to KSA Staging only.")
    parser.add_argument("--project-ref", default=EXPECTED_REF)
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--user", default=f"postgres.{EXPECTED_REF}")
    parser.add_argument("--sslrootcert", default=None)
    parser.add_argument("--offline-validate-only", action="store_true")
    args = parser.parse_args()

    combined = " ".join([args.project_ref, args.host, args.user]).lower()
    if FORBIDDEN_REF in combined:
        raise SystemExit("ABORTED: Forbidden production reference detected.")
    if args.project_ref.strip().lower() != EXPECTED_REF or args.user.strip().lower() != f"postgres.{EXPECTED_REF}":
        raise SystemExit(f"ABORTED: Must target `{EXPECTED_REF}` / `postgres.{EXPECTED_REF}`.")
    if not MIG_008.is_file():
        raise SystemExit(f"ABORTED: Missing migration file: {MIG_008}")

    ca = args.sslrootcert or os.environ.get("PGSSLROOTCERT") or (str(DEFAULT_CA) if DEFAULT_CA.is_file() else None)
    if args.offline_validate_only:
        print(f"OFFLINE_VALIDATE=PASS ref={args.project_ref} mig={MIG_008.name} ca={Path(ca).name if ca else 'system'}")
        return 0

    phrase = f"APPLY_STAGING_008_{EXPECTED_REF}"
    if input(f"Type {phrase} to apply Migration 008 on isolated staging: ").strip() != phrase:
        raise SystemExit("ABORTED: Confirmation phrase mismatch.")
    pw = getpass("Staging database password (hidden): ")
    if not pw:
        raise SystemExit("ABORTED: Empty password.")

    kwargs: dict[str, Any] = {
        "host": args.host, "port": 5432, "dbname": "postgres",
        "user": args.user, "password": pw, "sslmode": "verify-full", "connect_timeout": 15,
    }
    if ca:
        kwargs["sslrootcert"] = ca

    sql_text = MIG_008.read_text(encoding="utf-8")
    with psycopg.connect(**kwargs, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT to_regprocedure('public.complete_project_publication_recovery_op(uuid,uuid,uuid,uuid,text,text,bigint,jsonb,jsonb,text)') IS NOT NULL;")
            if not cur.fetchone()[0]:
                raise SystemExit("ABORTED: Migration 006/007 prerequisite function missing.")
            cur.execute(sql_text)
    print("PASS: Migration 008 applied atomically on KSA-Associates-Staging.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
