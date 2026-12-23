// One-off data migrations for the WhatsApp inbox, run at boot before the
// server starts listening. Each is guarded by a SiteSetting flag (wa_* keys
// are private) so it runs exactly once.
const { WhatsAppLead, WhatsAppMessage, SiteSetting } = require('../db/models');
const { preview } = require('./waInbox');

const lineOfMsg = m => (m.provider === 'meta' ? 'guests' : 'leads');
const channelOf = line => (line === 'guests' ? 'meta' : 'interakt');

// Rebuild a lead's summary fields from the chat messages it now owns.
async function recompute(lead) {
  const msgs = await WhatsAppMessage.find({ lead_id: lead._id, kind: { $ne: 'notification' } }).sort({ created_at: 1 }).lean();
  const ins = msgs.filter(m => m.direction === 'inbound');
  const outs = msgs.filter(m => m.direction === 'outbound');
  lead.msgs_in = ins.length;
  lead.msgs_out = outs.length;
  lead.first_inbound_at = ins[0]?.created_at || null;
  lead.last_inbound_at = ins[ins.length - 1]?.created_at || null;
  const firstReply = ins[0] && outs.find(o => o.created_at > ins[0].created_at);
  lead.first_reply_at = firstReply ? firstReply.created_at : null;
  const last = msgs[msgs.length - 1];
  if (last) {
    lead.last_message = preview(last);
    lead.last_direction = last.direction;
    lead.last_msg_at = last.created_at;
    const lastOut = outs[outs.length - 1];
    lead.awaiting_since = last.direction === 'inbound'
      ? (ins.find(m => !lastOut || m.created_at > lastOut.created_at)?.created_at || null)
      : null;
  }
  await lead.save();
}

// Before 2026-12-09 there was one chat per phone number, mixing the sales
// number (Interakt) and the notification number (Meta). Split them.
async function splitLines() {
  const coll = WhatsAppLead.collection;
  const idx = await coll.indexes().catch(() => []);
  if (idx.some(i => i.name === 'phone_1')) await coll.dropIndex('phone_1');

  await coll.updateMany({ line: { $exists: false }, channel: 'meta' }, { $set: { line: 'guests' } });
  await coll.updateMany({ line: { $exists: false } }, { $set: { line: 'leads' } });

  let moved = 0, created = 0;
  const leads = await WhatsAppLead.find({}).select('_id phone line').lean();
  for (const l of leads) {
    const msgs = await WhatsAppMessage.find({ lead_id: l._id }).select('_id provider kind').lean();
    const foreign = msgs.filter(m => lineOfMsg(m) !== l.line);
    if (!foreign.length) continue;
    const other = l.line === 'leads' ? 'guests' : 'leads';
    const chats = foreign.filter(m => m.kind !== 'notification');
    let target = null;
    if (chats.length) {
      target = await WhatsAppLead.findOne({ phone: l.phone, line: other });
      if (!target) {
        const src = await WhatsAppLead.findById(l._id).lean();
        target = await WhatsAppLead.create({ phone: l.phone, line: other, name: src.name || '', channel: channelOf(other), unread: false, status: 'contacted' });
        created++;
      }
    }
    // Notifications on a line the contact never chatted on stay unlinked;
    // recordInbound attaches them if they ever write in on that number.
    await WhatsAppMessage.updateMany({ _id: { $in: foreign.map(m => m._id) } }, { $set: { lead_id: target ? target._id : null } });
    moved += foreign.length;
    const src = await WhatsAppLead.findById(l._id);
    await recompute(src);
    if (target) await recompute(target);
  }
  await WhatsAppLead.syncIndexes();
  console.log(`✅ WA line split: ${leads.length} chats checked, ${moved} messages moved, ${created} guest/lead chats created`);
}

const MIGRATIONS = [['wa_migr_lines_v1', splitLines], ['wa_migr_source_v1', () => require('./waSource').backfill()]];

async function run() {
  for (const [flag, fn] of MIGRATIONS) {
    if (await SiteSetting.exists({ key: flag })) continue;
    try {
      await fn();
      await SiteSetting.create({ key: flag, value: new Date().toISOString() });
    } catch (e) {
      console.error(`❌ WA migration ${flag} failed (will retry next boot):`, e.message);
    }
  }
}

module.exports = { run, splitLines, recompute };
