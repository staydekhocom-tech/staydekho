// Contacts CRM: one profile per phone number, stitched together from bookings,
// both WhatsApp lines and website sign-ups. Only hand-entered fields live in
// CrmContact; everything else is recomputed so it can never drift.
const { Booking, WhatsAppLead, User, CrmContact } = require('../db/models');

const STAYED = ['confirmed', 'checked_in', 'checked_out'];
const PLATFORM_LBL = { direct: 'Direct', airbnb: 'Airbnb', booking_com: 'Booking.com', agoda: 'Agoda', mmt_goibibo: 'MMT/Goibibo', walkin: 'Walk-in' };
const EDITABLE = ['name', 'email', 'city', 'birthday', 'anniversary', 'tags', 'notes', 'no_promo'];
const CACHE_MS = 60 * 1000;

let cache = null; // { at, byKey }

function keyOf(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}
function istToday() {
  return new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
}
const ts = v => (v ? new Date(v).getTime() || 0 : 0);

// Display number: keep a foreign country code if a source had one, else assume India.
function bestPhone(digitsList, key) {
  const foreign = digitsList.find(d => d.length > 10 && d.endsWith(key) && !d.startsWith('91') && !d.startsWith('0'));
  return foreign || '91' + key;
}

function invalidate() { cache = null; }

async function load() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.byKey;
  const [bookings, leads, users, manual] = await Promise.all([
    Booking.find({ guest_phone: { $nin: ['', null] } })
      .select('guest_name guest_email guest_phone checkin checkout guests nights amount total_amount balance_amount balance_paid status platform property_id booking_no created_at')
      .populate('property_id', 'name').lean(),
    WhatsAppLead.find({}).select('phone line name status created_at last_msg_at last_message msgs_in msgs_out assigned_to_id').lean(),
    User.find({ role: 'user', phone: { $nin: ['', null] } }).select('name email phone created_at').lean(),
    CrmContact.find({}).lean(),
  ]);

  const byKey = new Map();
  const acc = key => {
    if (!byKey.has(key)) byKey.set(key, { key, digits: [], bookings: [], leads: [], user: null, manual: null });
    return byKey.get(key);
  };
  for (const b of bookings) {
    const k = keyOf(b.guest_phone); if (!k) continue;
    const a = acc(k);
    a.digits.push(String(b.guest_phone).replace(/\D/g, ''));
    a.bookings.push({ ...b, property: b.property_id?.name || '', property_id: b.property_id?._id ? String(b.property_id._id) : '' });
  }
  for (const l of leads) {
    const k = keyOf(l.phone); if (!k) continue;
    const a = acc(k); a.digits.push(String(l.phone)); a.leads.push(l);
  }
  for (const u of users) {
    const k = keyOf(u.phone); if (!k) continue;
    const a = acc(k); a.digits.push(String(u.phone).replace(/\D/g, ''));
    if (!a.user || ts(u.created_at) < ts(a.user.created_at)) a.user = u;
  }
  for (const m of manual) { if (m.key) acc(m.key).manual = m; }

  const today = istToday();
  for (const a of byKey.values()) summarise(a, today);
  cache = { at: Date.now(), byKey };
  return byKey;
}

function summarise(a, today) {
  const m = a.manual || {};
  a.bookings.sort((x, y) => (y.checkin || '').localeCompare(x.checkin || ''));
  const latestBooking = a.bookings[0];
  const stays = a.bookings.filter(b => STAYED.includes(b.status) && b.checkin <= today);
  const upcoming = a.bookings.filter(b => ['pending', 'confirmed'].includes(b.status) && b.checkin > today)
    .sort((x, y) => x.checkin.localeCompare(y.checkin));
  const leadName = a.leads.map(l => l.name).find(Boolean);

  const propCount = {};
  stays.forEach(b => { if (b.property) propCount[b.property] = (propCount[b.property] || 0) + 1; });
  const fav = Object.entries(propCount).sort((x, y) => y[1] - x[1])[0];

  const events = [
    ...a.bookings.map(b => ({ t: ts(b.created_at) || ts(b.checkin), src: PLATFORM_LBL[b.platform] || 'Direct' })),
    ...a.leads.map(l => ({ t: ts(l.created_at), src: 'WhatsApp' })),
    ...(a.user ? [{ t: ts(a.user.created_at), src: 'Website' }] : []),
  ].filter(e => e.t).sort((x, y) => x.t - y.t);

  const autoTags = [];
  if (stays.length >= 2) autoTags.push('Repeat');
  if (upcoming.length) autoTags.push('Upcoming');
  if (!a.bookings.length && a.leads.length) autoTags.push('Lead');

  a.summary = {
    key: a.key,
    phone: bestPhone(a.digits, a.key),
    name: m.name || latestBooking?.guest_name || leadName || a.user?.name || '',
    email: m.email || a.bookings.map(b => b.guest_email).find(Boolean) || a.user?.email || '',
    city: m.city || '',
    tags: m.tags || [],
    auto_tags: autoTags,
    no_promo: !!m.no_promo,
    bookings: a.bookings.filter(b => b.status !== 'cancelled').length,
    stays: stays.length,
    spent: stays.reduce((s, b) => s + Number(b.total_amount ?? b.amount ?? 0), 0),
    last_stay: stays[0]?.checkin || '',
    next_stay: upcoming[0]?.checkin || '',
    fav_property: fav ? fav[0] : '',
    avg_guests: stays.length ? Math.round(stays.reduce((s, b) => s + (b.guests || 0), 0) / stays.length) : null,
    source: events[0]?.src || '',
    first_seen: events[0] ? new Date(events[0].t).toISOString() : '',
    last_activity: new Date(Math.max(
      0, ...a.bookings.map(b => ts(b.created_at)), ...a.leads.map(l => ts(l.last_msg_at)),
      ts(a.user?.created_at), ts(m.updated_at),
    ) || Date.now()).toISOString(),
    lines: [...new Set(a.leads.map(l => l.line))],
    has_account: !!a.user,
  };
}

const MONEY_SUMMARY = ['spent'];
function forRole(summary, role) {
  if (role === 'admin') return summary;
  const c = { ...summary }; MONEY_SUMMARY.forEach(f => delete c[f]); return c;
}

async function list({ q = '', role }) {
  const byKey = await load();
  const needle = String(q).trim().toLowerCase();
  const qDigits = needle.replace(/\D/g, '');
  let rows = [...byKey.values()].map(a => a.summary);
  if (needle) {
    rows = rows.filter(s =>
      (s.name || '').toLowerCase().includes(needle) ||
      (s.email || '').toLowerCase().includes(needle) ||
      (qDigits.length >= 3 && s.phone.includes(qDigits)) ||
      [...s.tags, ...s.auto_tags].some(t => t.toLowerCase().includes(needle)));
  }
  rows.sort((x, y) => y.last_activity.localeCompare(x.last_activity));
  return rows.map(s => forRole(s, role));
}

async function get(key, role) {
  const byKey = await load();
  const a = byKey.get(key);
  if (!a) return null;
  const m = a.manual || {};
  const money = ['amount', 'total_amount', 'balance_amount'];
  return {
    ...forRole(a.summary, role),
    manual: { name: m.name || '', email: m.email || '', city: m.city || '', birthday: m.birthday || '', anniversary: m.anniversary || '', tags: m.tags || [], notes: m.notes || '', no_promo: !!m.no_promo, updated_by: m.updated_by || '', updated_at: m.updated_at || null },
    booking_list: a.bookings.map(b => {
      const o = { id: String(b._id), booking_no: b.booking_no, property: b.property, property_id: b.property_id, checkin: b.checkin, checkout: b.checkout, nights: b.nights, guests: b.guests, status: b.status, platform: b.platform, created_at: b.created_at, balance_paid: b.balance_paid, amount: b.amount, total_amount: b.total_amount, balance_amount: b.balance_amount };
      if (role !== 'admin') money.forEach(f => delete o[f]);
      return o;
    }),
    chats: a.leads.map(l => ({ id: String(l._id), line: l.line, status: l.status, last_message: l.last_message || '', last_msg_at: l.last_msg_at, msgs_in: l.msgs_in || 0, msgs_out: l.msgs_out || 0 })),
    account: a.user ? { name: a.user.name, email: a.user.email, created_at: a.user.created_at } : null,
  };
}

function cleanTags(tags) {
  if (!Array.isArray(tags)) return [];
  const out = [];
  for (const t of tags) {
    const v = String(t || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    if (v && !out.some(x => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out.slice(0, 20);
}
const DATE_RE = /^(\d{4}-\d{2}-\d{2})?$/;

async function save(key, body, by) {
  if (!/^\d{10}$/.test(key)) throw Object.assign(new Error('Invalid contact'), { status: 400 });
  const set = { updated_by: by || '' };
  for (const f of EDITABLE) {
    if (body[f] === undefined) continue;
    if (f === 'tags') set.tags = cleanTags(body.tags);
    else if (f === 'no_promo') set.no_promo = !!body.no_promo;
    else if (f === 'birthday' || f === 'anniversary') {
      const v = String(body[f] || '').trim();
      if (!DATE_RE.test(v)) throw Object.assign(new Error(`${f} must be YYYY-MM-DD`), { status: 400 });
      set[f] = v;
    } else set[f] = String(body[f] || '').trim().slice(0, f === 'notes' ? 4000 : 120);
  }
  await CrmContact.updateOne({ key }, { $set: set, $setOnInsert: { key } }, { upsert: true });
  invalidate();
}

// Small summary for the inbox side panel.
async function lookup(phone, role) {
  const key = keyOf(phone);
  if (!key) return null;
  const byKey = await load();
  const a = byKey.get(key);
  return a ? forRole(a.summary, role) : null;
}

module.exports = { keyOf, list, get, save, lookup, invalidate, EDITABLE };
