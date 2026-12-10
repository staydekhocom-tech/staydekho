// Contacts CRM: one profile per phone number, stitched together from bookings,
// both WhatsApp lines and website sign-ups. Only hand-entered fields live in
// CrmContact; everything else is recomputed so it can never drift.
const { Booking, WhatsAppLead, User, CrmContact } = require('../db/models');
const { withGuestIdCount } = require('../db/guestIds');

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
  // Filter-only index, never sent to the browser.
  const live = a.bookings.filter(b => b.status !== 'cancelled');
  a.idx = {
    stayMonths: new Set(stays.map(b => (b.checkin || '').slice(0, 7))),
    props: new Set(live.map(b => b.property_id).filter(Boolean)),
    platforms: new Set(live.map(b => b.platform || 'direct')),
    occasions: [m.birthday, m.anniversary].filter(Boolean).map(d => d.slice(5, 7)),
  };
}

const MONEY_SUMMARY = ['spent'];
function forRole(summary, role) {
  if (role === 'admin') return summary;
  const c = { ...summary }; MONEY_SUMMARY.forEach(f => delete c[f]); return c;
}

const QUICK = ['repeat', 'upcoming', 'winback', 'occasions', 'leads'];
const MONTH_RE = /^\d{4}-\d{2}$/;

// Whitelists/clamps filter input so saved segments only ever hold known keys.
function normFilters(f = {}, role) {
  const out = {};
  const str = (v, n = 60) => String(v ?? '').trim().slice(0, n);
  if (str(f.q)) out.q = str(f.q);
  if (QUICK.includes(f.quick)) out.quick = f.quick;
  if (str(f.tag, 30)) out.tag = str(f.tag, 30);
  if (/^[a-f0-9]{24}$/.test(f.property || '')) out.property = f.property;
  if (PLATFORM_LBL[f.platform]) out.platform = f.platform;
  if (MONTH_RE.test(f.month || '')) out.month = f.month;
  const months = Number(f.winback_months);
  if (out.quick === 'winback') out.winback_months = months >= 1 && months <= 36 ? Math.round(months) : 6;
  if (role === 'admin' && Number(f.min_spent) > 0) out.min_spent = Math.round(Number(f.min_spent));
  if (f.promo_ok === true || f.promo_ok === '1' || f.promo_ok === 'true') out.promo_ok = true;
  return out;
}

function matches(a, f, today) {
  const s = a.summary;
  if (f.q) {
    const needle = f.q.toLowerCase(), qDigits = needle.replace(/\D/g, '');
    const hit = (s.name || '').toLowerCase().includes(needle) ||
      (s.email || '').toLowerCase().includes(needle) ||
      (qDigits.length >= 3 && s.phone.includes(qDigits)) ||
      [...s.tags, ...s.auto_tags].some(t => t.toLowerCase().includes(needle));
    if (!hit) return false;
  }
  switch (f.quick) {
    case 'repeat': if (s.stays < 2) return false; break;
    case 'upcoming': if (!s.next_stay) return false; break;
    case 'leads': if (s.bookings || !a.leads.length) return false; break;
    case 'occasions': if (!a.idx.occasions.includes(today.slice(5, 7))) return false; break;
    case 'winback': {
      const cut = new Date(today + 'T00:00:00Z'); cut.setUTCMonth(cut.getUTCMonth() - f.winback_months);
      if (!s.last_stay || s.next_stay || s.last_stay > cut.toISOString().slice(0, 10)) return false;
      break;
    }
  }
  if (f.tag) {
    const t = f.tag.toLowerCase();
    if (![...s.tags, ...s.auto_tags].some(x => x.toLowerCase() === t)) return false;
  }
  if (f.property && !a.idx.props.has(f.property)) return false;
  if (f.platform && !a.idx.platforms.has(f.platform)) return false;
  if (f.month && !a.idx.stayMonths.has(f.month)) return false;
  if (f.min_spent && s.spent < f.min_spent) return false;
  if (f.promo_ok && s.no_promo) return false;
  return true;
}

async function filtered(filters, role) {
  const byKey = await load();
  const f = normFilters(filters, role);
  const today = istToday();
  return [...byKey.values()].filter(a => matches(a, f, today))
    .sort((x, y) => y.summary.last_activity.localeCompare(x.summary.last_activity));
}

// Options for the filter dropdowns, from whatever data exists.
function facets(byKey) {
  const props = new Map(), tags = new Map(), platforms = new Set();
  for (const a of byKey.values()) {
    a.bookings.forEach(b => { if (b.property_id && b.status !== 'cancelled') props.set(b.property_id, b.property); });
    a.idx.platforms.forEach(p => platforms.add(p));
    a.summary.tags.forEach(t => tags.set(t.toLowerCase(), t));
  }
  return {
    properties: [...props].map(([id, name]) => ({ id, name })).sort((x, y) => x.name.localeCompare(y.name)),
    tags: [...tags.values()].sort(),
    platforms: [...platforms].map(p => ({ id: p, name: PLATFORM_LBL[p] || p })),
  };
}

async function list({ role, ...filters }) {
  const rows = await filtered(filters, role);
  return { contacts: rows.map(a => forRole(a.summary, role)), facets: facets(await load()) };
}

function csvCell(v) {
  let x = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(x) && !/^\+\d+$/.test(x)) x = "'" + x; // stop Excel treating a name as a formula
  return /[",\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
}

async function exportCsv(filters, role) {
  const rows = await filtered(filters, role);
  const head = ['Name', 'Phone', 'Email', 'City', 'Tags', 'Stays', 'Bookings', ...(role === 'admin' ? ['Total spent'] : []),
    'Last stay', 'Next stay', 'Favourite villa', 'Avg group', 'First came via', 'Birthday', 'Anniversary', 'No promos', 'First seen'];
  const lines = rows.map(a => {
    const s = a.summary, m = a.manual || {};
    return [s.name, '+' + s.phone, s.email, s.city, [...s.auto_tags, ...s.tags].join('; '), s.stays, s.bookings,
      ...(role === 'admin' ? [s.spent] : []), s.last_stay, s.next_stay, s.fav_property, s.avg_guests ?? '', s.source,
      m.birthday || '', m.anniversary || '', s.no_promo ? 'Yes' : '', (s.first_seen || '').slice(0, 10)].map(csvCell).join(',');
  });
  return '\ufeff' + [head.join(','), ...lines].join('\r\n');
}

async function get(key, role) {
  const byKey = await load();
  const a = byKey.get(key);
  if (!a) return null;
  const m = a.manual || {};
  const money = ['amount', 'total_amount', 'balance_amount'];
  // ID photos can be big legacy blobs, so only this contact's bookings are read, and only to count them.
  const idDocs = await Booking.find({ _id: { $in: a.bookings.map(b => b._id) } }).select('guest_id_photos').lean();
  const idCount = new Map(idDocs.map(d => [String(d._id), withGuestIdCount(d).guest_id_count]));
  return {
    ...forRole(a.summary, role),
    manual: { name: m.name || '', email: m.email || '', city: m.city || '', birthday: m.birthday || '', anniversary: m.anniversary || '', tags: m.tags || [], notes: m.notes || '', no_promo: !!m.no_promo, updated_by: m.updated_by || '', updated_at: m.updated_at || null },
    booking_list: a.bookings.map(b => {
      const o = { id: String(b._id), booking_no: b.booking_no, property: b.property, property_id: b.property_id, checkin: b.checkin, checkout: b.checkout, nights: b.nights, guests: b.guests, status: b.status, platform: b.platform, created_at: b.created_at, balance_paid: b.balance_paid, guest_id_count: idCount.get(String(b._id)) || 0, amount: b.amount, total_amount: b.total_amount, balance_amount: b.balance_amount };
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

module.exports = { keyOf, list, get, save, lookup, invalidate, normFilters, filtered, exportCsv, EDITABLE };
