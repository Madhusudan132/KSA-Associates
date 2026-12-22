"""Standalone STG-02 transactional SQL verifier (Phase 12.7.8).

Strictly locked to `hswbwjxedrvqybczfvyw` (refuses `vztdgecraxzzlkadboxy`).
Runs `006_lease_clock_and_deletion_authority_verification.sql` inside a rolled-back
READ COMMITTED transaction with zero side effects.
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

FORBIDDEN_REF = "vztdgecraxzzlkadboxy"
EXPECTED_REF = "hswbwjxedrvqybczfvyw"
DEFAULT_HOST = "aws-0-ap-south-1.pooler.supabase.com"
DEFAULT_CA = Path(__file__).resolve().parent / "supabase-ca.crt"
TEST_SQL = Path(__file__).resolve().parent.parent / "frontend" / "supabase" / "tests" / "006_lease_clock_and_deletion_authority_verification.sql"


def main() -> int:
    parser = argparse.ArgumentParser(description="Run STG-02 transactional SQL 006 suite only.")
    parser.add_argument("--project-ref", default=EXPECTED_REF)
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--user", default=f"postgres.{EXPECTED_REF}")
    parser.add_argument("--sslrootcert", default=None)
    parser.add_argument("--offline-validate-only", action="store_true")
    args = parser.parse_args()

    if FORBIDDEN_REF in " ".join([args.project_ref, args.host, args.user]).lower():
        raise SystemExit(f"ABORTED: Forbidden production ref `{FORBIDDEN_REF}`.")
    if args.project_ref.lower() != EXPECTED_REF or args.user.lower() != f"postgres.{EXPECTED_REF}":
        raise SystemExit(f"ABORTED: Must target `{EXPECTED_REF}` / `postgres.{EXPECTED_REF}`.")
    if not TEST_SQL.is_file():
        raise SystemExit(f"ABORTED: Missing SQL test file: {TEST_SQL}")

    ca = args.sslrootcert or os.environ.get("PGSSLROOTCERT") or (str(DEFAULT_CA) if DEFAULT_CA.is_file() else None)
    if args.offline_validate_only:
        print(f"OFFLINE_VALIDATE=PASS ref={args.project_ref} sql={TEST_SQL.name} ca={Path(ca).name if ca else 'system'}")
        return 0

    if input("Type ISOLATED_STAGING to run STG-02 rolled-back SQL suite: ").strip() != "ISOLATED_STAGING":
        raise SystemExit("ABORTED: Confirmation mismatch.")
    pw = getpass("Staging database password (hidden): ")
    if not pw:
        raise SystemExit("ABORTED: Empty password.")

    verif_sql = TEST_SQL.read_text(encoding="utf-8")
    verif_body = re.sub(r"^\s*BEGIN\s+ISOLATION\s+LEVEL\s+READ\s+COMMITTED;\s*", "", verif_sql, flags=re.I)
    verif_body = re.sub(r"\s*ROLLBACK;\s*$", "", verif_body, flags=re.I)

    kwargs: dict[str, Any] = {
        "host": args.host, "port": 5432, "dbname": "postgres",
        "user": args.user, "password": pw, "sslmode": "verify-full", "connect_timeout": 15,
    }
    if ca:
        kwargs["sslrootcert"] = ca

    with psycopg.connect(**kwargs, autocommit=False) as conn:
        conn.add_notice_handler(lambda diag: print(f"[NOTICE] {diag.message_primary}", flush=True))
        try:
            with conn.cursor() as cur:
                cur.execute("BEGIN ISOLATION LEVEL READ COMMITTED;")
                cur.execute(verif_body)
            print("[PASS] STG-02_TRANSACTIONAL_SQL_006_SUITE: All SEC-01..10 & I1-I5 assertions passed (rolled back).", flush=True)
            return 0
        except psycopg.Error as exc:
            conn.rollback()
            ctx = getattr(getattr(exc, "diag", None), "context", "") or ""
            print(f"[FAIL] STG-02_TRANSACTIONAL_SQL_006_SUITE: SQLSTATE={exc.sqlstate or 'PY_ERR'} | {str(exc).replace(pw, '[REDACTED]')[:320]} | context={ctx[:320]} | rolled_back=True", flush=True)
            return 1
        finally:
            conn.rollback()


if __name__ == "__main__":
    sys.exit(main())
