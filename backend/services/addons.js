// Extras a guest can add on the quote page (bonfire, BBQ, meals…). The list is
// kept by the admin; prices include GST. On a booking they are part of
// total_amount, with addons_total saying how much: the owner's 70% is on the
// stay only, so every payout starts from stayOf().
const crypto = require('crypto');
const { SiteSetting, Property } = require('../db/models');

const KEY = 'wa_addons', MAX = 30;
const UNITS = ['booking', 'night', 'person', 'person_night', 'item'];
const bad = (msg, status = 400, extra) => Object.assign(new Error(msg), { status, ...extra });
const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');

async function list() {
  const s = await SiteSetting.findOne({ key: KEY }).lean();
  try { const a = typeof s?.value === 'string' ? JSON.parse(s.value) : s?.value; return Array.isArray(a) ? a : []; } catch { return []; }
}

async function save(input) {
  if (!Array.isArray(input)) throw bad('Nothing to save');
  if (input.length > MAX) throw bad(`Up to ${MAX} add-ons`);
  const villas = new Set((await Property.find().select('_id').lean()).map(p => String(p._id)));
  const seen = new Set(), names = new Set();
  const out = input.map((x, i) => {
    const name = clean(x?.name, 60), price = Number(x?.price);
    if (name.length < 2) throw bad(`Add-on ${i + 1}: enter a name`);
    if (names.has(name.toLowerCase())) throw bad(`"${name}" is in the list twice`);
    names.add(name.toLowerCase());
    if (!Number.isInteger(price) || price < 1 || price > 500000) throw bad(`${name}: enter a price in whole rupees`);
    if (!UNITS.includes(x.unit)) throw bad(`${name}: choose how it is charged`);
    const id = /^a[0-9a-f]{8}$/.test(x.id || '') && !seen.has(x.id) ? x.id : 'a' + crypto.randomBytes(4).toString('hex');
    seen.add(id);
    const picked = Array.isArray(x.villas) ? [...new Set(x.villas.map(String))].filter(v => villas.has(v)) : [];
    if (Array.isArray(x.villas) && x.villas.length && !picked.length) throw bad(`${name}: choose at least one villa`);
    return { id, name, note: clean(x.note, 140), price, unit: x.unit, active: x.active !== false, villas: picked };
  });
  await SiteSetting.findOneAndUpdate({ key: KEY }, { value: JSON.stringify(out) }, { upsert: true });
  return out;
}

const fits = (a, propertyId) => a.active && (!a.villas?.length || a.villas.includes(String(propertyId)));
const maxOf = (a, guests) => (a.unit === 'item' ? 20 : /^person/.test(a.unit) ? Math.max(1, guests || 1) : 1);

// What the guest page shows for one villa.
const forVilla = (all, propertyId, guests) => all.filter(a => fits(a, propertyId))
  .map(a => ({ id: a.id, name: a.name, note: a.note, price: a.price, unit: a.unit, max: maxOf(a, guests) }));

// Prices the guest's picks from our own list; the browser only sends ids and counts.
function price(all, propertyId, trip, picks) {
  if (picks === undefined || picks === null) return [];
  if (!Array.isArray(picks) || picks.length > MAX) throw bad('Could not read the add-ons');
  const seen = new Set();
  return picks.map(p => {
    const a = all.find(x => x.id === String(p?.id || '')), qty = Number(p?.qty);
    if (!a || !fits(a, propertyId) || seen.has(a.id)) throw bad('An add-on you picked is no longer offered. Please check the total again.', 409, { code: 'changed' });
    if (!Number.isInteger(qty) || qty < 1 || qty > maxOf(a, trip.guests)) throw bad(`${a.name}: check the number`);
    seen.add(a.id);
    return { id: a.id, name: a.name, unit: a.unit, price: a.price, qty, total: a.price * qty * (/night$/.test(a.unit) ? trip.nights : 1) };
  }).sort((x, y) => x.id.localeCompare(y.id));
}

const sum = rows => rows.reduce((s, r) => s + r.total, 0);
const label = r => r.name + (/^person/.test(r.unit) ? ` (${r.qty} ${r.qty === 1 ? 'person' : 'people'})` : r.qty > 1 ? ` × ${r.qty}` : '');
const text = rows => (rows || []).map(label).join(', ');
const totalOf = b => Number(b.total_amount || b.amount || 0);
const stayOf = b => Math.max(0, totalOf(b) - (Number(b.addons_total) || 0));

module.exports = { UNITS, list, save, forVilla, price, sum, label, text, stayOf };
