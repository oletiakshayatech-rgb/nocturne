/* ══════════════════════════════════════════════════════════════
   PRIVATE endpoint — login, signup, and user management.

   GET  (Authorization: Bearer <admin token>)
        -> { users: [...] }   (never includes password hashes)

   POST { action: 'login',   email, password }
   POST { action: 'signup',  name, email, password }
   POST { action: 'approve', email }              [admin token required]
   POST { action: 'deny',    email }              [admin token required]
   POST { action: 'toggle',  email, grant }       [admin token required]

   Users (with password hashes) are stored server-side only and are
   never returned to any client, admin included — publicUser() strips
   the hash before anything goes out over the wire.
══════════════════════════════════════════════════════════════ */
const { getDbStore, readDb, writeDb } = require('./_store');
const { signToken, hashPassword, verifyPassword } = require('./_auth');
const { isValidEmail, sanitizeText } = require('./_validate');
const {
  makeJson, resolveCaller, requireAdminCaller, csrfBlocked,
  createSession, revokeSessionById, revokeSessionsForUser,
  getCookieSessionId, sessionCookie, clearSessionCookie,
  rateAllow, rateReset, clientIp,
} = require('./_session');

const ADMIN_EMAIL = 'oletiakshayablog@gmail.com';
const LOGIN_LIMIT = 10, LOGIN_WINDOW_MS = 10 * 60 * 1000;   // per email + per IP
const SIGNUP_LIMIT = 5, SIGNUP_WINDOW_MS = 60 * 60 * 1000;  // per IP

function publicUser(u) {
  return {
    email: u.email,
    name: u.name,
    status: u.status,
    createdAt: u.createdAt || null,
  };
}

/* Kept as a thin sync-shaped wrapper name for call sites below;
   the real check is async (session + DB role recheck). */
async function requireAdmin(event, store) {
  return requireAdminCaller(event, store);
}

/* Issue a session for a verified user and build the login response.
   A bearer token is still returned for same-tab use (existing flow);
   the cookie is the durable credential when Remember Me is on, and a
   browser-session cookie (no Max-Age) when it is off. */
async function issueLogin(event, store, json, user, extra) {
  const remember = !!(extra && extra.remember);
  const { id, record } = await createSession(store, user, remember);
  const token = signToken({ sub: user.email, role: user.role, name: user.name });
  return json(200, {
    ok: true, token, role: user.role, name: user.name, email: user.email,
    remember, sessionExpiresAt: record.expiresAt,
    bootstrapped: !!(extra && extra.bootstrapped),
  }, { 'Set-Cookie': sessionCookie(event, id, record) });
}

exports.handler = async (event) => {
  const json = makeJson(event);
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: json(200, {}).headers, body: '' };
  }

  let store;
  try {
    store = getDbStore();
  } catch (e) {
    console.error('admin function config error:', e.message);
    return json(500, { error: 'Server misconfigured' });
  }

  try {
    /* ── GET: current caller (session restore) + admin user list ──
       Session restore needs {email,name,role}; the admin dashboard
       expects {users:[...]}. Both are returned; `users` is present
       only for admins (non-admins get their own identity only). */
    if (event.httpMethod === 'GET') {
      const caller = await resolveCaller(event, store);
      if (!caller) return json(401, { error: 'Unauthorized' });
      const payload = { ok: true, email: caller.sub, name: caller.name, role: caller.role, via: caller.via };
      if (caller.role === 'admin') {
        const db = await readDb(store);
        payload.users = db.users.map(publicUser);
      }
      return json(200, payload);
    }

    if (event.httpMethod !== 'POST') {
      return json(405, { error: 'Method not allowed' });
    }

    let body;
    try {
      body = JSON.parse(event.body || '{}');
    } catch (e) {
      return json(400, { error: 'Invalid JSON' });
    }
    if (typeof body !== 'object' || body === null) {
      return json(400, { error: 'Invalid request body' });
    }

    const action = body.action;

    /* ── LOGOUT: revoke the cookie session server-side + clear it ── */
    if (action === 'logout') {
      const caller = await resolveCaller(event, store);
      if (caller && csrfBlocked(event, caller)) return json(403, { error: 'Forbidden' });
      await revokeSessionById(store, getCookieSessionId(event));
      return json(200, { ok: true }, { 'Set-Cookie': clearSessionCookie(event) });
    }

    /* ── LOGIN ── */
    if (action === 'login') {
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const remember = body.remember === true;

      if (!isValidEmail(email) || !password) {
        return json(400, { error: 'Email and password are required.' });
      }

      /* Rate limiting: per-email and per-IP counters (best-effort on
         serverless — slows credential stuffing, not a hard guarantee). */
      const ip = clientIp(event);
      const byEmail = await rateAllow(store, 'login:e:' + email, LOGIN_LIMIT, LOGIN_WINDOW_MS);
      const byIp = await rateAllow(store, 'login:i:' + ip, LOGIN_LIMIT * 4, LOGIN_WINDOW_MS);
      if (!byEmail || !byIp) {
        return json(429, { error: 'Too many sign-in attempts. Please wait a few minutes and try again.' });
      }

      const db = await readDb(store);

      if (email === ADMIN_EMAIL) {
        const adminUser = db.users.find(u => u.email === ADMIN_EMAIL && u.role === 'admin');

        if (!adminUser) {
          // First-ever admin sign-in bootstraps the admin password
          // server-side (replaces the old per-browser localStorage
          // "claim" — this now works consistently from any device).
          if (password.length < 10) {
            return json(400, { error: 'First sign-in: choose an admin password (10+ characters).' });
          }
          const created = {
            email: ADMIN_EMAIL,
            name: 'Akshaya',
            role: 'admin',
            status: 'approved',
            hash: hashPassword(password),
            createdAt: new Date().toISOString(),
          };
          db.users.push(created);
          await writeDb(store, db);
          await rateReset(store, 'login:e:' + email);
          return issueLogin(event, store, json, { email: ADMIN_EMAIL, role: 'admin', name: created.name }, { remember, bootstrapped: true });
        }

        if (!verifyPassword(password, adminUser.hash)) {
          return json(401, { error: 'Incorrect email or password.' });
        }
        await rateReset(store, 'login:e:' + email);
        return issueLogin(event, store, json, { email: ADMIN_EMAIL, role: 'admin', name: adminUser.name }, { remember });
      }

      const user = db.users.find(u => u.email === email);
      if (!user || !verifyPassword(password, user.hash)) {
        return json(401, { error: 'Incorrect email or password.' });
      }
      if (user.status === 'pending') {
        return json(403, { error: 'Your account is awaiting admin approval.' });
      }
      if (user.status === 'denied') {
        return json(403, { error: 'Sign in not available.' });
      }

      const role = user.status === 'approved' ? 'approved' : 'reader';
      await rateReset(store, 'login:e:' + email);
      return issueLogin(event, store, json, { email: user.email, role, name: user.name }, { remember });
    }

    /* ── SIGNUP (rate-limited per IP) ── */
    if (action === 'signup') {
      const ip = clientIp(event);
      if (!(await rateAllow(store, 'signup:i:' + ip, SIGNUP_LIMIT, SIGNUP_WINDOW_MS))) {
        return json(429, { error: 'Too many sign-up attempts. Please try again later.' });
      }
      const name = sanitizeText(body.name, 100);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!name) return json(400, { error: 'Enter your name.' });
      if (!isValidEmail(email)) return json(400, { error: 'Enter a valid email.' });
      if (password.length < 8) return json(400, { error: 'Password must be at least 8 characters.' });
      if (email === ADMIN_EMAIL) return json(400, { error: 'That email is reserved.' });

      const db = await readDb(store);
      if (db.users.find(u => u.email === email)) {
        return json(409, { error: 'An account with that email already exists.' });
      }

      db.users.push({
        email,
        name,
        hash: hashPassword(password),
        status: 'pending',
        role: 'writer',
        createdAt: new Date().toISOString(),
      });
      await writeDb(store, db);

      return json(201, { ok: true });
    }

    /* ── APPROVE / DENY / TOGGLE (admin only) ── */
    if (action === 'approve' || action === 'deny' || action === 'toggle') {
      const admin = await requireAdmin(event, store);
      if (!admin) return json(401, { error: 'Unauthorized' });
      if (csrfBlocked(event, admin)) return json(403, { error: 'Forbidden' });

      const email = String(body.email || '').trim().toLowerCase();
      if (!isValidEmail(email)) return json(400, { error: 'Invalid email' });

      const db = await readDb(store);
      const user = db.users.find(u => u.email === email);
      if (!user) return json(404, { error: 'User not found' });

      if (action === 'approve') user.status = 'approved';
      else if (action === 'deny') user.status = 'denied';
      else if (action === 'toggle') user.status = body.grant ? 'approved' : 'denied';

      await writeDb(store, db);
      /* Denying/revoking kills that user's cookie sessions immediately;
         bearer tokens are neutralised by the DB role recheck. */
      if (user.status !== 'approved') await revokeSessionsForUser(store, user.email);
      return json(200, { ok: true, status: user.status });
    }

    return json(400, { error: 'Unknown action' });
  } catch (e) {
    console.error('admin function error:', e.message);
    // Surface the *category* of failure (never secrets/values) so a
    // misconfiguration is diagnosable from the sign-in screen itself.
    const msg = String((e && e.message) || '');
    if (/ADMIN_KEY/i.test(msg)) return json(500, { error: 'Server misconfigured (ADMIN_KEY missing in Netlify env vars).' });
    if (/NCT_SITE_ID|NETLIFY_BLOBS_TOKEN/i.test(msg)) return json(500, { error: 'Server misconfigured (blob store env vars missing).' });
    if (/Failed to read database/i.test(msg)) return json(500, { error: 'Could not read the database — check Netlify function logs for admin.' });
    return json(500, { error: 'Internal server error — see Netlify function logs (admin) for the exact cause.' });
  }
};
