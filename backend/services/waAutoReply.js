// Auto-reply to a NEW WhatsApp conversation when nobody on the team has
// answered within `delay_min`. Runs from the scheduler every minute.
const { WhatsAppLead, WhatsAppMessage, SiteSetting, Booking } = require('../db/models');
const inbox = require('./waInbox');

const KEY = 'wa_autoreply';
// Older than this when the job first sees it = backlog (server was down, or
// the feature was just switched on) — replying that late looks broken.
const MAX_AGE_MIN = 30;
const COOLDOWN_H = 24;

const DEFAULTS = {
  enabled: false,
  delay_min: 2,
  message: "Hi {name}! 👋 Thanks for contacting *StayDekho* – Udaipur's group villas & homestays.\n\nPlease share:\n📅 Check-in & check-out dates\n👥 Number of guests\n💰 Budget (optional)\n\nOur team will send you the best options shortly!",
  night_enabled: false,
  night_start: '23:00',
  night_end: '08:00',
  night_message: "Hi {name}! 👋 Thanks for contacting *StayDekho*.\n\nOur team is offline right now and will reply by 9 AM. Meanwhile, please share your dates, number of guests and budget so we can keep the best options ready for you. 🌙",
};

let cache = null;

async function getConfig() {
  if (cache) return cache;
  const row = await SiteSetting.findOne({ key: KEY }).lean();
  let saved = {};
  try { saved = row?.value ? JSON.parse(row.value) : {}; } catch { saved = {}; }
  cache = { ...DEFAULTS, ...saved };
  return cache;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

async function saveConfig(input = {}) {
  const cur = await getConfig();
  const next = { ...cur };
  if ('enabled' in input) next.enabled = !!input.enabled;
  if ('night_enabled' in input) next.night_enabled = !!input.night_enabled;
  if ('delay_min' in input) {
    const d = Number(input.delay_min);
    if (!Number.isFinite(d) || d < 1 || d > 15) throw new Error('Delay must be 1–15 minutes');
    next.delay_min = Math.round(d);
  }
  for (const k of ['message', 'night_message']) {
    if (k in input) {
      const t = String(input[k] || '').trim();
      if (!t) throw new Error('Message cannot be empty');
      if (t.length > 1000) throw new Error('Message is too long (max 1000 characters)');
      next[k] = t;
    }
  }
  for (const k of ['night_start', 'night_end']) {
    if (k in input) {
      if (!HHMM.test(String(input[k]))) throw new Error('Night time must be HH:MM');
      next[k] = String(input[k]);
    }
  }
  await SiteSetting.findOneAndUpdate({ key: KEY }, { key: KEY, value: JSON.stringify(next) }, { upsert: true });
  cache = next;
  return next;
}

function istMinutes(d) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const get = t => Number(parts.find(p => p.type === t).value);
  return get('hour') * 60 + get('minute');
}
const toMin = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

function isNight(cfg, at = new Date()) {
  if (!cfg.night_enabled) return false;
  const m = istMinutes(at), s = toMin(cfg.night_start), e = toMin(cfg.night_end);
  return s <= e ? (m >= s && m < e) : (m >= s || m < e);
}

function render(text, lead) {
  const first = String(lead?.name || '').trim().split(/\s+/)[0];
  return text.replace(/\{name\}/g, first || 'there');
}

function messageFor(cfg, lead, at = new Date()) {
  return render(isNight(cfg, at) ? cfg.night_message : cfg.message, lead);
}

// Guests with a live booking already talk to the team about their stay.
async function hasActiveBooking(phone) {
  const last10 = String(phone || '').replace(/\D/g, '').slice(-10);
  if (last10.length < 10) return false;
  const re = new RegExp(last10.split('').join('\\D*') + '\\D*$');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  return !!(await Booking.exists({
    guest_phone: re,
    status: { $in: ['pending', 'confirmed', 'checked_in'] },
    checkout: { $gte: today },
  }));
}

async function run(now = new Date()) {
  const cfg = await getConfig();
  if (!cfg.enabled) return 0;
  const t = now.getTime();
  const cooldown = { $or: [{ auto_replied_at: null }, { auto_replied_at: { $lt: new Date(t - COOLDOWN_H * 3600e3) } }] };
  const due = await WhatsAppLead.find({
    awaiting_since: { $lte: new Date(t - cfg.delay_min * 60e3), $gte: new Date(t - MAX_AGE_MIN * 60e3) },
    status: { $nin: ['converted', 'lost'] },
    line: 'leads',  // never send the sales intro to booked guests on the notification number
    ...cooldown,
  }).limit(20);

  let sent = 0;
  for (const lead of due) {
    // Only a fresh conversation gets the intro — not a guest mid-chat with us.
    const talkedRecently = await WhatsAppMessage.exists({
      lead_id: lead._id, direction: 'outbound', kind: 'chat',
      created_at: { $gte: new Date(lead.awaiting_since.getTime() - COOLDOWN_H * 3600e3) },
    });
    if (talkedRecently || await hasActiveBooking(lead.phone)) continue;

    // Claim before sending so an overlapping run can't double-send.
    const claimed = await WhatsAppLead.findOneAndUpdate(
      { _id: lead._id, awaiting_since: lead.awaiting_since, ...cooldown },
      { $set: { auto_replied_at: now } },
      { new: true }
    );
    if (!claimed) continue;
    const r = await inbox.deliver({ lead: claimed, kind: 'chat', sender: 'auto-reply', auto: true },
      { type: 'text', text: messageFor(cfg, claimed, now) });
    if (r.ok) sent++;
  }
  return sent;
}

// One-off catch-up for chats the normal job skipped (older than MAX_AGE_MIN):
// guest wrote in the last 24h and we never sent anything at all.
const CATCHUP_WINDOW_MIN = 24 * 60 - 15;  // stay clear of the 24h window edge
async function catchUpList(now = new Date()) {
  const leads = await WhatsAppLead.find({
    line: 'leads',
    last_inbound_at: { $gte: new Date(now.getTime() - CATCHUP_WINDOW_MIN * 60e3) },
    status: { $nin: ['converted', 'lost'] },
  }).sort({ last_inbound_at: -1 }).limit(300);
  const out = [];
  for (const l of leads) {
    if (await WhatsAppMessage.exists({ lead_id: l._id, direction: 'outbound' })) continue;
    if (await hasActiveBooking(l.phone)) continue;
    out.push(l);
  }
  return out;
}

async function catchUpSend(now = new Date(), exclude = []) {
  const cfg = await getConfig();
  const skip = new Set(exclude.map(String));
  const list = (await catchUpList(now)).filter(l => !skip.has(String(l._id)));
  let sent = 0, failed = 0;
  for (const lead of list) {
    const claimed = await WhatsAppLead.findOneAndUpdate(
      { _id: lead._id, $or: [{ auto_replied_at: null }, { auto_replied_at: { $lt: new Date(now.getTime() - COOLDOWN_H * 3600e3) } }] },
      { $set: { auto_replied_at: now } }, { new: true });
    if (!claimed) continue;
    const r = await inbox.deliver({ lead: claimed, kind: 'chat', sender: 'auto-reply', auto: true },
      { type: 'text', text: messageFor(cfg, claimed, now) });
    if (r.ok) sent++; else failed++;
  }
  return { sent, failed, total: list.length };
}

module.exports = { DEFAULTS, getConfig, saveConfig, messageFor, isNight, run, hasActiveBooking, catchUpList, catchUpSend };
