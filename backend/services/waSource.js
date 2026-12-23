// Where a lead came from. wa.me carries nothing but the prefilled text, so our
// links end it with a short "Ref: IG" / "Ref: WEB-GG" line (js/config.js, w.html);
// Meta ads send a referral with the first message. Set once, a person can change it.
const { WhatsAppLead, WhatsAppMessage, WAQuote, WAQuoteLink, Booking } = require('../db/models');
const { keyOf } = require('./crm');

const SOURCES = {
  instagram: '📸 Instagram', meta_ads: '📣 Facebook / Instagram ad', facebook: '👍 Facebook',
  google: '🔍 Google search', google_profile: '📍 Google profile / Maps', google_ads: '💰 Google ad',
  website: '🌐 Website (direct)', referral: '🤝 Friend or referral', repeat: '🔁 Old guest', ota: '🏨 Airbnb / Booking.com', other: 'Other',
};
const REF = { IG: 'instagram', FB: 'facebook', GB: 'google_profile', GG: 'google', GA: 'google_ads', MA: 'meta_ads', OT: 'other' };
const cut = (s, n = 100) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

function detect({ text, referral } = {}) {
  const t = String(text || '');
  if (referral && typeof referral === 'object' && (referral.source_type || referral.source_id || referral.headline)) {
    const ad = String(referral.source_type || 'ad') === 'ad';
    return { key: ad ? 'meta_ads' : /instagram/i.test(referral.source_url || '') ? 'instagram' : 'facebook', web: false, detail: cut(referral.headline || referral.source_id) };
  }
  const villa = cut((t.match(/interested in \*([^*\n]{2,120})\*/i) || [])[1]);
  const m = t.match(/(?:^|\s)Ref:\s*(WEB|IG|FB|GB)(?:-([A-Z]{2}))?(?![A-Z0-9])/i);
  if (m) {
    const a = m[1].toUpperCase(), b = (m[2] || '').toUpperCase(), web = a === 'WEB';
    return { key: web ? REF[b] || 'website' : REF[a], web, detail: villa };
  }
  // The website's own wording, for links from before "Ref" existed or with that line removed.
  if (/^Hi StayDekho! I(?:'m interested in \*| want to enquire about your properties)/i.test(t.trim())) return { key: 'website', web: true, detail: villa };
  return null;
}

// Runs once at boot: chats that started from the website before this existed.
async function backfill() {
  const msgs = await WhatsAppMessage.find({ direction: 'inbound', lead_id: { $ne: null }, text: /^\s*Hi StayDekho!/i }).sort({ created_at: 1 }).select('lead_id text created_at').lean();
  const first = new Map();
  for (const m of msgs) { const k = String(m.lead_id); if (!first.has(k)) { const s = detect(m); if (s) first.set(k, { ...s, by: 'auto', at: m.created_at }); } }
  if (!first.size) return;
  const r = await WhatsAppLead.bulkWrite([...first].map(([id, source]) => ({ updateOne: { filter: { _id: id, line: 'leads', 'source.key': { $in: ['', null] } }, update: { $set: { source } } } })));
  console.log(`✅ WA lead source: ${r.modifiedCount} older chats marked as website`);
}

// Direct bookings matched to the lead they came from: the paid quote link, else
// the same phone number, if the guest had written before booking.
async function bookingsOf(leads, since) {
  const byId = new Map(leads.map(l => [String(l._id), l])), byPhone = new Map();
  for (const l of leads) { const k = keyOf(l.phone); if (k) byPhone.set(k, l); }
  const rows = await Booking.find({ created_at: { $gte: since }, status: { $ne: 'cancelled' }, platform: { $in: ['direct', 'walkin', null] } }).select('guest_phone total_amount amount created_at').lean();
  const links = await WAQuoteLink.find({ booking_id: { $in: rows.map(b => b._id) } }).select('booking_id lead_id').lean();
  const linked = new Map(links.map(k => [String(k.booking_id), String(k.lead_id)]));
  const out = [];
  for (const b of rows) {
    const via = linked.get(String(b._id)), lead = via ? byId.get(via) : byPhone.get(keyOf(b.guest_phone));
    if (!lead || (!via && new Date(lead.first_inbound_at || lead.created_at) > b.created_at)) continue;
    out.push({ lead, value: Number(b.total_amount ?? b.amount) || 0, at: b.created_at });
  }
  return out;
}

const DAYS = [7, 30, 90, 365];
async function report(days, now = new Date()) {
  days = DAYS.includes(Number(days)) ? Number(days) : 30;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const since = new Date(new Date(`${today}T00:00:00+05:30`).getTime() - (days - 1) * 864e5);
  const leads = await WhatsAppLead.find({ line: 'leads', $or: [{ first_inbound_at: { $gte: since } }, { first_inbound_at: null, created_at: { $gte: since } }] })
    .select('phone status source first_inbound_at created_at').lean();
  const [quoted, booked] = await Promise.all([
    WAQuote.distinct('lead_id', { lead_id: { $in: leads.map(l => l._id) }, sent: true }),
    bookingsOf(leads, since),
  ]);
  const q = new Set(quoted.map(String)), b = new Map();
  for (const x of booked) { const k = String(x.lead._id); b.set(k, (b.get(k) || 0) + x.value); }
  const sum = list => ({
    leads: list.length, quoted: list.filter(l => q.has(String(l._id))).length,
    booked: list.filter(l => b.has(String(l._id)) || l.status === 'converted').length,
    value: list.reduce((s, l) => s + (b.get(String(l._id)) || 0), 0),
  });
  const groups = new Map(), villas = new Map();
  for (const l of leads) {
    const k = SOURCES[l.source?.key] ? l.source.key : '';
    groups.set(k, [...(groups.get(k) || []), l]);
    if (l.source?.web && l.source.detail) villas.set(l.source.detail, [...(villas.get(l.source.detail) || []), l]);
  }
  const sort = (x, y) => y.leads - x.leads || x.label.localeCompare(y.label);
  return {
    days, total: sum(leads),
    sources: [...groups].map(([key, list]) => ({ key, label: SOURCES[key] || 'Unknown', via_web: key === 'website' ? 0 : list.filter(l => l.source?.web).length, ...sum(list) })).sort((x, y) => !x.key - !y.key || sort(x, y)),
    villas: [...villas].map(([label, list]) => ({ label, ...sum(list) })).sort(sort).slice(0, 15),
  };
}

module.exports = { SOURCES, detect, backfill, bookingsOf, report };
