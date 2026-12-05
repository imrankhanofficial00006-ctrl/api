const axios = require('axios');
const dns = require('dns'), net = require('net'), http = require('http'), https = require('https');
const UA = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36';
const get = (url, o = {}) => axios.get(url, { headers: { 'User-Agent': UA }, timeout: 20000, ...o }).then(r => r.data);
const fail = (msg, status = 400) => { const e = new Error(msg); e.status = status; throw e; };
const need = (q, ...keys) => { for (const k of keys) if (!q[k]) fail(`Parameter '${k}' is required`); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wrap = (t, n) => {
  const out = []; let l = '';
  // split words longer than a line so they never overflow or leave a blank first line
  const words = String(t).split(/\s+/).filter(Boolean).flatMap(w => w.length > n ? w.match(new RegExp(`.{1,${n}}`, 'gu')) : [w]);
  for (const w of words) {
    if (l && (l + ' ' + w).length > n) { out.push(l); l = w; } else l = l ? l + ' ' + w : w;
  }
  if (l) out.push(l);
  return out;
};
const cap = (s, n = 800) => String(s ?? '').slice(0, n);
const tsp = (lines, x, y, lh) => lines.map((l, i) => `<tspan x="${x}" y="${y + i * lh}">${esc(l)}</tspan>`).join('');
const card = async (svg, q) => q.format === 'png'
  ? { __bin: await require('sharp')(Buffer.from(svg)).png().toBuffer(), type: 'image/png' }
  : { __bin: Buffer.from(svg), type: 'image/svg+xml' };
const dataUri = async u => {
  const r = await axios.get(safeUrl(u), { ...safeOpts, responseType: 'arraybuffer', timeout: 15000, maxContentLength: 5e6 });
  const ct = String(r.headers['content-type'] || 'image/png').split(';')[0].trim().toLowerCase();
  if (!/^image\/[a-z0-9.+-]+$/.test(ct)) fail('URL is not an image');
  return `data:${ct};base64,${Buffer.from(r.data).toString('base64')}`;
};
const provider = env => async q => {
  const t = process.env[env];
  if (!t) fail(`This tool needs a provider. Set ${env} in Railway Variables (URL template with {url} or {q}).`, 501);
  return get(t.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(q[k] || '')));
};

// ---- SSRF protection ----
const blockedIps = new net.BlockList();
[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
].forEach(([a, p]) => blockedIps.addSubnet(a, p, 'ipv4'));

[
  ['::', 96],             // IPv4-compatible IPv6 (::0.0.0.0/96, also covers :: and ::1)
  ['::ffff:0:0:0', 96],   // IPv4-translated SIIT
  ['64:ff9b::', 96],      // NAT64 well-known prefix
  ['64:ff9b:1::', 48],    // NAT64 local-use prefix
  ['100::', 64],          // Discard-only
  ['2001::', 32],         // Teredo tunneling
  ['2001:db8::', 32],     // Documentation
  ['2002::', 16],         // 6to4 tunneling (blocks all 2002::/16)
  ['fc00::', 7],          // Unique local IPv6
  ['fe80::', 10],         // Link-local IPv6
  ['fec0::', 10],         // Deprecated site-local IPv6
  ['ff00::', 8]           // Multicast IPv6
].forEach(([a, p]) => blockedIps.addSubnet(a, p, 'ipv6'));

// Expand an IPv6 address (with optional embedded IPv4 tail) to 8 16-bit integers
function expandIPv6(ip) {
  let addr = ip.toLowerCase();
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = addr.slice(lastColon + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    addr = addr.slice(0, lastColon + 1) + hi + ':' + lo;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - (left.length + right.length);
  if (halves.length === 1 && fill !== 0) return null;
  if (fill < 0) return null;
  const parts = [...left, ...Array(fill).fill('0'), ...right];
  if (parts.length !== 8) return null;
  const nums = parts.map(p => parseInt(p, 16));
  if (nums.some(n => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

const badIp = raw => {
  const ip = String(raw || '').trim().replace(/^\[|\]$/g, '').split('%')[0];
  const f = net.isIP(ip);
  if (f === 0) return false;
  if (f === 4) return blockedIps.check(ip, 'ipv4');
  if (blockedIps.check(ip, 'ipv6')) return true;
  const g = expandIPv6(ip);
  if (!g) return true;
  // Explicit defense-in-depth checks:
  // 1) 6to4 (2002::/16)
  if (g[0] === 0x2002) return true;
  // 2) IPv4-compatible IPv6 (::/96 -> first 6 groups are 0)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true;
  // 3) IPv4-mapped IPv6 (::ffff:0:0/96 -> unwrap and check IPv4 blocklist)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return blockedIps.check(v4, 'ipv4');
  }
  return false;
};

const badHost = h => {
  h = String(h || '').trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (net.isIP(h)) return badIp(h);
  return !h.includes('.') || /(^|\.)(localhost|internal|local|localdomain|lan|home)$/.test(h);
};

const notAllowed = () => { const e = new Error('This host is not allowed'); e.status = 400; return e; };

// Checks EVERY IP after DNS resolution (prevents DNS rebinding/round-robin SSRF bypasses)
const lookup = (host, opts, cb) => {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  const wantAll = !!(opts && opts.all);
  dns.lookup(host, { ...(opts || {}), all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!Array.isArray(addrs) || !addrs.length) return cb(notAllowed());
    if (addrs.some(a => badIp(a.address))) return cb(notAllowed());
    if (wantAll) return cb(null, addrs);
    return cb(null, addrs[0].address, addrs[0].family);
  });
};

// Use these axios options for every request that fetches a user-supplied URL.
// They check DNS results and every redirect hop, and cap the download size.
const safeOpts = {
  httpAgent: new http.Agent({ lookup }),
  httpsAgent: new https.Agent({ lookup }),
  maxRedirects: 5,
  maxContentLength: 15e6,
  maxBodyLength: 15e6,
  beforeRedirect: o => {
    if (o.protocol && !/^https?:$/.test(o.protocol)) throw notAllowed();
    if (badHost(o.hostname || o.host)) throw notAllowed();
  }
};

const safeUrl = u => {
  let x; try { x = new URL(u); } catch { fail('Invalid URL'); }
  if (!/^https?:$/.test(x.protocol)) fail('Only http/https URLs are allowed');
  if (badHost(x.hostname)) fail('This host is not allowed');
  return x.href;
};

const sget = async (url, o = {}) => get(safeUrl(url), { ...safeOpts, ...o });
const flag = v => v !== undefined && v !== '' && !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
const clean = s => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
const T = (name, title, cat, desc, params, run) => ({ name, title, cat, desc, params, run });
module.exports = { axios, get, fail, need, esc, wrap, cap, tsp, card, dataUri, provider, T, UA, safeUrl, safeOpts, sget, flag, clean, badIp, badHost };
