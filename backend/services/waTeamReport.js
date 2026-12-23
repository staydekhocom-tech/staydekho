// Team view (admin): who holds which leads, who is slow, who converts.
const { User, WhatsAppLead, WhatsAppMessage, WAQuote } = require('../db/models');
const autoAssign = require('./waAutoAssign');

const { MACHINE } = autoAssign;
const DAYS = [1, 7, 30];

function periodStart(days, now) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  return new Date(new Date(`${today}T00:00:00+05:30`).getTime() - (days - 1) * 86400e3);
}
const median = a => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Reply times per member id. The clock starts at the guest's first unanswered
// message — or when the member got the chat / came on duty, if that was later.
async function replyTimes(leads, people, settings, since) {
  const byLead = new Map(leads.map(l => [String(l._id), l]));
  const byName = new Map();
  for (const p of people) byName.set(p.name, [...(byName.get(p.name) || []), p.id]);
  const msgs = await WhatsAppMessage.find({
    // 2 extra days, so an answer early in the period finds its question.
    created_at: { $gte: new Date(since.getTime() - 2 * 86400e3) },
    lead_id: { $ne: null }, kind: { $nin: ['notification', 'broadcast'] },
  }).select('lead_id direction sender status created_at').sort({ created_at: 1 }).lean();

  const pending = new Map(), times = new Map();
  for (const m of msgs) {
    const k = String(m.lead_id), lead = byLead.get(k);
    if (!lead) continue;
    if (m.direction === 'inbound') { if (!pending.has(k)) pending.set(k, m.created_at); continue; }
    if (m.status === 'failed' || MACHINE.test(m.sender || 'system')) continue;
    const asked = pending.get(k);
    pending.delete(k);
    if (!asked || m.created_at < since) continue;
    const owner = String(lead.assigned_to_id || '');
    const ids = byName.get(m.sender) || [];
    const who = ids.length === 1 ? ids[0] : ids.find(id => id === owner);  // two people, same name
    if (!who) continue;
    let start = new Date(asked).getTime();
    if (who === owner && lead.assign_at && lead.assign_at < m.created_at) start = Math.max(start, new Date(lead.assign_at).getTime());
    const set = settings.get(who);
    if (set) start = autoAssign.dutyStart(set, new Date(start)).getTime();
    times.set(who, [...(times.get(who) || []), Math.max(0, m.created_at - start)]);
  }
  return times;
}

async function report(days, now = new Date()) {
  days = DAYS.includes(Number(days)) ? Number(days) : 7;
  const since = periodStart(days, now);
  const [users, cfg, leads] = await Promise.all([
    User.find({ $or: [{ role: 'admin' }, { role: 'team', permissions: 'whatsapp' }] }).select('name email role').lean(),
    autoAssign.getConfig(),
    WhatsAppLead.find({ line: 'leads' }).select('phone assigned_to assigned_to_id assign_at first_inbound_at created_at status awaiting_since assign_missed').lean(),
  ]);
  const settings = new Map(cfg.members.map(m => [m.id, m]));
  const people = users.map(u => ({ id: String(u._id), name: u.name || u.email, role: u.role }));
  const known = new Set(people.map(p => p.id));
  // Someone who lost access may still be holding chats — show them.
  for (const l of leads) {
    const id = l.assigned_to_id ? String(l.assigned_to_id) : '';
    if (id && !known.has(id)) { known.add(id); people.push({ id, name: l.assigned_to || 'Former member', role: 'none' }); }
  }
  const [times, quotes, bookings] = await Promise.all([
    replyTimes(leads, people, settings, since),
    WAQuote.find({ sent: true, created_at: { $gte: since }, by_id: { $ne: null } }).select('lead_id by_id link_id created_at').populate('link_id', 'opens').sort({ created_at: 1 }).lean(),
    require('./waSource').bookingsOf(leads, since),
  ]);
  // Guests quoted (not messages), and how many of them opened the page.
  const sales = new Map(), of = id => { if (!sales.has(id)) sales.set(id, { quoted: new Set(), opened: new Set(), bookings: 0, value: 0 }); return sales.get(id); };
  for (const q of quotes) { const s = of(String(q.by_id)); s.quoted.add(String(q.lead_id)); if (q.link_id?.opens) s.opened.add(String(q.lead_id)); }
  // A booking counts for whoever has the chat; if nobody does, for who quoted last.
  for (const b of bookings) {
    const last = quotes.filter(q => String(q.lead_id) === String(b.lead._id) && q.created_at <= b.at).pop();
    const s = of(String(b.lead.assigned_to_id || last?.by_id || '')); s.bookings++; s.value += b.value;
  }
  const salesOf = id => { const s = sales.get(id); return { quoted: s?.quoted.size || 0, opened: s?.opened.size || 0, bookings: s?.bookings || 0, value: s?.value || 0 }; };

  const summarize = list => {
    const got = list.filter(l => new Date(l.assign_at || l.first_inbound_at || l.created_at) >= since);
    const open = list.filter(l => !['converted', 'lost'].includes(l.status));
    const waiting = open.filter(l => l.awaiting_since);
    return {
      received: got.length, open: open.length, waiting: waiting.length,
      longest_wait_ms: waiting.length ? now - Math.min(...waiting.map(l => new Date(l.awaiting_since).getTime())) : 0,
      won: got.filter(l => l.status === 'converted').length, lost: got.filter(l => l.status === 'lost').length,
    };
  };
  const owned = new Map();
  for (const l of leads) { const k = String(l.assigned_to_id || ''); if (!owned.has(k)) owned.set(k, []); owned.get(k).push(l); }

  // Leads that were moved on (or stayed unanswered) because this member was late.
  const missed = new Map();
  for (const l of leads) for (const m of l.assign_missed || []) if (m.at >= since) missed.set(m.id, (missed.get(m.id) || 0) + 1);

  const rows = people.map(p => {
    const t = times.get(p.id) || [], set = settings.get(p.id);
    return {
      ...p, ...summarize(owned.get(p.id) || []), ...salesOf(p.id),
      reply_ms: median(t), replies: t.length, missed: missed.get(p.id) || 0,
      duty: !cfg.enabled || !set ? '' : set.leave ? 'leave' : autoAssign.onDuty(set, now) ? 'on' : 'off',
    };
  }).filter(r => r.role === 'team' || r.received || r.open || r.replies || r.missed || r.quoted || r.bookings)
    .sort((a, b) => b.waiting - a.waiting || b.received - a.received || a.name.localeCompare(b.name));
  return { days, members: rows, unassigned: { ...summarize(owned.get('') || []), ...salesOf('') } };
}

module.exports = { report };
