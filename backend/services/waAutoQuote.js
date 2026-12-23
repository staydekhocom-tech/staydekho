// Gets a quote ready when a lead has given dates and guests: reads the chat
// (services/waTrip), finds free villas and tells whoever has the chat. It never
// sends anything to the guest; a person checks it and presses Send.
const { WhatsAppLead, WhatsAppMessage, WAQuote } = require('../db/models');
const trip = require('./waTrip');
const crm = require('./crm');

const SETTLE_MS = 40e3;           // guests type their answer in several messages
const BACKLOG_MS = 30 * 60e3;     // after downtime, don't alert about old chats
const READ_MS = 3 * 864e5;
const PICK = 3;
const inr = n => '₹' + Number(n).toLocaleString('en-IN');
const day = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const CLEAR = { 'aq.key': '', 'aq.villas': [], 'aq.dismissed': false };

async function prepare(lead) {
  const save = set => WhatsAppLead.findByIdAndUpdate(lead._id, { $set: set }, { new: true });
  const had = lead.aq?.key || '';
  const clear = async why => { if (had) { const l = await save(CLEAR); require('./waInbox').events.emit('lead', { lead: l.toJSON() }); } return why; };

  const msgs = await WhatsAppMessage.find({ lead_id: lead._id, direction: 'inbound', kind: 'chat', text: { $nin: ['', null] }, created_at: { $gte: new Date(Date.now() - READ_MS) } })
    .sort({ created_at: -1 }).limit(30).select('text created_at').lean();
  msgs.reverse();
  const t = trip.read(msgs.map(m => ({ text: String(m.text).slice(0, 1500), at: m.created_at })), today());
  if (!t.ok) return clear('incomplete');
  // Already quoted since the guest last said anything about the trip.
  if (await WAQuote.exists({ lead_id: lead._id, sent: true, created_at: { $gt: t.at } })) return clear('quoted');
  if ((await crm.lookup(lead.phone, 'admin').catch(() => null))?.next_stay) return clear('has_booking');

  const { free } = await require('./waQuote').options(t);
  // A villa the guest named comes first; the rest stay in best-fit order.
  const said = msgs.map(m => m.text.toLowerCase()).join('\n');
  const named = v => v.name.length > 5 && said.includes(v.name.toLowerCase());
  const villas = [...free.filter(named), ...free.filter(v => !named(v))].slice(0, PICK).map(v => ({ id: v.id, name: v.name, total: v.total }));
  const key = `${t.checkin}|${t.checkout}|${t.guests}`;
  if (key === had && lead.aq.dismissed) return 'dismissed';
  const l = await save({ 'aq.key': key, 'aq.checkin': t.checkin, 'aq.checkout': t.checkout, 'aq.guests': t.guests, 'aq.adults': t.adults, 'aq.kids': t.kids, 'aq.villas': villas, 'aq.free': free.length, 'aq.at': new Date(), 'aq.dismissed': false });
  require('./waInbox').events.emit('lead', { lead: l.toJSON() });
  if (key === had) return 'same';

  const push = require('./waPush');
  const to = await require('./waAutoAssign').ownerHandlesAlerts(l) ? [l.assigned_to_id] : await push.recipientIds(l);
  const what = `${day(t.checkin)} – ${day(t.checkout)}, ${t.guests} guest${t.guests > 1 ? 's' : ''}`;
  await push.sendTo(to, {
    title: villas.length ? `🏡 Quote ready · ${l.name || '+' + l.phone}` : `📅 No villa free · ${l.name || '+' + l.phone}`,
    body: villas.length ? `${what}: ${free.length} villa${free.length > 1 ? 's' : ''} from ${inr(Math.min(...free.map(v => v.total)))}. Check it and send.` : `${what}. Offer other dates.`,
    tag: `aq-${l._id}`, url: `/admin.html#wa=${l._id}`,
  }).catch(e => console.error('Quote ready alert:', e.message));
  return villas.length ? 'ready' : 'none_free';
}

let running = false;
async function run() {
  if (running) return {};
  running = true;
  const tally = {};
  try {
    if (!(await require('./waAutomations').getConfig()).quote.auto) return { skipped: 'off' };
    const now = Date.now();
    const leads = await WhatsAppLead.find({
      line: 'leads', status: { $nin: ['converted', 'lost'] }, last_inbound_at: { $gte: new Date(now - BACKLOG_MS), $lte: new Date(now - SETTLE_MS) },
      $expr: { $lt: [{ $ifNull: ['$aq.seen_at', new Date(0)] }, '$last_inbound_at'] },
    }).sort({ last_inbound_at: 1 }).limit(40);
    for (const lead of leads) {
      // Claimed first, so one guest message is never worked on twice.
      const got = await WhatsAppLead.updateOne({ _id: lead._id, last_inbound_at: lead.last_inbound_at, 'aq.seen_at': lead.aq?.seen_at || null }, { $set: { 'aq.seen_at': lead.last_inbound_at } });
      if (!got.modifiedCount) continue;
      const r = await prepare(lead).catch(e => { console.error('Quote prepare failed:', e.message); return 'error'; });
      tally[r] = (tally[r] || 0) + 1;
    }
    return tally;
  } finally { running = false; }
}

const dismiss = id => WhatsAppLead.findByIdAndUpdate(id, { $set: { 'aq.dismissed': true } }, { new: true });

module.exports = { run, dismiss, CLEAR };
