
import getpass
import json
import sys

from verify_cloudinary_health import (
    request,
    PROJECT_REF,
    EXPECTED_CLOUD,
)


def main():
    if PROJECT_REF != "hswbwjxedrvqybczfvyw":
        print("[FAIL] Unexpected Supabase project.")
        return 1

    if EXPECTED_CLOUD != "ttgu7n4e":
        print("[FAIL] Unexpected Cloudinary environment.")
        return 1

    print("STAGING SUPABASE:", PROJECT_REF)
    print("STAGING CLOUDINARY:", EXPECTED_CLOUD)
    print("Temporary image upload, rename and destroy test.")

    if input("Type ISOLATED_STAGING: ").strip() != "ISOLATED_STAGING":
        return 1

    api_key = getpass.getpass(
        "Supabase staging publishable/anon key: "
    ).strip()

    if not api_key or api_key.startswith("sb_secret_"):
        print("[FAIL] Invalid key type.")
        return 1

    password = getpass.getpass(
        "stg-admin1@example.test password: "
    )

    status, login = request(
        "/auth/v1/token?grant_type=password",
        {
            "email": "stg-admin1@example.test",
            "password": password,
        },
        {"apikey": api_key},
    )

    del password

    token = login.get("access_token")

    if status != 200 or not token:
        print("[FAIL] Login:", status)
        return 1

    headers = {
        "apikey": api_key,
        "Authorization": f"Bearer {token}",
    }

    # Read-only preflight before any media mutations.
    status, health = request(
        "/functions/v1/cloudinary-health",
        {"probeDraftProtection": False},
        headers,
    )

    if (
        status != 200
        or health.get("cloudName") != EXPECTED_CLOUD
        or health.get("adminVerified") is not True
        or health.get("pingStatus") != 200
    ):
        print("[FAIL] Staging preflight.")
        return 1

    print("[PASS] Staging preflight.")

    status, result = request(
        "/functions/v1/cloudinary-health",
        {"probeDraftProtection": True},
        headers,
    )

    print("HTTP status:", status)

    probes = result.get("uploadTypeProbes") or {}

    allowed_fields = (
        "requestedType",
        "uploadOk",
        "uploadStatus",
        "actualType",
        "unsignedStatus",
        "unsignedBlocked",
        "signedStatus",
        "signedAllowed",
        "promoteToUploadOk",
        "promoteToUploadStatus",
        "demoteBackOk",
        "demoteBackStatus",
        "cleanupOk",
        "sanitizedError",
    )

    for name, probe in probes.items():
        print(f"\n===== {name} =====")

        if probe is None:
            print("Not required.")
            continue

        print(json.dumps(
            {k: probe[k] for k in allowed_fields if k in probe},
            indent=2,
        ))

    authenticated = probes.get("authenticated") or {}
    public = probes.get("upload") or {}

    checks = {
        "HEALTH_RESPONSE": status == 200,
        "AUTHENTICATED_UPLOAD":
            authenticated.get("uploadOk") is True
            and authenticated.get("actualType") == "authenticated",
        "UNSIGNED_DRAFT_BLOCKED":
            authenticated.get("unsignedStatus") in (401, 403, 404),
        "SIGNED_DRAFT_ALLOWED":
            authenticated.get("signedAllowed") is True,
        "PROMOTION_ACCEPTED":
            authenticated.get("promoteToUploadOk") is True,
        "DEMOTION_ACCEPTED":
            authenticated.get("demoteBackOk") is True,
        "AUTHENTICATED_CLEANUP_RESPONSE":
            authenticated.get("cleanupOk") is True,
        "PUBLIC_UPLOAD":
            public.get("uploadOk") is True
            and public.get("actualType") == "upload",
        "PUBLIC_DELIVERY":
            public.get("unsignedStatus") == 200,
        "PUBLIC_CLEANUP_RESPONSE":
            public.get("cleanupOk") is True,
    }

    print("\n===== PRELIMINARY RESULTS =====")

    for name, passed in checks.items():
        print(f"[{'PASS' if passed else 'FAIL'}] {name}")

    passed = sum(checks.values())
    print(f"\nPreliminary capability checks: {passed}/{len(checks)}")

    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
