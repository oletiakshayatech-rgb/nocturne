// The Investigation Canvas — authorization, validation & isolation tests.
// Runs the REAL netlify/functions/study.js (+ public db.js)
// against an in-memory fake of @netlify/blobs with real signed tokens.
// Run: node notes-tests/test-canvas.mjs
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

const { signToken } = require('../netlify/functions/_auth.js');
const study = require('../netlify/functions/study.js').handler;
const publicDb = require('../netlify/functions/db.js').handler;

const adminTok = signToken({ sub: 'admin@example.com', role: 'admin' });
const writerTok = signToken({ sub: 'writer@example.com', role: 'approved' });
const readerTok = signToken({ sub: 'reader@example.com', role: 'reader' });
const forgedTok = signToken({ sub: 'x@example.com', role: 'admin' }).slice(0, -2) + '00';

const ev = (method, token, body, qs) => ({
  httpMethod: method, queryStringParameters: qs || {},
  headers: token ? { authorization: `Bearer ${token}` } : {},
  body: body === undefined ? undefined : JSON.stringify(body),
});
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };

async function main() {
  // ── Authorization: cases collection is admin-only on every op ──
  let r = await study(ev('GET', readerTok, undefined, { collection: 'cases' }));
  check('reader GET cases -> 401', r.statusCode === 401, `got ${r.statusCode}`);
  r = await study(ev('POST', writerTok, { collection: 'cases', op: 'createCase', title: 'sneak' }));
  check('writer createCase -> 401', r.statusCode === 401, `got ${r.statusCode}`);
  r = await study(ev('POST', null, { collection: 'cases', op: 'createCase', title: 'sneak' }));
  check('no token createCase -> 401', r.statusCode === 401);
  r = await study(ev('POST', forgedTok, { collection: 'cases', op: 'createCase', title: 'sneak' }));
  check('forged token createCase -> 401', r.statusCode === 401);
  r = await study(ev('POST', readerTok, { collection: 'cases', op: 'saveCanvas', id: 'x', rev: 1, canvas: {} }));
  check('reader saveCanvas -> 401', r.statusCode === 401);
  r = await study(ev('POST', readerTok, { collection: 'cases', op: 'removeCase', id: 'x' }));
  check('reader removeCase -> 401', r.statusCode === 401);
  r = await study(ev('POST', readerTok, { collection: 'cases', op: 'duplicateCase', id: 'x' }));
  check('reader duplicateCase -> 401', r.statusCode === 401);

  // ── Admin: create a case with a canvas ──
  r = await study(ev('POST', adminTok, {
    collection: 'cases', op: 'createCase', title: 'Case 001 — Test', description: 'd',
    canvas: {
      objects: [
        { id: 'o1', type: 'note', x: 10, y: 20, w: 280, h: 170, rot: 0, z: 1, title: 'Note', body: 'Hello <script>alert(1)</script> world' },
        { id: 'o2', type: 'image', x: 320, y: 20, w: 300, h: 200, rot: 0, z: 2, src: 'javascript:alert(1)', caption: '<img src=x onerror=alert(1)>cap' },
        { id: 'o3', type: 'quote', x: 10, y: 220, w: 320, h: 180, rot: 0, z: 3, quote: 'Wise words', author: 'A' },
        { id: 'o4', type: 'eviltype', x: 0, y: 0, w: 100, h: 100, rot: 0, z: 4, title: 'coerced' },
        { id: 'o5', type: 'website', x: 350, y: 220, w: 300, h: 180, rot: 0, z: 5, url: 'https://example.com/a?b=<x>', title: 'Site' }
      ],
      connections: [
        { id: 'c1', from: 'o1', to: 'o3', style: 'curve', color: '#C6A15B', label: 'supports' },
        { id: 'c2', from: 'o1', to: 'ghost', style: 'straight', color: 'red' }
      ],
      groups: [{ id: 'g1', title: '<b>Sec</b>', x: 0, y: 0, w: 500, h: 340, collapsed: false, z: 1 }],
      viewport: { x: 5, y: 6, k: 0.8 },
      background: 'dots'
    }
  }));
  check('admin createCase -> 201', r.statusCode === 201, `got ${r.statusCode} ${r.body.slice(0, 160)}`);
  const rec = JSON.parse(r.body).record;
  check('case shape', rec.id && rec.rev === 1 && rec.title.includes('Case 001'));
  const objs = rec.canvas.objects;
  check('script stripped from body', !/script/i.test(objs[0].body), objs[0].body);
  check('javascript: src rejected', objs[1].src === '', JSON.stringify(objs[1].src));
  check('onerror stripped from caption', !/onerror/i.test(objs[1].caption), objs[1].caption);
  check('unknown type coerced to note', objs[3].type === 'note', objs[3].type);
  check('https URL kept', objs[4].url.startsWith('https://example.com/a'));
  check('dangling connection dropped', rec.canvas.connections.length === 1 && rec.canvas.connections[0].id === 'c1');
  check('viewport kept', rec.canvas.viewport.k === 0.8);
  check('group title sanitised', !/<b>|<\/b>/.test(rec.canvas.groups[0].title), rec.canvas.groups[0].title);
  check('group z persisted', rec.canvas.groups[0].z === 1);

  // ── Rev-checked save ──
  r = await study(ev('POST', adminTok, {
    collection: 'cases', op: 'saveCanvas', id: rec.id, rev: 1,
    canvas: { objects: [{ id: 'o1', type: 'note', x: 50, y: 60, w: 280, h: 170, rot: 5, z: 1, title: 'Moved', body: 'new pos' }], connections: [], groups: [], viewport: { x: 0, y: 0, k: 1 }, background: 'grid' }
  }));
  check('saveCanvas ok -> 200', r.statusCode === 200, `got ${r.statusCode}`);
  const saved = JSON.parse(r.body).record;
  check('saveCanvas rev bumped + obj moved', saved.rev === 2 && saved.canvas.objects[0].x === 50 && saved.canvas.background === 'grid');

  // Stale rev → 409 with server record
  r = await study(ev('POST', adminTok, { collection: 'cases', op: 'saveCanvas', id: rec.id, rev: 1, canvas: { objects: [] } }));
  check('stale saveCanvas -> 409', r.statusCode === 409, `got ${r.statusCode}`);
  check('409 carries server record', !!JSON.parse(r.body).record);

  // ── Forgery: id/rev cannot be smuggled through meta ──
  r = await study(ev('POST', adminTok, { collection: 'cases', op: 'updateCase', id: rec.id, rev: 2, title: 'Renamed', id2: 'hack', revOverride: 999 }));
  check('updateCase meta ok', r.statusCode === 200, `got ${r.statusCode}`);
  const upd = JSON.parse(r.body).record;
  check('meta rename applied, id unchanged', upd.title === 'Renamed' && upd.id === rec.id);

  // ── Duplicate is independent ──
  r = await study(ev('POST', adminTok, { collection: 'cases', op: 'duplicateCase', id: rec.id }));
  check('duplicateCase -> 201', r.statusCode === 201);
  const dup = JSON.parse(r.body).record;
  check('duplicate gets new id + suffix', dup.id !== rec.id && dup.title.includes('(copy)'));
  r = await study(ev('POST', adminTok, { collection: 'cases', op: 'saveCanvas', id: dup.id, rev: dup.rev, canvas: { objects: [], connections: [], groups: [], viewport: { x: 0, y: 0, k: 1 }, background: 'dark' } }));
  check('duplicate saveCanvas ok', r.statusCode === 200);
  r = await study(ev('GET', adminTok, undefined, { collection: 'cases' }));
  const all = JSON.parse(r.body).records;
  const origNow = all.find(x => x.id === rec.id);
  check('original unaffected by duplicate save', origNow.canvas.objects.length === 1 && origNow.canvas.objects[0].x === 50);

  // ── Not found / remove ──
  r = await study(ev('POST', adminTok, { collection: 'cases', op: 'saveCanvas', id: 'nope', rev: 1, canvas: {} }));
  check('saveCanvas unknown id -> 404', r.statusCode === 404);
  r = await study(ev('POST', adminTok, { collection: 'cases', op: 'removeCase', id: dup.id }));
  check('removeCase ok', r.statusCode === 200);
  r = await study(ev('GET', adminTok, undefined, { collection: 'cases' }));
  check('removed case gone', !JSON.parse(r.body).records.some(x => x.id === dup.id));

  // ── Public leak check: cases never appear in the public db ──
  const rawDb = blobs.get('db') || '';
  check('public db blob has no case data', !rawDb.includes(dup.id) && !rawDb.includes('Renamed'));
  r = await publicDb(ev('GET', null, undefined, { collection: 'cases' }));
  check('public db does not expose cases', !(r.body||'').includes('Renamed'));

  console.log(`\nCanvas tests: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });
