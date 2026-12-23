// Automations (Phase 4A): on/off switches for the built-in reminder jobs,
// template "journeys" (lead follow-ups, pre-arrival, come-back offers…) and
// instant keyword replies. Everything new defaults to OFF.
// Rails: quiet hours, max N automated messages per guest per day, "no promos"
// honoured for Marketing templates, and a unique (automation, ref) log row
// claimed BEFORE sending so nothing is ever sent twice.
const { SiteSetting, Booking, WhatsAppLead, WhatsAppMessage, WAAutoLog, CrmContact } = require('../db/models');
const wa = require('./waProvider');
const tpl = require('./waTemplates');
const crm = require('./crm');
const { normalizePhone } = require('./waProvider/phone');

const KEY = 'wa_automations';
const PER_RUN = 30;

const BUILTINS = {
  checkin_reminder: { label: 'Check-in reminder', when: 'Day before check-in, 10 AM', templates: ['staydekho_checkin_reminder'] },
  balance_reminder: { label: 'Balance due reminder', when: 'Day before check-in, 10 AM (if balance pending)', templates: ['staydekho_balance_reminder'] },
  caretaker_alert:  { label: 'Caretaker / manager alert', when: 'Day before check-in, 10 AM', templates: ['staydekho_caretaker_checkin_reminder'] },
  evening_welfare:  { label: 'Evening welfare check', when: 'Check-in day, 6 PM', templates: ['staydekho_stay_checkin'] },
  review_request:   { label: 'Review request', when: 'Day after check-out, 10 AM', templates: ['staydekho_review_request'] },
};
// Sent the moment something happens; shown for visibility, not switchable here.
const EVENT_TEMPLATES = { booking_confirmed: { label: 'Booking confirmation', when: 'When a booking is confirmed', templates: ['staydekho_booking_confirmed', 'staydekho_booking_confirmed_ota'] }, payment_received: { label: 'Payment received', when: 'When a payment is recorded', templates: ['staydekho_payment_received'] } };

const JOURNEYS = {
  lead_followup_1: { label: 'Lead follow-up #1', desc: 'A lead went quiet after your last message', param: 'hours', def: 24, min: 6, max: 168, unit: 'hours after your last message', leadsOnly: true },
  lead_followup_2: { label: 'Lead follow-up #2', desc: 'Still quiet after follow-up #1', param: 'hours', def: 72, min: 12, max: 336, unit: 'hours after follow-up #1', leadsOnly: true },
  pre_arrival:     { label: 'Before arrival', desc: 'Location, what to bring, add-ons', param: 'days', def: 3, min: 2, max: 14, unit: 'days before check-in' },
  post_stay:       { label: 'Come back offer', desc: 'After their stay, if nothing is booked', param: 'days', def: 30, min: 7, max: 180, unit: 'days after check-out' },
  trip_anniversary: { label: '“Last year this time”', desc: 'A year after their trip, if nothing is booked', param: 'days', def: 30, min: 7, max: 60, unit: 'days before the trip’s anniversary' },
  occasion:        { label: 'Birthday & anniversary wish', desc: 'From the dates saved in Contacts', param: null },
};

// Sending lives in services/quoteFollow.js.
const QUOTE_RULES = { opened: { min: 1, max: 20 }, unopened: { min: 1, max: 20 } };
const QUOTE_DEFAULTS = {
  alert: true, auto: true,
  opened:   { enabled: false, hours: 3, since: null, text: 'Hi {name}, did you get a chance to look at the villas? 😊\n{dates} is still open right now. If you have any question, just reply here.\n\nYou can see everything and book here:\n{link}' },
  unopened: { enabled: false, hours: 4, since: null, text: 'Hi {name}, your villa quote for {dates} is ready 😊\nAll photos and the total price are on one page:\n{link}\n\nTell me if you want other dates or a different number of guests.' },
};

const DEFAULTS = {
  quiet_start: '21:00', quiet_end: '09:00', daily_cap: 1,
  builtins: Object.fromEntries(Object.keys(BUILTINS).map(k => [k, true])),
  journeys: Object.fromEntries(Object.entries(JOURNEYS).map(([k, j]) => [k, { enabled: false, template_id: '', mapping: [], only_quoted: true, ...(j.param ? { [j.param]: j.def } : {}) }])),
  keywords: [],
};

let cache = null;
async function getConfig() {
  if (cache) return cache;
  const row = await SiteSetting.findOne({ key: KEY }).lean();
  let saved = {};
  try { saved = JSON.parse(row?.value || '{}') || {}; } catch { saved = {}; }
  cache = {
    ...DEFAULTS, ...saved,
    builtins: { ...DEFAULTS.builtins, ...(saved.builtins || {}) },
    journeys: Object.fromEntries(Object.keys(JOURNEYS).map(k => [k, { ...DEFAULTS.journeys[k], ...((saved.journeys || {})[k] || {}) }])),
    keywords: Array.isArray(saved.keywords) ? saved.keywords : [],
    quote: {
      alert: saved.quote?.alert !== false,
      auto: saved.quote?.auto !== false,
      opened: { ...QUOTE_DEFAULTS.opened, ...(saved.quote?.opened || {}) },
      unopened: { ...QUOTE_DEFAULTS.unopened, ...(saved.quote?.unopened || {}) },
    },
  };
  return cache;
}
function bad(msg) { return Object.assign(new Error(msg), { status: 400 }); }
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

async function saveConfig(input = {}) {
  const cur = await getConfig();
  const next = JSON.parse(JSON.stringify(cur));
  for (const k of ['quiet_start', 'quiet_end']) if (k in input) { if (!HHMM.test(input[k])) throw bad('Quiet hours must be HH:MM'); next[k] = input[k]; }
  if ('daily_cap' in input) { const n = Number(input.daily_cap); if (!(n >= 1 && n <= 5)) throw bad('Daily limit must be 1–5'); next.daily_cap = Math.round(n); }
  if (input.builtins) for (const k of Object.keys(BUILTINS)) if (k in input.builtins) next.builtins[k] = !!input.builtins[k];
  if (input.journeys) {
    for (const [k, j] of Object.entries(JOURNEYS)) {
      const v = input.journeys[k]; if (!v) continue;
      const o = next.journeys[k];
      if ('template_id' in v) o.template_id = String(v.template_id || '');
      if ('mapping' in v) o.mapping = tpl.cleanMapping(v.mapping);
      if ('only_quoted' in v) o.only_quoted = !!v.only_quoted;
      if (j.param && j.param in v) { const n = Number(v[j.param]); if (!(n >= j.min && n <= j.max)) throw bad(`${j.label}: ${j.param} must be ${j.min}–${j.max}`); o[j.param] = Math.round(n); }
      if ('enabled' in v) o.enabled = !!v.enabled;
      if (o.enabled) {
        const t = await tpl.getTemplate(o.template_id);
        if (!t) throw bad(`${j.label}: pick a template before switching it on`);
        if (t.status !== 'APPROVED') throw bad(`${j.label}: the template must be approved`);
        if (j.leadsOnly && t.provider !== wa.active().name) throw bad(`${j.label}: use a template from the Leads number — follow-ups go out in the lead's own chat`);
        if (t.header && !t.header.text && t.header.format !== 'TEXT') throw bad(`${j.label}: templates with an image/video header aren't supported yet`);
      }
    }
  }
  if (input.quote) {
    for (const k of ['alert', 'auto']) if (k in input.quote) next.quote[k] = !!input.quote[k];
    for (const [k, r] of Object.entries(QUOTE_RULES)) {
      const v = input.quote[k], o = next.quote[k]; if (!v) continue;
      if ('hours' in v) { const n = Number(v.hours); if (!(n >= r.min && n <= r.max)) throw bad(`Quote follow-up: hours must be ${r.min}–${r.max}`); o.hours = Math.round(n); }
      if ('text' in v) {
        const t = String(v.text || '').trim();
        if (!t) throw bad('Quote follow-up: write the message');
        if (t.length > 1000) throw bad('Quote follow-up: max 1000 characters');
        const odd = (t.match(/\{[^}]*\}/g) || []).find(x => !/^\{(name|dates|villa|link)\}$/.test(x));
        if (odd) throw bad(`Quote follow-up: ${odd} is not a known field`);
        o.text = t;
      }
      if ('enabled' in v) { if (v.enabled && !o.enabled) o.since = new Date().toISOString(); o.enabled = !!v.enabled; }
    }
  }
  if (Array.isArray(input.keywords)) {
    if (input.keywords.length > 20) throw bad('Max 20 keyword replies');
    next.keywords = input.keywords.map((r, i) => {
      const keywords = [...new Set((Array.isArray(r.keywords) ? r.keywords : String(r.keywords || '').split(','))
        .map(x => String(x).trim().toLowerCase()).filter(Boolean))].slice(0, 15);
      const reply = String(r.reply || '').trim();
      if (!keywords.length) throw bad(`Keyword reply ${i + 1}: add at least one keyword`);
      if (!reply) throw bad(`Keyword reply ${i + 1}: write the reply`);
      if (reply.length > 1000) throw bad(`Keyword reply ${i + 1}: max 1000 characters`);
      const lines = (Array.isArray(r.lines) ? r.lines : ['leads']).filter(l => ['leads', 'guests'].includes(l));
      return { id: /^[a-z0-9]{6,16}$/.test(r.id || '') ? r.id : Math.random().toString(36).slice(2, 10), enabled: !!r.enabled, keywords, reply, lines: lines.length ? lines : ['leads'], skip_if_team: r.skip_if_team !== false };
    });
  }
  await SiteSetting.findOneAndUpdate({ key: KEY }, { key: KEY, value: JSON.stringify(next) }, { upsert: true });
  cache = next;
  return next;
}

async function builtinOn(id) {
  const c = await getConfig();
  return c.builtins[id] !== false;
}

// ── Time helpers (IST) ───────────────────────────────────
const istNow = () => new Date(Date.now() + 5.5 * 3600e3);
const istDay = (offsetDays = 0) => new Date(Date.now() + 5.5 * 3600e3 + offsetDays * 864e5).toISOString().slice(0, 10);
function istStartOfDay() { const d = istDay(); return new Date(d + 'T00:00:00+05:30'); }
const toMin = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
function isQuiet(cfg, at = new Date()) {
  const d = new Date(at.getTime() + 5.5 * 3600e3);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes(), s = toMin(cfg.quiet_start), e = toMin(cfg.quiet_end);
  if (s === e) return false;
  return s < e ? (m >= s && m < e) : (m >= s || m < e);
}

// ── Sending ──────────────────────────────────────────────
async function contactFor(phone, extra = {}) {
  const key = crm.keyOf(phone);
  const full = key ? await crm.get(key, 'admin').catch(() => null) : null;
  return { ...(full || {}), ...extra };
}

// Claims (automation, ref) first; a duplicate key means another run already has it.
async function claim(automation, ref, phone, name) {
  try { return await WAAutoLog.create({ automation, ref, phone, name, status: 'sending' }); }
  catch (e) { if (e.code === 11000) return null; throw e; }
}

async function sendJourney(id, t, jcfg, cfg, { ref, phone: rawPhone, name, booking, lead, extra }) {
  const phone = normalizePhone(rawPhone);
  if (!/^\d{11,15}$/.test(phone)) return 'bad_phone';
  const log = await claim(id, ref, phone, name || '');
  if (!log) return 'dup';
  const finish = (status, reason = '', message_id = null) => WAAutoLog.updateOne({ _id: log._id }, { $set: { status, reason, message_id, at: new Date() } });
  const contact = await contactFor(phone, { booking, ...(extra || {}) });
  if (t.category === 'MARKETING' && contact.no_promo) { await finish('skipped', 'Contact said no promos'); return 'skipped'; }
  const today = await WAAutoLog.countDocuments({ phone, status: 'sent', at: { $gte: istStartOfDay() } });
  // Release the claim so a later run (e.g. tomorrow for a follow-up) can still send it.
  if (today >= cfg.daily_cap) { await WAAutoLog.deleteOne({ _id: log._id }); return 'capped'; }
  if (!contact.name && name) contact.name = name;
  const params = tpl.fillVars(jcfg.mapping || [], contact, t.vars || 0);
  const inbox = require('./waInbox');
  const line = t.provider === wa.active().name ? 'leads' : 'guests';
  const chat = lead || await WhatsAppLead.findOne({ phone, line });
  const res = await inbox.deliver(
    { to: phone, lead: chat, provider: wa.get(t.provider), kind: lead ? 'chat' : 'notification', auto: true, sender: `auto:${id}` },
    { type: 'template', name: t.name, language: t.language || 'en', body: params });
  await finish(res.ok ? 'sent' : 'failed', res.ok ? '' : String(res.error?.detail || res.error?.code || 'failed').slice(0, 300), res.message?._id || null);
  return res.ok ? 'sent' : 'failed';
}

// crm.lookup matches on the last 10 digits, so "98765 43210" style booking phones still count.
async function hasUpcoming(phone) {
  const c = await crm.lookup(phone, 'admin').catch(() => null);
  return !!c?.next_stay;
}

const bookingCtx = b => ({ property: b.property_id?.name || '', checkin: b.checkin, checkout: b.checkout, guests: b.guests, booking_no: b.booking_no });

// Each finder returns [{ ref, phone, name, booking?, lead?, extra? }].
const FINDERS = {
  async lead_followup_1(j) {
    const cutoff = new Date(Date.now() - j.hours * 3600e3);
    const q = { line: 'leads', status: { $nin: ['converted', 'lost'] }, last_direction: 'outbound', last_inbound_at: { $ne: null }, last_msg_at: { $lte: cutoff, $gte: new Date(Date.now() - 14 * 864e5) } };
    if (j.only_quoted) q.status = 'quoted';
    const leads = await WhatsAppLead.find(q).limit(200);
    const out = [];
    for (const l of leads) {
      if (await hasUpcoming(l.phone)) continue;
      out.push({ ref: `${l._id}:${+new Date(l.last_inbound_at)}`, phone: l.phone, name: l.name, lead: l });
    }
    return out;
  },
  async lead_followup_2(j) {
    const firsts = await WAAutoLog.find({ automation: 'lead_followup_1', status: 'sent', at: { $lte: new Date(Date.now() - j.hours * 3600e3), $gte: new Date(Date.now() - 30 * 864e5) } }).lean();
    const out = [];
    for (const f of firsts) {
      const [leadId, cycle] = f.ref.split(':');
      const l = await WhatsAppLead.findById(leadId).catch(() => null);
      if (!l || ['converted', 'lost'].includes(l.status) || String(+new Date(l.last_inbound_at)) !== cycle) continue;
      if (await hasUpcoming(l.phone)) continue;
      out.push({ ref: f.ref, phone: l.phone, name: l.name, lead: l });
    }
    return out;
  },
  async pre_arrival(j) {
    const bs = await Booking.find({ checkin: istDay(j.days), status: 'confirmed', guest_phone: { $nin: ['', null] } }).populate('property_id', 'name').lean();
    return bs.map(b => ({ ref: String(b._id), phone: b.guest_phone, name: b.guest_name, booking: bookingCtx(b) }));
  },
  async post_stay(j) {
    const bs = await Booking.find({ checkout: istDay(-j.days), status: { $in: ['checked_out', 'confirmed'] }, guest_phone: { $nin: ['', null] } }).populate('property_id', 'name').lean();
    const out = [];
    for (const b of bs) if (!(await hasUpcoming(b.guest_phone))) out.push({ ref: String(b._id), phone: b.guest_phone, name: b.guest_name, booking: bookingCtx(b) });
    return out;
  },
  async trip_anniversary(j) {
    const target = istDay(j.days);
    const lastYear = `${Number(target.slice(0, 4)) - 1}${target.slice(4)}`;
    const bs = await Booking.find({ checkin: lastYear, status: { $in: ['checked_out', 'confirmed', 'checked_in'] }, guest_phone: { $nin: ['', null] } }).populate('property_id', 'name').lean();
    const out = [];
    for (const b of bs) if (!(await hasUpcoming(b.guest_phone))) out.push({ ref: `${b._id}:${target.slice(0, 4)}`, phone: b.guest_phone, name: b.guest_name, booking: bookingCtx(b) });
    return out;
  },
  async occasion() {
    const today = istDay(), md = today.slice(5);
    const rows = await CrmContact.find({ $or: [{ birthday: { $regex: `-${md}$` } }, { anniversary: { $regex: `-${md}$` } }] }).lean();
    const out = [];
    for (const r of rows) {
      const c = await crm.lookup(r.key, 'admin');
      if (!c) continue;
      for (const [field, label] of [['birthday', 'Birthday'], ['anniversary', 'Anniversary']]) {
        if ((r[field] || '').endsWith('-' + md)) out.push({ ref: `${r.key}:${today.slice(0, 4)}:${field}`, phone: c.phone, name: c.name, extra: { occasion: label } });
      }
    }
    return out;
  },
};

let running = false;
async function run({ force = false } = {}) {
  if (running) return { skipped: 'already running' };
  running = true;
  const summary = {};
  try {
    const cfg = await getConfig();
    if (!force && isQuiet(cfg)) return { skipped: 'quiet hours' };
    // A row left "sending" by a crash: the send may have gone out, so never retry it.
    await WAAutoLog.updateMany({ status: 'sending', at: { $lt: new Date(Date.now() - 10 * 60e3) } }, { $set: { status: 'failed', reason: 'Interrupted — not retried' } });
    for (const [id, j] of Object.entries(cfg.journeys)) {
      if (!j.enabled) continue;
      const t = await tpl.getTemplate(j.template_id);
      if (!t || t.status !== 'APPROVED') { summary[id] = 'template not approved'; continue; }
      const found = await FINDERS[id](j);
      const tally = {};
      let sentHere = 0;
      for (const c of found) {
        if (sentHere >= PER_RUN) break;
        const r = await sendJourney(id, t, j, cfg, c).catch(e => { console.error(`WA automation ${id} error:`, e.message); return 'error'; });
        tally[r] = (tally[r] || 0) + 1;
        if (r === 'sent' || r === 'failed') sentHere++;
      }
      summary[id] = tally;
    }
    return summary;
  } finally { running = false; }
}

// Test a journey's template + variables on the admin's own phone. Not logged in WAAutoLog.
async function testJourney(id, phoneRaw) {
  const cfg = await getConfig();
  if (!Object.prototype.hasOwnProperty.call(JOURNEYS, id)) throw bad('Unknown automation');
  const j = cfg.journeys[id];
  const t = await tpl.getTemplate(j.template_id);
  if (!t) throw bad('Pick a template first');
  const phone = normalizePhone(phoneRaw);
  if (!/^\d{11,15}$/.test(phone)) throw bad('Enter your WhatsApp number');
  const sample = await contactFor(phone, { booking: { property: 'Aravali Pool Villa', checkin: istDay(3), checkout: istDay(5), guests: 12, booking_no: 42 }, occasion: 'Birthday' });
  const params = tpl.fillVars(j.mapping || [], sample, t.vars || 0);
  const res = await require('./waInbox').deliver({ to: phone, provider: wa.get(t.provider), kind: 'notification', sender: `auto-test:${id}` },
    { type: 'template', name: t.name, language: t.language || 'en', body: params });
  if (!res.ok) throw Object.assign(new Error(`Test failed: ${res.error?.detail || res.error?.code || 'provider error'}`), { status: 502 });
  return { phone, text: t.body.replace(/\{\{(\d+)\}\}/g, (_, n) => params[n - 1] ?? '') };
}

// ── Keyword replies (called from waInbox.recordInbound) ───
function kwMatch(text, kw) {
  const esc = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, 'iu').test(text);
}
async function onInbound(lead, text) {
  if (!text || !lead) return null;
  const cfg = await getConfig();
  const rule = cfg.keywords.find(r => r.enabled && r.lines.includes(lead.line || 'leads') && r.keywords.some(k => kwMatch(text, k)));
  if (!rule) return null;
  if (rule.skip_if_team) {
    const human = await WhatsAppMessage.exists({ lead_id: lead._id, direction: 'outbound', kind: 'chat', sender: { $not: /^(auto|auto-reply|system|broadcast)/ }, created_at: { $gte: new Date(Date.now() - 30 * 60e3) } });
    if (human) return null;
  }
  const log = await claim('keyword', `${lead._id}:${rule.id}:${istDay()}`, lead.phone, lead.name || '');
  if (!log) return null;
  const first = String(lead.name || '').trim().split(/\s+/)[0];
  const reply = rule.reply.replace(/\{name\}/g, first || 'there');
  const res = await require('./waInbox').deliver({ lead, kind: 'chat', auto: true, sender: 'auto:keyword' }, { type: 'text', text: reply });
  await WAAutoLog.updateOne({ _id: log._id }, { $set: { status: res.ok ? 'sent' : 'failed', reason: res.ok ? rule.keywords[0] : String(res.error?.detail || 'failed'), message_id: res.message?._id || null, at: new Date() } });
  return res.ok;
}

// ── Overview for the admin page ──────────────────────────
async function overview() {
  const cfg = await getConfig();
  const since = new Date(Date.now() - 7 * 864e5);
  const tplNames = [...Object.values(BUILTINS), ...Object.values(EVENT_TEMPLATES)].flatMap(b => b.templates);
  const [notif, logs] = await Promise.all([
    WhatsAppMessage.aggregate([{ $match: { kind: 'notification', template_name: { $in: tplNames }, created_at: { $gte: since } } }, { $group: { _id: { t: '$template_name', s: '$status' }, n: { $sum: 1 } } }]),
    WAAutoLog.aggregate([{ $match: { at: { $gte: since } } }, { $group: { _id: { a: '$automation', s: '$status' }, n: { $sum: 1 } } }]),
  ]);
  const statFor = names => {
    const o = { sent: 0, failed: 0 };
    for (const x of notif) if (names.includes(x._id.t)) { if (x._id.s === 'failed') o.failed += x.n; else o.sent += x.n; }
    return o;
  };
  const logStat = a => { const o = { sent: 0, failed: 0, skipped: 0 }; for (const x of logs) if (x._id.a === a && o[x._id.s] != null) o[x._id.s] += x.n; return o; };
  return {
    config: cfg,
    quiet_now: isQuiet(cfg),
    builtins: Object.entries(BUILTINS).map(([id, b]) => ({ id, ...b, enabled: cfg.builtins[id] !== false, week: statFor(b.templates) })),
    events: Object.entries(EVENT_TEMPLATES).map(([id, b]) => ({ id, ...b, week: statFor(b.templates) })),
    journeys: Object.entries(JOURNEYS).map(([id, j]) => ({ id, ...j, week: logStat(id) })),
    keyword_week: logStat('keyword'),
    quote_week: { opened: logStat('quote_opened'), unopened: logStat('quote_unopened') },
  };
}

async function recentLog(automation, limit = 50) {
  const q = automation ? { automation } : {};
  return WAAutoLog.find(q).sort({ at: -1 }).limit(Math.min(Number(limit) || 50, 200)).lean();
}

module.exports = { getConfig, saveConfig, builtinOn, run, testJourney, onInbound, overview, recentLog, isQuiet, kwMatch, BUILTINS, JOURNEYS, _reset: () => { cache = null; } };
