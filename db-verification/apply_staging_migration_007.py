"""Staging-only applier for forward-only Migration 007 (publication recovery deadlock fix).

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

FORBIDDEN_PRODUCTION_REFS = ("vztdgecraxzzlkadboxy",)
EXPECTED_STAGING_REF = "hswbwjxedrvqybczfvyw"
DEFAULT_HOST = "aws-0-ap-south-1.pooler.supabase.com"
DEFAULT_CA = Path(__file__).resolve().parent / "supabase-ca.crt"
MIG_007 = Path(__file__).resolve().parent.parent / "frontend" / "supabase" / "migrations" / "007_publication_recovery_tx_authority.sql"


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply Migration 007 to KSA Staging only.")
    parser.add_argument("--project-ref", default=EXPECTED_STAGING_REF)
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--user", default=f"postgres.{EXPECTED_STAGING_REF}")
    parser.add_argument("--sslrootcert", default=None)
    parser.add_argument("--offline-validate-only", action="store_true")
    args = parser.parse_args()

    combined = " ".join([args.project_ref, args.host, args.user]).lower()
    if any(f in combined for f in FORBIDDEN_PRODUCTION_REFS):
        raise SystemExit("ABORTED: Forbidden production reference detected.")
    if args.project_ref.strip().lower() != EXPECTED_STAGING_REF:
        raise SystemExit(f"ABORTED: Expected staging ref `{EXPECTED_STAGING_REF}`.")
    if args.user.strip().lower() != f"postgres.{EXPECTED_STAGING_REF}":
        raise SystemExit(f"ABORTED: Expected user `postgres.{EXPECTED_STAGING_REF}`.")
    if not MIG_007.is_file():
        raise SystemExit(f"ABORTED: Missing migration file: {MIG_007}")

    ca_path = args.sslrootcert or os.environ.get("PGSSLROOTCERT") or (str(DEFAULT_CA) if DEFAULT_CA.is_file() else None)
    if args.offline_validate_only:
        print(f"OFFLINE_VALIDATE=PASS ref={args.project_ref} mig={MIG_007.name} ca={Path(ca_path).name if ca_path else 'system'}")
        return 0

    phrase = f"APPLY_STAGING_007_{EXPECTED_STAGING_REF}"
    if input(f"Type {phrase} to apply Migration 007 on isolated staging: ").strip() != phrase:
        raise SystemExit("ABORTED: Confirmation phrase mismatch.")
    password = getpass("Staging database password (hidden): ")
    if not password:
        raise SystemExit("ABORTED: Empty password.")

    kwargs: dict[str, Any] = {
        "host": args.host,
        "port": 5432,
        "dbname": "postgres",
        "user": args.user,
        "password": password,
        "sslmode": "verify-full",
        "connect_timeout": 15,
    }
    if ca_path:
        kwargs["sslrootcert"] = ca_path

    sql_text = MIG_007.read_text(encoding="utf-8")
    with psycopg.connect(**kwargs, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT to_regclass('public.media_deletion_ops') IS NOT NULL;")
            if not cur.fetchone()[0]:
                raise SystemExit("ABORTED: Migration 006 baseline not detected on staging.")
            cur.execute(sql_text)
    print("PASS: Migration 007 applied atomically on KSA-Associates-Staging.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
