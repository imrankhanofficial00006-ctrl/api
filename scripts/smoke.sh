#!/usr/bin/env bash
# ABDUL X TECH API — Post-Deploy Smoke Test Checklist
# Usage:
#   API_URL="https://YOUR-API.up.railway.app" API_KEY="..." ADMIN_KEY="..." bash scripts/smoke.sh
set -u

API_URL="${API_URL:-http://127.0.0.1:3000}"
API_URL="${API_URL%/}"
API_KEY="${API_KEY:-}"
ADMIN_KEY="${ADMIN_KEY:-}"

PASS=0
FAIL=0

check() {
  local desc="$1" expected="$2"
  shift 2
  local code
  code=$(curl -sS -o /tmp/smoke_body.out -w "%{http_code}" "$@")
  if [ "$code" = "$expected" ]; then
    echo "  [PASS] $desc (HTTP $code)"
    PASS=$((PASS + 1))
  else
    echo "  [FAIL] $desc (expected HTTP $expected, got HTTP $code)"
    head -c 220 /tmp/smoke_body.out; echo ""
    FAIL=$((FAIL + 1))
  fi
}

echo "=== 1. Public & Security Checks ($API_URL) ==="
check "GET /health -> 200" 200 "$API_URL/health"
check "GET / (status page) -> 200" 200 "$API_URL/"
check "GET /unknown -> 404" 404 "$API_URL/does-not-exist"
check "GET /api/list without key -> 401" 401 "$API_URL/api/list"

if [ -n "$API_KEY" ]; then
  echo "=== 2. Protected API & Validation Checks ==="
  check "GET /api/list with key -> 200" 200 -H "x-api-key: $API_KEY" "$API_URL/api/list"
  check "GET /api/compat with key -> 200" 200 -H "x-api-key: $API_KEY" "$API_URL/api/compat"
  check "GET /api/status-detail with key -> 200" 200 -H "x-api-key: $API_KEY" "$API_URL/api/status-detail"
  check "GET /api/ytdl/nonexistent -> 404" 404 -H "x-api-key: $API_KEY" "$API_URL/api/ytdl/nonexistent"

  echo "=== 3. SSRF & Validation Checks (All New Tools) ==="
  check "ytinfo invalid URL -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/ytinfo?url=https://example.com"
  check "whois IP blocked -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/whois?domain=127.0.0.1"
  check "whois .local blocked -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/whois?domain=test.local"
  check "metaextract 6to4 SSRF -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/metaextract?url=http://[2002:7f00:1::]/"
  check "ocr missing url -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/ocr"
  check "sticker missing url -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/sticker"
  check "sticker IPv4-compat IPv6 SSRF -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/sticker?url=http://[::127.0.0.1]/a.png"
  check "webtext missing url -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/webtext"
  check "webtext 6to4 SSRF -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/webtext?url=http://[2002:0a00:1::]/"
  check "yttranscript missing url -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/yttranscript"
  check "yttranscript invalid lang -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/yttranscript?url=https://www.youtube.com/watch?v=dQw4w9WgXcQ&lang=bad!!"
  check "hadith missing params -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/hadith"
  check "hadith unknown book -> 400" 400 -H "x-api-key: $API_KEY" "$API_URL/api/hadith?book=unknown&number=1"

  echo "=== 4. Live Functional Checks (Network Required) ==="
  check "whois example.com -> 200" 200 -H "x-api-key: $API_KEY" "$API_URL/api/whois?domain=example.com"
  check "metaextract example.com -> 200" 200 -H "x-api-key: $API_KEY" "$API_URL/api/metaextract?url=https://example.com"
  check "webtext example.com -> 200" 200 -H "x-api-key: $API_KEY" "$API_URL/api/webtext?url=https://example.com"
  check "hadith bukhari #1 -> 200" 200 -H "x-api-key: $API_KEY" "$API_URL/api/hadith?book=bukhari&number=1"
  check "hadith search intentions -> 200" 200 -H "x-api-key: $API_KEY" "$API_URL/api/hadith?book=bukhari&q=intentions"
else
  echo "  (Set API_KEY to run protected /api/* checks)"
fi

if [ -n "$ADMIN_KEY" ]; then
  echo "=== 5. Admin YT Cookies Checks ==="
  check "GET /admin/yt-cookies -> 200" 200 "$API_URL/admin/yt-cookies"
  check "GET /admin/api/yt-cookies/status -> 405" 405 -H "x-admin-key: $ADMIN_KEY" "$API_URL/admin/api/yt-cookies/status"
  if [ -n "$API_KEY" ]; then
    check "POST status with API_KEY -> 401" 401 -X POST -H "x-admin-key: $API_KEY" -H "Content-Type: application/json" -d '{}' "$API_URL/admin/api/yt-cookies/status"
  fi
  check "POST status with ADMIN_KEY -> 200" 200 -X POST -H "x-admin-key: $ADMIN_KEY" -H "Content-Type: application/json" -d '{}' "$API_URL/admin/api/yt-cookies/status"
else
  echo "  (Set ADMIN_KEY to run /admin/api/yt-cookies/* checks)"
fi

rm -f /tmp/smoke_body.out
echo "============================================"
echo "Smoke Summary: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
