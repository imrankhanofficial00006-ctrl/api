require('./lib/fonts');
const http = require('http');
const fs = require('fs');
const path = require('path');
const core = require('./lib/core');
const ytcookies = require('./lib/ytcookies');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const STARTED = Date.now();
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};
const jsonRes = (res, status, obj, headOnly = false, extraHeaders = {}) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(headOnly ? '' : JSON.stringify(obj));
};
const bad = (res, s, m, headOnly = false, extraHeaders = {}) =>
  jsonRes(res, s, { status: false, creator: core.CREATOR, error: m }, headOnly, extraHeaders);

const clientIp = req => {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  // Last entry is added by Railway's proxy and cannot be spoofed by the client
  return xff.length ? xff[xff.length - 1] : (req.socket.remoteAddress || '');
};

// Never let one bad request or stray promise kill the whole server
process.on('uncaughtException', e => console.error('uncaughtException:', e.message || e));
process.on('unhandledRejection', e => console.error('unhandledRejection:', e?.message || e));

async function route(req, res) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return bad(res, 400, 'Bad request URL'); }
  const headOnly = req.method === 'HEAD';

  // Admin YT Cookies API (POST only, separate ADMIN_KEY, no wildcard CORS)
  if (url.pathname.startsWith('/admin/api/yt-cookies/')) {
    return ytcookies.handleAdminRoute(req, res, url.pathname, clientIp(req));
  }

  // Admin YT Cookies HTML page (contains no secrets or cookie status until unlocked via POST)
  if (url.pathname === '/admin/yt-cookies' || url.pathname === '/admin/yt-cookies/') {
    if (req.method !== 'GET' && !headOnly) return bad(res, 405, 'Method not allowed', false, { Allow: 'GET,HEAD' });
    const file = path.join(PUBLIC, 'yt-cookies.html');
    return fs.readFile(file, (err, data) => {
      if (err) return bad(res, 404, 'Not found', headOnly);
      res.writeHead(200, {
        'Content-Type': MIME['.html'],
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(headOnly ? '' : data);
    });
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
      'Access-Control-Allow-Headers': 'x-api-key,authorization,content-type'
    });
    return res.end();
  }
  if (req.method !== 'GET' && !headOnly) return bad(res, 405, 'Method not allowed');

  // Public minimal healthcheck endpoint (used by Railway healthcheckPath)
  if (url.pathname === '/health') {
    return jsonRes(res, 200, {
      status: true,
      service: 'ABDUL X TECH API',
      uptime_seconds: Math.round((Date.now() - STARTED) / 1000)
    }, headOnly);
  }

  // Protected API & compat routes
  if (url.pathname === '/api' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/faa/')) {
    const r = await core.handle(url.pathname.replace(/^\/api\/?/, ''), Object.fromEntries(url.searchParams), clientIp(req), { headers: req.headers });
    res.writeHead(r.status, { 'Access-Control-Allow-Origin': '*', ...r.headers });
    if (headOnly) {
      if (r.stream && typeof r.stream.destroy === 'function') r.stream.destroy();
      return res.end();
    }
    if (r.stream) return r.stream.on('error', () => res.end()).pipe(res);
    return res.end(r.body);
  }

  // Minimal public status page only (no tool tester, no fallback for unknown routes)
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const file = path.join(PUBLIC, 'index.html');
    return fs.readFile(file, (err, data) => {
      if (err) return bad(res, 404, 'Not found', headOnly);
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      res.end(headOnly ? '' : data);
    });
  }

  // Unknown routes always return 404
  return bad(res, 404, 'Not found', headOnly);
}

http.createServer(async (req, res) => {
  try { await route(req, res); }
  catch (e) {
    console.error('Request error:', e.message || e);
    if (!res.headersSent) bad(res, 500, 'Internal server error');
    else res.end();
  }
}).listen(PORT, '0.0.0.0', () => console.log(`ABDUL X TECH API running on port ${PORT}`));
