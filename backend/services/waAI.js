// AI assistant for the WhatsApp inbox (Phase 4B), on the Claude API.
// Suggest-reply / extract / summary only ever return text to a human; the
// auto-reply worker is the one place the AI sends by itself, and it is OFF
// by default, has a test mode, and hands money/booking topics to the team.
// Never sent to the model: phone numbers, ID photos, payments, quote amounts.
const { SiteSetting, WhatsAppLead, WhatsAppMessage, Property, Booking, IcalBlock, WAAIUsage } = require('../db/models');
const crm = require('./crm');

const KEY = 'wa_ai';
const MODELS = {
  opus:  { id: 'claude-opus-5-5',  label: 'Claude Opus 5.5',  in: 4,    out: 20,   cacheRead: 0.20, cacheWrite: 5 },
  haiku: { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', in: 0.10, out: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
};
const HUMAN_SENDER_NOT = /^(ai|auto|auto-reply|auto-reply-test|system|broadcast)/;

const DEFAULTS = {
  enabled: false,
  team_access: true,
  model: 'haiku',          // every chat
  hot_model: 'opus',       // 🔥 hot leads ('' = same as model)
  monthly_limit_inr: 5000,
  usd_inr: 88,
  playbook: { rules: '', faqs: '', examples: [] },
  auto: { enabled: false, mode: 'test', when: 'night', night_start: '23:00', night_end: '08:00', delay_min: 10, max_per_chat: 3, lines: ['leads'] },
};

let client = null;
function getClient() {
  if (client) return client;
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const Anthropic = require('@anthropic-ai/sdk');
  client = new (Anthropic.default || Anthropic)();
  return client;
}
const isConfigured = () => !!(client || process.env.ANTHROPIC_API_KEY);

function bad(msg, status = 400) { return Object.assign(new Error(msg), { status }); }

// ── Settings ─────────────────────────────────────────────
let cache = null;
async function getConfig() {
  if (cache) return cache;
  const row = await SiteSetting.findOne({ key: KEY }).lean();
  let s = {};
  try { s = JSON.parse(row?.value || '{}') || {}; } catch { s = {}; }
  cache = { ...DEFAULTS, ...s, playbook: { ...DEFAULTS.playbook, ...(s.playbook || {}) }, auto: { ...DEFAULTS.auto, ...(s.auto || {}) } };
  return cache;
}
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const clip = (v, n) => String(v ?? '').trim().slice(0, n);

async function saveConfig(input = {}) {
  const next = JSON.parse(JSON.stringify(await getConfig()));
  for (const k of ['enabled', 'team_access']) if (k in input) next[k] = !!input[k];
  if ('model' in input) { if (!MODELS[input.model]) throw bad('Unknown model'); next.model = input.model; }
  if ('hot_model' in input) { if (input.hot_model && !MODELS[input.hot_model]) throw bad('Unknown model'); next.hot_model = input.hot_model || ''; }
  if ('monthly_limit_inr' in input) { const n = Number(input.monthly_limit_inr); if (!(n >= 0 && n <= 200000)) throw bad('Monthly limit must be ₹0–2,00,000'); next.monthly_limit_inr = Math.round(n); }
  if ('usd_inr' in input) { const n = Number(input.usd_inr); if (!(n >= 50 && n <= 200)) throw bad('Dollar rate looks wrong'); next.usd_inr = n; }
  if (input.playbook) {
    const p = input.playbook;
    if ('rules' in p) next.playbook.rules = clip(p.rules, 6000);
    if ('faqs' in p) next.playbook.faqs = clip(p.faqs, 6000);
    if ('examples' in p) {
      if (!Array.isArray(p.examples) || p.examples.length > 40) throw bad('Max 40 example replies');
      next.playbook.examples = p.examples.map(e => ({ guest: clip(e.guest, 600), reply: clip(e.reply, 800) })).filter(e => e.reply);
    }
  }
  if (input.auto) {
    const a = input.auto, o = next.auto;
    if ('enabled' in a) o.enabled = !!a.enabled;
    if ('mode' in a) { if (!['test', 'live'].includes(a.mode)) throw bad('Mode must be test or live'); o.mode = a.mode; }
    if ('when' in a) { if (!['night', 'unanswered'].includes(a.when)) throw bad('Pick when the AI should answer'); o.when = a.when; }
    for (const k of ['night_start', 'night_end']) if (k in a) { if (!HHMM.test(a[k])) throw bad('Night time must be HH:MM'); o[k] = a[k]; }
    if ('delay_min' in a) { const n = Number(a.delay_min); if (!(n >= 2 && n <= 120)) throw bad('Wait time must be 2–120 minutes'); o.delay_min = Math.round(n); }
    if ('max_per_chat' in a) { const n = Number(a.max_per_chat); if (!(n >= 1 && n <= 6)) throw bad('Max AI replies per chat must be 1–6'); o.max_per_chat = Math.round(n); }
    if ('lines' in a) { const l = (Array.isArray(a.lines) ? a.lines : []).filter(x => ['leads', 'guests'].includes(x)); o.lines = l.length ? l : ['leads']; }
  }
  await SiteSetting.findOneAndUpdate({ key: KEY }, { key: KEY, value: JSON.stringify(next) }, { upsert: true });
  cache = next;
  return next;
}

// ── Spend ────────────────────────────────────────────────
function istMonthStart() {
  const d = new Date(Date.now() + 5.5 * 3600e3);
  return new Date(`${d.toISOString().slice(0, 7)}-01T00:00:00+05:30`);
}
let spendCache = null;
async function monthSpend() {
  if (spendCache && Date.now() - spendCache.at < 20e3) return spendCache.v;
  const rows = await WAAIUsage.aggregate([{ $match: { at: { $gte: istMonthStart() } } }, { $group: { _id: '$kind', usd: { $sum: '$cost_usd' }, n: { $sum: 1 } } }]);
  const cfg = await getConfig();
  const usd = rows.reduce((a, r) => a + r.usd, 0);
  const v = { usd, inr: usd * cfg.usd_inr, by_kind: Object.fromEntries(rows.map(r => [r._id, { n: r.n, inr: Math.round(r.usd * cfg.usd_inr * 100) / 100 }])) };
  spendCache = { at: Date.now(), v };
  return v;
}
async function assertUsable() {
  const cfg = await getConfig();
  if (!cfg.enabled) throw bad('AI assistant is switched off (Settings → ✨ AI Assistant)', 409);
  if (!isConfigured()) throw bad('AI is not connected yet — add ANTHROPIC_API_KEY on Railway', 409);
  const s = await monthSpend();
  if (cfg.monthly_limit_inr > 0 && s.inr >= cfg.monthly_limit_inr) throw bad(`This month's AI limit (₹${cfg.monthly_limit_inr.toLocaleString('en-IN')}) is used up — raise it in ✨ AI Assistant`, 429);
  return cfg;
}

function costUsd(m, u) {
  return ((u.input_tokens || 0) * m.in + (u.output_tokens || 0) * m.out + (u.cache_read_input_tokens || 0) * m.cacheRead + (u.cache_creation_input_tokens || 0) * m.cacheWrite) / 1e6;
}

// ── Prompt ───────────────────────────────────────────────
function systemPrompt(cfg) {
  const p = cfg.playbook;
  const ex = (p.examples || []).map((e, i) => `Example ${i + 1}\n${e.guest ? `Guest: ${e.guest}\n` : ''}StayDekho: ${e.reply}`).join('\n\n');
  return `You write WhatsApp messages for StayDekho, a small team in Udaipur, Rajasthan that rents private villas and homestays to groups (friends' trips, families, bachelor/birthday parties, offsites). You reply as a member of the StayDekho team, never as an AI or assistant.

How StayDekho writes on WhatsApp:
- Always write in English, even if the guest writes in Hindi or Hinglish. Simple, everyday English an Indian guest reads easily.
- Sound like a friendly person typing on their phone: short messages, usually 1–4 lines. Contractions are fine (we've, you'll, it's).
- Answer what the guest actually asked first. Add at most one useful extra detail.
- Ask at most one question at a time, and only when you need it (dates, group size, kind of trip).
- Use the guest's first name now and then, not in every message.
- Zero or one emoji. No bullet points, no headings, no bold, no long lists.
- Never use stock phrases like "Certainly!", "I'd be happy to assist", "Thank you for reaching out", "Dear valued guest", "Feel free to", "Rest assured", "I hope this helps".
- Only mention villas, facts, timings and availability given in the context below. If something isn't there, don't make it up — say you'll check.
- Never quote a price, total, discount or offer. Where a price would go, write [price] so the team fills it in.
- Never confirm a booking, payment or refund yourself.
- Only talk about StayDekho stays and the guest's trip to Udaipur. If asked about anything else, steer back politely.

${p.rules ? `Team rules (always follow):\n${p.rules}\n\n` : ''}${p.faqs ? `Standard answers:\n${p.faqs}\n\n` : ''}${ex ? `Replies the team has sent before. Match their tone and length:\n\n${ex}\n` : ''}`.trim();
}

const fmtTime = d => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
function msgLine(m) {
  let text = m.text || '';
  if (!text && m.type === 'template') text = `(template ${m.template_name}${m.template_params?.length ? ': ' + m.template_params.join(', ') : ''})`;
  if (m.media_type) text = `[${m.media_type}]${text ? ' ' + text : ''}`;
  if (m.type === 'location') text = '[shared a location]';
  let who = 'Guest';
  if (m.direction === 'outbound') who = m.kind === 'chat' ? (m.sender === 'ai' ? 'StayDekho (AI)' : 'StayDekho') : 'StayDekho (automatic message)';
  return `[${fmtTime(m.created_at)}] ${who}: ${text.slice(0, 700)}`;
}

function parseList(s) { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } }

async function villasFor(lead) {
  const props = await Property.find({ status: 'Active' }).lean();
  const want = lead.guests || 0;
  let list = props.filter(p => !want || (p.guests || 0) >= want);
  if (!list.length) list = props;
  list.sort((a, b) => Math.abs((a.guests || 0) - want) - Math.abs((b.guests || 0) - want));
  list = list.slice(0, want ? 6 : 8);
  let day = null;
  if (lead.travel_date) day = new Date(new Date(lead.travel_date).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const busy = new Set();
  if (day) {
    const ids = list.map(p => p._id);
    const [bks, blocks] = await Promise.all([
      Booking.find({ property_id: { $in: ids }, status: { $in: ['pending', 'confirmed', 'checked_in'] }, checkin: { $lte: day }, checkout: { $gt: day } }).select('property_id').lean(),
      IcalBlock.find({ property_id: { $in: ids }, start_date: { $lte: day }, end_date: { $gt: day } }).select('property_id').lean(),
    ]);
    [...bks, ...blocks].forEach(b => busy.add(String(b.property_id)));
  }
  return list.map(p => {
    const rules = parseList(p.rules).map(r => (typeof r === 'string' ? r : r?.text || '')).filter(Boolean).slice(0, 6);
    return [
      `• ${p.name} — ${p.location}. Sleeps up to ${p.guests}, ${p.beds} bedrooms, ${p.bathrooms} bathrooms.`,
      p.amenities ? `  Amenities: ${String(p.amenities).slice(0, 220)}` : '',
      p.description ? `  About: ${String(p.description).replace(/\s+/g, ' ').slice(0, 260)}` : '',
      `  Check-in ${p.checkin_time}, check-out ${p.checkout_time}.${p.map_url ? ` Map: ${p.map_url}` : ''}`,
      rules.length ? `  House rules: ${rules.join('; ')}` : '',
      day ? `  ${busy.has(String(p._id)) ? '❌ Booked' : '✅ Free'} on ${day}` : '',
    ].filter(Boolean).join('\n');
  }).join('\n');
}

async function contextFor(lead, { upTo } = {}) {
  const q = { lead_id: lead._id };
  if (upTo) q.created_at = { $lte: upTo };
  const msgs = (await WhatsAppMessage.find(q).sort({ created_at: -1 }).limit(30).lean()).reverse();
  const hist = await crm.lookup(lead.phone, 'admin').catch(() => null);
  const facts = [
    lead.name ? `Guest name: ${lead.name}` : '',
    lead.trip_text || lead.travel_date ? `Trip: ${lead.trip_text || fmtTime(lead.travel_date).split(',')[0]}` : '',
    lead.guests ? `Group size: ${lead.guests}` : '',
    lead.budget ? `Budget they mentioned: ₹${Number(lead.budget).toLocaleString('en-IN')}` : '',
    hist?.stays ? `Past guest: ${hist.stays} stay(s)${hist.fav_property ? `, likes ${hist.fav_property}` : ''}${hist.last_stay ? `, last stay ${hist.last_stay}` : ''}` : '',
    hist?.next_stay ? `Has an upcoming booking on ${hist.next_stay}` : '',
    lead.notes ? `Team notes: ${String(lead.notes).slice(0, 500)}` : '',
  ].filter(Boolean).join('\n');
  const today = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return `Today is ${today}.\n\nAbout this guest:\n${facts || '(nothing known yet)'}\n\nVillas that may fit:\n${await villasFor(lead) || '(no villa data)'}\n\nChat so far (oldest first):\n${msgs.map(msgLine).join('\n') || '(no messages)'}`;
}

// ── Claude call ──────────────────────────────────────────
function modelFor(cfg, lead, override) {
  if (override && MODELS[override]) return override;
  if (cfg.hot_model && lead) {
    const temp = require('./waLeadScore').score(lead.toObject ? lead.toObject() : lead).temp;
    if (temp === 'hot') return cfg.hot_model;
  }
  return cfg.model;
}

async function call({ cfg, modelKey, task, context, schema, kind, lead, by, maxTokens = 4000 }) {
  const c = getClient();
  if (!c) throw bad('AI is not connected yet — add ANTHROPIC_API_KEY on Railway', 409);
  const m = MODELS[modelKey];
  const req = {
    model: m.id,
    max_tokens: maxTokens,
    system: [{ type: 'text', text: systemPrompt(cfg), cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: `${context}\n\n---\n${task}` }],
    output_config: { effort: 'low', ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
  };
  let res;
  try {
    // Opus can decline on a safety false-positive; the server-side fallback retries it on another model.
    res = modelKey === 'opus'
      ? await c.beta.messages.create({ ...req, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await c.messages.create(req);
  } catch (e) {
    console.error('Claude API error:', e.status || '', e.message);
    throw bad(e.status === 401 ? 'The Anthropic API key is wrong — check ANTHROPIC_API_KEY on Railway'
      : e.status === 429 ? 'AI is busy right now — try again in a minute'
      : e.status === 400 && /credit|balance/i.test(e.message) ? 'Anthropic credit balance is empty — add credit at console.anthropic.com'
      : 'AI could not answer right now — try again', 502);
  }
  const u = res.usage || {};
  const cost = costUsd(m, u);
  spendCache = null;
  const text = (res.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  const row = await WAAIUsage.create({ kind, model: m.id, lead_id: lead?._id || null, by: by || '', input_tokens: u.input_tokens || 0, output_tokens: u.output_tokens || 0, cache_read: u.cache_read_input_tokens || 0, cache_write: u.cache_creation_input_tokens || 0, cost_usd: cost });
  if (res.stop_reason === 'refusal') throw bad('AI declined this one — please reply yourself', 422);
  if (!text) throw bad('AI returned an empty answer — try again', 502);
  let data = text;
  if (schema) { try { data = JSON.parse(text); } catch { throw bad('AI answer was garbled — try again', 502); } }
  return { data, row, cost_inr: Math.round(cost * cfg.usd_inr * 100) / 100, model: m.label };
}

// ── Features ─────────────────────────────────────────────
const TWEAKS = {
  shorter: 'Rewrite this draft shorter — keep only what matters.',
  warmer: 'Rewrite this draft a little warmer and more personal, same length or shorter.',
  detail: 'Rewrite this draft with a bit more useful detail for the guest, still WhatsApp-short.',
};
async function suggest(lead, { tweak, draft, by, model } = {}) {
  const cfg = await assertUsable();
  let task = 'Write the next WhatsApp message StayDekho should send in this chat. Reply with the message text only — nothing before or after it.';
  if (tweak) {
    if (!TWEAKS[tweak] || !draft) throw bad('Nothing to rewrite');
    task = `Current draft of the next message:\n"""${clip(draft, 1500)}"""\n\n${TWEAKS[tweak]} Reply with the message text only.`;
  }
  const r = await call({ cfg, modelKey: modelFor(cfg, lead, model), task, context: await contextFor(lead), kind: 'suggest', lead, by, maxTokens: 3000 });
  return { text: r.data.replace(/^["']|["']$/g, ''), cost_inr: r.cost_inr, model: r.model };
}

const EXTRACT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['name', 'checkin', 'checkout', 'trip_text', 'guests', 'budget', 'occasion', 'villa_interest'],
  properties: {
    name: { type: 'string', description: "Guest's name if they said it, else empty" },
    checkin: { type: 'string', description: 'Check-in date YYYY-MM-DD, or empty if unknown' },
    checkout: { type: 'string', description: 'Check-out date YYYY-MM-DD, or empty' },
    trip_text: { type: 'string', description: 'Dates as a short label like "20–22 Dec", or empty' },
    guests: { type: 'string', description: 'Total people as digits, or empty' },
    budget: { type: 'string', description: 'Budget in rupees as digits (per night or total, as said), or empty' },
    occasion: { type: 'string', description: 'e.g. birthday, bachelor party, family trip, or empty' },
    villa_interest: { type: 'string', description: 'Villa(s) they asked about, or empty' },
  },
};
async function extract(lead, { by } = {}) {
  const cfg = await assertUsable();
  const r = await call({ cfg, modelKey: cfg.model, task: 'From the chat, pull out what the GUEST said about their trip. Only facts they stated — leave a field empty if unsure. Resolve dates like "next Friday" using today\'s date. Answer as JSON.', context: await contextFor(lead), schema: EXTRACT_SCHEMA, kind: 'extract', lead, by, maxTokens: 2000 });
  const d = r.data, num = v => (/^\d{1,7}$/.test(String(v || '').replace(/[,\s]/g, '')) ? Number(String(v).replace(/[,\s]/g, '')) : null);
  const date = v => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  return { fields: { name: clip(d.name, 80), checkin: date(d.checkin), checkout: date(d.checkout), trip_text: clip(d.trip_text, 60), guests: num(d.guests), budget: num(d.budget), occasion: clip(d.occasion, 60), villa_interest: clip(d.villa_interest, 120) }, cost_inr: r.cost_inr, model: r.model };
}

async function summary(lead, { by } = {}) {
  const cfg = await assertUsable();
  const r = await call({ cfg, modelKey: cfg.model, task: 'Summarise this chat for a teammate taking it over, in 2–3 short plain lines: what the guest wants, what we have already told them, and what is pending. No greeting, no bullets.', context: await contextFor(lead), kind: 'summary', lead, by, maxTokens: 2000 });
  return { text: r.data, cost_inr: r.cost_inr, model: r.model };
}

// Points in old chats where a guest wrote and a human replied next — used to compare models and to make teacher examples.
async function samplePoints(n) {
  const leads = await WhatsAppLead.find({ line: 'leads', msgs_in: { $gte: 2 }, msgs_out: { $gte: 1 } }).sort({ last_msg_at: -1 }).limit(n * 4).lean();
  const out = [];
  for (const l of leads) {
    if (out.length >= n) break;
    const msgs = await WhatsAppMessage.find({ lead_id: l._id, kind: 'chat' }).sort({ created_at: 1 }).limit(80).lean();
    for (let i = msgs.length - 1; i > 0; i--) {
      const m = msgs[i], prev = msgs[i - 1];
      if (m.direction === 'outbound' && !HUMAN_SENDER_NOT.test(m.sender || '') && prev.direction === 'inbound' && (prev.text || '').trim()) {
        out.push({ lead: l, upTo: prev.created_at, guest: prev.text, actual: m.text || '' });
        break;
      }
    }
  }
  return out;
}

async function compare(n, by) {
  const cfg = await assertUsable();
  const pts = await samplePoints(Math.min(Math.max(Number(n) || 10, 1), 20));
  const task = 'Write the next WhatsApp message StayDekho should send in this chat. Reply with the message text only.';
  return Promise.all(pts.map(async p => {
    const context = await contextFor(p.lead, { upTo: p.upTo });
    const [o, h] = await Promise.all(['opus', 'haiku'].map(k => call({ cfg, modelKey: k, task, context, kind: 'compare', lead: p.lead, by, maxTokens: 3000 }).then(r => r.data).catch(e => `(failed: ${e.message})`)));
    const flip = Math.random() < 0.5;
    return { lead_name: p.lead.name || 'Guest', guest: clip(p.guest, 400), actual: clip(p.actual, 600), a: { model: flip ? 'haiku' : 'opus', text: flip ? h : o }, b: { model: flip ? 'opus' : 'haiku', text: flip ? o : h } };
  }));
}

async function teach(n, by) {
  const cfg = await assertUsable();
  const pts = await samplePoints(Math.min(Math.max(Number(n) || 10, 1), 20));
  const task = 'Write the ideal next WhatsApp message StayDekho should send in this chat — the kind a great team member would send. Reply with the message text only.';
  return Promise.all(pts.map(async p => {
    const r = await call({ cfg, modelKey: 'opus', task, context: await contextFor(p.lead, { upTo: p.upTo }), kind: 'teach', lead: p.lead, by, maxTokens: 3000 }).catch(e => ({ data: '', err: e.message }));
    return { guest: clip(p.guest, 600), reply: clip(r.data, 800), actual: clip(p.actual, 600), error: r.err || '' };
  }));
}

// ── Auto-reply worker ────────────────────────────────────
const AUTO_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['action', 'reply', 'reason'],
  properties: {
    action: { type: 'string', enum: ['reply', 'handoff'] },
    reply: { type: 'string', description: 'The WhatsApp message to send now' },
    reason: { type: 'string', description: 'For handoff: what the team needs to handle, in a few words. Else empty.' },
  },
};
const AUTO_TASK = `You are covering the chat while the team is away. Decide what to send to the guest's latest message.
- action "reply": you can fully answer from the context (location, timings, amenities, capacity, availability, house rules), or you need to ask the guest for missing trip details (dates, group size, kind of trip).
- action "handoff": the guest wants a price/quote and you already know their dates and group size, or they want a discount, to book/confirm/pay, a refund, have a complaint, ask something not in the context, or you are not sure. Then "reply" must be a short, natural holding message like "Let me check this with the team, someone will get back to you shortly." and "reason" says what they need.
Never say you are an AI. Reply as JSON.`;

const toMin = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
function isNight(a, at = new Date()) {
  const d = new Date(at.getTime() + 5.5 * 3600e3), m = d.getUTCHours() * 60 + d.getUTCMinutes(), s = toMin(a.night_start), e = toMin(a.night_end);
  return s === e ? false : s < e ? (m >= s && m < e) : (m >= s || m < e);
}

async function lastHumanAt(leadId) {
  const m = await WhatsAppMessage.findOne({ lead_id: leadId, direction: 'outbound', kind: 'chat', sender: { $not: HUMAN_SENDER_NOT } }).sort({ created_at: -1 }).select('created_at').lean();
  return m?.created_at || null;
}

let running = false;
async function autoTick(now = new Date()) {
  if (running) return { skipped: 'running' };
  running = true;
  const done = [];
  try {
    const cfg = await getConfig();
    const a = cfg.auto;
    if (!cfg.enabled || !a.enabled || !isConfigured()) return { skipped: 'off' };
    if (a.when === 'night' && !isNight(a, now)) return { skipped: 'daytime' };
    const s = await monthSpend();
    if (cfg.monthly_limit_inr > 0 && s.inr >= cfg.monthly_limit_inr) return { skipped: 'limit' };
    const delay = a.when === 'night' ? 1 : a.delay_min;
    const leads = await WhatsAppLead.find({
      line: { $in: a.lines }, last_direction: 'inbound', awaiting_since: { $ne: null }, status: { $nin: ['converted', 'lost'] },
      last_inbound_at: { $lte: new Date(now - delay * 60e3), $gte: new Date(now - 20 * 3600e3) },
    }).sort({ last_inbound_at: 1 }).limit(10);
    for (const l of leads) {
      if (l.ai?.seen_at && +l.ai.seen_at === +l.last_inbound_at) continue;
      // Claim this guest message so two ticks (or two servers) never answer it twice.
      const claimed = await WhatsAppLead.findOneAndUpdate({ _id: l._id, last_inbound_at: l.last_inbound_at, 'ai.seen_at': l.ai?.seen_at ?? null }, { $set: { 'ai.seen_at': l.last_inbound_at } }, { new: true });
      if (!claimed) continue;
      const human = await lastHumanAt(l._id);
      if (human && now - human < 60 * 60e3) { done.push([l.phone, 'team active']); continue; }
      if (l.ai?.handoff_at && (!human || l.ai.handoff_at > human)) { done.push([l.phone, 'already handed off']); continue; }
      const aiCount = await WhatsAppMessage.countDocuments({ lead_id: l._id, sender: 'ai', ...(human ? { created_at: { $gt: human } } : {}) });
      const live = a.mode === 'live';
      if (live && aiCount >= a.max_per_chat) { await handoff(claimed, `AI replied ${aiCount} times — over to the team`); done.push([l.phone, 'max reached']); continue; }
      let r;
      try { r = await call({ cfg, modelKey: modelFor(cfg, claimed), task: AUTO_TASK, context: await contextFor(claimed), schema: AUTO_SCHEMA, kind: live ? 'auto' : 'auto_test', lead: claimed, by: 'auto', maxTokens: 3000 }); }
      catch (e) { done.push([l.phone, 'error: ' + e.message]); continue; }
      const { action, reply, reason } = r.data;
      await WAAIUsage.updateOne({ _id: r.row._id }, { $set: { action, text: `${reply}${reason ? `\n[${reason}]` : ''}`.slice(0, 1500) } });
      if (!live) {
        claimed.ai.draft = action === 'handoff' ? `${reply}\n\n→ Would hand over: ${reason}` : reply;
        claimed.ai.draft_at = new Date();
        await claimed.save();
        require('./waInbox').events.emit('lead', { lead: claimed.toJSON() });
        done.push([l.phone, 'test ' + action]);
        continue;
      }
      if (reply.trim()) {
        const res = await require('./waInbox').deliver({ lead: claimed, kind: 'chat', auto: true, sender: 'ai' }, { type: 'text', text: reply.trim().slice(0, 1500) });
        if (!res.ok) { done.push([l.phone, 'send failed']); continue; }
      }
      if (action === 'handoff') await handoff(claimed, reason || 'Needs the team');
      done.push([l.phone, action]);
    }
    return { done };
  } finally { running = false; }
}

async function handoff(lead, reason) {
  lead.ai.handoff_at = new Date();
  lead.ai.handoff_reason = clip(reason, 200);
  await lead.save();
  require('./waInbox').events.emit('lead', { lead: lead.toJSON() });
  require('./waPush').notifyAiHandoff(lead).catch(e => console.error('WA push failed:', e.message));
}

async function overview() {
  const cfg = await getConfig();
  const s = await monthSpend();
  return { config: cfg, configured: isConfigured(), models: Object.fromEntries(Object.entries(MODELS).map(([k, m]) => [k, { label: m.label, in: m.in, out: m.out }])), spend: { inr: Math.round(s.inr * 100) / 100, by_kind: s.by_kind }, night_now: isNight(cfg.auto) };
}

async function log(limit = 50) {
  return WAAIUsage.find({ kind: { $in: ['auto', 'auto_test'] } }).sort({ at: -1 }).limit(Math.min(Number(limit) || 50, 200)).lean();
}

module.exports = { getConfig, saveConfig, overview, log, suggest, extract, summary, compare, teach, autoTick, isNight, systemPrompt, contextFor, MODELS, _setClient: c => { client = c; }, _reset: () => { cache = null; spendCache = null; running = false; } };
