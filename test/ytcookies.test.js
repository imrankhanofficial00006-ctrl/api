'use strict';
const assert = require('assert');
const { EventEmitter } = require('events');

process.env.ADMIN_KEY = 'unit-test-admin-secret-key';
process.env.API_KEYS = 'unit-test-api-key-not-admin';

const ytcookies = require('../lib/ytcookies');

function mockCall({ method = 'POST', pathname = '/admin/api/yt-cookies/status', headers = {}, body = '{}', ip = '203.0.113.10' }) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.headers = { 'content-type': 'application/json', ...headers };
    req.resume = () => {};

    const res = {
      statusCode: 0,
      headers: {},
      body: '',
      writeHead(code, hdrs = {}) {
        this.statusCode = code;
        this.headers = hdrs;
      },
      end(chunk = '') {
        this.body += String(chunk || '');
        let json = null;
        try { json = JSON.parse(this.body); } catch {}
        resolve({ status: this.statusCode, headers: this.headers, body: this.body, json });
      }
    };

    ytcookies.handleAdminRoute(req, res, pathname, ip).catch(reject);
    process.nextTick(() => {
      if (body) req.emit('data', Buffer.from(body));
      req.emit('end');
    });
  });
}

(async () => {
  // 1) Send 7 wrong keys from the same IP: expect 401 x5, then 429 x2
  const ip = '198.51.100.77';
  const statuses = [];
  for (let i = 1; i <= 7; i++) {
    const r = await mockCall({
      headers: { 'x-admin-key': `wrong-key-${i}` },
      ip
    });
    statuses.push(r.status);
  }
  assert.deepStrictEqual(
    statuses,
    [401, 401, 401, 401, 401, 429, 429],
    `Expected [401,401,401,401,401,429,429], got ${JSON.stringify(statuses)}`
  );

  // Even the valid ADMIN_KEY must remain locked out (429) for the same locked IP
  const lockedValid = await mockCall({ headers: { 'x-admin-key': process.env.ADMIN_KEY }, ip });
  assert.strictEqual(lockedValid.status, 429, 'Locked IP should still receive 429 even with valid key');

  // 2) API_KEYS must NOT authenticate admin endpoints (401)
  const reuseApiKey = await mockCall({ headers: { 'x-admin-key': process.env.API_KEYS }, ip: '198.51.100.78' });
  assert.strictEqual(reuseApiKey.status, 401, 'API_KEYS must be rejected on admin cookie routes');

  // 3) GET must be rejected with 405
  const getReq = await mockCall({ method: 'GET', headers: { 'x-admin-key': process.env.ADMIN_KEY }, ip: '198.51.100.79' });
  assert.strictEqual(getReq.status, 405, 'GET must return 405 Method Not Allowed');

  // 4) Valid ADMIN_KEY on an unlocked IP succeeds (200) and never returns raw cookies
  const ok = await mockCall({ headers: { 'x-admin-key': process.env.ADMIN_KEY }, ip: '198.51.100.80' });
  assert.strictEqual(ok.status, 200, `Expected 200 for valid ADMIN_KEY, got ${ok.status}`);
  assert.strictEqual(ok.json.status, true);
  assert.strictEqual('cookies' in ok.json, false, 'Status response must never include cookies');

  console.log('PASS: ytcookies.test.js (7 wrong keys -> 401 x5 then 429 x2, API_KEYS rejected, GET 405, valid ADMIN_KEY 200)');
})().catch(err => {
  console.error('FAIL: ytcookies.test.js ->', err);
  process.exit(1);
});
