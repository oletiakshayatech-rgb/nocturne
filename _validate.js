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
    .replace(/expression\s*\(/gi, '(')
    // Neutralise non-raster data: image sources (e.g. SVG) in bodies,
    // while preserving http(s), relative and raster data: images.
    .replace(/(src\s*=\s*")data:image\/(?!png|jpe?g|webp|gif)[^"]*"/gi, '$1#')
    .replace(/(src\s*=\s*')data:image\/(?!png|jpe?g|webp|gif)[^']*'/gi, "$1#");
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/* Image/media URLs only: http(s), root-relative, or raster data: URLs.
   SVG data URLs are rejected (they can carry script).
   The default cap is 2M chars (~1.5MB decoded): the editor sends
   800px JPEG thumbnails that routinely exceed 400KB, and the old cap
   silently nulled real pictures. Oversized payloads are still
   rejected rather than stored unbounded. */
function safeImageUrl(v, maxLen = 2000000) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > maxLen) return null;
  if (/^https?:\/\//i.test(s) || /^\/(?!\/)/.test(s)) return s;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(s)) return s;
  return null;
}

module.exports = { isValidEmail, sanitizeText, sanitizeHtml, isPlainObject, safeImageUrl };
