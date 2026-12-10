// Templates manager (Phase 3A): one normalised view of approved/pending/rejected
// templates on both business numbers, Meta-side creation, and a per-template
// mapping of {{n}} → contact field that Phase 3B broadcasts fill in per guest.
const wa = require('./waProvider');
const { SiteSetting } = require('../db/models');
const crm = require('./crm');

const VARS_KEY = 'wa_tpl_vars'; // wa_ prefix keeps it out of the public settings API
const CACHE_MS = 2 * 60 * 1000;
const cache = new Map(); // provider → { at, templates }

const LINE_LABEL = { leads: '💬 Leads number', guests: '🔔 Guest number' };

function providerFor(line) {
  return line === 'guests' ? wa.notifier() : wa.active();
}

function parseMaybe(v) {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
}

function normStatus(s) {
  const x = String(s || '').toUpperCase();
  if (/APPROVED|ACTIVE/.test(x)) return 'APPROVED';
  if (/REJECT|DISABLED|PAUSED|FLAGGED/.test(x)) return x.includes('PAUSED') ? 'PAUSED' : 'REJECTED';
  if (!x) return 'UNKNOWN';
  return 'PENDING';
}

function varCount(text) {
  return Math.max(0, ...[...String(text || '').matchAll(/\{\{(\d+)\}\}/g)].map(m => +m[1]));
}

// Meta returns `components`; Interakt returns flat-ish fields that vary by account.
function normalise(t, provider) {
  let header = null, body = '', footer = '', buttons = [];
  if (Array.isArray(t.components)) {
    for (const c of t.components) {
      if (c.type === 'HEADER') header = { format: c.format || 'TEXT', text: c.text || '' };
      else if (c.type === 'BODY') body = c.text || '';
      else if (c.type === 'FOOTER') footer = c.text || '';
      else if (c.type === 'BUTTONS') buttons = (c.buttons || []).map(b => ({ type: b.type, text: b.text, url: b.url, phone: b.phone_number }));
    }
  } else {
    body = typeof t.body === 'string' ? t.body : (t.body?.text || '');
    const h = parseMaybe(t.header);
    if (h && typeof h === 'object') header = { format: h.format || h.type || 'TEXT', text: h.text || '' };
    else if (h) header = { format: /^(IMAGE|VIDEO|DOCUMENT|TEXT)$/i.test(h) ? String(h).toUpperCase() : 'TEXT', text: /^(IMAGE|VIDEO|DOCUMENT|TEXT)$/i.test(h) ? '' : String(h) };
    footer = t.footer || '';
    const bs = parseMaybe(t.buttons);
    if (Array.isArray(bs)) buttons = bs.map(b => ({ type: b.type || 'QUICK_REPLY', text: b.text || b.title || '', url: b.url, phone: b.phone_number }));
  }
  return {
    id: `${provider}:${t.name}:${t.language || 'en'}`,
    provider, name: t.name, language: t.language || 'en',
    status: normStatus(t.status), raw_status: t.status || '',
    category: String(t.category || '').toUpperCase(),
    header, body, footer, buttons,
    vars: varCount(body),
    rejected_reason: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : '',
  };
}

async function listFor(provider, fresh) {
  const c = cache.get(provider.name);
  if (!fresh && c && Date.now() - c.at < CACHE_MS) return c;
  const r = await provider.listTemplates();
  if (!r.ok) return { error: r.error?.detail || r.error?.code || 'Could not load templates' };
  const out = { at: Date.now(), templates: r.templates.map(t => normalise(t, provider.name)) };
  cache.set(provider.name, out);
  return out;
}

async function getVars() {
  const row = await SiteSetting.findOne({ key: VARS_KEY }).lean();
  try { return JSON.parse(row?.value || '{}') || {}; } catch { return {}; }
}

// Both lines; when they share a provider (after the Meta cutover) list it once.
async function listAll({ fresh = false } = {}) {
  const lines = ['leads', 'guests'].map(line => ({ line, p: providerFor(line) }));
  const byProvider = new Map();
  for (const { line, p } of lines) {
    if (!byProvider.has(p.name)) byProvider.set(p.name, { provider: p.name, lines: [], can_create: p.name === 'meta', configured: p.isConfigured() });
    byProvider.get(p.name).lines.push(line);
  }
  const vars = await getVars();
  const groups = [];
  for (const g of byProvider.values()) {
    const r = g.configured ? await listFor(wa.get(g.provider), fresh) : { error: 'Not connected' };
    groups.push({
      ...g,
      label: g.lines.map(l => LINE_LABEL[l]).join(' + '),
      error: r.error || '',
      templates: (r.templates || []).map(t => ({ ...t, mapping: vars[t.id] || [] })),
    });
  }
  return { groups, fields: FIELDS };
}

// ── Creating (Meta only) ────────────────────────────────
const NAME_RE = /^[a-z0-9_]{1,512}$/;
function bad(msg) { return Object.assign(new Error(msg), { status: 400 }); }

function buildMetaTemplate(d) {
  const name = String(d.name || '').trim();
  if (!NAME_RE.test(name)) throw bad('Name: only small letters, numbers and _ (e.g. diwali_offer_2026)');
  const category = ['MARKETING', 'UTILITY'].includes(d.category) ? d.category : null;
  if (!category) throw bad('Pick a category: Marketing or Utility');
  const language = ['en', 'en_US', 'en_GB', 'hi'].includes(d.language) ? d.language : null;
  if (!language) throw bad('Pick a language');

  const body = String(d.body || '').trim();
  if (!body) throw bad('Message text is required');
  if (body.length > 1024) throw bad('Message text must be under 1024 characters');
  const nums = [...body.matchAll(/\{\{(\d+)\}\}/g)].map(m => +m[1]);
  const n = varCount(body);
  for (let i = 1; i <= n; i++) if (!nums.includes(i)) throw bad(`Variables must go {{1}}, {{2}}… with no gaps — {{${i}}} is missing`);
  if (/^\s*\{\{\d+\}\}/.test(body) || /\{\{\d+\}\}[\s.!?]*$/.test(body)) throw bad('Meta rejects a message that starts or ends with a variable — add some words around it');
  if (/\{\{[^}]*\}\}/.test(body.replace(/\{\{\d+\}\}/g, ''))) throw bad('Variables must look like {{1}}');
  if (/\n{3,}/.test(body)) throw bad('Meta does not allow more than one empty line in a row');
  const examples = (Array.isArray(d.examples) ? d.examples : []).map(x => String(x || '').trim());
  if (examples.length < n || examples.slice(0, n).some(x => !x)) throw bad('Give a sample value for every variable — Meta needs it to review');

  const components = [];
  const header = String(d.header || '').trim();
  if (header) {
    if (header.length > 60) throw bad('Header must be under 60 characters');
    if (/\{\{/.test(header)) throw bad('Header cannot have variables');
    components.push({ type: 'HEADER', format: 'TEXT', text: header });
  }
  components.push({ type: 'BODY', text: body, ...(n ? { example: { body_text: [examples.slice(0, n)] } } : {}) });
  const footer = String(d.footer || '').trim();
  if (footer) {
    if (footer.length > 60) throw bad('Footer must be under 60 characters');
    components.push({ type: 'FOOTER', text: footer });
  }
  const buttons = [];
  for (const b of Array.isArray(d.buttons) ? d.buttons : []) {
    const text = String(b?.text || '').trim();
    if (!text) continue;
    if (text.length > 25) throw bad(`Button "${text}" must be under 25 characters`);
    if (b.type === 'URL') {
      const url = String(b.url || '').trim();
      if (!/^https:\/\/[^\s]+$/.test(url)) throw bad(`Button "${text}" needs a link starting with https://`);
      buttons.push({ type: 'URL', text, url });
    } else if (b.type === 'PHONE_NUMBER') {
      const phone = String(b.phone || '').replace(/[^\d+]/g, '');
      if (!/^\+\d{10,15}$/.test(phone)) throw bad(`Button "${text}" needs a phone like +919876543210`);
      buttons.push({ type: 'PHONE_NUMBER', text, phone_number: phone });
    } else buttons.push({ type: 'QUICK_REPLY', text });
  }
  if (buttons.filter(b => b.type === 'URL').length > 2 || buttons.filter(b => b.type === 'PHONE_NUMBER').length > 1 || buttons.length > 10) throw bad('Too many buttons (max 2 links, 1 phone)');
  if (buttons.length) components.push({ type: 'BUTTONS', buttons });
  return { name, category, language, components };
}

async function create(d) {
  const meta = wa.get('meta');
  if (![wa.active(), wa.notifier()].some(p => p.name === 'meta')) throw bad('No number is on Meta yet');
  const def = buildMetaTemplate(d);
  const r = await meta.createTemplate(def);
  if (!r.ok) {
    const detail = r.error?.detail || r.error?.message || r.error?.code || 'Meta refused the template';
    throw Object.assign(new Error(typeof detail === 'string' ? detail : JSON.stringify(detail)), { status: 502 });
  }
  cache.delete('meta');
  if (d.mapping) await saveVars(`meta:${def.name}:${def.language}`, d.mapping);
  return { id: r.id, status: normStatus(r.status), name: def.name };
}

// ── Variable mapping ─────────────────────────────────────
const FIELDS = [
  { id: 'first_name', label: 'First name', fallback: 'there' },
  { id: 'name', label: 'Full name', fallback: 'Guest' },
  { id: 'fav_villa', label: 'Favourite villa', fallback: 'StayDekho' },
  { id: 'last_villa', label: 'Last villa stayed', fallback: 'StayDekho' },
  { id: 'last_stay', label: 'Last stay date', fallback: 'your last trip' },
  { id: 'next_stay', label: 'Next stay date', fallback: 'soon' },
  { id: 'stays', label: 'Number of stays', fallback: '1' },
  { id: 'booking_villa', label: 'Booking: villa', fallback: 'your villa' },
  { id: 'checkin_date', label: 'Booking: check-in date', fallback: 'your check-in' },
  { id: 'checkout_date', label: 'Booking: check-out date', fallback: 'your check-out' },
  { id: 'booking_guests', label: 'Booking: guests', fallback: 'your group' },
  { id: 'booking_no', label: 'Booking: number', fallback: 'your booking' },
  { id: 'occasion', label: 'Occasion (Birthday / Anniversary)', fallback: 'special day' },
  { id: 'text', label: 'Fixed text' },
];
const FIELD_IDS = FIELDS.map(f => f.id);

function cleanMapping(m) {
  if (!Array.isArray(m)) return [];
  return m.slice(0, 20).map(x => {
    const src = FIELD_IDS.includes(x?.src) ? x.src : 'text';
    return src === 'text' ? { src, value: String(x?.value || '').slice(0, 200) } : { src };
  });
}

async function saveVars(id, mapping) {
  if (!/^(meta|interakt):[a-z0-9_]+:[A-Za-z_]+$/.test(id)) throw bad('Unknown template');
  const all = await getVars();
  all[id] = cleanMapping(mapping);
  await SiteSetting.findOneAndUpdate({ key: VARS_KEY }, { key: VARS_KEY, value: JSON.stringify(all) }, { upsert: true });
  return all[id];
}

const fmtDay = d => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '');

// Never returns an empty string: Meta rejects a template send with a blank parameter.
function fillVars(mapping, contact, n) {
  const c = contact || {};
  const lastVilla = (c.booking_list || []).find(b => ['confirmed', 'checked_in', 'checked_out'].includes(b.status) && b.property)?.property;
  const val = {
    first_name: (c.name || '').trim().split(/\s+/)[0],
    name: (c.name || '').trim(),
    fav_villa: c.fav_property || lastVilla,
    last_villa: lastVilla,
    last_stay: fmtDay(c.last_stay),
    next_stay: fmtDay(c.next_stay),
    stays: c.stays ? String(c.stays) : '',
    booking_villa: c.booking?.property,
    checkin_date: fmtDay(c.booking?.checkin),
    checkout_date: fmtDay(c.booking?.checkout),
    booking_guests: c.booking?.guests ? String(c.booking.guests) : '',
    booking_no: c.booking?.booking_no ? 'SD-' + String(c.booking.booking_no).padStart(4, '0') : '',
    occasion: c.occasion,
  };
  return Array.from({ length: n }, (_, i) => {
    const m = mapping[i] || { src: 'text', value: '' };
    if (m.src === 'text') return (m.value || '').trim() || '-';
    return val[m.src] || FIELDS.find(f => f.id === m.src)?.fallback || '-';
  });
}

async function getTemplate(id, fresh) {
  const p = wa.get(String(id).split(':')[0]);
  if (!p) return null;
  const list = await listFor(p, fresh);
  return (list.templates || []).find(x => x.id === id) || null;
}

async function preview(id, key, mappingOverride) {
  const provider = String(id).split(':')[0];
  const p = wa.get(provider);
  if (!p) throw bad('Unknown template');
  const list = await listFor(p, false);
  const t = (list.templates || []).find(x => x.id === id);
  if (!t) throw Object.assign(new Error('Template not found'), { status: 404 });
  const mapping = mappingOverride ? cleanMapping(mappingOverride) : ((await getVars())[id] || []);
  const contact = key ? await crm.get(String(key), 'admin') : null;
  const params = fillVars(mapping, contact, t.vars);
  const text = t.body.replace(/\{\{(\d+)\}\}/g, (_, n) => params[n - 1] ?? `{{${n}}}`);
  return { params, text, contact: contact ? { key: contact.key, name: contact.name } : null };
}

module.exports = { listAll, create, saveVars, getVars, getTemplate, cleanMapping, preview, fillVars, buildMetaTemplate, normalise, providerFor, FIELDS };
