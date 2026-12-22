"""Read-only isolated staging connection & baseline schema verifier (V2.2.1).

Strictly targets approved staging project `hswbwjxedrvqybczfvyw` only.
Refuses production ref `vztdgecraxzzlkadboxy`, enforces `sslmode=verify-full`,
and opens a READ ONLY session to inspect existing tables and migration markers.
"""

from __future__ import annotations

import argparse
import os
import re
import socket
import sys
from getpass import getpass
from pathlib import Path
from typing import Any

import psycopg

FORBIDDEN_PRODUCTION_REFS = ("vztdgecraxzzlkadboxy",)
EXPECTED_STAGING_REF = "hswbwjxedrvqybczfvyw"
DEFAULT_STAGING_HOST = "aws-0-ap-south-1.pooler.supabase.com"
DEFAULT_PORT = 5432
DEFAULT_DBNAME = "postgres"
DEFAULT_CA_PATH = Path(__file__).resolve().parent / "supabase-ca.crt"


def scrub_text(text: str, password: str) -> str:
    cleaned = text or ""
    if password:
        cleaned = cleaned.replace(password, "[REDACTED]")
    cleaned = re.sub(r"Bearer\s+[A-Za-z0-9._-]+", "Bearer [REDACTED]", cleaned, flags=re.I)
    return cleaned[:320]


def validate_target(project_ref: str, host: str, user: str, dbname: str) -> None:
    combined = " ".join([project_ref, host, user, dbname]).lower()
    for forbidden in FORBIDDEN_PRODUCTION_REFS:
        if forbidden in combined:
            raise SystemExit(
                f"ABORTED: Target references forbidden production project `{forbidden}`."
            )
    ref = project_ref.strip().lower()
    if ref != EXPECTED_STAGING_REF:
        raise SystemExit(
            f"ABORTED: Expected staging project ref `{EXPECTED_STAGING_REF}`, got `{project_ref}`."
        )
    if not host.strip().lower().endswith(".pooler.supabase.com") and not host.strip().lower().endswith(".supabase.co"):
        raise SystemExit(f"ABORTED: Unexpected non-Supabase host `{host}`.")
    expected_user = f"postgres.{EXPECTED_STAGING_REF}"
    if user.strip().lower() != expected_user:
        raise SystemExit(f"ABORTED: Expected staging user `{expected_user}`, got `{user}`.")
    if dbname.strip() != DEFAULT_DBNAME:
        raise SystemExit(f"ABORTED: Expected database `{DEFAULT_DBNAME}`, got `{dbname}`.")


def resolve_ca_cert(cli_cert: str | None) -> tuple[str | None, str]:
    if cli_cert:
        p = Path(cli_cert).expanduser()
        if not p.is_file():
            raise SystemExit(f"ABORTED: Missing CA certificate file: {p}")
        return str(p), f"CLI --sslrootcert ({p.name})"
    env_ca = os.environ.get("PGSSLROOTCERT", "").strip()
    if env_ca:
        p = Path(env_ca).expanduser()
        if not p.is_file():
            raise SystemExit(f"ABORTED: PGSSLROOTCERT file not found: {p}")
        return str(p), f"PGSSLROOTCERT ({p.name})"
    if DEFAULT_CA_PATH.is_file():
        return str(DEFAULT_CA_PATH), f"local CA file ({DEFAULT_CA_PATH.name})"
    return None, "system trust store"


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only KSA Staging PostgreSQL connection test.")
    parser.add_argument("--project-ref", default=EXPECTED_STAGING_REF)
    parser.add_argument("--host", default=DEFAULT_STAGING_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--dbname", default=DEFAULT_DBNAME)
    parser.add_argument("--user", default=f"postgres.{EXPECTED_STAGING_REF}")
    parser.add_argument("--sslrootcert", default=None)
    parser.add_argument("--offline-validate-only", action="store_true")
    args = parser.parse_args()

    validate_target(args.project_ref, args.host, args.user, args.dbname)
    ca_path, ca_desc = resolve_ca_cert(args.sslrootcert)

    if args.offline_validate_only:
        print(f"OFFLINE_VALIDATE=PASS ref={args.project_ref} host={args.host} user={args.user} ca={ca_desc}")
        return 0

    print("=== KSA Associates — Read-Only Staging Connection Test (V2.2.1) ===")
    print(f"Target Ref : {args.project_ref}")
    print(f"Host       : {args.host}:{args.port}")
    print(f"Database   : {args.dbname}")
    print(f"User       : {args.user}")
    print(f"TLS Mode   : verify-full ({ca_desc})")

    confirm = input(f"Type {EXPECTED_STAGING_REF} to proceed with read-only connection test: ").strip()
    if confirm != EXPECTED_STAGING_REF:
        raise SystemExit("ABORTED: Staging reference confirmation did not match.")

    password = getpass("Staging database password (hidden): ")
    if not password:
        raise SystemExit("ABORTED: Empty password.")

    try:
        print("\n[1/4] DNS resolution...")
        socket.getaddrinfo(args.host, args.port)
        print("DNS resolution: PASS")

        print(f"[2/4] TCP connectivity ({args.host}:{args.port})...")
        with socket.create_connection((args.host, args.port), timeout=10):
            print("TCP connectivity: PASS")

        print("[3/4] Connecting with strict TLS (sslmode=verify-full)...")
        conn_kwargs: dict[str, Any] = {
            "host": args.host,
            "port": args.port,
            "dbname": args.dbname,
            "user": args.user,
            "password": password,
            "sslmode": "verify-full",
            "connect_timeout": 15,
        }
        if ca_path:
            conn_kwargs["sslrootcert"] = ca_path

        with psycopg.connect(**conn_kwargs, autocommit=False) as conn:
            with conn.cursor() as cur:
                # Enforce READ ONLY explicitly (Supavisor may ignore startup options).
                cur.execute("SET LOCAL transaction_read_only = on;")
                cur.execute("SET LOCAL statement_timeout = '10s';")
                cur.execute(
                    """
                    SELECT
                      current_database(),
                      current_user,
                      session_user,
                      pg_backend_pid(),
                      current_setting('transaction_isolation'),
                      current_setting('transaction_read_only'),
                      version();
                    """
                )
                db, cur_user, sess_user, pid, isolation, read_only, pg_ver = cur.fetchone()
                if read_only != "on":
                    conn.rollback()
                    raise SystemExit(
                        f"ABORTED: Read-only transaction enforcement failed (transaction_read_only={read_only})."
                    )
                print("\n[4/4] Connection & Read-Only Enforcement: PASS")
                print(f"  Authenticated User (pooler) : {args.user}")
                print(f"  PG Session DB/User          : {db} / {cur_user} (session_user={sess_user})")
                print(f"  Backend PID                 : {pid}")
                print(f"  Isolation                   : {isolation}")
                print(f"  Read-Only                   : {read_only}")
                print(f"  Server Version              : {pg_ver.split(',')[0]}")

                cur.execute(
                    """
                    SELECT table_name
                    FROM information_schema.tables
                    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
                    ORDER BY table_name;
                    """
                )
                tables = [r[0] for r in cur.fetchall()]
                print(f"\nExisting public tables ({len(tables)}): {', '.join(tables) if tables else '(none)'}")

                markers = {
                    "001_projects": "public.projects",
                    "001_project_media": "public.project_media",
                    "001_admin_users": "public.admin_users",
                    "001_inquiries": "public.inquiries",
                    "004_pub_ops": "public.project_publication_ops",
                    "006_upload_auths": "public.project_upload_authorizations",
                    "006_tombstones": "public.deleted_project_tombstones",
                    "006_cms_maint": "public.cms_maintenance_state",
                    "006_media_del_ops": "public.media_deletion_ops",
                    "006_retired_cleanup": "public.retired_asset_cleanup_ops",
                }
                print("\nMigration state markers (read-only):")
                for label, regname in markers.items():
                    cur.execute("SELECT to_regclass(%s) IS NOT NULL;", (regname,))
                    present = bool(cur.fetchone()[0])
                    print(f"  {label:<22}: {'PRESENT' if present else 'ABSENT'}")

                if "admin_users" in tables:
                    cur.execute("SELECT COUNT(*), COUNT(*) FILTER (WHERE is_active) FROM public.admin_users;")
                    total_admins, active_admins = cur.fetchone()
                    print(f"\npublic.admin_users count: total={total_admins}, active={active_admins}")

                conn.rollback()

        print("\nSTAGING CONNECTION CHECK COMPLETE (NO MUTATIONS PERFORMED).")
        return 0

    except socket.gaierror:
        print("\nFAILED: DNS resolution error. Confirm the exact pooler hostname from the Supabase dashboard.")
        return 1
    except OSError as exc:
        print(f"\nFAILED: Network connectivity error ({type(exc).__name__}).")
        return 1
    except psycopg.Error as exc:
        print(f"\nFAILED: PostgreSQL error (SQLSTATE={exc.sqlstate or 'Unavailable'}).")
        print("Details:", scrub_text(str(exc), password))
        return 1


if __name__ == "__main__":
    sys.exit(main())
