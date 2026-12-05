'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function walkJs(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'data') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJs(full, out);
    else if (ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// Step 1: node --check on every .js file
const jsFiles = walkJs(ROOT).sort();
for (const f of jsFiles) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`Syntax error in ${path.relative(ROOT, f)}:\n${r.stderr}`);
    process.exit(1);
  }
}
console.log(`PASS: node --check passed on all ${jsFiles.length} JS files`);

// Step 2: Boot real server on local test port and verify routes + validation errors
const PORT = String(39100 + Math.floor(Math.random() * 500));
const API_KEY = 'local-smoke-api-key-12345';
const ADMIN_KEY = 'local-smoke-admin-key-67890';
const BASE = `http://127.0.0.1:${PORT}`;
const tmpData = path.join(ROOT, '.tmp-smoke-data');

const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  env: {
    ...process.env,
    PORT,
    API_KEYS: API_KEY,
    ADMIN_KEY,
    RATE_LIMIT: '300',
    KEY_RATE_LIMIT: '60',
    DATA_DIR: tmpData,
    GEMINI_API_KEY: '' // Force 501 check on /api/ocr
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

async function waitReady() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Server did not start in time');
}

async function req(p, opts = {}) {
  const r = await fetch(`${BASE}${p}`, opts);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, text, json };
}

(async () => {
  await waitReady();

  // /health public 200
  const h = await req('/health');
  assert.strictEqual(h.status, 200);
  assert.strictEqual(h.json.status, true);

  // /api/list: 401 without key, 200 with key, 94 tools
  const l0 = await req('/api/list');
  assert.strictEqual(l0.status, 401);
  const l1 = await req('/api/list', { headers: { 'x-api-key': API_KEY } });
  assert.strictEqual(l1.status, 200);
  assert.strictEqual(l1.json.total, 94, `Expected 94 tools, got ${l1.json.total}`);

  // Strict 404 on unknown route
  const nf = await req('/api/ytdl/unknown-route', { headers: { 'x-api-key': API_KEY } });
  assert.strictEqual(nf.status, 404);

  // Admin YT cookies routes
  assert.strictEqual((await req('/admin/yt-cookies')).status, 200);
  assert.strictEqual((await req('/admin/api/yt-cookies/status', { headers: { 'x-admin-key': ADMIN_KEY } })).status, 405);
  const stOk = await req('/admin/api/yt-cookies/status', {
    method: 'POST',
    headers: { 'x-admin-key': ADMIN_KEY, 'content-type': 'application/json' },
    body: '{}'
  });
  assert.strictEqual(stOk.status, 200);
  assert.strictEqual(stOk.json.loaded, false);

  // Validation & SSRF checks on every new tool
  const K = { headers: { 'x-api-key': API_KEY } };
  // ocr: missing url -> 400; with url & no GEMINI_API_KEY -> 501
  assert.strictEqual((await req('/api/ocr', K)).status, 400);
  assert.strictEqual((await req('/api/ocr?url=https://example.com/a.png', K)).status, 501);
  // sticker: missing url -> 400; SSRF 6to4 -> 400
  assert.strictEqual((await req('/api/sticker', K)).status, 400);
  assert.strictEqual((await req('/api/sticker?url=http://[2002:7f00:1::]/a.png', K)).status, 400);
  // webtext: missing url -> 400; SSRF IPv4-compatible IPv6 -> 400
  assert.strictEqual((await req('/api/webtext', K)).status, 400);
  assert.strictEqual((await req('/api/webtext?url=http://[::127.0.0.1]/', K)).status, 400);
  // yttranscript: missing url -> 400; invalid YouTube URL -> 400; bad lang -> 400
  assert.strictEqual((await req('/api/yttranscript', K)).status, 400);
  assert.strictEqual((await req('/api/yttranscript?url=https://example.com', K)).status, 400);
  assert.strictEqual((await req('/api/yttranscript?url=https://www.youtube.com/watch?v=dQw4w9WgXcQ&lang=bad!!', K)).status, 400);
  // hadith: missing params -> 400; invalid book -> 400; invalid number -> 400
  assert.strictEqual((await req('/api/hadith', K)).status, 400);
  assert.strictEqual((await req('/api/hadith?book=fakebook&number=1', K)).status, 400);
  assert.strictEqual((await req('/api/hadith?book=bukhari&number=abc', K)).status, 400);
  // Phase 2 tools validation
  assert.strictEqual((await req('/api/ytinfo?url=https://example.com', K)).status, 400);
  assert.strictEqual((await req('/api/whois?domain=127.0.0.1', K)).status, 400);
  assert.strictEqual((await req('/api/metaextract?url=http://[::1]/', K)).status, 400);

  console.log('PASS: smoke-local.js (all health, auth, 404, admin, SSRF & validation checks passed)');
})().catch(err => {
  console.error('FAIL: smoke-local.js ->', err);
  process.exitCode = 1;
}).finally(() => {
  child.kill('SIGTERM');
  try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch {}
});
