import psycopg
import socket
from getpass import getpass

host = input("Session pooler hostname: ").strip()

username = "postgres.vztdgecraxzzlkadboxy"
password = getpass("Database password: ")

try:
    print("\nChecking DNS resolution...")
    socket.getaddrinfo(host, 5432)
    print("DNS resolution: PASS")

    print("\nChecking network connectivity...")
    with socket.create_connection((host, 5432), timeout=10):
        print("Port 5432 connectivity: PASS")

    print("\nConnecting to PostgreSQL...")

    with psycopg.connect(
        host=host,
        port=5432,
        dbname="postgres",
        user=username,
        password=password,
        sslmode="require",
        connect_timeout=15
    ) as conn:

        with conn.cursor() as cur:
            cur.execute("""
                SELECT
                    current_database(),
                    current_user,
                    pg_backend_pid(),
                    current_setting('transaction_isolation')
            """)

            database, user, pid, isolation = cur.fetchone()

            print("\nConnection successful!")
            print("Database:", database)
            print("User:", user)
            print("Backend PID:", pid)
            print("Transaction isolation:", isolation)

except socket.gaierror:
    print("\nFAILED: DNS resolution.")
    print("Check the session pooler hostname.")

except OSError as exc:
    print("\nFAILED: Network connectivity.")
    print("Error type:", type(exc).__name__)

except psycopg.Error as exc:
    message = str(exc)

    if password:
        message = message.replace(password, "[REDACTED]")

    print("\nFAILED: PostgreSQL connection.")
    print("SQLSTATE:", exc.sqlstate or "Unavailable")
    print("Details:", message)
