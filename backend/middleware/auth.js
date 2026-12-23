// ── Auth Middleware (MongoDB version) ─────────────────
const jwt  = require('jsonwebtoken');
const { User } = require('../db/models');

// Admin / team sessions are the keys to everything (bookings, payouts, guest
// IDs) — they expire after 7 days even though guest logins last longer.
const PRIVILEGED_MAX_AGE_S = 7 * 24 * 3600;

function verifyJwt(token) {
  // Pin the algorithm: never let a token choose how it gets verified.
  return jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
}

// Resolves a raw user JWT to the user doc, or throws. Shared by protect,
// optionalAuth and any route that reads a token itself.
async function userFromToken(token) {
  const decoded = verifyJwt(token);
  if (decoded.type === 'staff') throw new Error('staff token');
  const user = await User.findById(decoded.id).select('-password -__v').lean();
  if (!user) throw new Error('user not found');
  if ((decoded.tv || 0) !== (user.token_version || 0)) throw new Error('token revoked');
  if ((user.role === 'admin' || user.role === 'team') &&
      (!decoded.iat || Date.now() / 1000 - decoded.iat > PRIVILEGED_MAX_AGE_S)) {
    throw new Error('privileged session expired');
  }
  return { ...user, id: user._id.toString() };
}

async function protect(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer '))
    return res.status(401).json({ error: 'Not authenticated' });
  try {
    req.user = await userFromToken(header.split(' ')[1]);
    next();
  } catch {
    res.status(401).json({ error: 'Session expired. Please log in again.' });
  }
}

function adminOnly(req, res, next) {
  if (req.user?.role !== 'admin')
    return res.status(403).json({ error: 'Admin access required' });
  next();
}

// Lets 'admin' through unconditionally, and 'team' through only if they were
// granted this specific permission. Use ONLY on routes that are safe to hand
// to a restricted team account — never as a drop-in replacement for adminOnly.
function teamOrAdmin(perm) {
  return (req, res, next) => {
    if (req.user?.role === 'admin') return next();
    if (req.user?.role === 'team' && req.user.permissions?.includes(perm)) return next();
    return res.status(403).json({ error: 'Access required: ' + perm });
  };
}

// Strips money fields from a lean booking doc/array for non-admin viewers —
// call explicitly inside a teamOrAdmin('bookings') route before res.json().
const BOOKING_MONEY_FIELDS = ['amount', 'total_amount', 'balance_amount', 'net_payout', 'remitted_tax', 'advance_amount', 'addons_total'];
function stripBookingMoney(data, role) {
  if (role === 'admin') return data;
  const strip = (b) => { const c = { ...b }; BOOKING_MONEY_FIELDS.forEach(f => delete c[f]); if (c.addons) c.addons = c.addons.map(({ name, unit, qty }) => ({ name, unit, qty })); return c; };
  return Array.isArray(data) ? data.map(strip) : strip(data);
}

async function optionalAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return next();
  try {
    req.user = await userFromToken(header.split(' ')[1]);
  } catch { /* ignore — treat as logged out */ }
  next();
}

async function staffProtect(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer '))
    return res.status(401).json({ error: 'Not authenticated' });
  try {
    const token   = header.split(' ')[1];
    const decoded = verifyJwt(token);
    if (decoded.type !== 'staff')
      return res.status(401).json({ error: 'Invalid staff token' });
    const { Staff } = require('../db/models');
    const staff = await Staff.findById(decoded.id).select('-pin').lean();
    if (!staff) return res.status(401).json({ error: 'Staff not found' });
    if ((decoded.tv || 0) !== (staff.token_version || 0))
      return res.status(401).json({ error: 'Session expired. Please log in again.' });
    if (staff.status !== 'active') return res.status(403).json({ error: 'Account deactivated. Contact admin.' });
    req.staff = {
      ...staff,
      id:           staff._id.toString(),
      property_id:  staff.property_id?.toString() || null,
      property_ids: (staff.property_ids || []).map(id => id.toString()),
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

module.exports = { protect, adminOnly, optionalAuth, staffProtect, teamOrAdmin, stripBookingMoney, verifyJwt, userFromToken };
