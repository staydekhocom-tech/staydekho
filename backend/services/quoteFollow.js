// After a quote goes out: tell the salesperson when the guest is looking at it,
// and nudge the guest once if nothing happens. Settings live with the other
// automations (config.quote). Free text, so only inside the 24h window.
const { WAQuoteLink, WhatsAppLead, WhatsAppMessage, WAAutoLog, WAPushSub, User } = require('../db/models');
const crm = require('./crm');
const stay = require('./stayQuote');
const autos = () => require('./waAutomations');

const WINDOW_MS = 24 * 3600e3 - 10 * 60e3;
const REALERT_MS = 3600e3;
const STILL_LOOKING_MS = 30 * 60e3;
const HUMAN = { $not: /^(ai$|auto|system|broadcast)/ };

const day = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const firstName = n => { const f = String(n || '').trim().split(/\s+/)[0] || ''; return /\p{L}{2}/u.test(f) ? f : 'there'; };

function render(text, { lead, link, villas }) {
  const v = { name: firstName(lead.name), dates: `${day(link.checkin)} – ${day(link.checkout)}`, villa: villas.join(', '), link: require('./quoteLink').urlOf(link) };
  return String(text).replace(/\{(name|dates|villa|link)\}/g, (_, k) => v[k]);
}

// ── "The guest is looking at it" ─────────────────────────
async function onOpened(id) {
  const cfg = await autos().getConfig();
  if (!cfg.quote.alert || autos().isQuiet(cfg)) return false;
  const now = new Date();
  // Claimed in one step, so two visits at once can't alert twice.
  const l = await WAQuoteLink.findOneAndUpdate(
    { _id: id, booking_id: null, $or: [{ alerted_at: null }, { alerted_at: { $lt: new Date(now - REALERT_MS) } }] }, { alerted_at: now }, { new: true }).lean();
  if (!l) return false;
  const lead = await WhatsAppLead.findById(l.lead_id);
  if (!lead || ['converted', 'lost'].includes(lead.status)) return false;
  require('./waInbox').events.emit('lead', { lead: lead.toJSON() });
  const owner = lead.assigned_to_id;
  const to = owner && await WAPushSub.exists({ user_id: owner }) ? [owner] : (await User.find({ role: 'admin' }).select('_id').lean()).map(u => u._id);
  const n = l.items.length;
  await require('./waPush').sendTo(to, {
    title: `👀 ${lead.name || '+' + lead.phone} ${l.opens > 1 ? 'is looking at the quote again' : 'just opened the quote'}`,
    body: `${n > 1 ? n + ' villas' : l.items[0]?.name || 'Villa'}, ${day(l.checkin)} – ${day(l.checkout)}. Good time to call or message.`,
    tag: `quote-open-${l._id}`, url: `/admin.html#wa=${lead._id}`,
  });
  return true;
}

// ── One nudge to the guest ───────────────────────────────
async function consider(kind, id, rule, cfg) {
  // Read fresh right before sending: the guest may have answered a second ago.
  const link = await WAQuoteLink.findById(id).lean();
  if (!link || link.booking_id || link.refunded_at || link.expires_at < new Date()) return 'over';
  if (kind === 'quote_unopened' ? link.opens > 0 : !(link.last_opened_at < new Date(Date.now() - STILL_LOOKING_MS))) return 'not_now';
  if (await WAQuoteLink.exists({ lead_id: link.lead_id, sent_at: { $gt: link.sent_at } })) return 'newer_quote';
  const lead = await WhatsAppLead.findById(link.lead_id);
  if (!lead || ['converted', 'lost'].includes(lead.status)) return 'closed';
  if (!lead.last_inbound_at || Date.now() - lead.last_inbound_at > WINDOW_MS) return 'window';
  if (await WhatsAppMessage.exists({ lead_id: lead._id, kind: 'chat', created_at: { $gt: link.sent_at }, $or: [{ direction: 'inbound' }, { direction: 'outbound', sender: HUMAN }] })) return 'talking';
  const contact = await crm.lookup(lead.phone, 'admin').catch(() => null);
  if (contact?.next_stay || contact?.no_promo) return 'skip';
  const busy = await stay.busyMap(link.items.map(i => i.property_id), link.checkin, link.checkout);
  const villas = link.items.filter(i => !busy.has(String(i.property_id))).map(i => i.name);
  if (!villas.length) return 'gone';

  let log;
  try { log = await WAAutoLog.create({ automation: kind, ref: String(link._id), phone: lead.phone, name: lead.name || '', status: 'sending' }); }
  catch (e) { if (e.code === 11000) return 'dup'; throw e; }
  const start = new Date(new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10) + 'T00:00:00+05:30');
  if (await WAAutoLog.countDocuments({ phone: lead.phone, status: 'sent', automation: { $ne: 'keyword' }, at: { $gte: start } }) >= cfg.daily_cap) {
    await WAAutoLog.deleteOne({ _id: log._id }); return 'capped';
  }
  const res = await require('./waInbox').deliver({ lead, kind: 'chat', auto: true, sender: `auto:${kind}` }, { type: 'text', text: render(rule.text, { lead, link, villas }) });
  await WAAutoLog.updateOne({ _id: log._id }, { $set: { status: res.ok ? 'sent' : 'failed', reason: res.ok ? '' : String(res.error?.detail || res.error?.code || 'failed').slice(0, 300), message_id: res.message?._id || null, at: new Date() } });
  return res.ok ? 'sent' : 'failed';
}

let running = false;
async function run() {
  if (running) return {};
  running = true;
  const tally = {};
  try {
    const cfg = await autos().getConfig();
    if (autos().isQuiet(cfg)) return { skipped: 'quiet hours' };
    for (const [kind, rule] of [['quote_opened', cfg.quote.opened], ['quote_unopened', cfg.quote.unopened]]) {
      if (!rule.enabled) continue;
      const due = new Date(Date.now() - rule.hours * 3600e3);
      // Only quotes sent after it was switched on: no surprise burst.
      const since = new Date(Math.max(Date.now() - 24 * 3600e3, +new Date(rule.since || 0)));
      const q = { sent_at: { $gte: since }, booking_id: null, refunded_at: null };
      if (kind === 'quote_opened') q.opened_at = { $ne: null, $lte: due }; else Object.assign(q, { opens: 0, sent_at: { $gte: since, $lte: due } });
      const links = await WAQuoteLink.find(q).select('_id').sort({ sent_at: 1 }).limit(100).lean();
      const done = new Set((await WAAutoLog.find({ automation: kind, ref: { $in: links.map(l => String(l._id)) } }).select('ref').lean()).map(x => x.ref));
      for (const l of links) {
        if (done.has(String(l._id))) continue;
        const r = await consider(kind, l._id, rule, cfg).catch(e => { console.error('Quote follow-up:', e.message); return 'error'; });
        tally[r] = (tally[r] || 0) + 1;
      }
    }
    return tally;
  } finally { running = false; }
}

module.exports = { onOpened, run, render };
