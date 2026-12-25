/* ══════════════════════════════════════════════════════════════
   PRIVATE — Admin Personal Notes. ADMINISTRATOR ONLY.

   Separate logical collection: stored under its own blob key
   ('notes-db') in the same Netlify Blobs store, NEVER inside the
   public `db` record read by db.js. Public endpoints (db.js,
   save.js engagement, admin.js users) cannot see this data.

   EVERY operation re-verifies the signed session token server-side
   and requires role === 'admin'. Browser-supplied role/user claims
   are ignored; only the HMAC-signed token payload counts.

   GET  (admin)  -> { notes:[...], folders:[...] }   (no body needed)
   POST { action, ... } body.action one of:
     create        { title?, body?, folder?, tags? }        -> { note }
     update        { id, rev, title?, body?, folder?, tags? }-> { note } | 409 { error:'Conflict', note }
     setFlags      { id, pinned?, favourite?, archived? }   -> { note }
     remove        { id }                                   -> { ok:true }
     folderCreate  { name }                                 -> { folders }
     folderRename  { id, name }                             -> { folders }
     folderDelete  { id, moveTo }                           -> { folders, notes } (notes moved, never deleted)
   rev = optimistic-concurrency revision. `update` must send the
   rev it last saw; a mismatch returns 409 instead of overwriting.
   ══════════════════════════════════════════════════════════════ */
const crypto = require('crypto');
const { getDbStore } = require('./_store');
const { verifyToken, getBearerToken } = require('./_auth');
const { sanitizeText, sanitizeHtml } = require('./_validate');

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json',
};
const NOTES_KEY = 'notes-db';
const DEFAULT_FOLDERS = ['Personal Journal','Ideas & Inspiration','Website Planning','Research','To-Do & Reminders','Writing Drafts','Uncategorized'];
const UNCATEGORIZED = 'Uncategorized';

function json(statusCode, body) { return { statusCode, headers: HEADERS, body: JSON.stringify(body) }; }

function requireAdmin(event) {
  const token = getBearerToken(event);
  const payload = token ? verifyToken(token) : null;
  if (!payload || payload.role !== 'admin') return null;
  return payload;
}

function newId() { return Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex'); }

function defaultState() {
  return {
    folders: DEFAULT_FOLDERS.map((name, i) => ({ id: 'folder-' + (i + 1) + '-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name })),
    notes: [],
  };
}

async function readNotes(store) {
  let raw;
  try { raw = await store.get(NOTES_KEY); } catch (e) { throw new Error('Failed to read notes: ' + e.message); }
  if (!raw) return defaultState();
  try {
    const p = JSON.parse(raw);
    const folders = Array.isArray(p.folders) && p.folders.length ? p.folders : defaultState().folders;
    return { folders, notes: Array.isArray(p.notes) ? p.notes : [] };
  } catch (e) { return defaultState(); }
}

async function writeNotes(store, state) {
  await store.set(NOTES_KEY, JSON.stringify({ folders: state.folders, notes: state.notes }));
  return state;
}

function cleanTags(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const t of v) {
    const s = sanitizeText(t, 40);
    if (s && out.indexOf(s) === -1) out.push(s);
    if (out.length >= 12) break;
  }
  return out;
}

function cleanNoteFields(body, base) {
  const n = base || {};
  if ('title' in body) n.title = sanitizeText(body.title, 200);
  if ('body' in body) n.body = sanitizeHtml(String(body.body == null ? '' : body.body)).slice(0, 200000);
  if ('tags' in body) n.tags = cleanTags(body.tags);
  if ('folder' in body) n.folder = sanitizeText(body.folder, 80);
  return n;
}

function normFolderName(name, folders) {
  const clean = sanitizeText(name, 80);
  if (!clean) return null;
  if (folders.some(f => f.name.toLowerCase() === clean.toLowerCase())) return null;
  return clean;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers: HEADERS, body: '' };

  // ── Authorization FIRST, for every method/action ──
  const admin = requireAdmin(event);
  if (!admin) return json(401, { error: 'Unauthorized — admin only' });

  let store;
  try { store = getDbStore(event); } catch (e) { console.error('notes config:', e.message); return json(500, { error: 'Server misconfigured' }); }

  try {
    if (event.httpMethod === 'GET') {
      const state = await readNotes(store);
      return json(200, { notes: state.notes, folders: state.folders });
    }
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

    let body;
    try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Invalid JSON' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'Invalid request body' });

    const state = await readNotes(store);
    const now = new Date().toISOString();
    const action = body.action;

    if (action === 'create') {
      const note = cleanNoteFields(body, {
        id: newId(), title: '', body: '', folder: UNCATEGORIZED, tags: [],
        pinned: false, favourite: false, archived: false,
        createdAt: now, updatedAt: now, rev: 1,
      });
      if (!state.folders.some(f => f.name === note.folder)) note.folder = UNCATEGORIZED;
      state.notes.push(note);
      await writeNotes(store, state);
      return json(201, { ok: true, note });
    }

    if (action === 'update') {
      const idx = state.notes.findIndex(n => String(n.id) === String(body.id));
      if (idx === -1) return json(404, { error: 'Note not found' });
      const note = state.notes[idx];
      if (Number(body.rev) !== Number(note.rev)) {
        return json(409, { error: 'Conflict — this note changed elsewhere. Reload to see the latest version.', note });
      }
      cleanNoteFields(body, note);
      if (note.folder && !state.folders.some(f => f.name === note.folder)) note.folder = UNCATEGORIZED;
      note.rev = Number(note.rev) + 1;
      note.updatedAt = now;
      await writeNotes(store, state);
      return json(200, { ok: true, note });
    }

    if (action === 'setFlags') {
      const idx = state.notes.findIndex(n => String(n.id) === String(body.id));
      if (idx === -1) return json(404, { error: 'Note not found' });
      const note = state.notes[idx];
      if ('pinned' in body) note.pinned = !!body.pinned;
      if ('favourite' in body) note.favourite = !!body.favourite;
      if ('archived' in body) note.archived = !!body.archived;
      note.rev = Number(note.rev) + 1;
      note.updatedAt = now;
      await writeNotes(store, state);
      return json(200, { ok: true, note });
    }

    if (action === 'remove') {
      const before = state.notes.length;
      state.notes = state.notes.filter(n => String(n.id) !== String(body.id));
      if (state.notes.length === before) return json(404, { error: 'Note not found' });
      await writeNotes(store, state);
      return json(200, { ok: true });
    }

    if (action === 'folderCreate') {
      const name = normFolderName(body.name, state.folders);
      if (!name) return json(400, { error: 'Folder name is empty or already exists' });
      state.folders.push({ id: newId(), name });
      await writeNotes(store, state);
      return json(201, { ok: true, folders: state.folders });
    }

    if (action === 'folderRename') {
      const f = state.folders.find(x => String(x.id) === String(body.id));
      if (!f) return json(404, { error: 'Folder not found' });
      const oldName = f.name;
      const name = normFolderName(body.name, state.folders.filter(x => x !== f));
      if (!name) return json(400, { error: 'Folder name is empty or already exists' });
      f.name = name;
      state.notes.forEach(n => { if (n.folder === oldName) n.folder = name; });
      await writeNotes(store, state);
      return json(200, { ok: true, folders: state.folders, notes: state.notes });
    }

    if (action === 'folderDelete') {
      const f = state.folders.find(x => String(x.id) === String(body.id));
      if (!f) return json(404, { error: 'Folder not found' });
      if (f.name === UNCATEGORIZED) return json(400, { error: 'Uncategorized cannot be deleted' });
      // Notes are NEVER deleted with a folder: caller must pick a destination.
      const dest = sanitizeText(body.moveTo, 80) || UNCATEGORIZED;
      if (!state.folders.some(x => x.name === dest)) return json(400, { error: 'Choose a valid destination folder' });
      state.notes.forEach(n => { if (n.folder === f.name) n.folder = dest; });
      state.folders = state.folders.filter(x => x !== f);
      await writeNotes(store, state);
      return json(200, { ok: true, folders: state.folders, notes: state.notes });
    }

    return json(400, { error: 'Unknown action' });
  } catch (e) {
    console.error('notes function error:', e.message);
    return json(500, { error: 'Internal server error' });
  }
};

module.exports._defaults = DEFAULT_FOLDERS;
