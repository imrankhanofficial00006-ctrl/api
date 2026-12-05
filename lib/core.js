const crypto = require('crypto');
const tools = require('../tools');
const compat = require('./compat');
const meta = require('./meta');

const CREATOR = 'ABDUL X TECH';
const IP_LIMIT = Math.max(1, parseInt(process.env.RATE_LIMIT || '300', 10) || 300);
const KEY_LIMIT = Math.max(1, parseInt(process.env.KEY_RATE_LIMIT || '60', 10) || 60);
const WINDOW_MS = 60000;
const started = Date.now();
const stats = {};
let total = 0;

// Fixed-window rate limit buckets (bounded size to prevent memory bloat)
let ipHits = new Map();
let keyHits = new Map();
let windowStart = Date.now();

const saved = meta.load();
Object.assign(stats, saved.stats || {});
total = saved.total || 0;
meta.autosave(() => ({ stats, total }));

const getKeys = () => String(process.env.API_KEYS || '').split(',').map(s => s.trim()).filter(Boolean);
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest();

function matchKey(given, keys) {
  if (!given || typeof given !== 'string') return null;
  const gBuf = sha256(given);
  for (const k of keys) {
    if (crypto.timingSafeEqual(gBuf, sha256(k))) return k;
  }
  return null;
}

function checkWindow() {
  const now = Date.now();
  if (now - windowStart >= WINDOW_MS) {
    ipHits = new Map();
    keyHits = new Map();
    windowStart = now;
  }
  return Math.max(1, Math.ceil((windowStart + WINDOW_MS - now) / 1000));
}

function hitLimit(map, bucket, limit) {
  const retryAfter = checkWindow();
  if (map.size > 10000 && !map.has(bucket)) map.clear();
  const n = (map.get(bucket) || 0) + 1;
  map.set(bucket, n);
  return {
    blocked: n > limit,
    limit,
    remaining: Math.max(0, limit - n),
    retryAfter
  };
}

const toText = (v, d = 0) => {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return String(v);
  const pad = '  '.repeat(d);
  if (Array.isArray(v)) return v.map((x, i) => typeof x === 'object' && x ? `${pad}${i + 1}.\n${toText(x, d + 1)}` : `${pad}- ${x}`).join('\n');
  return Object.entries(v).filter(([, x]) => x !== null && x !== undefined && x !== '').map(([k, x]) => typeof x === 'object' ? `${pad}*${k}*:\n${toText(x, d + 1)}` : `${pad}*${k}*: ${x}`).join('\n');
};

const J = (o, status = 200, extraHeaders = {}) => ({
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders },
  body: JSON.stringify(o)
});
const err = (msg, status, extraHeaders = {}) => J({ status: false, creator: CREATOR, error: msg }, status, extraHeaders);

const bodyMsg = d => {
  try {
    if (Buffer.isBuffer(d) || d instanceof ArrayBuffer) d = JSON.parse(Buffer.from(d).toString('utf8'));
    return d?.errors?.[0]?.title || d?.error?.message || (typeof d?.error === 'string' ? d.error : '') || d?.message || '';
  } catch { return ''; }
};

function extractKey(hdr, q0) {
  if (hdr['x-api-key']) return { value: String(hdr['x-api-key']).trim(), from: 'header' };
  const auth = String(hdr.authorization || '');
  if (/^Bearer\s+/i.test(auth)) return { value: auth.replace(/^Bearer\s+/i, '').trim(), from: 'header' };
  if (q0.apikey) return { value: String(q0.apikey).trim(), from: 'apikey' };
  if (q0.api_key) return { value: String(q0.api_key).trim(), from: 'api_key' };
  if (q0.key) return { value: String(q0.key).trim(), from: 'key' };
  if (q0.token) return { value: String(q0.token).trim(), from: 'token' };
  return { value: '', from: '' };
}

async function handleInner(name, query, ip = '', opts = {}) {
  try { name = decodeURIComponent(String(name || '')).replace(/^\/+|\/+$/g, ''); }
  catch { return err('Malformed URL', 400); }

  // 1) Mandatory API_KEYS check: refuse ALL API requests if no key is configured
  const keys = getKeys();
  if (keys.length === 0) {
    return err('API_KEYS is not configured on the server. Set API_KEYS to enable requests.', 503);
  }

  // 2) Per-IP rate limit (always enforced, even when an API key is used)
  const ipBucket = ip || 'unknown';
  const ipRl = hitLimit(ipHits, ipBucket, IP_LIMIT);
  if (ipRl.blocked) {
    return err(`Rate limit exceeded (IP): max ${IP_LIMIT} requests per minute`, 429, {
      'Retry-After': String(ipRl.retryAfter),
      'X-RateLimit-Limit': String(ipRl.limit),
      'X-RateLimit-Remaining': '0'
    });
  }

  // 3) API key validation (protects /api/list, /api/compat, /api/stats, /api/requests, /api/status-detail, /api/health-check & all tool routes)
  const hdr = opts.headers || {};
  const q0 = { ...(query || {}) };
  const ext = extractKey(hdr, q0);
  const matched = matchKey(ext.value, keys);
  if (!matched) return err('Invalid or missing API key', 401);

  delete q0.apikey;
  delete q0.api_key;
  if (ext.from === 'key') delete q0.key;
  if (ext.from === 'token') delete q0.token;

  // 4) Per-key rate limit (always enforced even when valid keys are used)
  const keyId = crypto.createHash('sha256').update(matched).digest('hex').slice(0, 16);
  const keyRl = hitLimit(keyHits, keyId, KEY_LIMIT);
  const rlHeaders = {
    'X-RateLimit-Limit': String(Math.min(ipRl.limit, keyRl.limit)),
    'X-RateLimit-Remaining': String(Math.min(ipRl.remaining, keyRl.remaining))
  };
  if (keyRl.blocked) {
    return err(`Rate limit exceeded (API key): max ${KEY_LIMIT} requests per minute`, 429, {
      'Retry-After': String(keyRl.retryAfter),
      'X-RateLimit-Limit': String(keyRl.limit),
      'X-RateLimit-Remaining': '0'
    });
  }

  // 5) Protected metadata & diagnostic routes
  if (name === '' || name === 'list')
    return J({ status: true, creator: CREATOR, total: tools.length, key_required: true, tools: tools.map(({ run, ...t }) => ({ ...t, path: '/api/' + t.name })) }, 200, rlHeaders);
  if (name === 'stats')
    return J({ status: true, creator: CREATOR, uptime_seconds: Math.round((Date.now() - started) / 1000), total_requests: total, per_tool: stats }, 200, rlHeaders);
  if (name === 'status-detail')
    return J({ status: true, creator: CREATOR, ...meta.statusDetail(tools) }, 200, rlHeaders);
  if (name === 'health-check')
    return J({ status: true, creator: CREATOR, ...(await meta.health(String(q0.force) === '1')) }, 200, rlHeaders);
  if (name === 'requests')
    return J({ status: true, creator: CREATOR, requests: meta.recent() }, 200, rlHeaders);
  if (name === 'compat')
    return J({ status: true, creator: CREATOR, total: tools.length, key_required: true, tools: tools.map(x => x.name), aliases: compat.table(tools), bridge: compat.BRIDGE }, 200, rlHeaders);

  // 6) Exact tool or strict compat lookup — never fall back to another tool on unknown routes
  let t = tools.find(x => x.name === name), preset = {};
  if (!t) {
    const r = compat.resolve(name, tools);
    if (r) { t = r.tool; preset = r.preset; }
  }
  if (!t) return err('Endpoint not found', 404, rlHeaders);

  total++;
  stats[t.name] = (stats[t.name] || 0) + 1;
  const q = compat.mapQuery(t, { ...preset, ...q0 });

  try {
    const out = await t.run(q);
    if (out && out.__redirect) {
      if (!/^https?:\/\/[\x21-\x7e]+$/.test(out.__redirect)) return err('Invalid redirect target', 400, rlHeaders);
      return { status: 302, headers: { Location: out.__redirect, ...rlHeaders }, body: '' };
    }
    if (out && out.__stream) {
      return {
        status: 200,
        stream: out.__stream,
        headers: {
          'Content-Type': out.type,
          ...(out.filename && { 'Content-Disposition': `attachment; filename="${out.filename}"` }),
          ...rlHeaders
        }
      };
    }
    if (out && out.__bin) {
      if (opts.maxBytes && out.__bin.length > opts.maxBytes) return err('File is larger than this host allows. Use Railway for big files.', 413, rlHeaders);
      return {
        status: 200,
        body: out.__bin,
        headers: {
          'Content-Type': out.type,
          ...(out.filename && { 'Content-Disposition': `inline; filename="${out.filename}"` }),
          ...rlHeaders
        }
      };
    }
    if (out && out.__json) return J({ status: true, success: true, creator: CREATOR, ...out.__json }, 200, rlHeaders);
    if (String(q0.format || '').toLowerCase() === 'text') {
      return { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...rlHeaders }, body: toText(out) };
    }
    return J({ status: true, success: true, creator: CREATOR, result: out }, 200, rlHeaders);
  } catch (e) {
    const c = e.status || e.cause?.status || e.response?.status || (/This host is not allowed/.test(e.message) ? 400 : 500);
    return err(bodyMsg(e.response?.data) || e.message || String(e), c >= 400 && c < 600 ? c : 500, rlHeaders);
  }
}

async function handle(name, query, ip = '', opts = {}) {
  const t0 = Date.now(), r = await handleInner(name, query, ip, opts);
  const n = String(name || '').replace(/^\/+|\/+$/g, '');
  if (n && !['list', 'stats', 'compat', 'status-detail', 'health-check', 'requests'].includes(n)) {
    meta.logReq(n, r.status, Date.now() - t0);
  }
  return r;
}

module.exports = { handle, CREATOR };
