// Remember Me / server sessions + hardening tests.
// Runs the REAL admin/save/notes/study handlers against an in-memory
// fake of @netlify/blobs. Verifies: cookie attributes, persistence,
// non-persistent mode, logout revocation, reuse-after-revoke, expiry,
// stale-role rejection, permission enforcement after persistent login,
// login rate limiting, CSRF guard, CORS reflection, thumbnail URL
// validation. Run: node notes-tests/test-sessions.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.ADMIN_KEY = 'test-admin-key-do-not-use-in-prod';

const blobs = new Map();
const fakeStore = {
  async get(k) { return blobs.has(k) ? blobs.get(k) : null; },
  async set(k, v) { blobs.set(k, String(v)); },
};
const Module = require('module');
const blobsPath = require.resolve('../netlify/functions/_store.js').replace('_store.js', '_blobs_stub.js');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
  if (req === '@netlify/blobs') return blobsPath;
  return origResolve.call(this, req, ...rest);
};
require.cache[blobsPath] = { exports: { getStore: () => fakeStore } };
const storePath = require.resolve('../netlify/functions/_store.js');
const realStore = require('../netlify/functions/_store.js');
require.cache[storePath].exports = { ...realStore, getDbStore: () => fakeStore };

const admin = require('../netlify/functions/admin.js').handler;
const save = require('../netlify/functions/save.js').handler;
const notes = require('../netlify/functions/notes.js').handler;
const study = require('../netlify/functions/study.js').handler;
const { readDb, writeDb } = require('../netlify/functions/_store.js');
const { signToken } = require('../netlify/functions/_auth.js');

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };
const J = r => JSON.parse(r.body || '{}');
const HOST = { host: 'nocturne.example.netlify.app', origin: 'https://nocturne.example.netlify.app', 'x-forwarded-proto': 'https' };
const ev = (method, body, extra = {}) => ({
  httpMethod: method,
  headers: { ...HOST, ...(extra.headers || {}) },
  queryStringParameters: extra.qs || {},
  body: body === undefined ? undefined : JSON.stringify(body),
});
const cookieOf = r => {
  const sc = (r.headers && (r.headers['Set-Cookie'] || r.headers['set-cookie'])) || '';
  const m = /nct_session=([^;]+)/.exec(sc);
  return { raw: sc, id: m ? m[1] : null };
};

async function main() {
  /* Seed admin user directly (as the first admin sign-in would). */
  const db0 = await readDb(fakeStore);
  const { hashPassword } = require('../netlify/functions/_auth.js');
  db0.users.push({ email: 'oletiakshayablog@gmail.com', name: 'Boss', role: 'admin', status: 'approved', hash: hashPassword('admin-password-123'), createdAt: new Date().toISOString() });
  db0.users.push({ email: 'writer@x.com', name: 'Wren', role: 'writer', status: 'approved', hash: hashPassword('writer-password-123'), createdAt: new Date().toISOString() });
  await writeDb(fakeStore, db0);

  /* 1. Login WITH Remember Me: persistent cookie, correct attributes */
  let r = await admin(ev('POST', { action: 'login', email: 'oletiakshayablog@gmail.com', password: 'admin-password-123', remember: true }));
  check('1. login+remember -> 200', r.statusCode === 200, `got ${r.statusCode} ${r.body.slice(0, 100)}`);
  let ck = cookieOf(r);
  check('1. cookie issued', !!ck.id);
  check('1. cookie HttpOnly', /HttpOnly/i.test(ck.raw));
  check('1. cookie Secure (prod host)', /;\s*Secure/i.test(ck.raw));
  check('1. cookie SameSite=Lax', /SameSite=Lax/i.test(ck.raw));
  check('1. cookie Path=/', /Path=\//i.test(ck.raw));
  const maxAge = /Max-Age=(\d+)/.exec(ck.raw);
  check('1. persistent Max-Age ~7d for admin', !!maxAge && +maxAge[1] > 6 * 86400 && +maxAge[1] <= 7 * 86400 + 60, ck.raw);
  const bossCookie = ck.id;

  /* 2. Persistent session survives "browser restart" (new request, cookie only) */
  r = await admin(ev('GET', undefined, { headers: { cookie: `nct_session=${bossCookie}` } }));
  check('2. cookie-only GET me -> 200 admin', r.statusCode === 200 && J(r).role === 'admin' && Array.isArray(J(r).users), `got ${r.statusCode}`);
  r = await notes(ev('GET', undefined, { headers: { cookie: `nct_session=${bossCookie}` } }));
  check('2. cookie works on notes (admin-only)', r.statusCode === 200, `got ${r.statusCode}`);

  /* 3. Login WITHOUT Remember Me: session cookie, NO Max-Age */
  r = await admin(ev('POST', { action: 'login', email: 'writer@x.com', password: 'writer-password-123', remember: false }));
  ck = cookieOf(r);
  check('3. login no-remember -> 200 + cookie', r.statusCode === 200 && !!ck.id);
  check('3. no Max-Age (browser-session cookie)', !/Max-Age=/i.test(ck.raw), ck.raw);
  const writerCookie = ck.id;
  r = await admin(ev('GET', undefined, { headers: { cookie: `nct_session=${writerCookie}` } }));
  check('3. session cookie authenticates (writer)', r.statusCode === 200 && J(r).role === 'approved');
  check('3. writer GET has no users list', J(r).users === undefined);

  /* 7. Permissions enforced after persistent login (writer ≠ admin areas) */
  r = await notes(ev('GET', undefined, { headers: { cookie: `nct_session=${writerCookie}` } }));
  check('7. writer cookie denied notes -> 401', r.statusCode === 401);
  r = await study(ev('POST', { collection: 'cases', op: 'list' }, { headers: { cookie: `nct_session=${writerCookie}` } }));
  check('7. writer cookie case list is limited (granted only)', r.statusCode === 200 && J(r).limited === true && J(r).records.length === 0, `got ${r.statusCode}`);
  r = await study(ev('POST', { collection: 'journal', op: 'list' }, { headers: { cookie: `nct_session=${writerCookie}` } }));
  check('7. writer cookie admin collections -> 401', r.statusCode === 401, `got ${r.statusCode}`);

  /* CSRF: cookie mutation with cross-site Origin blocked; same-origin OK */
  r = await notes(ev('POST', { action: 'create', title: 'csrf' }, {
    headers: { cookie: `nct_session=${bossCookie}`, origin: 'https://evil.example.com' },
  }));
  check('CSRF cross-site cookie POST -> 403', r.statusCode === 403, `got ${r.statusCode}`);
  r = await notes(ev('POST', { action: 'create', title: 'legit' }, {
    headers: { cookie: `nct_session=${bossCookie}`, origin: 'https://nocturne.example.netlify.app' },
  }));
  check('same-origin cookie POST -> 201', r.statusCode === 201, `got ${r.statusCode}`);

  /* 4 + 6. Logout revokes; reuse of revoked session rejected */
  r = await admin(ev('POST', { action: 'logout' }, { headers: { cookie: `nct_session=${writerCookie}` } }));
  check('4. logout -> 200 + cleared cookie', r.statusCode === 200 && /Max-Age=0/.test(cookieOf(r).raw), cookieOf(r).raw);
  r = await admin(ev('GET', undefined, { headers: { cookie: `nct_session=${writerCookie}` } }));
  check('6. revoked session reuse -> 401', r.statusCode === 401, `got ${r.statusCode}`);

  /* 5. Expired session rejected */
  r = await admin(ev('POST', { action: 'login', email: 'writer@x.com', password: 'writer-password-123', remember: true }));
  const expCookie = cookieOf(r).id;
  const sessBlob = JSON.parse(blobs.get('sessions-db'));
  sessBlob.records.forEach(s => { s.expiresAt = new Date(Date.now() - 1000).toISOString(); });
  blobs.set('sessions-db', JSON.stringify(sessBlob));
  r = await admin(ev('GET', undefined, { headers: { cookie: `nct_session=${expCookie}` } }));
  check('5. expired session -> 401', r.statusCode === 401, `got ${r.statusCode}`);

  /* Stale bearer role: writer downgraded to denied — old token must die */
  const staleWriterTok = signToken({ sub: 'writer@x.com', role: 'approved', name: 'Wren' });
  r = await save(ev('POST', { type: 'posts', posts: [{ title: 'T', body: '<p>x</p>' }] }, { headers: { authorization: `Bearer ${staleWriterTok}` } }));
  check('bearer writer can post before deny', r.statusCode === 200, `got ${r.statusCode}`);
  const db1 = await readDb(fakeStore);
  db1.users.find(u => u.email === 'writer@x.com').status = 'denied';
  await writeDb(fakeStore, db1);
  r = await save(ev('POST', { type: 'posts', posts: [{ title: 'T2', body: '<p>x</p>' }] }, { headers: { authorization: `Bearer ${staleWriterTok}` } }));
  check('stale bearer after deny -> 401 (role rechecked)', r.statusCode === 401, `got ${r.statusCode}`);

  /* Rate limiting: 10 failures allowed, 11th+ -> 429 */
  let got429 = false;
  for (let i = 0; i < 14; i++) {
    r = await admin(ev('POST', { action: 'login', email: 'ghost@x.com', password: 'wrong-password' }, { headers: { 'x-forwarded-for': '203.0.113.9' } }));
    if (r.statusCode === 429) { got429 = true; break; }
  }
  check('login rate limit -> 429 after threshold', got429);

  /* CORS: same-origin reflected, foreign origin not reflected */
  r = await admin(ev('GET', undefined, { headers: { cookie: `nct_session=${bossCookie}`, origin: 'https://nocturne.example.netlify.app' } }));
  check('CORS same-origin reflected', r.headers['Access-Control-Allow-Origin'] === 'https://nocturne.example.netlify.app');
  r = await admin(ev('GET', undefined, { headers: { cookie: `nct_session=${bossCookie}`, origin: 'https://evil.example.com' } }));
  check('CORS foreign origin NOT reflected', !r.headers['Access-Control-Allow-Origin'] || r.headers['Access-Control-Allow-Origin'] !== 'https://evil.example.com');

  /* Thumbnail URL validation on post writes */
  const bossTok = signToken({ sub: 'oletiakshayablog@gmail.com', role: 'admin', name: 'Boss' });
  r = await save(ev('POST', { type: 'posts', posts: [{ title: 'Pic', body: '<p>ok</p>', thumbnail: 'javascript:alert(1)' }] }, { headers: { authorization: `Bearer ${bossTok}` } }));
  const db2 = await readDb(fakeStore);
  check('bad thumbnail stripped', r.statusCode === 200 && db2.posts[db2.posts.length - 1].thumbnail === null, `got ${r.statusCode}`);
  r = await save(ev('POST', { type: 'posts', posts: [{ title: 'Pic2', body: '<p>ok</p>', thumbnail: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }] }, { headers: { authorization: `Bearer ${bossTok}` } }));
  const db3 = await readDb(fakeStore);
  check('SVG data thumbnail stripped', db3.posts[db3.posts.length - 1].thumbnail === null);
  const bigRaster = 'data:image/jpeg;base64,' + 'A'.repeat(900000);
  r = await save(ev('POST', { type: 'posts', posts: [{ title: 'Pic3', body: '<p>ok</p>', thumbnail: bigRaster }] }, { headers: { authorization: `Bearer ${bossTok}` } }));
  const db4 = await readDb(fakeStore);
  check('large raster thumbnail preserved', r.statusCode === 200 && db4.posts[db4.posts.length - 1].thumbnail === bigRaster, `got ${r.statusCode}`);
  r = await save(ev('POST', { type: 'posts', posts: [{ title: 'Pic4', body: '<p><img src="data:image/png;base64,AAAA" alt="x"></p>' }] }, { headers: { authorization: `Bearer ${bossTok}` } }));
  const db5 = await readDb(fakeStore);
  check('raster body image preserved', db5.posts[db5.posts.length - 1].body.includes('data:image/png;base64,AAAA'));

  /* Engagement rate limit: 61st write in a minute -> 429 */
  let eng429 = false;
  for (let i = 0; i < 62; i++) {
    r = await save(ev('POST', { type: 'engagement', eng: {} }, { headers: { 'x-forwarded-for': '198.51.100.7' } }));
    if (r.statusCode === 429) { eng429 = true; break; }
  }
  check('engagement rate limit -> 429', eng429);

  /* Sanitizer spot-checks (server mirror) */
  const { sanitizeHtml } = require('../netlify/functions/_validate.js');
  check('sanitizer strips onerror', !/onerror/i.test(sanitizeHtml('<img src=x onerror=alert(1)>')));
  check('sanitizer strips javascript: href', !/javascript:/i.test(sanitizeHtml('<a href="javascript:alert(1)">x</a>')));
  check('sanitizer keeps formatting', sanitizeHtml('<p><strong>bold</strong> <em>it</em></p>').includes('<strong>bold</strong>'));

  console.log(`\nSession/security tests: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
