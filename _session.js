/* ══════════════════════════════════════════════════════════════
   Shared HTTP session + security helpers (Phase 2/3 hardening).

   Two credential types are accepted, cookie first:
   1. Server-managed session cookie `nct_session` (Remember Me).
      The cookie carries an opaque random ID; only its SHA-256 hash
      is stored server-side (`sessions-db` blob key), so a leaked
      database does not leak usable session IDs. Sessions can be
      revoked (logout, admin deny, role change) and expire.
   2. Legacy HMAC bearer tokens (existing behaviour, unchanged) —
      kept so nobody is logged out unexpectedly during migration.

   In BOTH cases the account's current status/role is rechecked
   against the user DB on every request whenever a user record
   exists — a token issued before a deny/downgrade stops working
   immediately (the token claim is only trusted for accounts with
   no DB record, which existing test fixtures rely on).

   Cookie-authenticated mutations are CSRF-checked via Origin /
   Sec-Fetch-Site (bearer requests are exempt: browsers cannot be
   tricked into attaching a custom Authorization header cross-site).
   ══════════════════════════════════════════════════════════════ */
const crypto = require('crypto');
const { verifyToken, getBearerToken } = require('./_auth');
const { readDb } = require('./_store');

const SESSIONS_KEY = 'sessions-db';
const RATE_KEY = 'auth-rate-db';
const COOKIE_NAME = 'nct_session';
const REMEMBER_DAYS = 30;
const ADMIN_REMEMBER_DAYS = 7;      // stricter control for admin sessions
const SESSION_HOURS = 12;           // non-persistent (browser-session) validity

function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function newSessionId() { return crypto.randomBytes(32).toString('hex'); }

/* ── CORS: reflect only allowlisted (or same-host) origins ── */
function corsHeaders(event) {
  const h = { 'Content-Type': 'application/json', 'Vary': 'Origin' };
  const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || '';
  if (!origin) return h;
  const allowed = String(process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  let sameHost = false;
  try {
    const host = (event.headers && (event.headers.host || event.headers.Host)) || '';
    sameHost = host && new URL(origin).host === host;
  } catch (e) { /* malformed origin — never reflect */ }
  if (sameHost || allowed.indexOf(origin) !== -1) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Credentials'] = 'true';
    h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
  }
  return h;
}

/* Per-request json() factory bound to corsHeaders(event). */
function makeJson(event) {
  const base = corsHeaders(event);
  return (statusCode, body, extra) => ({
    statusCode,
    headers: { ...base, ...(extra || {}) },
    body: JSON.stringify(body),
  });
}

/* ── Session store (sessions-db: array of session records) ── */
async function readSessions(store) {
  let raw; try { raw = await store.get(SESSIONS_KEY); } catch (e) { return []; }
  if (!raw) return [];
  try { const p = JSON.parse(raw); const arr = Array.isArray(p) ? p : p.records; return Array.isArray(arr) ? arr : []; } catch (e) { return []; }
}
async function writeSessions(store, sessions) {
  await store.set(SESSIONS_KEY, JSON.stringify({ records: sessions.slice(-2000) }));
}

/* Create a session; returns { id, record } — id goes in the cookie only. */
async function createSession(store, user, remember) {
  const id = newSessionId();
  const now = Date.now();
  const isAdmin = user.role === 'admin';
  const ttlMs = remember
    ? (isAdmin ? ADMIN_REMEMBER_DAYS : REMEMBER_DAYS) * 24 * 60 * 60 * 1000
    : SESSION_HOURS * 60 * 60 * 1000;
  const record = {
    idHash: sha256(id),
    sub: user.email,
    role: user.role,
    name: user.name || '',
    remember: !!remember,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
    revoked: false,
    lastSeenAt: new Date(now).toISOString(),
  };
  const sessions = await readSessions(store);
  sessions.push(record);
  await writeSessions(store, sessions);
  return { id, record };
}

async function revokeSessionById(store, sessionId) {
  if (!sessionId) return;
  const hash = sha256(sessionId);
  const sessions = await readSessions(store);
  let changed = false;
  sessions.forEach(s => { if (s.idHash === hash && !s.revoked) { s.revoked = true; changed = true; } });
  if (changed) await writeSessions(store, sessions);
}

async function revokeSessionsForUser(store, email) {
  const target = String(email || '').toLowerCase();
  const sessions = await readSessions(store);
  let changed = false;
  sessions.forEach(s => { if (String(s.sub).toLowerCase() === target && !s.revoked) { s.revoked = true; changed = true; } });
  if (changed) await writeSessions(store, sessions);
}

function parseCookies(event) {
  const raw = (event.headers && (event.headers.cookie || event.headers.Cookie)) || '';
  const out = {};
  String(raw).split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  });
  return out;
}
function getCookieSessionId(event) { return parseCookies(event)[COOKIE_NAME] || null; }

/* Derive authoritative role/status from a DB user record.
   Returns null when the account must not authenticate at all. */
function roleFromUserRecord(user) {
  if (!user) return null;
  if (user.role === 'admin' && user.status !== 'denied') return 'admin';
  if (user.status === 'approved') return 'approved';
  if (user.status === 'pending' || user.status === 'denied') return null;
  return 'reader';
}

/* Resolve the caller for a request: cookie session first, then bearer.
   Returns { sub, role, name, via, sessionId? } or null. */
async function resolveCaller(event, store) {
  const headers = event.headers || {};
  const sessionId = getCookieSessionId(event);

  if (sessionId) {
    const hash = sha256(sessionId);
    const sessions = await readSessions(store);
    const sess = sessions.find(s => s.idHash === hash);
    /* An explicit cookie that is unknown/revoked/expired must NOT fall
       through to bearer (prevents mixing a dead persistent session
       with a stray token). */
    if (!sess || sess.revoked || Date.now() > Date.parse(sess.expiresAt)) return null;
    let user = null;
    try { user = (await readDb(store)).users.find(u => u.email === sess.sub) || null; } catch (e) { /* fall back to session claim */ }
    let role = sess.role;
    if (user) {
      role = roleFromUserRecord(user);
      if (!role) return null; // denied/pending since the session was issued
    }
    sess.lastSeenAt = new Date().toISOString();
    await writeSessions(store, sessions).catch(() => {});
    return { sub: sess.sub, role, name: (user && user.name) || sess.name || '', via: 'cookie', sessionId };
  }

  const token = getBearerToken(event);
  const payload = token ? verifyToken(token) : null;
  if (!payload) return null;
  /* Role recheck for bearer tokens too: if the account exists in the
     DB, its current status wins over the (possibly stale) claim. */
  try {
    const user = (await readDb(store)).users.find(u => u.email === payload.sub) || null;
    if (user) {
      const role = roleFromUserRecord(user);
      if (!role) return null;
      return { sub: payload.sub, role, name: user.name || payload.name || '', via: 'bearer' };
    }
  } catch (e) { /* DB unreadable — keep the signed claim */ }
  return { sub: payload.sub, role: payload.role, name: payload.name || '', via: 'bearer' };
}

async function requireAdminCaller(event, store) {
  const caller = await resolveCaller(event, store);
  return caller && caller.role === 'admin' ? caller : null;
}
async function requireWriterCaller(event, store) {
  const caller = await resolveCaller(event, store);
  return caller && (caller.role === 'admin' || caller.role === 'approved') ? caller : null;
}

/* CSRF guard for cookie-authenticated mutations. Bearer requests are
   exempt (custom headers cannot be forged cross-site by a browser). */
function csrfBlocked(event, caller) {
  if (!caller || caller.via !== 'cookie') return false;
  if (!/^(POST|PUT|PATCH|DELETE)$/i.test(event.httpMethod || '')) return false;
  const headers = event.headers || {};
  const origin = headers.origin || headers.Origin || '';
  if (origin) {
    try {
      const host = headers.host || headers.Host || '';
      if (host && new URL(origin).host !== host) return true;
      if (!host) return true; // Origin present but unverifiable — block
    } catch (e) { return true; }
    return false;
  }
  const fetchSite = headers['sec-fetch-site'] || headers['Sec-Fetch-Site'] || '';
  if (/^cross-site$/i.test(fetchSite)) return true;
  return false;
}

/* ── Cookie builders ── */
function wantsSecure(event) {
  const headers = event.headers || {};
  const proto = headers['x-forwarded-proto'] || headers['X-Forwarded-Proto'] || '';
  if (/^https/i.test(proto)) return true;
  const host = headers.host || headers.Host || '';
  if (/^(localhost|127\.0\.0\.1)(:|$)/.test(host)) return false;
  return true; // production hosts are HTTPS on Netlify
}
function sessionCookie(event, id, record) {
  const parts = [`${COOKIE_NAME}=${id}`, 'HttpOnly', 'Path=/', 'SameSite=Lax'];
  if (wantsSecure(event)) parts.push('Secure');
  if (record && record.remember) {
    const maxAge = Math.max(0, Math.floor((Date.parse(record.expiresAt) - Date.now()) / 1000));
    if (maxAge > 0) parts.push(`Max-Age=${maxAge}`);
  }
  return parts.join('; ');
}
function clearSessionCookie(event) {
  const parts = [`${COOKIE_NAME}=`, 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=0'];
  if (wantsSecure(event)) parts.push('Secure');
  return parts.join('; ');
}

/* ── Best-effort rate limiting (per email/IP counters in a blob) ── */
async function readRate(store) {
  let raw; try { raw = await store.get(RATE_KEY); } catch (e) { return {}; }
  if (!raw) return {};
  try { const p = JSON.parse(raw); return (p && typeof p === 'object' && !Array.isArray(p)) ? p : {}; } catch (e) { return {}; }
}
async function writeRate(store, rate) { await store.set(RATE_KEY, JSON.stringify(rate)); }
function clientIp(event) {
  const headers = event.headers || {};
  const fwd = headers['x-forwarded-for'] || headers['X-Forwarded-For'] || '';
  return String(fwd).split(',')[0].trim() || headers['client-ip'] || 'unknown';
}
/* Returns true when the action is allowed. Counts every hit. */
async function rateAllow(store, key, limit, windowMs) {
  const rate = await readRate(store);
  const now = Date.now();
  const entry = rate[key];
  if (!entry || now - entry.start > windowMs) {
    rate[key] = { start: now, count: 1 };
    await writeRate(store, rate).catch(() => {});
    return true;
  }
  entry.count += 1;
  await writeRate(store, rate).catch(() => {});
  return entry.count <= limit;
}
async function rateReset(store, key) {
  const rate = await readRate(store);
  if (rate[key]) { delete rate[key]; await writeRate(store, rate).catch(() => {}); }
}

module.exports = {
  COOKIE_NAME, REMEMBER_DAYS, ADMIN_REMEMBER_DAYS, SESSION_HOURS,
  makeJson, corsHeaders, csrfBlocked, resolveCaller,
  requireAdminCaller, requireWriterCaller,
  createSession, revokeSessionById, revokeSessionsForUser,
  getCookieSessionId, sessionCookie, clearSessionCookie,
  roleFromUserRecord, sha256,
  rateAllow, rateReset, clientIp,
};
