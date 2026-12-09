// ── Shared security helpers ───────────────────────────────
const crypto = require('crypto');
const { AuthAttempt } = require('../db/securityModels');

// ── HTML escaping (server-rendered invoice / payout pages) ──
function escHtml(s) {
  return String(s ?? '').replace(/[&<>"'`]/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;',
  }[c]));
}

// Escapes every string inside a lean Mongo doc (recursing into populated
// sub-docs and arrays) so a template can interpolate any field safely.
// ObjectIds, Dates and numbers pass through untouched.
function escDeep(v) {
  if (typeof v === 'string') return escHtml(v);
  if (Array.isArray(v)) return v.map(escDeep);
  if (v && typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const out = {};
    for (const k of Object.keys(v)) out[k] = escDeep(v[k]);
    return out;
  }
  return v;
}

// Strict CSP for the server-rendered HTML documents: the ONLY script allowed
// is the Print button's onclick="window.print()" (pinned by hash), so even if
// some field slipped past escaping, injected script could not run.
const DOC_CSP = "default-src 'none'; script-src 'unsafe-hashes' 'sha256-MguIPR6qNR8D3B+eAlK+bIRTZe8t3wkOY4B/56Me9FU='; " +
  "style-src 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src https://fonts.gstatic.com data:; img-src * data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

function setDocHeaders(res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', DOC_CSP);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

// ── Constant-time compare for signatures / secrets ─────────
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (x.length !== y.length || !x.length) return false;
  return crypto.timingSafeEqual(x, y);
}

// ── Signed public document links (/invoice/:id?k=…, /payout/:id?k=…) ──
// Booking IDs alone are guessable (Mongo ObjectIds are time-ordered), so the
// public pages also need this per-booking key that only the server can mint.
function docSecret() {
  const s = process.env.DOC_LINK_SECRET || process.env.JWT_SECRET;
  if (!s) throw new Error('DOC_LINK_SECRET / JWT_SECRET not configured');
  return s;
}
function docKey(kind, id) {
  return crypto.createHmac('sha256', docSecret()).update(`${kind}:${String(id)}`).digest('hex').slice(0, 32);
}
function verifyDocKey(kind, id, key) {
  return safeEqual(docKey(kind, id), key);
}

// ── Strip Mongo operators / prototype keys from user input ─────
// Blocks NoSQL operator injection ({"phone":{"$ne":null}}) and prototype
// pollution (__proto__, constructor, prototype) on every request.
const BAD_KEY = k => k.startsWith('$') || k.includes('.') || k === '__proto__' || k === 'constructor' || k === 'prototype';
function scrub(v, depth = 0) {
  if (depth > 20 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) { v.forEach((x, i) => { v[i] = scrub(x, depth + 1); }); return v; }
  for (const k of Object.keys(v)) {
    if (BAD_KEY(k)) delete v[k];
    else v[k] = scrub(v[k], depth + 1);
  }
  return v;
}
function sanitizeInput(req, _res, next) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) scrub(req.body);
  if (req.query) scrub(req.query);
  if (req.params) scrub(req.params);
  next();
}

// ── Brute-force lockout (Mongo-backed, survives restarts) ──────
// isLocked(key) → seconds left (0 = free). recordFail bumps the counter and
// locks once `max` failures land inside `windowMs`. clearFails on success.
async function isLocked(key) {
  const row = await AuthAttempt.findOne({ key }).lean();
  if (!row || !row.locked_until) return 0;
  const left = Math.ceil((row.locked_until - Date.now()) / 1000);
  return left > 0 ? left : 0;
}
async function recordFail(key, { max = 5, windowMs = 15 * 60e3, lockMs = 15 * 60e3 } = {}) {
  const now = Date.now();
  const row = await AuthAttempt.findOneAndUpdate(
    { key },
    { $inc: { count: 1 }, $setOnInsert: { expires_at: new Date(now + windowMs) } },
    { upsert: true, new: true }
  );
  if (row.count >= max) {
    row.locked_until = new Date(now + lockMs);
    row.expires_at   = new Date(now + lockMs);
    row.count        = 0;
    await row.save();
    return Math.ceil(lockMs / 1000);
  }
  return 0;
}
async function clearFails(key) {
  await AuthAttempt.deleteOne({ key });
}
function lockMsg(seconds) {
  const m = Math.ceil(seconds / 60);
  return `Too many wrong attempts. Try again in ${m} minute${m !== 1 ? 's' : ''}.`;
}

// ── Generic 500 — log the real error, never send it to the client ──
function serverError(res, err, where = '') {
  console.error(`💥 ${where || 'Server error'}:`, err?.stack || err?.message || err);
  if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
}

// ── Crypto-secure numeric code (OTP) ──────────────────────────
function randomOtp(digits = 6) {
  return String(crypto.randomInt(10 ** (digits - 1), 10 ** digits));
}

// Accept only real calendar dates in YYYY-MM-DD form.
function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

module.exports = {
  escHtml, escDeep, setDocHeaders, safeEqual, docKey, verifyDocKey,
  sanitizeInput, isLocked, recordFail, clearFails, lockMsg, serverError, randomOtp, isIsoDate,
};
