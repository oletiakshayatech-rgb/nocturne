/* ══════════════════════════════════════════════════════════════
   Shared validation / sanitization helpers.
══════════════════════════════════════════════════════════════ */

function isValidEmail(email) {
  return typeof email === 'string' &&
    email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/* Strips angle brackets from plain-text fields (names, tags, titles, etc.)
   and trims to a max length. Not for HTML content — see sanitizeHtml(). */
function sanitizeText(s, maxLen = 300) {
  return String(s == null ? '' : s).replace(/[<>]/g, '').trim().slice(0, maxLen);
}

/* Strips script/style/iframe/svg/math tags, inline event handlers
   (quoted AND unquoted — onerror=alert(1) must not survive), javascript:
   URIs, and dangerous URL schemes from rich-text post bodies produced
   by the editor, while leaving normal formatting/images/links/tables
   intact. Server-side mirror of the client paste pipeline. */
function sanitizeHtml(html) {
  return String(html == null ? '' : html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<math[\s\S]*?<\/math>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[\s\S]*?>/gi, '')
    .replace(/<(script|iframe|style|svg|math|object|embed|form|link|meta|base|video|audio|source)\b[^>]*>/gi, '')
    .replace(/\son\w+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son\w+\s*=\s*'[^']*'/gi, '')
    .replace(/\son\w+\s*=\s*[^\s>]+/gi, '')
    .replace(/\son\w+\s*=/gi, '')
    .replace(/(href|src)\s*=\s*"\s*javascript:[^"]*"/gi, '$1="#"')
    .replace(/(href|src)\s*=\s*'\s*javascript:[^']*'/gi, "$1='#'")
    .replace(/(href|src)\s*=\s*javascript:[^\s>]*/gi, '$1=#')
    .replace(/(href|src)\s*=\s*"\s*(data\s*:\s*text\/html|vbscript:)[^"]*"/gi, '$1="#"')
    .replace(/javascript\s*:/gi, '')
    .replace(/expression\s*\(/gi, '(');
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

module.exports = { isValidEmail, sanitizeText, sanitizeHtml, isPlainObject };
