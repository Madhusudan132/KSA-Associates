
import json
import getpass
import urllib.request
import urllib.error
import sys

PROJECT_REF = "hswbwjxedrvqybczfvyw"
BASE_URL = f"https://{PROJECT_REF}.supabase.co"

EXPECTED_CLOUD = "ttgu7n4e"

ACCOUNTS = [
    ("stg-nonadmin@example.test", 403),
    ("stg-inactive-admin@example.test", 403),
    ("stg-admin1@example.test", 200),
    ("stg-admin2@example.test", 200),
]


def request(path, payload, headers):
    req = urllib.request.Request(
        BASE_URL + path,
        data=json.dumps(payload).encode(),
        headers={
            "Content-Type": "application/json",
            **headers,
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, json.loads(res.read())
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read())
        except ValueError:
            body = {}
        return exc.code, body


def main():
    print(f"STAGING ONLY: {PROJECT_REF}")

    if input("Type ISOLATED_STAGING: ").strip() != "ISOLATED_STAGING":
        return 1

    api_key = getpass.getpass(
        "Staging publishable/anon key: "
    ).strip()

    if not api_key or api_key.startswith("sb_secret_"):
        print("Invalid key type. Use the staging publishable/anon key.")
        return 1

    passed = 0

    for email, expected in ACCOUNTS:
        print(f"\nTesting: {email}")
        password = getpass.getpass("Account password: ")

        try:
            status, login = request(
                "/auth/v1/token?grant_type=password",
                {
                    "email": email,
                    "password": password,
                },
                {"apikey": api_key},
            )

            del password

            token = login.get("access_token")

            if status != 200 or not token:
                print(f"[FAIL] Authentication failed: HTTP {status}")
                continue

            status, result = request(
                "/functions/v1/cloudinary-health",
                {"probeDraftProtection": False},
                {
                    "apikey": api_key,
                    "Authorization": f"Bearer {token}",
                },
            )

            ok = status == expected

            if expected == 200:
                ok = (
                    ok
                    and result.get("ok") is True
                    and result.get("adminVerified") is True
                    and result.get("cloudName") == EXPECTED_CLOUD
                    and result.get("pingStatus") == 200
                )

                print("Cloud name:", result.get("cloudName"))
                print("Ping status:", result.get("pingStatus"))
                print("Admin verified:", result.get("adminVerified"))
                print("Listing capabilities:",
                      result.get("listingCapabilities"))

            else:
                ok = ok and not any(
                    key in result
                    for key in (
                        "cloudName",
                        "pingBody",
                        "planSummary",
                        "listingCapabilities",
                    )
                )

            print(
                f"[{'PASS' if ok else 'FAIL'}] "
                f"Expected HTTP {expected}, received HTTP {status}"
            )

            passed += int(ok)

        except Exception as exc:
            print(f"[FAIL] Request error: {type(exc).__name__}")

    print(f"\nHealth authorization summary: {passed}/4 passed.")
    return 0 if passed == 4 else 1


if __name__ == "__main__":
    sys.exit(main())
