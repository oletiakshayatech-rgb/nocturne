// Admin Personal Notes — authorization & behavior tests.
// Runs the REAL netlify/functions/notes.js handler against an in-memory
// fake of @netlify/blobs (same get/set contract), with real signed
// tokens from the real _auth.js. No production/deploy access.
// Run: node notes-tests/test-notes.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.ADMIN_KEY = 'test-admin-key-do-not-use-in-prod';

const blobs = new Map();
const fakeStore = {
  async get(k) { return blobs.has(k) ? blobs.get(k) : null; },
  async set(k, v) { blobs.set(k, String(v)); },
};
// Stub @netlify/blobs so _store.js can load without the package installed.
const blobsPath = require.resolve('../netlify/functions/_store.js').replace('_store.js', '_blobs_stub.js');
const Module = require('module');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) {
  if (req === '@netlify/blobs') return blobsPath;
  return origResolve.call(this, req, ...rest);
};
require.cache[blobsPath] = { exports: { getStore: () => fakeStore } };
// Intercept _store's getDbStore BEFORE notes.js loads it (require cache).
const storePath = require.resolve('../netlify/functions/_store.js');
const realStore = require('../netlify/functions/_store.js');
require.cache[storePath].exports = { ...realStore, getDbStore: () => fakeStore };

const { signToken } = require('../netlify/functions/_auth.js');
const handler = require('../netlify/functions/notes.js').handler;
const publicDb = require('../netlify/functions/db.js').handler;

const adminTok = signToken({ sub: 'admin@example.com', role: 'admin' });
const writerTok = signToken({ sub: 'writer@example.com', role: 'approved' });
const readerTok = signToken({ sub: 'reader@example.com', role: 'reader' });
const forgedTok = signToken({ sub: 'x@example.com', role: 'admin' }).slice(0, -2) + '00';

const ev = (method, token, body) => ({
  httpMethod: method,
  headers: token ? { authorization: `Bearer ${token}` } : {},
  body: body === undefined ? undefined : JSON.stringify(body),
});
let pass = 0, fail = 0;
const check = (name, cond, extra='') => { console.log(`${cond?'PASS':'FAIL'}  ${name}${extra?' — '+extra:''}`); cond?pass++:fail++; };

async function main() {
  // 3) Regular user cannot access
  let r = await handler(ev('GET', writerTok));
  check('3. approved writer GET -> 401', r.statusCode === 401, `got ${r.statusCode}`);
  r = await handler(ev('GET', readerTok));
  check('3. reader GET -> 401', r.statusCode === 401, `got ${r.statusCode}`);
  r = await handler(ev('POST', writerTok, { action: 'create', title: 'sneak' }));
  check('3. writer create -> 401', r.statusCode === 401, `got ${r.statusCode}`);

  // 4) Unauthenticated / forged token cannot access
  r = await handler(ev('GET', null));
  check('4. no token GET -> 401', r.statusCode === 401, `got ${r.statusCode}`);
  r = await handler(ev('GET', forgedTok));
  check('4. forged token GET -> 401', r.statusCode === 401, `got ${r.statusCode}`);
  r = await handler(ev('POST', null, { action: 'create', title: 'sneak2' }));
  check('4. no token create -> 401', r.statusCode === 401, `got ${r.statusCode}`);

  // 1) Admin create/view/edit
  r = await handler(ev('POST', adminTok, { action: 'create', title: 'Secret Journal', body: '<p>private thought</p>', folder: 'Personal Journal', tags: ['night'] }));
  check('1. admin create -> 201', r.statusCode === 201, `got ${r.statusCode}`);
  const note = JSON.parse(r.body).note;
  check('1. created note fields', !!note && note.id && note.rev === 1 && note.folder === 'Personal Journal');

  r = await handler(ev('GET', adminTok));
  const listed = JSON.parse(r.body);
  check('1. admin list -> 200 + folders seeded', r.statusCode === 200 && listed.folders.length === 7 && listed.notes.some(n => n.id === note.id));

  r = await handler(ev('POST', adminTok, { action: 'update', id: note.id, rev: note.rev, title: 'Secret Journal v2', body: '<p>edited</p>' }));
  const edited = JSON.parse(r.body).note;
  check('1. admin update (correct rev) -> 200, rev bumps', r.statusCode === 200 && edited.title === 'Secret Journal v2' && edited.rev === 2, `got ${r.statusCode} rev=${edited.rev}`);

  // 7) Concurrent edit conflict (stale rev)
  r = await handler(ev('POST', adminTok, { action: 'update', id: note.id, rev: 1, title: 'stale overwrite' }));
  check('7. stale rev update -> 409 Conflict', r.statusCode === 409, `got ${r.statusCode}`);

  // 2) Archive + delete
  r = await handler(ev('POST', adminTok, { action: 'setFlags', id: note.id, archived: true, pinned: true }));
  const flagged = JSON.parse(r.body).note;
  check('2. admin pin+archive -> 200', r.statusCode === 200 && flagged.archived === true && flagged.pinned === true);
  r = await handler(ev('POST', adminTok, { action: 'setFlags', id: note.id, archived: false }));
  check('2. admin restore -> 200', JSON.parse(r.body).note.archived === false);

  // 5) Notes never in public API: public db.js reads a DIFFERENT blob key;
  //    seed the public db record and prove notes titles/bodies absent.
  blobs.set('db', JSON.stringify({ posts: [{ id: 1, title: 'Public Post', body: 'hello' }], eng: {}, users: [], homepage: null }));
  const pub = await publicDb({ httpMethod: 'GET', headers: {} });
  check('5. public db.js has no notes key', pub.statusCode === 200 && !('notes' in JSON.parse(pub.body)));
  check('5. public response lacks note title/body', !pub.body.includes('Secret Journal') && !pub.body.includes('private thought'));

  // Folder delete moves notes (never deletes them)
  r = await handler(ev('POST', adminTok, { action: 'folderDelete', id: listed.folders.find(f => f.name === 'Personal Journal').id, moveTo: 'Uncategorized' }));
  const afterDel = JSON.parse(r.body);
  check('folderDelete moves notes to Uncategorized', r.statusCode === 200 && afterDel.notes.find(n => n.id === note.id)?.folder === 'Uncategorized');

  r = await handler(ev('POST', adminTok, { action: 'remove', id: note.id }));
  check('2. admin delete -> 200', r.statusCode === 200 && JSON.parse(r.body).ok === true);
  r = await handler(ev('GET', adminTok));
  check('2. note gone after delete', !JSON.parse(r.body).notes.some(n => n.id === note.id));

  // 6) Autosave-survives-refresh is a client persistence behavior (localStorage
  //    recovery draft + server rev) — covered in UI test below, not here.
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
