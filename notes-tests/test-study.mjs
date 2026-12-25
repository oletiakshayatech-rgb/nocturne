// The Literary Study — authorization & behavior tests.
// Runs the REAL netlify/functions/study.js (+ notes.js + public db.js)
// against an in-memory fake of @netlify/blobs with real signed tokens.
// Run: node notes-tests/test-study.mjs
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
const notes = require('../netlify/functions/notes.js').handler;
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

const COLS = ['journal', 'ideas', 'tasks', 'calendar', 'research', 'projects', 'meetings', 'moodboards', 'changelog'];

async function main() {
  // ── Non-admin / unauthenticated / forged blocked on EVERY collection ──
  for (const col of COLS) {
    let r = await study(ev('GET', readerTok, undefined, { collection: col }));
    check(`reader GET ${col} -> 401`, r.statusCode === 401, `got ${r.statusCode}`);
    r = await study(ev('POST', writerTok, { collection: col, op: 'create', title: 'sneak' }));
    check(`writer create ${col} -> 401`, r.statusCode === 401, `got ${r.statusCode}`);
  }
  let r = await study(ev('GET', null, undefined, { collection: 'journal' }));
  check('no token GET -> 401', r.statusCode === 401);
  r = await study(ev('GET', forgedTok, undefined, { collection: 'journal' }));
  check('forged token GET -> 401', r.statusCode === 401);
  r = await study(ev('POST', readerTok, { op: 'export' }));
  check('reader export -> 401', r.statusCode === 401);
  r = await study(ev('POST', null, { op: 'backupHistory' }));
  check('no token backupHistory -> 401', r.statusCode === 401);
  r = await study(ev('GET', adminTok, undefined, { collection: 'nope' }));
  check('unknown collection -> 400', r.statusCode === 400);

  // ── Admin CRUD on tasks + ideas ──
  r = await study(ev('POST', adminTok, { collection: 'tasks', op: 'create', title: 'Write chapter', priority: 'High', done: false }));
  check('admin create task -> 201', r.statusCode === 201, `got ${r.statusCode}`);
  const task = JSON.parse(r.body).record;
  check('task fields', task.id && task.rev === 1 && task.title === 'Write chapter');

  r = await study(ev('POST', adminTok, { collection: 'tasks', op: 'update', id: task.id, rev: 1, done: true }));
  check('admin update (correct rev) -> 200, rev bumps', r.statusCode === 200 && JSON.parse(r.body).record.rev === 2 && JSON.parse(r.body).record.done === true);

  r = await study(ev('POST', adminTok, { collection: 'tasks', op: 'update', id: task.id, rev: 1, done: false }));
  check('stale rev update -> 409', r.statusCode === 409, `got ${r.statusCode}`);

  // Archive/restore via update + setFlags
  r = await study(ev('POST', adminTok, { collection: 'tasks', op: 'update', id: task.id, rev: 2, archived: true }));
  check('archive -> 200', r.statusCode === 200 && JSON.parse(r.body).record.archived === true);
  r = await study(ev('POST', adminTok, { collection: 'tasks', op: 'setFlags', id: task.id, archived: false, pinned: true }));
  check('restore via setFlags -> 200', r.statusCode === 200 && JSON.parse(r.body).record.archived === false);

  // XSS payload is sanitized, not stored raw (where _validate strips script)
  r = await study(ev('POST', adminTok, { collection: 'ideas', op: 'create', title: '<script>alert(1)</script>Hi', body: '<img src=x onerror=alert(1)>text', stage: 'Captured' }));
  const idea = JSON.parse(r.body).record;
  check('XSS title stored without <script>', !String(idea.title).includes('<script>'), idea.title);
  check('XSS body stored without onerror handler', !String(idea.body).includes('onerror='), idea.body);

  // Reserved fields cannot be forged
  r = await study(ev('POST', adminTok, { collection: 'ideas', op: 'create', title: 'forge', id: 'hacked', rev: 99 }));
  const forged = JSON.parse(r.body).record;
  check('client cannot forge id/rev', forged.id !== 'hacked' && forged.rev === 1);

  // ── Private data never in public API ──
  blobs.set('db', JSON.stringify({ posts: [{ id: 1, title: 'Public Post' }], eng: {}, users: [], homepage: null }));
  const pub = await publicDb({ httpMethod: 'GET', headers: {} });
  check('public db.js leaks nothing private', pub.statusCode === 200 && !pub.body.includes('Write chapter') && !pub.body.includes('Captured') && !pub.body.includes('journal-db'));

  // ── Verified export + audit (metadata only, no content) ──
  r = await study(ev('POST', adminTok, { op: 'export' }));
  const ex = JSON.parse(r.body).export;
  check('admin export -> 200 with checksum', r.statusCode === 200 && typeof ex.checksum === 'string' && ex.checksum.length >= 8 && ex.sizeBytes > 0);
  r = await study(ev('POST', adminTok, { op: 'backupHistory' }));
  const hist = JSON.parse(r.body).records;
  check('backupHistory records the export', hist.length >= 1 && hist[0].meta && hist[0].meta.checksum === ex.checksum);
  const auditRaw = blobs.get('audit-db') || '';
  check('audit log contains no record content', !auditRaw.includes('Write chapter') && !auditRaw.includes('Private thoughts'));
  r = await study(ev('GET', adminTok, undefined, { collection: 'audit' }));
  check('admin audit list -> 200', r.statusCode === 200);

  // ── Delete ──
  r = await study(ev('POST', adminTok, { collection: 'tasks', op: 'remove', id: task.id }));
  check('admin remove task -> 200', r.statusCode === 200);
  r = await study(ev('GET', adminTok, undefined, { collection: 'tasks' }));
  check('task gone after remove', !JSON.parse(r.body).records.some(x => x.id === task.id));

  // ── Notes folder-delete safety (regression) ──
  r = await notes(ev('POST', adminTok, { action: 'create', title: 'KeepMe', body: 'x', folder: 'Personal Journal', tags: [] }));
  const note = JSON.parse(r.body).note;
  r = await notes(ev('GET', adminTok));
  const folders = JSON.parse(r.body).folders;
  r = await notes(ev('POST', adminTok, { action: 'folderDelete', id: folders.find(f => f.name === 'Personal Journal').id, moveTo: 'Uncategorized' }));
  check('notes folderDelete moves note (never deletes)', r.statusCode === 200 && JSON.parse(r.body).notes.find(n => n.id === note.id)?.folder === 'Uncategorized');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
