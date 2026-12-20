"""
Koushal Suthar & Associates (KSA) — Standalone Concurrency Fixture Recovery
Default Target: D:/KSA-Associates/db-verification/recovery_manifest_a079e483.json
Purpose:
  1. Read an existing concurrency recovery manifest without modifying it first.
  2. Connect via strict `sslmode=verify-full` and verify Mumbai project identity.
  3. Perform a read-only inventory of actual remaining database fixtures first.
  4. Display exact remaining fixtures & require explicit confirmation before writes.
  5. Lock parent projects (`ORDER BY p.id ASC FOR UPDATE`) in a single
     READ COMMITTED transaction, verify ownership & Draft status, remove only
     verified tracked child records and verified empty Draft projects, and
     preserve any project with unexpected child rows or ownership mismatches.
  6. Never create test fixtures and preserve the manifest if cleanup fails.
"""

from __future__ import annotations

import argparse
from getpass import getpass
import json
import os
from pathlib import Path
import socket
import sys
import uuid

import psycopg

HOST = "aws-1-ap-south-1.pooler.supabase.com"
PORT = 5432
DBNAME = "postgres"
USERNAME = "postgres.vztdgecraxzzlkadboxy"
EXPECTED_PROJECT_REF = "vztdgecraxzzlkadboxy"

LOCK_TIMEOUT_MS = 8000
STATEMENT_TIMEOUT_MS = 15000

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_MANIFEST = SCRIPT_DIR / "recovery_manifest_a079e483.json"
LOCAL_CA_CANDIDATES = (
    SCRIPT_DIR / "supabase-ca.crt",
    SCRIPT_DIR / "prod-ca-2021.crt",
)


def resolve_ca_source() -> tuple[str, str]:
    env_ca = os.environ.get("PGSSLROOTCERT", "").strip()
    if env_ca:
        ca_path = Path(env_ca).expanduser()
        if not ca_path.is_file():
            raise FileNotFoundError(
                f"PGSSLROOTCERT points to missing CA certificate file: {ca_path}"
            )
        return str(ca_path), f"PGSSLROOTCERT ({ca_path.name})"

    for candidate in LOCAL_CA_CANDIDATES:
        if candidate.is_file():
            return str(candidate), f"local CA file ({candidate.name})"

    return "system", "system trust store"


def is_ssl_trust_failure(exc: psycopg.Error) -> bool:
    if exc.sqlstate in ("28P01", "28000"):
        return False
    msg = str(exc).lower()
    ssl_markers = (
        "certificate verify failed",
        "self signed certificate",
        "self-signed certificate",
        "unable to get local issuer certificate",
        "sslrootcert",
        "certificate does not match",
        "tlsv1 alert",
        "ssl error",
        "root certificate file",
    )
    return any(marker in msg for marker in ssl_markers)


def print_ca_instructions() -> None:
    print("\nTLS Certificate Verification Guidance:")
    print("  Strict `sslmode=verify-full` is required and no fallback to `sslmode=require` is permitted.")
    print("  1. Open Supabase Dashboard -> Project Settings -> Database -> SSL Configuration.")
    print("  2. Download the Root CA certificate (`prod-ca-2021.crt`).")
    print(f"  3. Save as `{LOCAL_CA_CANDIDATES[0]}` or `{LOCAL_CA_CANDIDATES[1]}`,")
    print("     OR set `$env:PGSSLROOTCERT = 'D:\\path\\to\\prod-ca-2021.crt'` in PowerShell.")


def open_verified_connection(password: str) -> tuple[psycopg.Connection, str]:
    sslrootcert, source_label = resolve_ca_source()
    conn = psycopg.connect(
        host=HOST,
        port=PORT,
        dbname=DBNAME,
        user=USERNAME,
        password=password,
        sslmode="verify-full",
        sslrootcert=sslrootcert,
        connect_timeout=15,
        autocommit=False,
    )
    conn.isolation_level = psycopg.IsolationLevel.READ_COMMITTED
    return conn, f"verify-full ({source_label})"


def load_manifest(manifest_path: Path) -> tuple[str, str, dict[uuid.UUID, str], dict[uuid.UUID, uuid.UUID], dict[uuid.UUID, uuid.UUID]]:
    if not manifest_path.is_file():
        raise FileNotFoundError(f"Recovery manifest not found: {manifest_path}")

    raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    run_tag = str(raw.get("run_tag", "")).strip().lower()
    run_prefix = str(raw.get("run_prefix", "")).strip().lower()
    if not run_tag or not run_prefix:
        raise ValueError("Recovery manifest is missing run_tag or run_prefix.")

    expected_prefix = f"{run_prefix}-{run_tag}-"
    tracked_projects: dict[uuid.UUID, str] = {}
    for entry in raw.get("projects", []):
        pid = uuid.UUID(str(entry["id"]))
        slug = str(entry["slug"])
        if not slug.startswith(expected_prefix):
            raise ValueError(f"Manifest project slug {slug!r} does not match expected prefix {expected_prefix!r}.")
        tracked_projects[pid] = slug

    tracked_media: dict[uuid.UUID, uuid.UUID] = {}
    for entry in raw.get("media", []):
        mid = uuid.UUID(str(entry["id"]))
        pid = uuid.UUID(str(entry["project_id"]))
        tracked_media[mid] = pid

    tracked_inquiries: dict[uuid.UUID, uuid.UUID] = {}
    for entry in raw.get("inquiries", []):
        qid = uuid.UUID(str(entry["id"]))
        pid = uuid.UUID(str(entry["project_id"]))
        tracked_inquiries[qid] = pid

    return run_tag, run_prefix, tracked_projects, tracked_media, tracked_inquiries


def verify_target_database(conn: psycopg.Connection) -> None:
    if not USERNAME.endswith(f".{EXPECTED_PROJECT_REF}"):
        raise RuntimeError("Configured username does not match expected Supabase project reference.")

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT
              current_database(),
              current_user,
              pg_catalog.current_setting('transaction_isolation'),
              pg_catalog.current_setting('ssl', true),
              (
                SELECT count(*)
                FROM pg_catalog.pg_tables
                WHERE schemaname = 'public'
                  AND tablename IN ('admin_users', 'projects', 'project_media', 'inquiries')
              )
            """
        )
        db_name, user_name, iso, ssl_on, table_count = cur.fetchone()
    conn.rollback()

    if db_name != DBNAME or user_name != "postgres":
        raise RuntimeError(f"Unexpected database identity: db={db_name}, user={user_name}")
    if iso != "read committed":
        raise RuntimeError(f"Expected READ COMMITTED isolation, got {iso}")
    if ssl_on != "on":
        raise RuntimeError(f"Expected active SSL session, got {ssl_on}")
    if table_count != 4:
        raise RuntimeError(f"Expected 4 KSA schema tables, found {table_count}")


def perform_readonly_inventory(
    conn: psycopg.Connection,
    run_tag: str,
    run_prefix: str,
    tracked_projects: dict[uuid.UUID, str],
    tracked_media: dict[uuid.UUID, uuid.UUID],
    tracked_inquiries: dict[uuid.UUID, uuid.UUID],
) -> dict:
    expected_prefix = f"{run_prefix}-{run_tag}-"
    inventory: dict = {
        "existing_projects": [],
        "existing_media": [],
        "existing_inquiries": [],
        "unexpected_children": {},
    }

    with conn.cursor() as cur:
        cur.execute(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'")

        if tracked_projects:
            cur.execute(
                """
                SELECT id, slug, title, publication_status
                FROM public.projects
                WHERE id = ANY(%s)
                ORDER BY id ASC
                """,
                (sorted(tracked_projects.keys(), key=str),),
            )
            for pid, slug, title, pub_status in cur.fetchall():
                expected_slug = tracked_projects.get(pid)
                verified = (
                    slug == expected_slug
                    and slug.startswith(expected_prefix)
                    and pub_status == "Draft"
                )
                inventory["existing_projects"].append(
                    {
                        "id": str(pid),
                        "slug": slug,
                        "title": title,
                        "publication_status": pub_status,
                        "verified": verified,
                    }
                )

                cur.execute(
                    "SELECT id FROM public.project_media WHERE project_id = %s",
                    (pid,),
                )
                extra_media = [str(r[0]) for r in cur.fetchall() if r[0] not in tracked_media]
                cur.execute(
                    "SELECT id FROM public.inquiries WHERE project_id = %s",
                    (pid,),
                )
                extra_inquiries = [str(r[0]) for r in cur.fetchall() if r[0] not in tracked_inquiries]
                if extra_media or extra_inquiries:
                    inventory["unexpected_children"][str(pid)] = {
                        "media": extra_media,
                        "inquiries": extra_inquiries,
                    }

        if tracked_media:
            cur.execute(
                """
                SELECT id, project_id, url
                FROM public.project_media
                WHERE id = ANY(%s)
                ORDER BY id ASC
                """,
                (sorted(tracked_media.keys(), key=str),),
            )
            for mid, pid, url in cur.fetchall():
                verified = (
                    tracked_media.get(mid) == pid
                    and isinstance(url, str)
                    and url.startswith("https://example.invalid/con")
                )
                inventory["existing_media"].append(
                    {
                        "id": str(mid),
                        "project_id": str(pid),
                        "url": url,
                        "verified": verified,
                    }
                )

        if tracked_inquiries:
            cur.execute(
                """
                SELECT id, project_id, source
                FROM public.inquiries
                WHERE id = ANY(%s)
                ORDER BY id ASC
                """,
                (sorted(tracked_inquiries.keys(), key=str),),
            )
            for qid, pid, source in cur.fetchall():
                verified = tracked_inquiries.get(qid) == pid and source == "test"
                inventory["existing_inquiries"].append(
                    {
                        "id": str(qid),
                        "project_id": str(pid) if pid else None,
                        "source": source,
                        "verified": verified,
                    }
                )

    conn.rollback()
    return inventory


def execute_locked_recovery(
    conn: psycopg.Connection,
    run_tag: str,
    run_prefix: str,
    tracked_projects: dict[uuid.UUID, str],
    tracked_media: dict[uuid.UUID, uuid.UUID],
    tracked_inquiries: dict[uuid.UUID, uuid.UUID],
) -> tuple[bool, dict]:
    expected_prefix = f"{run_prefix}-{run_tag}-"
    report: dict = {
        "deleted_inquiries": 0,
        "deleted_media": 0,
        "deleted_projects": 0,
        "ownership_mismatches": [],
        "unexpected_media_by_project": {},
        "unexpected_inquiries_by_project": {},
        "remaining_projects": [],
        "remaining_media": [],
        "remaining_inquiries": [],
        "recovery_error": None,
    }
    stage = "start_transaction"

    try:
        conn.rollback()
        conn.isolation_level = psycopg.IsolationLevel.READ_COMMITTED

        locked_verified_projects: dict[uuid.UUID, str] = {}
        sorted_project_ids = sorted(tracked_projects.keys(), key=str)

        with conn.cursor() as cur:
            stage = "configure_timeouts"
            cur.execute(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT_MS}ms'")
            cur.execute(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'")

            stage = "lock_parent_projects"
            if sorted_project_ids:
                cur.execute(
                    """
                    SELECT p.id, p.slug, p.publication_status
                    FROM public.projects AS p
                    WHERE p.id = ANY(%s)
                    ORDER BY p.id ASC
                    FOR UPDATE
                    """,
                    (sorted_project_ids,),
                )
                for pid, actual_slug, pub_status in cur.fetchall():
                    expected_slug = tracked_projects.get(pid)
                    if (
                        not expected_slug
                        or actual_slug != expected_slug
                        or not actual_slug.startswith(expected_prefix)
                        or pub_status != "Draft"
                    ):
                        report["ownership_mismatches"].append(
                            {"id": str(pid), "slug": actual_slug, "publication_status": pub_status}
                        )
                        continue
                    locked_verified_projects[pid] = expected_slug

            stage = "delete_verified_inquiries"
            for qid in sorted(tracked_inquiries.keys(), key=str):
                expected_parent = tracked_inquiries[qid]
                if expected_parent in locked_verified_projects:
                    cur.execute(
                        """
                        DELETE FROM public.inquiries
                        WHERE id = %s
                          AND project_id = %s
                          AND source = 'test'
                        """,
                        (qid, expected_parent),
                    )
                    report["deleted_inquiries"] += cur.rowcount
                else:
                    cur.execute("SELECT id FROM public.inquiries WHERE id = %s", (qid,))
                    if cur.fetchone():
                        report["ownership_mismatches"].append(
                            {"inquiry_id": str(qid), "reason": "Parent not locked/verified Draft"}
                        )

            stage = "delete_verified_media"
            for mid in sorted(tracked_media.keys(), key=str):
                expected_parent = tracked_media[mid]
                if expected_parent in locked_verified_projects:
                    cur.execute(
                        """
                        DELETE FROM public.project_media
                        WHERE id = %s
                          AND project_id = %s
                          AND url LIKE %s
                        """,
                        (mid, expected_parent, "https://example.invalid/con%"),
                    )
                    report["deleted_media"] += cur.rowcount
                else:
                    cur.execute("SELECT id FROM public.project_media WHERE id = %s", (mid,))
                    if cur.fetchone():
                        report["ownership_mismatches"].append(
                            {"media_id": str(mid), "reason": "Parent not locked/verified Draft"}
                        )

            stage = "recheck_unexpected_children_and_delete_projects"
            for pid in sorted(locked_verified_projects.keys(), key=str):
                expected_slug = locked_verified_projects[pid]
                cur.execute("SELECT id FROM public.project_media WHERE project_id = %s", (pid,))
                unexpected_media = [str(r[0]) for r in cur.fetchall()]
                if unexpected_media:
                    report["unexpected_media_by_project"][str(pid)] = unexpected_media

                cur.execute("SELECT id FROM public.inquiries WHERE project_id = %s", (pid,))
                unexpected_inquiries = [str(r[0]) for r in cur.fetchall()]
                if unexpected_inquiries:
                    report["unexpected_inquiries_by_project"][str(pid)] = unexpected_inquiries

                if unexpected_media or unexpected_inquiries:
                    continue

                cur.execute(
                    """
                    DELETE FROM public.projects
                    WHERE id = %s
                      AND slug = %s
                      AND publication_status = 'Draft'
                    """,
                    (pid, expected_slug),
                )
                report["deleted_projects"] += cur.rowcount

            stage = "verify_remaining_rows"
            if tracked_inquiries:
                cur.execute(
                    "SELECT id FROM public.inquiries WHERE id = ANY(%s)",
                    (list(tracked_inquiries.keys()),),
                )
                report["remaining_inquiries"] = [str(r[0]) for r in cur.fetchall()]
            if tracked_media:
                cur.execute(
                    "SELECT id FROM public.project_media WHERE id = ANY(%s)",
                    (list(tracked_media.keys()),),
                )
                report["remaining_media"] = [str(r[0]) for r in cur.fetchall()]
            if tracked_projects:
                cur.execute(
                    "SELECT id FROM public.projects WHERE id = ANY(%s)",
                    (list(tracked_projects.keys()),),
                )
                report["remaining_projects"] = [str(r[0]) for r in cur.fetchall()]

        stage = "commit_recovery"
        conn.commit()

        ok = not (
            report["ownership_mismatches"]
            or report["unexpected_media_by_project"]
            or report["unexpected_inquiries_by_project"]
            or report["remaining_projects"]
            or report["remaining_media"]
            or report["remaining_inquiries"]
            or report["recovery_error"]
        )
        return ok, report
    except Exception as exc:
        try:
            conn.rollback()
        except Exception:
            pass
        report["recovery_error"] = (
            f"{type(exc).__name__} "
            f"(sqlstate={getattr(exc, 'sqlstate', None) or 'none'}, stage={stage})"
        )
        return False, report


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Recover orphaned KSA concurrency test fixtures from a JSON manifest."
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=DEFAULT_MANIFEST,
        help="Path to recovery_manifest_<run_tag>.json",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    manifest_path: Path = args.manifest

    print("====================================================================")
    print("KSA Associates — Concurrency Fixture Recovery Tool")
    print("====================================================================")
    print(f"Manifest : {manifest_path}")

    try:
        run_tag, run_prefix, tracked_projects, tracked_media, tracked_inquiries = load_manifest(
            manifest_path
        )
    except Exception as exc:
        print(f"FAILED: Unable to load recovery manifest ({type(exc).__name__}).")
        return 1

    print(f"Run Tag  : {run_tag} (prefix: {run_prefix}-{run_tag}-*)")
    print(
        f"Manifest : {len(tracked_projects)} tracked projects, "
        f"{len(tracked_media)} tracked media, {len(tracked_inquiries)} tracked inquiries"
    )

    password = getpass("Database password (input hidden): ")
    if not password:
        print("Aborted: database password is required.")
        return 1

    conn: psycopg.Connection | None = None
    try:
        try:
            socket.getaddrinfo(HOST, PORT)
            conn, ssl_info = open_verified_connection(password)
        except FileNotFoundError:
            print("FAILED: Configured CA certificate file was not found.")
            print_ca_instructions()
            return 1
        except OSError as exc:
            print(f"FAILED: Network connectivity error ({type(exc).__name__}).")
            return 1
        except psycopg.Error as exc:
            if is_ssl_trust_failure(exc):
                print("FAILED: TLS certificate verification failed under strict `sslmode=verify-full`.")
                print_ca_instructions()
                return 1
            print(
                f"FAILED: PostgreSQL connection error "
                f"(type={type(exc).__name__}, SQLSTATE={exc.sqlstate or 'Unavailable'})."
            )
            return 1
        finally:
            password = ""

        verify_target_database(conn)
        print(f"TLS Mode : {ssl_info}")
        print(f"Target   : {EXPECTED_PROJECT_REF} ({DBNAME})")

        inventory = perform_readonly_inventory(
            conn, run_tag, run_prefix, tracked_projects, tracked_media, tracked_inquiries
        )

        print("\nRead-Only Database Inventory:")
        print(f"  Existing tracked projects  : {len(inventory['existing_projects'])}")
        for row in inventory["existing_projects"]:
            print(
                f"    - {row['id']} | slug={row['slug']} | status={row['publication_status']} | "
                f"verified={row['verified']}"
            )
        print(f"  Existing tracked media     : {len(inventory['existing_media'])}")
        for row in inventory["existing_media"]:
            print(
                f"    - {row['id']} | project_id={row['project_id']} | verified={row['verified']}"
            )
        print(f"  Existing tracked inquiries : {len(inventory['existing_inquiries'])}")
        for row in inventory["existing_inquiries"]:
            print(
                f"    - {row['id']} | project_id={row['project_id']} | source={row['source']} | "
                f"verified={row['verified']}"
            )

        if inventory["unexpected_children"]:
            print(f"  PRESERVED UNEXPECTED ROWS  : {inventory['unexpected_children']}")

        total_existing = (
            len(inventory["existing_projects"])
            + len(inventory["existing_media"])
            + len(inventory["existing_inquiries"])
        )
        if total_existing == 0:
            print("\nZero tracked fixtures remain in PostgreSQL. No database writes needed.")
            return 0

        expected_phrase = f"RECOVER {run_tag}"
        confirm = input(
            f"\nType '{expected_phrase}' to lock and delete ONLY verified remaining fixtures: "
        ).strip()
        if confirm != expected_phrase:
            print("Aborted by user before any database write. Recovery manifest preserved.")
            return 1

        ok, report = execute_locked_recovery(
            conn, run_tag, run_prefix, tracked_projects, tracked_media, tracked_inquiries
        )

        print("\nRecovery Execution Result:")
        print(f"  Deleted inquiries : {report['deleted_inquiries']}")
        print(f"  Deleted media     : {report['deleted_media']}")
        print(f"  Deleted projects  : {report['deleted_projects']}")
        print(f"  Remaining proj    : {len(report['remaining_projects'])}")
        print(f"  Remaining media   : {len(report['remaining_media'])}")
        print(f"  Remaining inq     : {len(report['remaining_inquiries'])}")
        if report["ownership_mismatches"]:
            print(f"  Ownership mismatches       : {report['ownership_mismatches']}")
        if report["unexpected_media_by_project"]:
            print(f"  Preserved (extra media)    : {report['unexpected_media_by_project']}")
        if report["unexpected_inquiries_by_project"]:
            print(f"  Preserved (extra inq)      : {report['unexpected_inquiries_by_project']}")
        if report["recovery_error"]:
            print(f"  Recovery error             : {report['recovery_error']}")

        if not ok:
            print(f"  Recovery manifest kept     : {manifest_path}")
            return 1

        try:
            manifest_path.unlink(missing_ok=True)
            print(f"  Cleanup verified (0 remaining). Removed manifest: {manifest_path.name}")
        except Exception:
            print(f"  Cleanup verified (0 remaining). Manifest could not be unlinked: {manifest_path}")

        return 0
    except KeyboardInterrupt:
        print("\nInterrupted by user. Any uncommitted recovery transaction was rolled back.")
        print(f"Recovery manifest kept: {manifest_path}")
        return 1
    except Exception as exc:
        print(f"\nFAILED: {type(exc).__name__} ({exc})")
        print(f"Recovery manifest kept: {manifest_path}")
        return 1
    finally:
        if conn is not None:
            try:
                conn.rollback()
            except Exception:
                pass
            try:
                conn.close()
            except Exception:
                pass


if __name__ == "__main__":
    sys.exit(main())
