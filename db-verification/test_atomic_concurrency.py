"""
Koushal Suthar & Associates (KSA) — Phase 12.1.4 Hardened Concurrency Verifier
Target:   Supabase PostgreSQL (South Asia - Mumbai / vztdgecraxzzlkadboxy)
Purpose:  Verify two-session row-level lock contention and READ COMMITTED
          consistency of `public.delete_eligible_draft_project(uuid)`.
Safety:
  - Enforces strict `sslmode=verify-full` on all three database connections
    (no automatic downgrade to `sslmode=require`).
  - Distinguishes independent project identity checks from schema/security checks.
  - Verifies RPC signature, SECURITY DEFINER, search_path, 0A000 isolation
    guard, direct DELETE revocation, and non-deferrable foreign key constraints.
  - Prompts securely for database password via getpass() and clears it.
  - Writes a non-secret JSON recovery manifest before committing test fixtures.
  - Guarantees worker thread cancellation, completion, and role/claim reset
    verification prior to cleanup.
  - Cleans up ONLY tracked UUID fixtures with ownership verification and refuses
    to cascade-delete any project that has unexpected child records.
  - Keeps `publication_status = 'Published'` updates strictly uncommitted on
    production (CON-04B rollback-only; committed Published rejection -> 42501
    must be verified on an isolated non-production database).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from getpass import getpass
import json
import os
from pathlib import Path
import socket
import sys
import threading
import time
import uuid

import psycopg

HOST = "aws-1-ap-south-1.pooler.supabase.com"
PORT = 5432
DBNAME = "postgres"
USERNAME = "postgres.vztdgecraxzzlkadboxy"
EXPECTED_PROJECT_REF = "vztdgecraxzzlkadboxy"

LOCK_TIMEOUT_MS = 8000
STATEMENT_TIMEOUT_MS = 15000
OBSERVER_WAIT_TIMEOUT_S = 6.0
THREAD_JOIN_TIMEOUT_S = 20.0
CANCEL_TIMEOUT_S = 5.0
RUN_PREFIX = "conctest"

SCRIPT_DIR = Path(__file__).resolve().parent
LOCAL_CA_CANDIDATES = (
    SCRIPT_DIR / "supabase-ca.crt",
    SCRIPT_DIR / "prod-ca-2021.crt",
)


class InfrastructureError(RuntimeError):
    """Raised when DB timeouts, deadlocks, or unexpected infrastructure faults occur."""


@dataclass
class WorkerLifecycleState:
    worker_a_active: bool = False
    worker_b_active: bool = False
    cleanup_safe: bool = True
    unsafe_reason: str = ""

    @property
    def any_active(self) -> bool:
        return self.worker_a_active or self.worker_b_active


@dataclass
class ScenarioResult:
    test_id: str
    title: str
    passed: bool
    expected_sqlstate: str
    actual_sqlstate: str
    lock_observed: bool
    db_state_verified: bool
    roles_reset_verified: bool
    detail: str


def scrub_text(text: str, secret: str | None = None) -> str:
    cleaned = text or ""
    if secret:
        cleaned = cleaned.replace(secret, "[REDACTED]")
    return cleaned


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
    print("  To configure the trusted Supabase Root CA certificate:")
    print("  1. Open Supabase Dashboard -> Project Settings -> Database -> SSL Configuration / Connection Info.")
    print("  2. Download the Supabase Root CA certificate (e.g. `prod-ca-2021.crt`).")
    print(f"  3. Either save it as `{LOCAL_CA_CANDIDATES[0]}` (or `{LOCAL_CA_CANDIDATES[1]}`),")
    print("     OR set `$env:PGSSLROOTCERT = 'D:\\path\\to\\prod-ca-2021.crt'` in PowerShell before running.")


def open_verified_connection(password: str, autocommit: bool = False) -> tuple[psycopg.Connection, str]:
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
        autocommit=autocommit,
    )
    conn.isolation_level = psycopg.IsolationLevel.READ_COMMITTED
    return conn, f"verify-full ({source_label})"


def configure_worker_tx(cur: psycopg.Cursor) -> None:
    cur.execute(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT_MS}ms'")
    cur.execute(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'")


def set_authenticated_admin_ctx(cur: psycopg.Cursor, admin_uid: uuid.UUID) -> None:
    cur.execute("SET LOCAL ROLE authenticated")
    claims = json.dumps({"sub": str(admin_uid), "role": "authenticated"})
    cur.execute("SELECT set_config('request.jwt.claim.sub', %s, true)", (str(admin_uid),))
    cur.execute("SELECT set_config('request.jwt.claims', %s, true)", (claims,))


def verify_worker_role_reset(conn: psycopg.Connection, label: str) -> bool:
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                  current_user,
                  NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), ''),
                  NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')
                """
            )
            role, claim_sub, claims_json = cur.fetchone()
        conn.rollback()
        if role != "postgres" or claim_sub is not None or claims_json is not None:
            print(
                f"ERROR: Role/claims did not reset on {label}: "
                f"current_user={role}, claim_sub={claim_sub is not None}"
            )
            return False
        return True
    except Exception as exc:
        print(f"ERROR: Failed verifying role reset on {label}: {type(exc).__name__}")
        return False


def check_unexpected_infra_sqlstate(sqlstate: str, context: str) -> None:
    if sqlstate in ("55P03", "57014", "40P01", "57P01", "08000", "08003", "08006"):
        raise InfrastructureError(
            f"Unexpected database infrastructure fault in {context}: SQLSTATE {sqlstate}."
        )


def observe_lock_contention(
    conn_obs: psycopg.Connection,
    blocker_pid: int,
    waiter_pid: int,
    timeout_s: float = OBSERVER_WAIT_TIMEOUT_S,
) -> tuple[bool, str]:
    deadline = time.monotonic() + timeout_s
    last_snapshot = "no lock row observed"
    while time.monotonic() < deadline:
        with conn_obs.cursor() as cur:
            cur.execute(
                """
                SELECT
                  sa.state,
                  sa.wait_event_type,
                  sa.wait_event,
                  pg_catalog.pg_blocking_pids(sa.pid) AS blockers,
                  EXISTS (
                    SELECT 1
                    FROM pg_catalog.pg_locks AS l
                    WHERE l.pid = sa.pid
                      AND l.granted = false
                  ) AS has_ungranted_lock
                FROM pg_catalog.pg_stat_activity AS sa
                WHERE sa.pid = %s
                """,
                (waiter_pid,),
            )
            row = cur.fetchone()
        if row:
            state, wait_type, wait_event, blockers, has_ungranted = row
            blockers = blockers or []
            last_snapshot = (
                f"state={state}, wait_event_type={wait_type}, wait_event={wait_event}, "
                f"blocking_pids={blockers}, ungranted_lock={has_ungranted}"
            )
            if blocker_pid in blockers and (wait_type == "Lock" or has_ungranted):
                return True, last_snapshot
        time.sleep(0.04)
    return False, last_snapshot


def verify_identity_and_schema(
    conn_a: psycopg.Connection,
    conn_b: psycopg.Connection,
    conn_obs: psycopg.Connection,
) -> tuple[int, int, int, uuid.UUID]:
    def read_session(conn: psycopg.Connection) -> tuple[str, str, int, str, str]:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                  current_database(),
                  current_user,
                  pg_backend_pid(),
                  pg_catalog.current_setting('transaction_isolation'),
                  pg_catalog.current_setting('ssl', true)
                """
            )
            row = cur.fetchone()
        if conn.autocommit is False:
            conn.rollback()
        return row

    db_a, user_a, pid_a, iso_a, ssl_a = read_session(conn_a)
    db_b, user_b, pid_b, iso_b, ssl_b = read_session(conn_b)
    db_o, user_o, pid_o, iso_o, ssl_o = read_session(conn_obs)

    # 1. Independent project identity & session checks
    if not USERNAME.endswith(f".{EXPECTED_PROJECT_REF}"):
        raise RuntimeError("Pooler username does not match expected Supabase project reference.")
    if any(db != DBNAME for db in (db_a, db_b, db_o)):
        raise RuntimeError(f"Unexpected database name across connections: {(db_a, db_b, db_o)}")
    if any(user != "postgres" for user in (user_a, user_b, user_o)):
        raise RuntimeError(f"Unexpected role across connections: {(user_a, user_b, user_o)}")
    if any(iso != "read committed" for iso in (iso_a, iso_b, iso_o)):
        raise RuntimeError(f"Expected READ COMMITTED isolation, got {(iso_a, iso_b, iso_o)}")
    if any(s != "on" for s in (ssl_a, ssl_b, ssl_o)):
        raise RuntimeError(f"PostgreSQL server session SSL is not active on all connections: {(ssl_a, ssl_b, ssl_o)}")
    if len({pid_a, pid_b, pid_o}) != 3:
        raise RuntimeError(f"Backend PIDs are not independent: {(pid_a, pid_b, pid_o)}")

    # 2. Schema, RPC hardening, privilege, FK, and active admin checks
    with conn_obs.cursor() as cur:
        cur.execute(
            """
            SELECT count(*)
            FROM pg_catalog.pg_tables
            WHERE schemaname = 'public'
              AND tablename IN ('admin_users', 'projects', 'project_media', 'inquiries')
            """
        )
        if cur.fetchone()[0] != 4:
            raise RuntimeError("Missing one or more required KSA schema tables.")

        cur.execute(
            """
            SELECT
              p.prosecdef,
              p.proconfig,
              pg_catalog.pg_get_function_identity_arguments(p.oid),
              pg_catalog.pg_get_functiondef(p.oid),
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE'),
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
            FROM pg_catalog.pg_proc AS p
            JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public'
              AND p.proname = 'delete_eligible_draft_project'
            """
        )
        rpc_rows = cur.fetchall()
        if len(rpc_rows) != 1:
            raise RuntimeError("Expected single public.delete_eligible_draft_project(uuid) overload.")

        prosecdef, proconfig, args, fdef, anon_exec, auth_exec = rpc_rows[0]
        if args != "p_project_id uuid":
            raise RuntimeError(f"Unexpected RPC signature: {args}")
        if not prosecdef:
            raise RuntimeError("RPC is not marked SECURITY DEFINER.")
        if not proconfig or "search_path=pg_catalog, public, pg_temp" not in proconfig:
            raise RuntimeError(f"RPC search_path mismatch: {proconfig}")
        if "transaction_isolation" not in fdef or "0A000" not in fdef:
            raise RuntimeError("RPC is missing READ COMMITTED transaction_isolation / 0A000 guard.")
        if anon_exec or not auth_exec:
            raise RuntimeError(f"Unexpected RPC execute grants: anon={anon_exec}, authenticated={auth_exec}")

        cur.execute(
            """
            SELECT
              pg_catalog.has_table_privilege('anon', 'public.projects'::regclass, 'DELETE'),
              pg_catalog.has_table_privilege('authenticated', 'public.projects'::regclass, 'DELETE'),
              (
                SELECT count(*)
                FROM pg_catalog.pg_policies
                WHERE schemaname = 'public'
                  AND tablename = 'projects'
                  AND policyname = 'projects_admin_delete'
              )
            """
        )
        anon_del, auth_del, del_pol_count = cur.fetchone()
        if anon_del or auth_del or del_pol_count != 0:
            raise RuntimeError(
                f"Direct DELETE restriction not enforced: anon_del={anon_del}, auth_del={auth_del}, policies={del_pol_count}"
            )

        # Verify non-deferrable FKs referencing public.projects(id)
        cur.execute(
            """
            SELECT
              c.relname AS child_table,
              con.confdeltype,
              con.condeferrable,
              con.condeferred
            FROM pg_catalog.pg_constraint AS con
            JOIN pg_catalog.pg_class AS c ON c.oid = con.conrelid
            JOIN pg_catalog.pg_namespace AS nc ON nc.oid = c.relnamespace
            JOIN pg_catalog.pg_class AS p ON p.oid = con.confrelid
            JOIN pg_catalog.pg_namespace AS np ON np.oid = p.relnamespace
            WHERE con.contype = 'f'
              AND nc.nspname = 'public'
              AND np.nspname = 'public'
              AND p.relname = 'projects'
              AND c.relname IN ('project_media', 'inquiries')
            """
        )
        fk_rows = {row[0]: row[1:] for row in cur.fetchall()}
        if "project_media" not in fk_rows or "inquiries" not in fk_rows:
            raise RuntimeError(f"Expected project_media and inquiries foreign keys, got {list(fk_rows.keys())}")
        pm_del, pm_def, pm_defd = fk_rows["project_media"]
        inq_del, inq_def, inq_defd = fk_rows["inquiries"]
        if pm_del != "c" or pm_def or pm_defd:
            raise RuntimeError(f"project_media FK mismatch: confdeltype={pm_del}, deferrable={pm_def}")
        if inq_del != "n" or inq_def or inq_defd:
            raise RuntimeError(f"inquiries FK mismatch: confdeltype={inq_del}, deferrable={inq_def}")

        cur.execute(
            """
            SELECT user_id
            FROM public.admin_users
            WHERE is_active = true
            ORDER BY created_at ASC
            LIMIT 1
            """
        )
        admin_row = cur.fetchone()
        if not admin_row:
            raise RuntimeError("No active administrator exists in public.admin_users.")
        active_admin_uid = admin_row[0]

    return pid_a, pid_b, pid_o, active_admin_uid


def write_recovery_manifest(
    manifest_path: Path,
    run_tag: str,
    tracked_projects: dict[uuid.UUID, str],
    tracked_media: dict[uuid.UUID, uuid.UUID],
    tracked_inquiries: dict[uuid.UUID, uuid.UUID],
) -> None:
    payload = {
        "run_tag": run_tag,
        "run_prefix": RUN_PREFIX,
        "updated_at_utc": datetime.now(timezone.utc).isoformat(),
        "projects": [{"id": str(pid), "slug": slug} for pid, slug in tracked_projects.items()],
        "media": [{"id": str(mid), "project_id": str(pid)} for mid, pid in tracked_media.items()],
        "inquiries": [{"id": str(qid), "project_id": str(pid)} for qid, pid in tracked_inquiries.items()],
    }
    tmp_path = manifest_path.with_name(f"{manifest_path.name}.tmp")
    with tmp_path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp_path, manifest_path)


def insert_disposable_draft(
    conn_obs: psycopg.Connection,
    manifest_path: Path,
    run_tag: str,
    suffix: str,
    tracked_projects: dict[uuid.UUID, str],
    tracked_media: dict[uuid.UUID, uuid.UUID],
    tracked_inquiries: dict[uuid.UUID, uuid.UUID],
) -> uuid.UUID:
    project_id = uuid.uuid4()
    slug = f"{RUN_PREFIX}-{run_tag}-{suffix}".lower()
    tracked_projects[project_id] = slug
    write_recovery_manifest(manifest_path, run_tag, tracked_projects, tracked_media, tracked_inquiries)

    with conn_obs.cursor() as cur:
        cur.execute(
            """
            INSERT INTO public.projects (
              id, slug, title, short_description, description, sector,
              services, location, year, project_status, cover_image,
              publication_status, sort_order
            )
            VALUES (
              %s, %s, %s, 'Disposable concurrency test fixture.', '', 'Residential',
              ARRAY['architectural-design'], 'Mumbai', '2026', 'Concept', '{}'::jsonb,
              'Draft', 999
            )
            """,
            (project_id, slug, f"Concurrency Test {suffix.upper()}"),
        )
    return project_id


def count_rows(conn_obs: psycopg.Connection, project_id: uuid.UUID) -> tuple[int, int, int, dict | None, str | None]:
    with conn_obs.cursor() as cur:
        cur.execute(
            """
            SELECT count(*),
                   (ARRAY_AGG(cover_image))[1],
                   (ARRAY_AGG(publication_status))[1]
            FROM public.projects
            WHERE id = %s
            """,
            (project_id,),
        )
        proj_count, cover_image, pub_status = cur.fetchone()
        cur.execute("SELECT count(*) FROM public.project_media WHERE project_id = %s", (project_id,))
        media_count = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM public.inquiries WHERE project_id = %s", (project_id,))
        inq_count = cur.fetchone()[0]
    return proj_count, media_count, inq_count, cover_image, pub_status


def run_two_session_race(
    *,
    conn_a: psycopg.Connection,
    conn_b: psycopg.Connection,
    conn_obs: psycopg.Connection,
    pid_a: int,
    pid_b: int,
    worker_state: WorkerLifecycleState,
    session_a_action,
    session_a_finish_commit: bool,
    session_b_action,
    session_b_finish_commit: bool = True,
) -> tuple[dict, dict, bool, str, bool]:
    a_locked = threading.Event()
    b_starting = threading.Event()
    release_a = threading.Event()

    res_a: dict = {"sqlstate": "OK", "rowcount": None, "result": None, "error": None}
    res_b: dict = {"sqlstate": "OK", "rowcount": None, "result": None, "error": None}

    def worker_a() -> None:
        try:
            with conn_a.cursor() as cur:
                configure_worker_tx(cur)
                res_a["result"], res_a["rowcount"] = session_a_action(cur)
            a_locked.set()
            if not release_a.wait(timeout=THREAD_JOIN_TIMEOUT_S):
                raise TimeoutError("Timed out waiting for Session A release signal.")
            if session_a_finish_commit:
                conn_a.commit()
            else:
                conn_a.rollback()
        except psycopg.Error as exc:
            res_a["sqlstate"] = exc.sqlstate or "PY_ERR"
            res_a["error"] = f"{type(exc).__name__} ({exc.sqlstate or 'no sqlstate'})"
            a_locked.set()
            try:
                conn_a.rollback()
            except Exception:
                pass
        except Exception as exc:
            res_a["sqlstate"] = "PY_ERR"
            res_a["error"] = f"{type(exc).__name__}"
            a_locked.set()
            try:
                conn_a.rollback()
            except Exception:
                pass
        finally:
            worker_state.worker_a_active = False

    def worker_b() -> None:
        try:
            if not a_locked.wait(timeout=THREAD_JOIN_TIMEOUT_S):
                raise TimeoutError("Timed out waiting for Session A lock acquisition.")
            with conn_b.cursor() as cur:
                configure_worker_tx(cur)
                b_starting.set()
                res_b["result"], res_b["rowcount"] = session_b_action(cur)
            if session_b_finish_commit:
                conn_b.commit()
            else:
                conn_b.rollback()
        except psycopg.Error as exc:
            res_b["sqlstate"] = exc.sqlstate or "PY_ERR"
            res_b["error"] = f"{type(exc).__name__} ({exc.sqlstate or 'no sqlstate'})"
            try:
                conn_b.rollback()
            except Exception:
                pass
        except Exception as exc:
            res_b["sqlstate"] = "PY_ERR"
            res_b["error"] = f"{type(exc).__name__}"
            try:
                conn_b.rollback()
            except Exception:
                pass
        finally:
            worker_state.worker_b_active = False

    thread_a = threading.Thread(target=worker_a, daemon=True)
    thread_b = threading.Thread(target=worker_b, daemon=True)
    worker_state.worker_a_active = True
    worker_state.worker_b_active = True
    thread_a.start()
    thread_b.start()

    lock_observed = False
    lock_detail = "Session B did not reach waiting state"

    def finalize_threads() -> None:
        release_a.set()
        for t in (thread_a, thread_b):
            try:
                t.join(timeout=THREAD_JOIN_TIMEOUT_S)
            except KeyboardInterrupt:
                pass

        if thread_a.is_alive():
            try:
                conn_a.cancel_safe(timeout=CANCEL_TIMEOUT_S)
            except Exception:
                pass
            try:
                thread_a.join(timeout=CANCEL_TIMEOUT_S + 2.0)
            except KeyboardInterrupt:
                pass

        if thread_b.is_alive():
            try:
                conn_b.cancel_safe(timeout=CANCEL_TIMEOUT_S)
            except Exception:
                pass
            try:
                thread_b.join(timeout=CANCEL_TIMEOUT_S + 2.0)
            except KeyboardInterrupt:
                pass

        worker_state.worker_a_active = thread_a.is_alive()
        worker_state.worker_b_active = thread_b.is_alive()
        if worker_state.any_active:
            worker_state.cleanup_safe = False
            worker_state.unsafe_reason = (
                f"Active worker(s) remained after bounded cancellation "
                f"(session_a={worker_state.worker_a_active}, session_b={worker_state.worker_b_active})."
            )

    try:
        if b_starting.wait(timeout=THREAD_JOIN_TIMEOUT_S):
            lock_observed, lock_detail = observe_lock_contention(conn_obs, pid_a, pid_b)
    finally:
        finalize_threads()

    if worker_state.any_active:
        raise InfrastructureError(worker_state.unsafe_reason)

    check_unexpected_infra_sqlstate(res_a["sqlstate"], "Session A")
    check_unexpected_infra_sqlstate(res_b["sqlstate"], "Session B")

    roles_reset_ok = verify_worker_role_reset(conn_a, "Session A") and verify_worker_role_reset(
        conn_b, "Session B"
    )
    return res_a, res_b, lock_observed, lock_detail, roles_reset_ok


def fetch_tracked_inventory(
    conn_obs: psycopg.Connection,
    tracked_projects: dict[uuid.UUID, str],
    tracked_media: dict[uuid.UUID, uuid.UUID],
    tracked_inquiries: dict[uuid.UUID, uuid.UUID],
) -> dict:
    """Read-only verification of which tracked UUIDs still exist in PostgreSQL."""
    inventory: dict = {
        "confirmed_projects": [],
        "confirmed_media": [],
        "confirmed_inquiries": [],
        "inventory_verified": False,
    }
    try:
        with conn_obs.cursor() as cur:
            if tracked_inquiries:
                cur.execute(
                    "SELECT id, project_id, source FROM public.inquiries WHERE id = ANY(%s)",
                    (list(tracked_inquiries.keys()),),
                )
                inventory["confirmed_inquiries"] = [
                    {"id": str(r[0]), "project_id": str(r[1]) if r[1] else None, "source": r[2]}
                    for r in cur.fetchall()
                ]
            if tracked_media:
                cur.execute(
                    "SELECT id, project_id, url FROM public.project_media WHERE id = ANY(%s)",
                    (list(tracked_media.keys()),),
                )
                inventory["confirmed_media"] = [
                    {"id": str(r[0]), "project_id": str(r[1]), "url": r[2]}
                    for r in cur.fetchall()
                ]
            if tracked_projects:
                cur.execute(
                    "SELECT id, slug, publication_status FROM public.projects WHERE id = ANY(%s)",
                    (list(tracked_projects.keys()),),
                )
                inventory["confirmed_projects"] = [
                    {"id": str(r[0]), "slug": r[1], "publication_status": r[2]}
                    for r in cur.fetchall()
                ]
        if conn_obs.autocommit is False:
            conn_obs.rollback()
        inventory["inventory_verified"] = True
    except Exception:
        try:
            if conn_obs.autocommit is False:
                conn_obs.rollback()
        except Exception:
            pass
    return inventory


def cleanup_tracked_fixtures(
    conn_obs: psycopg.Connection,
    run_tag: str,
    tracked_projects: dict[uuid.UUID, str],
    tracked_media: dict[uuid.UUID, uuid.UUID],
    tracked_inquiries: dict[uuid.UUID, uuid.UUID],
) -> tuple[bool, dict]:
    report: dict = {
        "ownership_mismatches": [],
        "unexpected_media_by_project": {},
        "unexpected_inquiries_by_project": {},
        "tracked_projects": [str(p) for p in tracked_projects.keys()],
        "tracked_media": [str(m) for m in tracked_media.keys()],
        "tracked_inquiries": [str(q) for q in tracked_inquiries.keys()],
        "remaining_inquiries": None,
        "remaining_media": None,
        "remaining_projects": None,
        "inventory_verified": False,
        "failed_stage": None,
        "cleanup_error": None,
    }
    expected_prefix = f"{RUN_PREFIX}-{run_tag}-".lower()
    stage = "transition_transaction"

    try:
        if conn_obs.autocommit is False:
            conn_obs.rollback()
        conn_obs.autocommit = False
        conn_obs.isolation_level = psycopg.IsolationLevel.READ_COMMITTED

        locked_verified_projects: dict[uuid.UUID, str] = {}
        sorted_project_ids = sorted(tracked_projects.keys(), key=str)

        with conn_obs.cursor() as cur:
            stage = "configure_timeouts"
            configure_worker_tx(cur)

            # 1. Acquire FOR UPDATE locks in deterministic UUID order BEFORE any child cleanup
            #    or unexpected-record inspection.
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
                for project_id, actual_slug, pub_status in cur.fetchall():
                    expected_slug = tracked_projects.get(project_id)
                    if (
                        not expected_slug
                        or actual_slug != expected_slug
                        or not actual_slug.startswith(expected_prefix)
                        or pub_status != "Draft"
                    ):
                        report["ownership_mismatches"].append(
                            {
                                "id": str(project_id),
                                "slug": actual_slug,
                                "publication_status": pub_status,
                            }
                        )
                        continue
                    locked_verified_projects[project_id] = expected_slug

            # 2. Delete ONLY explicitly tracked and parent-verified test inquiries & media
            stage = "delete_tracked_inquiries"
            for inq_id in sorted(tracked_inquiries.keys(), key=str):
                expected_parent = tracked_inquiries[inq_id]
                if expected_parent in locked_verified_projects:
                    cur.execute(
                        """
                        DELETE FROM public.inquiries
                        WHERE id = %s
                          AND project_id = %s
                          AND source = 'test'
                        """,
                        (inq_id, expected_parent),
                    )
                else:
                    cur.execute("SELECT id FROM public.inquiries WHERE id = %s", (inq_id,))
                    if cur.fetchone():
                        report["ownership_mismatches"].append(
                            {"inquiry_id": str(inq_id), "reason": "Parent not locked/verified Draft"}
                        )

            stage = "delete_tracked_media"
            for media_id in sorted(tracked_media.keys(), key=str):
                expected_parent = tracked_media[media_id]
                if expected_parent in locked_verified_projects:
                    cur.execute(
                        """
                        DELETE FROM public.project_media
                        WHERE id = %s
                          AND project_id = %s
                          AND url LIKE %s
                        """,
                        (media_id, expected_parent, "https://example.invalid/con%"),
                    )
                else:
                    cur.execute("SELECT id FROM public.project_media WHERE id = %s", (media_id,))
                    if cur.fetchone():
                        report["ownership_mismatches"].append(
                            {"media_id": str(media_id), "reason": "Parent not locked/verified Draft"}
                        )

            # 3. While still holding parent FOR UPDATE locks, verify zero unexpected children
            #    before deleting any verified Draft project.
            stage = "recheck_unexpected_children_and_delete_projects"
            for project_id in sorted(locked_verified_projects.keys(), key=str):
                expected_slug = locked_verified_projects[project_id]
                cur.execute(
                    "SELECT id FROM public.project_media WHERE project_id = %s",
                    (project_id,),
                )
                unexpected_media = [str(r[0]) for r in cur.fetchall()]
                if unexpected_media:
                    report["unexpected_media_by_project"][str(project_id)] = unexpected_media

                cur.execute(
                    "SELECT id FROM public.inquiries WHERE project_id = %s",
                    (project_id,),
                )
                unexpected_inquiries = [str(r[0]) for r in cur.fetchall()]
                if unexpected_inquiries:
                    report["unexpected_inquiries_by_project"][str(project_id)] = unexpected_inquiries

                if unexpected_media or unexpected_inquiries:
                    continue

                cur.execute(
                    """
                    DELETE FROM public.projects
                    WHERE id = %s
                      AND slug = %s
                      AND publication_status = 'Draft'
                    """,
                    (project_id, expected_slug),
                )

            # 4. Verify zero tracked rows remain inside the same locked transaction
            stage = "verify_remaining_rows"
            remaining_inq: list[str] = []
            remaining_med: list[str] = []
            remaining_proj: list[str] = []
            if tracked_inquiries:
                cur.execute(
                    "SELECT id FROM public.inquiries WHERE id = ANY(%s)",
                    (list(tracked_inquiries.keys()),),
                )
                remaining_inq = [str(r[0]) for r in cur.fetchall()]
            if tracked_media:
                cur.execute(
                    "SELECT id FROM public.project_media WHERE id = ANY(%s)",
                    (list(tracked_media.keys()),),
                )
                remaining_med = [str(r[0]) for r in cur.fetchall()]
            if tracked_projects:
                cur.execute(
                    "SELECT id FROM public.projects WHERE id = ANY(%s)",
                    (list(tracked_projects.keys()),),
                )
                remaining_proj = [str(r[0]) for r in cur.fetchall()]

            report["remaining_inquiries"] = remaining_inq
            report["remaining_media"] = remaining_med
            report["remaining_projects"] = remaining_proj
            report["inventory_verified"] = True

        stage = "commit_cleanup"
        conn_obs.commit()

        ok = not (
            report["ownership_mismatches"]
            or report["unexpected_media_by_project"]
            or report["unexpected_inquiries_by_project"]
            or report["remaining_inquiries"]
            or report["remaining_media"]
            or report["remaining_projects"]
            or report["cleanup_error"]
        )
        return ok, report
    except Exception as exc:
        try:
            conn_obs.rollback()
        except Exception:
            pass
        report["failed_stage"] = stage
        report["cleanup_error"] = (
            f"{type(exc).__name__} "
            f"(sqlstate={getattr(exc, 'sqlstate', None) or 'none'}, stage={stage})"
        )
        # Perform read-only inventory so remaining records are verified rather than assumed.
        inv = fetch_tracked_inventory(conn_obs, tracked_projects, tracked_media, tracked_inquiries)
        if inv["inventory_verified"]:
            report["inventory_verified"] = True
            report["remaining_projects"] = [row["id"] for row in inv["confirmed_projects"]]
            report["remaining_media"] = [row["id"] for row in inv["confirmed_media"]]
            report["remaining_inquiries"] = [row["id"] for row in inv["confirmed_inquiries"]]
        return False, report


def main() -> int:
    print("====================================================================")
    print("KSA Associates — Phase 12.1.4 Hardened Concurrency Verifier")
    print("====================================================================")
    print(f"Host: {HOST}:{PORT} | Database: {DBNAME} | Username: {USERNAME}")

    password = getpass("Database password (input hidden): ")
    if not password:
        print("Aborted: database password is required.")
        return 1

    conn_a: psycopg.Connection | None = None
    conn_b: psycopg.Connection | None = None
    conn_obs: psycopg.Connection | None = None

    run_tag = uuid.uuid4().hex[:8]
    manifest_path = SCRIPT_DIR / f"recovery_manifest_{run_tag}.json"
    tracked_projects: dict[uuid.UUID, str] = {}
    tracked_media: dict[uuid.UUID, uuid.UUID] = {}
    tracked_inquiries: dict[uuid.UUID, uuid.UUID] = {}
    worker_state = WorkerLifecycleState()
    results: list[ScenarioResult] = []
    cleanup_ok = False
    authorized_writes_started = False

    try:
        try:
            socket.getaddrinfo(HOST, PORT)
            conn_obs, ssl_info = open_verified_connection(password, autocommit=True)
            conn_a, _ = open_verified_connection(password, autocommit=False)
            conn_b, _ = open_verified_connection(password, autocommit=False)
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

        with conn_obs.cursor() as cur:
            cur.execute(f"SET statement_timeout = '{STATEMENT_TIMEOUT_MS}ms'")

        pid_a, pid_b, pid_obs, active_admin_uid = verify_identity_and_schema(conn_a, conn_b, conn_obs)

        print(f"TLS Security       : {ssl_info}")
        print(f"Identity Checks    : Project ref={EXPECTED_PROJECT_REF}, db={DBNAME}, user=postgres")
        print("Schema Checks      : 4 tables, hardened RPC (0A000 guard), revoked DELETE, non-deferrable FKs")
        print(f"Session A PID      : {pid_a}")
        print(f"Session B PID      : {pid_b}")
        print(f"Observer PID       : {pid_obs}")
        print("Transaction Iso    : read committed")
        print("Lock Contention    : Verified via pg_stat_activity & pg_blocking_pids()")
        print("--------------------------------------------------------------------")

        confirm = input(
            "Type 'RUN CONCURRENCY TESTS' to create, test, and clean up isolated Draft fixtures: "
        ).strip()
        if confirm != "RUN CONCURRENCY TESTS":
            print("Aborted by user before any database write.")
            return 1

        authorized_writes_started = True

        # CON-01A: project_media INSERT first -> COMMIT -> RPC fails 23503
        p1a = insert_disposable_draft(
            conn_obs, manifest_path, run_tag, "c01a", tracked_projects, tracked_media, tracked_inquiries
        )
        m1a = uuid.uuid4()
        tracked_media[m1a] = p1a
        write_recovery_manifest(manifest_path, run_tag, tracked_projects, tracked_media, tracked_inquiries)

        def a_c01a(cur: psycopg.Cursor):
            cur.execute(
                """
                INSERT INTO public.project_media (
                  id, project_id, type, url, thumbnail_url, poster_url,
                  cloudinary_resource_type, alt, caption, sort_order
                )
                VALUES (
                  %s, %s, 'Image', 'https://example.invalid/con01a.jpg',
                  'https://example.invalid/con01a-t.jpg', '', 'image', 'Concurrency plate', '', 1
                )
                """,
                (m1a, p1a),
            )
            return None, cur.rowcount

        def b_c01a(cur: psycopg.Cursor):
            set_authenticated_admin_ctx(cur, active_admin_uid)
            cur.execute("SELECT public.delete_eligible_draft_project(%s)", (p1a,))
            return cur.fetchone()[0], cur.rowcount

        ra, rb, lock_ok, lock_det, reset_ok = run_two_session_race(
            conn_a=conn_a, conn_b=conn_b, conn_obs=conn_obs,
            pid_a=pid_a, pid_b=pid_b, worker_state=worker_state,
            session_a_action=a_c01a, session_a_finish_commit=True, session_b_action=b_c01a,
        )
        pc, mc, _, _, _ = count_rows(conn_obs, p1a)
        state_ok = pc == 1 and mc == 1
        passed = ra["sqlstate"] == "OK" and rb["sqlstate"] == "23503" and lock_ok and state_ok and reset_ok
        results.append(ScenarioResult(
            "CON-01A", "Media INSERT first vs Draft deletion",
            passed, "23503", rb["sqlstate"], lock_ok, state_ok, reset_ok,
            f"{lock_det}; proj={pc}, media={mc}",
        ))

        # CON-01B: RPC delete first -> COMMIT -> media INSERT fails 23503
        p1b = insert_disposable_draft(
            conn_obs, manifest_path, run_tag, "c01b", tracked_projects, tracked_media, tracked_inquiries
        )
        m1b = uuid.uuid4()
        tracked_media[m1b] = p1b
        write_recovery_manifest(manifest_path, run_tag, tracked_projects, tracked_media, tracked_inquiries)

        def a_c01b(cur: psycopg.Cursor):
            set_authenticated_admin_ctx(cur, active_admin_uid)
            cur.execute("SELECT public.delete_eligible_draft_project(%s)", (p1b,))
            return cur.fetchone()[0], cur.rowcount

        def b_c01b(cur: psycopg.Cursor):
            cur.execute(
                """
                INSERT INTO public.project_media (
                  id, project_id, type, url, thumbnail_url, poster_url,
                  cloudinary_resource_type, alt, caption, sort_order
                )
                VALUES (
                  %s, %s, 'Image', 'https://example.invalid/con01b.jpg',
                  'https://example.invalid/con01b-t.jpg', '', 'image', 'Concurrency plate', '', 1
                )
                """,
                (m1b, p1b),
            )
            return None, cur.rowcount

        ra, rb, lock_ok, lock_det, reset_ok = run_two_session_race(
            conn_a=conn_a, conn_b=conn_b, conn_obs=conn_obs,
            pid_a=pid_a, pid_b=pid_b, worker_state=worker_state,
            session_a_action=a_c01b, session_a_finish_commit=True, session_b_action=b_c01b,
        )
        pc, mc, _, _, _ = count_rows(conn_obs, p1b)
        rpc_ok = isinstance(ra["result"], dict) and ra["result"].get("deleted") is True and ra["result"].get("id") == str(p1b)
        state_ok = pc == 0 and mc == 0 and rpc_ok
        passed = ra["sqlstate"] == "OK" and rb["sqlstate"] == "23503" and lock_ok and state_ok and reset_ok
        results.append(ScenarioResult(
            "CON-01B", "Draft deletion first vs media INSERT",
            passed, "23503", rb["sqlstate"], lock_ok, state_ok, reset_ok,
            f"{lock_det}; proj={pc}, media={mc}, rpc_ok={rpc_ok}",
        ))

        # CON-02A: inquiries INSERT first -> COMMIT -> RPC fails 23503
        p2a = insert_disposable_draft(
            conn_obs, manifest_path, run_tag, "c02a", tracked_projects, tracked_media, tracked_inquiries
        )
        q2a = uuid.uuid4()
        tracked_inquiries[q2a] = p2a
        write_recovery_manifest(manifest_path, run_tag, tracked_projects, tracked_media, tracked_inquiries)

        def a_c02a(cur: psycopg.Cursor):
            cur.execute(
                """
                INSERT INTO public.inquiries (
                  id, name, email, phone, sector, project_id, project_title, message, status, source
                )
                VALUES (
                  %s, 'Concurrency Client', %s, '', 'Residential', %s, 'Concurrency Test',
                  'Disposable concurrency verification inquiry.', 'New', 'test'
                )
                """,
                (q2a, f"{RUN_PREFIX}-{run_tag}-a@example.invalid", p2a),
            )
            return None, cur.rowcount

        def b_c02a(cur: psycopg.Cursor):
            set_authenticated_admin_ctx(cur, active_admin_uid)
            cur.execute("SELECT public.delete_eligible_draft_project(%s)", (p2a,))
            return cur.fetchone()[0], cur.rowcount

        ra, rb, lock_ok, lock_det, reset_ok = run_two_session_race(
            conn_a=conn_a, conn_b=conn_b, conn_obs=conn_obs,
            pid_a=pid_a, pid_b=pid_b, worker_state=worker_state,
            session_a_action=a_c02a, session_a_finish_commit=True, session_b_action=b_c02a,
        )
        pc, _, ic, _, _ = count_rows(conn_obs, p2a)
        state_ok = pc == 1 and ic == 1
        passed = ra["sqlstate"] == "OK" and rb["sqlstate"] == "23503" and lock_ok and state_ok and reset_ok
        results.append(ScenarioResult(
            "CON-02A", "Inquiry INSERT first vs Draft deletion",
            passed, "23503", rb["sqlstate"], lock_ok, state_ok, reset_ok,
            f"{lock_det}; proj={pc}, inq={ic}",
        ))

        # CON-02B: RPC delete first -> COMMIT -> inquiry INSERT fails 23503
        p2b = insert_disposable_draft(
            conn_obs, manifest_path, run_tag, "c02b", tracked_projects, tracked_media, tracked_inquiries
        )
        q2b = uuid.uuid4()
        tracked_inquiries[q2b] = p2b
        write_recovery_manifest(manifest_path, run_tag, tracked_projects, tracked_media, tracked_inquiries)

        def a_c02b(cur: psycopg.Cursor):
            set_authenticated_admin_ctx(cur, active_admin_uid)
            cur.execute("SELECT public.delete_eligible_draft_project(%s)", (p2b,))
            return cur.fetchone()[0], cur.rowcount

        def b_c02b(cur: psycopg.Cursor):
            cur.execute(
                """
                INSERT INTO public.inquiries (
                  id, name, email, phone, sector, project_id, project_title, message, status, source
                )
                VALUES (
                  %s, 'Concurrency Client', %s, '', 'Residential', %s, 'Concurrency Test',
                  'Disposable concurrency verification inquiry.', 'New', 'test'
                )
                """,
                (q2b, f"{RUN_PREFIX}-{run_tag}-b@example.invalid", p2b),
            )
            return None, cur.rowcount

        ra, rb, lock_ok, lock_det, reset_ok = run_two_session_race(
            conn_a=conn_a, conn_b=conn_b, conn_obs=conn_obs,
            pid_a=pid_a, pid_b=pid_b, worker_state=worker_state,
            session_a_action=a_c02b, session_a_finish_commit=True, session_b_action=b_c02b,
        )
        pc, _, ic, _, _ = count_rows(conn_obs, p2b)
        rpc_ok = isinstance(ra["result"], dict) and ra["result"].get("deleted") is True and ra["result"].get("id") == str(p2b)
        state_ok = pc == 0 and ic == 0 and rpc_ok
        passed = ra["sqlstate"] == "OK" and rb["sqlstate"] == "23503" and lock_ok and state_ok and reset_ok
        results.append(ScenarioResult(
            "CON-02B", "Draft deletion first vs inquiry INSERT",
            passed, "23503", rb["sqlstate"], lock_ok, state_ok, reset_ok,
            f"{lock_det}; proj={pc}, inq={ic}, rpc_ok={rpc_ok}",
        ))

        # CON-03A: cover_image UPDATE first (stays Draft) -> COMMIT -> RPC fails 23503
        p3a = insert_disposable_draft(
            conn_obs, manifest_path, run_tag, "c03a", tracked_projects, tracked_media, tracked_inquiries
        )

        def a_c03a(cur: psycopg.Cursor):
            cur.execute(
                """
                UPDATE public.projects
                SET cover_image = '{"url":"https://example.invalid/conc-cover.jpg","cloudinary_resource_type":"image"}'::jsonb
                WHERE id = %s
                """,
                (p3a,),
            )
            return None, cur.rowcount

        def b_c03a(cur: psycopg.Cursor):
            set_authenticated_admin_ctx(cur, active_admin_uid)
            cur.execute("SELECT public.delete_eligible_draft_project(%s)", (p3a,))
            return cur.fetchone()[0], cur.rowcount

        ra, rb, lock_ok, lock_det, reset_ok = run_two_session_race(
            conn_a=conn_a, conn_b=conn_b, conn_obs=conn_obs,
            pid_a=pid_a, pid_b=pid_b, worker_state=worker_state,
            session_a_action=a_c03a, session_a_finish_commit=True, session_b_action=b_c03a,
        )
        pc, _, _, cov, pub_st = count_rows(conn_obs, p3a)
        state_ok = pc == 1 and pub_st == "Draft" and isinstance(cov, dict) and bool(cov.get("url"))
        passed = ra["sqlstate"] == "OK" and rb["sqlstate"] == "23503" and lock_ok and state_ok and reset_ok
        results.append(ScenarioResult(
            "CON-03A", "cover_image UPDATE first vs Draft deletion",
            passed, "23503", rb["sqlstate"], lock_ok, state_ok, reset_ok,
            f"{lock_det}; proj={pc}, status={pub_st}, has_cover={bool(cov and cov.get('url'))}",
        ))

        # CON-03B: RPC delete first -> COMMIT -> cover_image UPDATE affects 0 rows
        p3b = insert_disposable_draft(
            conn_obs, manifest_path, run_tag, "c03b", tracked_projects, tracked_media, tracked_inquiries
        )

        def a_c03b(cur: psycopg.Cursor):
            set_authenticated_admin_ctx(cur, active_admin_uid)
            cur.execute("SELECT public.delete_eligible_draft_project(%s)", (p3b,))
            return cur.fetchone()[0], cur.rowcount

        def b_c03b(cur: psycopg.Cursor):
            cur.execute(
                """
                UPDATE public.projects
                SET cover_image = '{"url":"https://example.invalid/conc-cover-b.jpg"}'::jsonb
                WHERE id = %s
                """,
                (p3b,),
            )
            return None, cur.rowcount

        ra, rb, lock_ok, lock_det, reset_ok = run_two_session_race(
            conn_a=conn_a, conn_b=conn_b, conn_obs=conn_obs,
            pid_a=pid_a, pid_b=pid_b, worker_state=worker_state,
            session_a_action=a_c03b, session_a_finish_commit=True, session_b_action=b_c03b,
        )
        pc, _, _, _, _ = count_rows(conn_obs, p3b)
        rpc_ok = isinstance(ra["result"], dict) and ra["result"].get("deleted") is True and ra["result"].get("id") == str(p3b)
        state_ok = pc == 0 and rb["rowcount"] == 0 and rpc_ok
        passed = ra["sqlstate"] == "OK" and rb["sqlstate"] == "OK" and lock_ok and state_ok and reset_ok
        results.append(ScenarioResult(
            "CON-03B", "Draft deletion first vs cover_image UPDATE",
            passed, "OK (0 rows updated)", f"{rb['sqlstate']} (rowcount={rb['rowcount']})",
            lock_ok, state_ok, reset_ok, f"{lock_det}; proj={pc}, rpc_ok={rpc_ok}",
        ))

        # CON-04A: RPC delete first -> COMMIT -> publication_status UPDATE affects 0 rows
        # Session B never commits (session_b_finish_commit=False) and fails if nonzero rowcount.
        p4a = insert_disposable_draft(
            conn_obs, manifest_path, run_tag, "c04a", tracked_projects, tracked_media, tracked_inquiries
        )

        def a_c04a(cur: psycopg.Cursor):
            set_authenticated_admin_ctx(cur, active_admin_uid)
            cur.execute("SELECT public.delete_eligible_draft_project(%s)", (p4a,))
            return cur.fetchone()[0], cur.rowcount

        def b_c04a(cur: psycopg.Cursor):
            cur.execute("UPDATE public.projects SET publication_status = 'Published' WHERE id = %s", (p4a,))
            affected = cur.rowcount
            if affected != 0:
                raise RuntimeError(f"Unexpected nonzero rowcount ({affected}) on Published update; rolling back.")
            return None, affected

        ra, rb, lock_ok, lock_det, reset_ok = run_two_session_race(
            conn_a=conn_a, conn_b=conn_b, conn_obs=conn_obs,
            pid_a=pid_a, pid_b=pid_b, worker_state=worker_state,
            session_a_action=a_c04a, session_a_finish_commit=True,
            session_b_action=b_c04a, session_b_finish_commit=False,
        )
        pc, _, _, _, pub_st = count_rows(conn_obs, p4a)
        rpc_ok = isinstance(ra["result"], dict) and ra["result"].get("deleted") is True and ra["result"].get("id") == str(p4a)
        state_ok = pc == 0 and pub_st is None and rb["rowcount"] == 0 and rpc_ok
        passed = ra["sqlstate"] == "OK" and rb["sqlstate"] == "OK" and lock_ok and state_ok and reset_ok
        results.append(ScenarioResult(
            "CON-04A", "Draft deletion first vs uncommitted Published update",
            passed, "OK (0 rows published)", f"{rb['sqlstate']} (rowcount={rb['rowcount']})",
            lock_ok, state_ok, reset_ok, f"{lock_det}; proj={pc}, rpc_ok={rpc_ok}",
        ))

        # CON-04B: Uncommitted Publish UPDATE blocks RPC -> ROLLBACK -> RPC finishes cleanly
        # Committed publication-first rejection (42501) requires an isolated non-production DB.
        p4b = insert_disposable_draft(
            conn_obs, manifest_path, run_tag, "c04b", tracked_projects, tracked_media, tracked_inquiries
        )

        def a_c04b(cur: psycopg.Cursor):
            cur.execute("UPDATE public.projects SET publication_status = 'Published' WHERE id = %s", (p4b,))
            return None, cur.rowcount

        def b_c04b(cur: psycopg.Cursor):
            set_authenticated_admin_ctx(cur, active_admin_uid)
            cur.execute("SELECT public.delete_eligible_draft_project(%s)", (p4b,))
            return cur.fetchone()[0], cur.rowcount

        ra, rb, lock_ok, lock_det, reset_ok = run_two_session_race(
            conn_a=conn_a, conn_b=conn_b, conn_obs=conn_obs,
            pid_a=pid_a, pid_b=pid_b, worker_state=worker_state,
            session_a_action=a_c04b, session_a_finish_commit=False, session_b_action=b_c04b,
        )
        pc, _, _, _, _ = count_rows(conn_obs, p4b)
        rpc_ok = isinstance(rb["result"], dict) and rb["result"].get("deleted") is True and rb["result"].get("id") == str(p4b)
        state_ok = pc == 0 and rpc_ok
        passed = ra["sqlstate"] == "OK" and rb["sqlstate"] == "OK" and lock_ok and state_ok and reset_ok
        results.append(ScenarioResult(
            "CON-04B", "Uncommitted Published update blocks RPC, rolls back cleanly",
            passed, "OK (locked then Draft deleted after ROLLBACK)", rb["sqlstate"],
            lock_ok, state_ok, reset_ok, f"{lock_det}; proj={pc}, rpc_ok={rpc_ok}",
        ))

        # CON-05: Simultaneous RPC deletions -> Session A commits, Session B fails P0002
        p5 = insert_disposable_draft(
            conn_obs, manifest_path, run_tag, "c05", tracked_projects, tracked_media, tracked_inquiries
        )

        def rpc_delete_p5(cur: psycopg.Cursor):
            set_authenticated_admin_ctx(cur, active_admin_uid)
            cur.execute("SELECT public.delete_eligible_draft_project(%s)", (p5,))
            return cur.fetchone()[0], cur.rowcount

        ra, rb, lock_ok, lock_det, reset_ok = run_two_session_race(
            conn_a=conn_a, conn_b=conn_b, conn_obs=conn_obs,
            pid_a=pid_a, pid_b=pid_b, worker_state=worker_state,
            session_a_action=rpc_delete_p5, session_a_finish_commit=True, session_b_action=rpc_delete_p5,
        )
        pc, _, _, _, _ = count_rows(conn_obs, p5)
        rpc_ok = isinstance(ra["result"], dict) and ra["result"].get("deleted") is True and ra["result"].get("id") == str(p5)
        state_ok = pc == 0 and rpc_ok
        passed = ra["sqlstate"] == "OK" and rb["sqlstate"] == "P0002" and lock_ok and state_ok and reset_ok
        results.append(ScenarioResult(
            "CON-05", "Simultaneous RPC deletion requests",
            passed, "P0002", rb["sqlstate"], lock_ok, state_ok, reset_ok,
            f"{lock_det}; proj={pc}, rpc_ok={rpc_ok}",
        ))

        print("\nScenario Results:")
        for item in results:
            badge = "PASS" if item.passed else "FAIL"
            print(
                f"[{badge}] {item.test_id} | {item.title}\n"
                f"       Expected={item.expected_sqlstate} | Actual={item.actual_sqlstate} | "
                f"LockObserved={item.lock_observed} | StateOK={item.db_state_verified} | RolesReset={item.roles_reset_verified}\n"
                f"       Detail: {item.detail}"
            )

    except KeyboardInterrupt:
        print("\nInterrupted by user (KeyboardInterrupt). Evaluating worker termination before cleanup...")
        if worker_state.worker_a_active and conn_a is not None:
            try:
                conn_a.cancel_safe(timeout=CANCEL_TIMEOUT_S)
            except Exception:
                pass
        if worker_state.worker_b_active and conn_b is not None:
            try:
                conn_b.cancel_safe(timeout=CANCEL_TIMEOUT_S)
            except Exception:
                pass
    except InfrastructureError as exc:
        print(f"\nINFRASTRUCTURE FAILURE: {exc}")
    except RuntimeError as exc:
        print(f"\nPREFLIGHT / RUNTIME FAILURE: {exc}")
    except psycopg.Error as exc:
        print(
            f"\nDATABASE FAILURE: type={type(exc).__name__}, "
            f"SQLSTATE={exc.sqlstate or 'Unavailable'}"
        )
    finally:
        # Never call rollback() or close() on connections still held by active worker threads.
        if conn_a is not None and not worker_state.worker_a_active:
            try:
                conn_a.rollback()
            except Exception:
                pass
            try:
                conn_a.close()
            except Exception:
                pass
        if conn_b is not None and not worker_state.worker_b_active:
            try:
                conn_b.rollback()
            except Exception:
                pass
            try:
                conn_b.close()
            except Exception:
                pass

        if not authorized_writes_started:
            pass
        elif not worker_state.cleanup_safe or worker_state.any_active:
            cleanup_ok = False
            print("\nCleanup SKIPPED: Worker thread(s) could not be confirmed terminated.")
            if worker_state.unsafe_reason:
                print(f"  Reason                   : {worker_state.unsafe_reason}")
            print(f"  Tracked project IDs      : {[str(p) for p in tracked_projects.keys()]}")
            print(f"  Tracked media IDs        : {[str(m) for m in tracked_media.keys()]}")
            print(f"  Tracked inquiry IDs      : {[str(q) for q in tracked_inquiries.keys()]}")
            print(f"  Recovery manifest kept   : {manifest_path}")
        elif conn_obs is not None:
            cleanup_ok, cleanup_report = cleanup_tracked_fixtures(
                conn_obs, run_tag, tracked_projects, tracked_media, tracked_inquiries
            )
            print("\nCleanup Verification:")
            print(
                f"  Tracked fixture counts   : projects={len(cleanup_report['tracked_projects'])}, "
                f"media={len(cleanup_report['tracked_media'])}, "
                f"inquiries={len(cleanup_report['tracked_inquiries'])}"
            )
            if cleanup_report["inventory_verified"]:
                print(f"  Confirmed DB remaining   : projects={len(cleanup_report['remaining_projects'])}, "
                      f"media={len(cleanup_report['remaining_media'])}, "
                      f"inquiries={len(cleanup_report['remaining_inquiries'])}")
            else:
                print("  Confirmed DB remaining   : unconfirmed (inventory query failed)")
            if cleanup_report["ownership_mismatches"]:
                print(f"  PRESERVED (ownership mismatch): {cleanup_report['ownership_mismatches']}")
            if cleanup_report["unexpected_media_by_project"]:
                print(
                    "  PRESERVED (unexpected media attached): "
                    f"{cleanup_report['unexpected_media_by_project']}"
                )
            if cleanup_report["unexpected_inquiries_by_project"]:
                print(
                    "  PRESERVED (unexpected inquiries attached): "
                    f"{cleanup_report['unexpected_inquiries_by_project']}"
                )
            if cleanup_report["cleanup_error"]:
                print(f"  Cleanup error            : {cleanup_report['cleanup_error']}")
            if not cleanup_ok:
                if cleanup_report["inventory_verified"]:
                    print(f"  Confirmed remaining proj : {cleanup_report['remaining_projects']}")
                    print(f"  Confirmed remaining med  : {cleanup_report['remaining_media']}")
                    print(f"  Confirmed remaining inq  : {cleanup_report['remaining_inquiries']}")
                else:
                    print(f"  Tracked project IDs      : {cleanup_report['tracked_projects']}")
                    print(f"  Tracked media IDs        : {cleanup_report['tracked_media']}")
                    print(f"  Tracked inquiry IDs      : {cleanup_report['tracked_inquiries']}")
                print(f"  Recovery manifest kept   : {manifest_path}")
            else:
                try:
                    manifest_path.unlink(missing_ok=True)
                except Exception:
                    pass
        elif tracked_projects or tracked_media or tracked_inquiries:
            print("\nCleanup Warning: Observer connection unavailable; reporting tracked IDs:")
            print(f"  Tracked project IDs      : {[str(p) for p in tracked_projects.keys()]}")
            print(f"  Tracked media IDs        : {[str(m) for m in tracked_media.keys()]}")
            print(f"  Tracked inquiry IDs      : {[str(q) for q in tracked_inquiries.keys()]}")
            print(f"  Recovery manifest kept   : {manifest_path}")

        if conn_obs is not None:
            try:
                conn_obs.close()
            except Exception:
                pass

    total_passed = sum(1 for item in results if item.passed)
    total_failed = len(results) - total_passed
    expected_scenarios = 9
    print("\nSummary:")
    print(f"  Assertions Passed : {total_passed}/{expected_scenarios}")
    print(f"  Assertions Failed : {total_failed}")
    print(f"  Cleanup Verified  : {cleanup_ok}")
    print(
        "  Note              : Committed Published concurrency rejection (42501) is not "
        "run on production; test it only against an isolated non-production database."
    )

    return 0 if (
        total_passed == expected_scenarios
        and total_failed == 0
        and cleanup_ok
        and worker_state.cleanup_safe
        and not worker_state.any_active
    ) else 1


if __name__ == "__main__":
    sys.exit(main())
