# ABDUL X TECH APIs (Private Mode for Abdul MD)

Private Node.js API server (`server.js`, no extra framework) locked down for **Abdul MD Bot** (**94 endpoints**).

## Security & Access
- **`API_KEYS` is mandatory.** If `API_KEYS` is empty or unset, all `/api/*` and `/faa/*` endpoints return `503`.
- Every endpoint — including `/api/list`, `/api/compat`, `/api/stats`, `/api/requests`, `/api/status-detail`, and `/api/health-check` — requires a valid API key (`x-api-key` header, `Authorization: Bearer <key>`, or `?apikey=`).
- Both per-IP (`RATE_LIMIT`, default `300/min`) and per-key (`KEY_RATE_LIMIT`, default `60/min`) rate limits are enforced on every call.
- Public routes are limited to `GET /health` (Railway healthcheck) and `/` (minimal status page). Unknown routes return `404`.
- SSRF protection (`safeUrl`/`safeOpts`) blocks private IPv4/IPv6 ranges, DNS rebinding, 6to4 (`2002::/16`), IPv4-compatible IPv6 (`::/96`), IPv4-mapped IPv6, Teredo, SIIT, and unsafe redirects.

## YouTube Cookies Uploader (`/admin/yt-cookies`)
- Protected by a **separate `ADMIN_KEY`** environment variable (constant-time SHA-256 comparison; never reuses `API_KEYS`).
- All admin cookie API routes are **POST-only** (`/admin/api/yt-cookies/status`, `/admin/api/yt-cookies/upload`, `/admin/api/yt-cookies/delete`) with a 512 KB upload limit and a 5-failure/15-minute IP lockout (`401` × 5, then `429`).
- Accepts Netscape `cookies.txt` file upload (`multipart/form-data`), pasted text, or base64.
- Saved to `DATA_DIR/yt-cookies.json` (`0600`) so cookies survive redeploys. Cookies are never logged or returned in any response; the admin page shows only loaded status, expiry date, and a Delete button.
- Wired via `ytdl.createAgent(...)` into `/api/ytdl`, `/api/ytmp3`, `/api/ytmp4`, `/api/ytinfo`, and `/api/yttranscript`.

## Phase 2 Endpoints (94 total)
- **`/api/ytinfo?url=<youtube_url>`** — YouTube video metadata (title, channel, duration, views, publish date, description, thumbnail, formats) using uploaded YT cookies.
- **`/api/whois?domain=<domain>`** — RDAP domain registration details (registrar, created/updated/expiry dates, status, nameservers, DNSSEC) with strict domain validation.
- **`/api/metaextract?url=<https_url>`** — OpenGraph, Twitter Card, and HTML metadata (`safeUrl`/`safeOpts`).
- **`/api/ocr?url=<image_url>`** — Extract text, detected language, and character count via Gemini Vision (`GEMINI_API_KEY`, max 5 MB, `safeUrl`/`safeOpts`).
- **`/api/sticker?url=<image_url>&pack=...&author=...`** — Convert an image URL into a 512×512 WebP WhatsApp sticker (`image/webp`) with optional EXIF pack/author via `sharp` (`safeUrl`/`safeOpts`).
- **`/api/webtext?url=<https_url>`** — Extract cleaned article text (`title`, `author`, `published_date`, `text` capped at 20,000 chars) via `cheerio` (`safeUrl`/`safeOpts`).
- **`/api/yttranscript?url=<youtube_url>&lang=en`** — YouTube captions as timestamped lines and plain text using `ytcookies.getAgent()`.
- **`/api/hadith?book=bukhari&number=1`** or **`/api/hadith?q=intentions&book=bukhari`** — Arabic text, English text, reference, and grade from free no-key `fawazahmed0/hadith-api` CDN (supports `bukhari`, `muslim`, `abudawud`, `tirmidhi`, `nasai`, `ibnmajah`, `malik`, `nawawi`, `qudsi`, `dehlawi`).

## Testing & Verification
```bash
npm test                                                       # Unit test: 7 wrong keys -> 401 x5 then 429 x2
npm run smoke                                                  # Syntax check all JS + local HTTP smoke test
API_URL=https://YOUR-API.up.railway.app API_KEY=... ADMIN_KEY=... bash scripts/smoke.sh
```
