// Splits new sales leads between the team automatically (weighted round-robin
// over whoever is on duty). Runs on every new inbound lead, plus a minute job
// that hands out leads which arrived when nobody was on duty.
const { User, WhatsAppLead, WhatsAppMessage, WAPushSub, SiteSetting } = require('../db/models');

const KEY = 'wa_autoassign';
const STATE_KEY = 'wa_autoassign_state';
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const CLOSED = ['converted', 'lost'];
// Senders that are not a person, so they never count as an answer to the guest.
const MACHINE = /^(ai$|auto|system$|broadcast)/;
const TALKING_H = 24;

const DEFAULTS = {
  enabled: false,
  since: null,          // set on switch-on: only guests who write after this are split
  admin_alerts: false,  // admins also get pushes for chats an on-duty member owns
  members: [],          // { id, weight 1-5, leave, start, end } — blank times = always on duty
};

let cache = null;

async function readJson(key) {
  const row = await SiteSetting.findOne({ key }).lean();
  try { return row?.value ? JSON.parse(row.value) : {}; } catch { return {}; }
}
const writeJson = (key, v) => SiteSetting.findOneAndUpdate({ key }, { key, value: JSON.stringify(v) }, { upsert: true });

async function getConfig() {
  if (!cache) cache = { ...DEFAULTS, ...(await readJson(KEY)) };
  return cache;
}

// Everyone who can open the Leads Inbox.
async function eligibleUsers() {
  return User.find({ $or: [{ role: 'admin' }, { role: 'team', permissions: 'whatsapp' }] }).select('name email role').lean();
}

async function saveConfig(input = {}, now = new Date()) {
  const cur = await getConfig();
  const next = { ...cur };
  if ('admin_alerts' in input) next.admin_alerts = !!input.admin_alerts;
  if ('members' in input) {
    if (!Array.isArray(input.members)) throw new Error('Members must be a list');
    const ok = new Set((await eligibleUsers()).map(u => String(u._id)));
    const seen = new Set();
    next.members = input.members.map(m => {
      const id = String(m?.id || '');
      if (!ok.has(id)) throw new Error('One of the members has no access to the Leads Inbox');
      if (seen.has(id)) throw new Error('A member is listed twice');
      seen.add(id);
      const weight = Number(m.weight ?? 1);
      if (!Number.isInteger(weight) || weight < 1 || weight > 5) throw new Error('Share must be 1–5');
      const start = String(m.start || ''), end = String(m.end || '');
      if (!!start !== !!end) throw new Error('Set both start and end time, or leave both empty');
      if (start && (!HHMM.test(start) || !HHMM.test(end))) throw new Error('Time must be HH:MM');
      if (start && start === end) throw new Error('Start and end time cannot be the same');
      return { id, weight, leave: !!m.leave, start, end };
    });
  }
  if ('enabled' in input) {
    next.enabled = !!input.enabled;
    if (next.enabled && !cur.enabled) next.since = now.toISOString();
  }
  if (next.enabled && !next.members.length) throw new Error('Select at least one team member');
  await writeJson(KEY, next);
  cache = next;
  return next;
}

function istMinutes(d) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const get = t => Number(p.find(x => x.type === t).value);
  return get('hour') * 60 + get('minute');
}
const toMin = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

function onDuty(m, at = new Date()) {
  if (m.leave) return false;
  if (!m.start) return true;
  const t = istMinutes(at), s = toMin(m.start), e = toMin(m.end);
  return s < e ? (t >= s && t < e) : (t >= s || t < e);
}

// `at`, or the start of this member's next shift if `at` is outside it.
function dutyStart(m, at) {
  if (onDuty({ ...m, leave: false }, at)) return at;
  const wait = (toMin(m.start) - istMinutes(at) + 1440) % 1440;
  return new Date(Math.floor(at.getTime() / 60e3) * 60e3 + wait * 60e3);
}

// Smooth weighted round-robin: weights 2,1 give A,B,A — not A,A,B. `state`
// (each member's running credit) is changed in place.
function pick(members, state) {
  if (!members.length) return null;
  let total = 0, best = null;
  for (const m of members) {
    state[m.id] = (state[m.id] || 0) + m.weight;
    total += m.weight;
    if (!best || state[m.id] > state[best.id]) best = m;
  }
  state[best.id] -= total;
  return best;
}

// Picking and saving the turn must not overlap, or two leads arriving
// together would both go to the same person.
let queue = Promise.resolve();
function locked(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

// Selected members whose account still exists and still has inbox access.
async function activeMembers(cfg) {
  const users = new Map((await eligibleUsers()).map(u => [String(u._id), u]));
  return cfg.members.filter(m => users.has(m.id)).map(m => ({ ...m, name: users.get(m.id).name || users.get(m.id).email }));
}

// Someone on the list already answered this chat → it stays with them.
async function alreadyTalking(lead, members) {
  const msg = await WhatsAppMessage.findOne({
    lead_id: lead._id, direction: 'outbound', kind: 'chat', sender: { $in: members.map(m => m.name) },
  }).sort({ created_at: -1 }).select('sender').lean();
  const same = msg ? members.filter(m => m.name === msg.sender) : [];
  return same.length === 1 ? same[0] : null;
}

const claim = (lead, m, now) => WhatsAppLead.findOneAndUpdate(
  { _id: lead._id, assigned_to_id: null },
  { $set: { assigned_to_id: m.id, assigned_to: m.name, assign_at: now, assign_auto: true } },
  { new: true }
);

// assign_at set = this lead was already given to someone once; if they hand it
// back, a person decides what happens next, not the rotation.
const after = (d, cfg) => !!d && new Date(d) >= new Date(cfg.since);
const isFirstTime = (lead, cfg) => after(lead.first_inbound_at, cfg);
// An older guest writing again counts too, as long as they await an answer.
const isDue = (lead, cfg) => cfg.enabled && cfg.since && (lead.line || 'leads') === 'leads'
  && !lead.assigned_to_id && !lead.assign_at && !CLOSED.includes(lead.status)
  && (isFirstTime(lead, cfg) || (!!lead.awaiting_since && after(lead.last_inbound_at, cfg)));

// A person outside the rotation (usually the owner) answered in the last day:
// that conversation is theirs, don't hand it to someone else midway.
const outsiderReply = (cfgMembers, now) => ({
  direction: 'outbound', kind: { $nin: ['notification', 'broadcast'] }, status: { $ne: 'failed' },
  created_at: { $gte: new Date(now.getTime() - TALKING_H * 3600e3) },
  sender: { $nin: ['', null, ...cfgMembers.map(m => m.name)], $not: MACHINE },
});

async function dueFilter(cfg, now) {
  const since = new Date(cfg.since);
  const busy = await WhatsAppMessage.distinct('lead_id', { lead_id: { $ne: null }, ...outsiderReply(await activeMembers(cfg), now) });
  return {
    line: 'leads', assigned_to_id: null, assign_at: null, status: { $nin: CLOSED },
    $or: [
      { first_inbound_at: { $gte: since } },
      { last_inbound_at: { $gte: since }, awaiting_since: { $ne: null }, _id: { $nin: busy } },
    ],
  };
}

// Returns the updated lead, or null if it was left as it is.
async function assign(lead, now = new Date()) {
  if (!isDue(lead, await getConfig())) return null;
  return locked(async () => {
    const cfg = await getConfig();
    const fresh = await WhatsAppLead.findById(lead._id);
    if (!fresh) return null;
    if (fresh.assigned_to_id) return fresh;
    if (!isDue(fresh, cfg)) return null;
    const members = await activeMembers(cfg);
    if (!isFirstTime(fresh, cfg) && await WhatsAppMessage.exists({ lead_id: fresh._id, ...outsiderReply(members, now) })) return null;
    const known = await alreadyTalking(fresh, members.filter(m => !m.leave));
    if (known) return claim(fresh, known, now);
    const state = await readJson(STATE_KEY);
    const m = pick(members.filter(x => onDuty(x, now)), state);
    if (!m) return null;
    const done = await claim(fresh, m, now);
    if (done) await writeJson(STATE_KEY, state);
    return done;
  });
}

function emit(lead) { require('./waInbox').events.emit('lead', { lead: lead.toJSON() }); }

// Minute job: leads that came in while nobody was on duty.
async function run(now = new Date()) {
  const cfg = await getConfig();
  if (!cfg.enabled || !cfg.since || !cfg.members.some(m => onDuty(m, now))) return 0;
  const waiting = await WhatsAppLead.find(await dueFilter(cfg, now)).sort({ last_inbound_at: 1 }).limit(100);
  const got = new Map();
  for (const lead of waiting) {
    const done = await assign(lead, now);
    if (!done) continue;
    emit(done);
    const k = String(done.assigned_to_id);
    got.set(k, [...(got.get(k) || []), done]);
  }
  for (const [userId, leads] of got) notifyAssigned(userId, leads);
  return [...got.values()].reduce((n, l) => n + l.length, 0);
}

// One push per person, not one per lead.
function notifyAssigned(userId, leads) {
  const one = leads.length === 1 ? leads[0] : null;
  return require('./waPush').sendTo([userId], {
    title: one ? `👤 New lead for you: ${one.name || '+' + one.phone}` : `👤 ${leads.length} new leads for you`,
    body: one ? (one.last_message || 'Open the chat to reply') : 'Open the Leads Inbox to reply',
    tag: one ? `wa-${one._id}` : 'wa-assigned',
    url: one ? `/admin.html#wa=${one._id}` : '/admin.html',
  }).catch(e => console.error('WA assign push failed:', e.message));
}

// ── Older unassigned chats, split once on purpose ─────────
const oldFilter = (days, now) => ({
  line: 'leads', assigned_to_id: null, status: { $nin: CLOSED },
  last_inbound_at: { $gte: new Date(now.getTime() - days * 86400e3) },
});
const cleanDays = d => ([1, 7, 30].includes(Number(d)) ? Number(d) : 7);

async function oldCount(days, now = new Date()) {
  return WhatsAppLead.countDocuments(oldFilter(cleanDays(days), now));
}

// Ignores duty hours (an admin pressed the button), but not leave.
async function distributeOld(days, confirmCount, now = new Date()) {
  return locked(async () => {
    const cfg = await getConfig();
    const all = await activeMembers(cfg);
    const members = all.filter(m => !m.leave);
    if (!members.length) throw new Error('Select at least one member who is not on leave, and save first');
    const leads = await WhatsAppLead.find(oldFilter(cleanDays(days), now)).sort({ last_inbound_at: -1 });
    if (leads.length !== Number(confirmCount)) {
      throw Object.assign(new Error(`The list changed (now ${leads.length} chats). Check again and confirm.`), { status: 409 });
    }
    const state = await readJson(STATE_KEY);
    const got = new Map();
    for (const lead of leads) {
      const m = await alreadyTalking(lead, members) || pick(members, state);
      const done = await claim(lead, m, now);
      if (!done) continue;
      emit(done);
      got.set(m.id, [...(got.get(m.id) || []), done]);
    }
    await writeJson(STATE_KEY, state);
    for (const [userId, list] of got) notifyAssigned(userId, list);
    return { assigned: [...got.values()].reduce((n, l) => n + l.length, 0), by: members.map(m => ({ name: m.name, count: (got.get(m.id) || []).length })) };
  });
}

// Admins can skip this chat's pushes only when the owner is on duty AND has
// alerts switched on — otherwise nobody would hear about the message.
async function ownerHandlesAlerts(lead, now = new Date()) {
  const cfg = await getConfig();
  if (!cfg.enabled || cfg.admin_alerts || !lead.assigned_to_id || (lead.line || 'leads') !== 'leads') return false;
  const m = cfg.members.find(x => x.id === String(lead.assigned_to_id));
  if (!m || !onDuty(m, now)) return false;
  return !!(await WAPushSub.exists({ user_id: lead.assigned_to_id }));
}

// Settings screen: every eligible person, their settings, and today's share.
async function overview(now = new Date()) {
  const cfg = await getConfig();
  const users = await eligibleUsers();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const [today, subs, waiting] = await Promise.all([
    WhatsAppLead.aggregate([
      { $match: { assign_auto: true, assign_at: { $gte: new Date(`${day}T00:00:00+05:30`) }, assigned_to_id: { $ne: null } } },
      { $group: { _id: '$assigned_to_id', n: { $sum: 1 } } },
    ]),
    WAPushSub.distinct('user_id'),
    cfg.enabled && cfg.since
      ? WhatsAppLead.countDocuments(await dueFilter(cfg, now))
      : 0,
  ]);
  const count = new Map(today.map(t => [String(t._id), t.n]));
  const alerts = new Set(subs.map(String));
  return {
    enabled: cfg.enabled, admin_alerts: cfg.admin_alerts, waiting,
    people: users.map(u => {
      const id = String(u._id), m = cfg.members.find(x => x.id === id);
      return {
        id, name: u.name || u.email, role: u.role, selected: !!m,
        weight: m?.weight || 1, leave: !!m?.leave, start: m?.start || '', end: m?.end || '',
        on_duty: !!m && onDuty(m, now), alerts: alerts.has(id), today: count.get(id) || 0,
      };
    }).sort((a, b) => (b.selected - a.selected) || a.name.localeCompare(b.name)),
  };
}

module.exports = { MACHINE, getConfig, saveConfig, onDuty, dutyStart, pick, assign, run, oldCount, distributeOld, ownerHandlesAlerts, overview };
