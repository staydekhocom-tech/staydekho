// Morning report for admins: today's arrivals, chats and quotes that need
// someone, and the empty nights of the next 10 days. One push a day opens it.
const { Booking, Property, DatePrice, IcalSource, WhatsAppLead, WAQuote, WAQuoteLink, SiteSetting, User } = require('../db/models');
const stay = require('./stayQuote');
const { text: addonText } = require('./addons');

const KEY = 'wa_morning', LAST = 'wa_morning_last';
const DAYS = 10;
// After downtime a "good morning" hours late is just noise.
const LATE_MIN = 120;
const DEFAULTS = { enabled: true, time: '08:30' };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const OPEN = { $nin: ['converted', 'lost'] };
const short = n => String(n || '').split('|')[0].trim();
const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const istDate = now => new Date(+now + 5.5 * 3600e3).toISOString().slice(0, 10);
const istStart = d => new Date(d + 'T00:00:00+05:30');

async function getConfig() {
  const row = await SiteSetting.findOne({ key: KEY }).lean();
  try { return { ...DEFAULTS, ...JSON.parse(row?.value || '{}') }; } catch { return { ...DEFAULTS }; }
}
async function saveConfig(input = {}) {
  const c = await getConfig();
  if ('enabled' in input) c.enabled = !!input.enabled;
  if ('time' in input) {
    if (!HHMM.test(input.time)) throw Object.assign(new Error('Pick a time'), { status: 400 });
    c.time = input.time;
  }
  await SiteSetting.findOneAndUpdate({ key: KEY }, { value: JSON.stringify(c) }, { upsert: true });
  return c;
}

// Which of the next nights each villa can still be sold for.
async function emptyNights(today) {
  const [props, sources] = await Promise.all([
    Property.find({ status: 'Active' }).select('name price guests beds slug location').sort({ guests: 1, name: 1 }).lean(),
    IcalSource.distinct('property_id'),
  ]);
  const ids = props.map(p => p._id), days = Array.from({ length: DAYS }, (_, i) => plus(today, i));
  const [busy, prices] = await Promise.all([
    Promise.all(days.map(d => stay.busyMap(ids, d, plus(d, 1)))),
    DatePrice.find({ property_id: { $in: ids }, date: { $in: days }, blocked: false, price: { $ne: null } }).select('property_id date price').lean(),
  ]);
  const custom = new Map(prices.map(x => [String(x.property_id) + x.date, Number(x.price)]));
  const linked = new Set(sources.map(String));
  const villas = props.map(p => {
    const id = String(p._id), nights = days.map((d, i) => (busy[i].get(id) || ''));
    const free = days.filter((_, i) => !nights[i]);
    const from = Math.min(...free.map(d => custom.get(id + d) || Number(p.price)).filter(x => x > 0));
    return { id, name: short(p.name), sleeps: p.guests, beds: p.beds, location: p.location || '', slug: p.slug || '', nights, free: free.length, from: Number.isFinite(from) ? from : null, linked: linked.has(id) };
  });
  return { days, villas, total: villas.reduce((s, v) => s + v.free, 0), unlinked: villas.filter(v => !v.linked).length };
}

async function build(now = new Date()) {
  const today = istDate(now), yesterday = plus(today, -1), end = plus(today, DAYS);
  const y = { $gte: istStart(yesterday), $lt: istStart(today) };
  const stayRow = b => ({
    id: String(b._id), guest: b.guest_name, phone: b.guest_phone || '', villa: short(b.property_id?.name) || '—', guests: b.guests, status: b.status, platform: b.platform || 'direct', addons: addonText(b.addons),
    // OTA guests pay the platform, so there is nothing to collect from them.
    due: ['direct', 'walkin'].includes(b.platform || 'direct') && !b.balance_paid && b.balance_amount > 0 ? b.balance_amount : 0,
  });
  const lead = l => ({ id: String(l._id), name: l.name || '+' + l.phone, to: l.assigned_to || '', since: l.awaiting_since, note: l.follow_up_note || '', at: l.follow_up_at, trip: l.travel_date, guests: l.guests, status: l.status });
  const inbox = { line: 'leads', status: OPEN };
  const waitQ = { ...inbox, awaiting_since: { $ne: null } }, dueQ = { status: OPEN, follow_up_at: { $ne: null, $lt: istStart(plus(today, 1)) } };
  const soonQ = { ...inbox, travel_date: { $gte: istStart(today), $lt: istStart(end) } };

  const [ins, outs, waiting, waitN, due, dueN, soon, links, newLeads, booked, quoted, empty] = await Promise.all([
    Booking.find({ checkin: today, status: { $nin: ['cancelled', 'checked_out'] } }).populate('property_id', 'name').lean(),
    Booking.find({ checkout: today, status: { $ne: 'cancelled' } }).populate('property_id', 'name').lean(),
    WhatsAppLead.find(waitQ).sort({ awaiting_since: -1 }).limit(8).lean(), WhatsAppLead.countDocuments(waitQ),
    WhatsAppLead.find(dueQ).sort({ follow_up_at: 1 }).limit(8).lean(), WhatsAppLead.countDocuments(dueQ),
    WhatsAppLead.find(soonQ).sort({ travel_date: 1 }).limit(12).lean(),
    WAQuoteLink.find({ opened_at: { $ne: null }, booking_id: null, refunded_at: null, expires_at: { $gt: now }, checkin: { $gte: today } }).sort({ last_opened_at: -1 }).limit(60).populate('lead_id').lean(),
    WhatsAppLead.countDocuments({ line: 'leads', created_at: y }),
    Booking.countDocuments({ created_at: y, status: { $ne: 'cancelled' } }),
    WAQuote.distinct('lead_id', { sent: true, created_at: y }),
    emptyNights(today),
  ]);
  // One row per chat, its latest opened quote.
  const seen = new Set();
  const opened = links.filter(k => k.lead_id && !['converted', 'lost'].includes(k.lead_id.status) && !seen.has(String(k.lead_id._id)) && seen.add(String(k.lead_id._id)))
    .map(k => ({ ...lead(k.lead_id), checkin: k.checkin, checkout: k.checkout, guests: k.guests, opens: k.opens, opened_at: k.last_opened_at }));
  return {
    date: today, checkins: ins.map(stayRow), checkouts: outs.map(stayRow),
    waiting: { count: waitN, list: waiting.map(lead) }, followups: { count: dueN, list: due.map(lead) },
    opened: { count: opened.length, list: opened.slice(0, 8) }, soon: soon.map(lead),
    yesterday: { leads: newLeads, quotes: quoted.length, bookings: booked }, empty,
  };
}

const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function pushText(r) {
  const todo = [r.waiting.count && `${pl(r.waiting.count, 'chat')} waiting`, r.followups.count && `${pl(r.followups.count, 'follow-up')} due`, r.opened.count && `${pl(r.opened.count, 'quote')} opened, not booked`].filter(Boolean);
  return {
    title: `☀️ Today: ${pl(r.checkins.length, 'check-in')}, ${pl(r.checkouts.length, 'check-out')}`,
    body: `${todo.length ? todo.join(' · ') + '\n' : ''}${pl(r.empty.total, 'empty night')} in the next ${DAYS} days`,
    tag: 'morning-report', url: '/admin.html#morning',
  };
}
async function pushNow() {
  const admins = await User.find({ role: 'admin' }).select('_id').lean();
  return require('./waPush').sendTo(admins.map(a => a._id), pushText(await build()));
}

async function tick(now = new Date()) {
  const c = await getConfig();
  if (!c.enabled) return false;
  const t = new Date(+now + 5.5 * 3600e3), min = t.getUTCHours() * 60 + t.getUTCMinutes(), at = Number(c.time.slice(0, 2)) * 60 + Number(c.time.slice(3));
  if (min < at || min > at + LATE_MIN) return false;
  // Claimed before sending: the unique key makes a second claim for today fail.
  try { await SiteSetting.findOneAndUpdate({ key: LAST, value: { $ne: istDate(now) } }, { $set: { value: istDate(now) } }, { upsert: true }); }
  catch (e) { if (e.code === 11000) return false; throw e; }
  await pushNow();
  return true;
}

module.exports = { build, tick, pushNow, pushText, getConfig, saveConfig };
