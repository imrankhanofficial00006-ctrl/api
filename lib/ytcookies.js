'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ytdl = require('@distube/ytdl-core');

const DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'yt-cookies.json');

const MAX_BODY_BYTES = 512 * 1024; // 512 KB strict upload limit
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const ADMIN_RATE_LIMIT = 30;
const WINDOW_MS = 60 * 1000;

const YT_DOMAIN_RE = /(^|\.)(youtube\.com|youtu\.be|google\.com|googlevideo\.com|ytimg\.com)$/i;
const AUTH_COOKIE_NAMES = new Set([
  'LOGIN_INFO', 'SID', 'HSID', 'SSID', 'APISID', 'SAPISID',
  '__Secure-1PSID', '__Secure-3PSID', '__Secure-1PAPISID', '__Secure-3PAPISID',
  'PSID', 'VISITOR_INFO1_LIVE'
]);

let cachedAgent = null;
let cacheLoaded = false;

const failMap = new Map();
let adminHits = new Map();
let adminWindowStart = Date.now();

const sha256 = s => crypto.createHash('sha256').update(String(s)).digest();

function adminKeyConfigured() {
  return String(process.env.ADMIN_KEY || '').trim().length > 0;
}

// Constant-time comparison against ADMIN_KEY only (never reuses API_KEYS)
function verifyAdminKey(req) {
  const expected = String(process.env.ADMIN_KEY || '').trim();
  if (!expected) return { configured: false, ok: false };
  const hdr = req.headers || {};
  let given = '';
  if (hdr['x-admin-key']) {
    given = String(hdr['x-admin-key']).trim();
  } else if (/^Bearer\s+/i.test(String(hdr.authorization || ''))) {
    given = String(hdr.authorization).replace(/^Bearer\s+/i, '').trim();
  }
  if (!given) return { configured: true, ok: false };
  const ok = crypto.timingSafeEqual(sha256(given), sha256(expected));
  return { configured: true, ok };
}

function isLocked(ip) {
  const f = failMap.get(ip);
  if (!f) return false;
  if (f.until > Date.now()) return true;
  if (f.until) failMap.delete(ip);
  return false;
}

function recordFail(ip) {
  const now = Date.now();
  const f = failMap.get(ip) || { n: 0, until: 0 };
  if (f.until && f.until <= now) { f.n = 0; f.until = 0; }
  f.n++;
  if (f.n >= MAX_FAILS) f.until = now + LOCK_MS;
  failMap.set(ip, f);
  if (failMap.size > 2000) failMap.clear();
}

function clearFail(ip) {
  failMap.delete(ip);
}

function adminRateLimited(ip) {
  const now = Date.now();
  if (now - adminWindowStart >= WINDOW_MS) {
    adminHits = new Map();
    adminWindowStart = now;
  }
  if (adminHits.size > 5000 && !adminHits.has(ip)) adminHits.clear();
  const n = (adminHits.get(ip) || 0) + 1;
  adminHits.set(ip, n);
  return n > ADMIN_RATE_LIMIT;
}

function readStored() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.cookies) || parsed.cookies.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveStored(payload) {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

function deleteStored() {
  try { fs.unlinkSync(FILE); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  cachedAgent = null;
  cacheLoaded = true;
}

function computeExpiryIso(cookies) {
  const authExp = [];
  const allExp = [];
  for (const c of cookies) {
    const exp = Number(c.expirationDate || 0);
    if (!Number.isFinite(exp) || exp <= 0) continue;
    allExp.push(exp);
    if (AUTH_COOKIE_NAMES.has(c.name)) authExp.push(exp);
  }
  // Prefer earliest expiry among YouTube auth cookies; fall back to latest expiry among all cookies
  const chosenSec = authExp.length ? Math.min(...authExp) : (allExp.length ? Math.max(...allExp) : 0);
  if (!chosenSec) return null;
  const ms = chosenSec > 1e12 ? chosenSec : chosenSec * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function decodeIfBase64(input, mode = 'auto') {
  const text = String(input || '').trim();
  if (!text) return '';
  if (mode === 'text') return text;

  const looksLikeNetscape = text.includes('\t') || /^#\s*Netscape\s+HTTP\s+Cookie\s+File/i.test(text) || /^#HttpOnly_/m.test(text);
  if (mode === 'auto' && looksLikeNetscape) return text;

  const cleaned = text.replace(/\s+/g, '');
  const validB64 = cleaned.length >= 16 && cleaned.length % 4 === 0 && /^[A-Za-z0-9+/]+=*$/.test(cleaned);
  if (mode === 'base64') {
    if (!validB64) {
      const e = new Error('Invalid base64 input.');
      e.status = 400;
      throw e;
    }
    return Buffer.from(cleaned, 'base64').toString('utf8');
  }
  if (validB64) {
    const decoded = Buffer.from(cleaned, 'base64').toString('utf8');
    if (decoded.includes('\t')) return decoded;
  }
  return text;
}

function parseNetscapeCookies(rawText) {
  const lines = String(rawText || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const cookies = [];
  let totalValidRows = 0;

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) {
      httpOnly = true;
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue;
    }
    const parts = line.split('\t');
    if (parts.length < 7) continue;

    const domain = parts[0].trim();
    const pathVal = parts[2].trim() || '/';
    const secure = parts[3].trim().toUpperCase() === 'TRUE';
    const expiryNum = Number(parts[4].trim());
    const name = parts[5].trim();
    const value = parts.slice(6).join('\t');

    if (!domain || /\s/.test(domain) || !name || /[\s\r\n]/.test(name)) continue;
    if (!pathVal.startsWith('/')) continue;
    if (!Number.isFinite(expiryNum) || expiryNum < 0) continue;

    totalValidRows++;
    const normalizedDomain = domain.replace(/^\.+/, '');
    if (!YT_DOMAIN_RE.test(normalizedDomain)) continue;

    const cookie = {
      name,
      value,
      domain,
      path: pathVal,
      secure,
      httpOnly,
      hostOnly: !domain.startsWith('.')
    };
    if (expiryNum > 0) cookie.expirationDate = Math.floor(expiryNum);
    cookies.push(cookie);
  }

  if (totalValidRows === 0) {
    const e = new Error('Invalid Netscape cookies.txt format. Export cookies in Netscape format.');
    e.status = 400;
    throw e;
  }
  if (cookies.length === 0) {
    const e = new Error('No YouTube or Google cookies found in the uploaded data.');
    e.status = 400;
    throw e;
  }
  return cookies;
}

function saveFromInput(rawInput, mode = 'auto') {
  const decoded = decodeIfBase64(rawInput, mode);
  const cookies = parseNetscapeCookies(decoded);
  let agent;
  try {
    agent = ytdl.createAgent(cookies);
  } catch {
    const e = new Error('Cookies could not be loaded into the YouTube agent.');
    e.status = 400;
    throw e;
  }
  const expiresAt = computeExpiryIso(cookies);
  saveStored({ savedAt: new Date().toISOString(), expiresAt, cookies });
  cachedAgent = agent;
  cacheLoaded = true;
  return getStatus();
}

// Returns ONLY loaded status and expiry date (never returns cookies, names, or raw text)
function getStatus() {
  const stored = readStored();
  if (!stored) {
    return { loaded: false, expires_at: null, expired: false };
  }
  const expiresAt = stored.expiresAt || computeExpiryIso(stored.cookies);
  const expired = expiresAt ? (Date.parse(expiresAt) <= Date.now()) : false;
  return { loaded: true, expires_at: expiresAt, expired };
}

function getAgent() {
  if (cacheLoaded) return cachedAgent;
  cacheLoaded = true;
  const stored = readStored();
  if (!stored) {
    cachedAgent = null;
    return null;
  }
  try {
    cachedAgent = ytdl.createAgent(stored.cookies);
  } catch {
    cachedAgent = null;
  }
  return cachedAgent;
}

// Read POST body with strict byte cap (never logs body)
function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const cl = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(cl) && cl > maxBytes) {
      const e = new Error(`Payload too large (max ${Math.round(maxBytes / 1024)} KB).`);
      e.status = 413;
      return reject(e);
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) {
        done = true;
        const e = new Error(`Payload too large (max ${Math.round(maxBytes / 1024)} KB).`);
        e.status = 413;
        req.resume();
        return reject(e);
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!done) { done = true; resolve(Buffer.concat(chunks)); }
    });
    req.on('error', () => {
      if (!done) {
        done = true;
        const e = new Error('Request stream error.');
        e.status = 400;
        reject(e);
      }
    });
  });
}

function parseMultipart(buf, contentType) {
  const m = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
  if (!m) {
    const e = new Error('Invalid multipart boundary.');
    e.status = 400;
    throw e;
  }
  const boundary = '--' + (m[1] || m[2]);
  const text = buf.toString('utf8');
  const parts = text.split(boundary);
  let cookiesText = '';
  let format = 'auto';

  for (const part of parts) {
    const idx = part.indexOf('\r\n\r\n');
    if (idx === -1) continue;
    const header = part.slice(0, idx);
    let body = part.slice(idx + 4);
    if (body.endsWith('\r\n')) body = body.slice(0, -2);
    const nameMatch = header.match(/name="([^"]+)"/i);
    const fieldName = nameMatch ? nameMatch[1].toLowerCase() : '';
    if (fieldName === 'format') {
      format = body.trim().toLowerCase() || 'auto';
    } else if (['file', 'cookies', 'cookie', 'base64', 'text'].includes(fieldName)) {
      if (fieldName === 'base64') format = 'base64';
      if (fieldName === 'text') format = 'text';
      if (body.trim()) cookiesText = body;
    }
  }
  return { cookiesText, format };
}

function jsonReply(res, status, obj, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(JSON.stringify(obj));
}

async function handleAdminRoute(req, res, pathname, ip) {
  // Enforce POST only on all admin cookie API endpoints
  if (req.method !== 'POST') {
    return jsonReply(res, 405, { status: false, error: 'Method not allowed. Use POST.' }, { Allow: 'POST' });
  }

  if (!adminKeyConfigured()) {
    return jsonReply(res, 503, { status: false, error: 'ADMIN_KEY is not configured on the server.' });
  }

  if (isLocked(ip)) {
    return jsonReply(res, 429, { status: false, error: 'Too many invalid attempts. Try again in 15 minutes.' });
  }

  if (adminRateLimited(ip)) {
    return jsonReply(res, 429, { status: false, error: 'Rate limit exceeded for admin endpoints.' });
  }

  const auth = verifyAdminKey(req);
  if (!auth.ok) {
    recordFail(ip);
    return jsonReply(res, 401, { status: false, error: 'Invalid or missing ADMIN_KEY.' });
  }
  clearFail(ip);

  try {
    if (pathname === '/admin/api/yt-cookies/status') {
      await readBody(req, 4096);
      return jsonReply(res, 200, { status: true, ...getStatus() });
    }

    if (pathname === '/admin/api/yt-cookies/delete') {
      await readBody(req, 4096);
      deleteStored();
      return jsonReply(res, 200, { status: true, ...getStatus() });
    }

    if (pathname === '/admin/api/yt-cookies/upload') {
      const buf = await readBody(req, MAX_BODY_BYTES);
      if (!buf.length) {
        return jsonReply(res, 400, { status: false, error: 'Request body is empty.' });
      }
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      let rawCookies = '';
      let mode = 'auto';

      if (ct.includes('application/json')) {
        let parsed;
        try { parsed = JSON.parse(buf.toString('utf8')); } catch {
          return jsonReply(res, 400, { status: false, error: 'Invalid JSON payload.' });
        }
        if (typeof parsed.base64 === 'string' && parsed.base64.trim()) {
          rawCookies = parsed.base64;
          mode = 'base64';
        } else if (typeof parsed.text === 'string' && parsed.text.trim()) {
          rawCookies = parsed.text;
          mode = 'text';
        } else if (typeof parsed.cookies === 'string') {
          rawCookies = parsed.cookies;
          mode = ['text', 'base64', 'auto'].includes(String(parsed.format || '').toLowerCase())
            ? String(parsed.format).toLowerCase()
            : 'auto';
        }
      } else if (ct.includes('multipart/form-data')) {
        const mp = parseMultipart(buf, ct);
        rawCookies = mp.cookiesText;
        mode = mp.format;
      } else {
        rawCookies = buf.toString('utf8');
        mode = 'auto';
      }

      if (!rawCookies || !rawCookies.trim()) {
        return jsonReply(res, 400, { status: false, error: 'No cookie data provided.' });
      }

      const info = saveFromInput(rawCookies, mode);
      return jsonReply(res, 200, { status: true, ...info });
    }

    return jsonReply(res, 404, { status: false, error: 'Not found' });
  } catch (e) {
    const code = e.status >= 400 && e.status < 600 ? e.status : 500;
    const msg = e.status ? e.message : 'Failed to process YouTube cookies.';
    return jsonReply(res, code, { status: false, error: msg });
  }
}

module.exports = {
  getAgent,
  getStatus,
  saveFromInput,
  deleteStored,
  handleAdminRoute,
  parseNetscapeCookies,
  decodeIfBase64,
  computeExpiryIso,
  MAX_BODY_BYTES
};
