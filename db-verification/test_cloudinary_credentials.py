
import base64
import getpass
import json
import urllib.request
import urllib.error
import sys

CLOUD_NAME = "ttgu7n4e"

print("STAGING CLOUDINARY:", CLOUD_NAME)

api_key = getpass.getpass("Cloudinary API Key: ").strip()
api_secret = getpass.getpass("Cloudinary API Secret: ").strip()

if not api_key or not api_secret:
    print("[FAIL] Missing credentials.")
    sys.exit(1)

credentials = base64.b64encode(
    f"{api_key}:{api_secret}".encode()
).decode()

url = f"https://api.cloudinary.com/v1_1/{CLOUD_NAME}/ping"

request = urllib.request.Request(
    url,
    headers={
        "Authorization": f"Basic {credentials}",
        "Accept": "application/json",
    },
    method="GET",
)

try:
    with urllib.request.urlopen(request, timeout=30) as response:
        result = json.loads(response.read())
        print("HTTP Status:", response.status)
        print("Cloudinary Status:", result.get("status"))
        print("[PASS] Direct Cloudinary authentication.")
except urllib.error.HTTPError as error:
    print("HTTP Status:", error.code)

    try:
        result = json.loads(error.read())
        message = str(result.get("error", {}).get("message", ""))

        for secret in (api_key, api_secret, credentials):
            message = message.replace(secret, "[REDACTED]")

        print("Cloudinary Error:", message)
    except Exception:
        print("Unable to parse error response.")

    print("[FAIL] Direct Cloudinary authentication.")
    sys.exit(1)
except Exception as error:
    print("[FAIL]", type(error).__name__)
    sys.exit(1)
