// Browser push for the admin inbox PWA: a new guest message or a due
// follow-up pings the right phones even when the admin panel is closed.
const webpush = require('web-push');
const { WAPushSub, User, SiteSetting } = require('../db/models');

let keysPromise = null;
const KEY_ROW = 'wa_vapid_keys_v2';

// VAPID keys come from env if set; otherwise generated once and kept in the
// DB so subscriptions don't break on every redeploy.
function vapidKeys() {
  if (!keysPromise) {
    keysPromise = (async () => {
      if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
        return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
      }
      const row = await SiteSetting.findOne({ key: KEY_ROW }).lean();
      if (row?.value) return JSON.parse(row.value);
      const k = webpush.generateVAPIDKeys();
      const r = await SiteSetting.updateOne({ key: KEY_ROW }, { $setOnInsert: { value: JSON.stringify(k) } }, { upsert: true });
      if (r.upsertedCount) {
        // v1 keys were exposed by the public site-settings endpoint; drop
        // them and every subscription made against them.
        await SiteSetting.deleteOne({ key: 'wa_vapid_keys' });
        await WAPushSub.deleteMany({});
      }
      const saved = await SiteSetting.findOne({ key: KEY_ROW }).lean();
      return JSON.parse(saved.value);
    })().then(k => {
      webpush.setVapidDetails(`mailto:${process.env.VAPID_CONTACT || 'info@staydekho.com'}`, k.publicKey, k.privateKey);
      return k;
    }).catch(e => { keysPromise = null; throw e; });
  }
  return keysPromise;
}

async function publicKey() { return (await vapidKeys()).publicKey; }

async function subscribe(userId, sub, ua) {
  if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('Invalid subscription');
  await WAPushSub.findOneAndUpdate(
    { endpoint: sub.endpoint },
    { user_id: userId, endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, ua: String(ua || '').slice(0, 200) },
    { upsert: true }
  );
}

async function unsubscribe(endpoint) { await WAPushSub.deleteOne({ endpoint }); }

// Who should hear about this lead: every admin, plus team members with
// access to that inbox who own the chat (or anyone on it if unassigned).
async function recipientIds(lead) {
  const perm = (lead.line || 'leads') === 'guests' ? 'wa_guests' : 'whatsapp';
  const users = await User.find({ $or: [{ role: 'admin' }, { role: 'team', permissions: perm }] }).select('_id role').lean();
  const owner = lead.assigned_to_id ? String(lead.assigned_to_id) : null;
  return users.filter(u => u.role === 'admin' || !owner || String(u._id) === owner).map(u => u._id);
}

async function sendTo(userIds, payload) {
  if (!userIds.length) return 0;
  const subs = await WAPushSub.find({ user_id: { $in: userIds } }).lean();
  if (!subs.length) return 0;
  await vapidKeys();
  const body = JSON.stringify(payload);
  let sent = 0;
  await Promise.all(subs.map(s => webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, body, { TTL: 3600, urgency: 'high' })
    .then(() => { sent++; })
    .catch(e => {
      // 403 = subscription was made with a different VAPID key (rotated).
      if ([403, 404, 410].includes(e.statusCode)) return WAPushSub.deleteOne({ _id: s._id });
      console.error('Push send error:', e.statusCode || '', e.body || e.message);
    })));
  return sent;
}

async function notifyNewMessage(lead, msg) {
  const ids = await require('./waAutoAssign').ownerHandlesAlerts(lead) ? [lead.assigned_to_id] : await recipientIds(lead);
  const { preview } = require('./waInbox');
  return sendTo(ids, {
    title: `${lead.line === 'guests' ? '🔔 Guest' : '💬 Lead'} · ${lead.name || '+' + lead.phone}`,
    body: preview(msg),
    tag: `wa-${lead._id}`,
    url: `/admin.html#wa=${lead._id}`,
  });
}

async function notifyFollowUp(lead) {
  const ids = lead.assigned_to_id ? [lead.assigned_to_id] : await recipientIds(lead);
  return sendTo(ids, {
    title: `⏰ Follow up: ${lead.name || '+' + lead.phone}`,
    body: lead.follow_up_note || 'Follow-up is due now',
    tag: `wa-fu-${lead._id}`,
    url: `/admin.html#wa=${lead._id}`,
  });
}

async function notifyAiHandoff(lead) {
  return sendTo(await recipientIds(lead), {
    title: `🔥 Needs you · ${lead.name || '+' + lead.phone}`,
    body: `AI handed this chat over: ${lead.ai?.handoff_reason || 'needs the team'}`,
    tag: `wa-ai-${lead._id}`,
    url: `/admin.html#wa=${lead._id}`,
  });
}

module.exports = { recipientIds, publicKey, subscribe, unsubscribe, notifyNewMessage, notifyFollowUp, notifyAiHandoff, sendTo };
