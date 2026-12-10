// Broadcasts (Phase 3B): saved Contacts group × approved template → one
// template message per guest, sent slowly in the background.
// Safety rails: a test to the admin's own phone is required before starting,
// the admin must confirm the exact recipient count, "no promos" contacts never
// get Marketing templates, and 10 failures in a row pause the campaign.
const { WACampaign, WACampaignRecipient, WhatsAppLead, CrmContact, CrmSegment, SiteSetting } = require('../db/models');
const crm = require('./crm');
const tpl = require('./waTemplates');
const wa = require('./waProvider');
const { normalizePhone } = require('./waProvider/phone');

const RECENT_DAYS = 7;
const REPLY_WINDOW_H = 72;
const BATCH = 8;                 // per tick; tick every 3s ≈ 160/min — gentle on quality rating
const MAX_FAIL_STREAK = 10;
const STOP_RE = /^\s*(stop|unsubscribe|stop promotions?|opt[\s-]?out|band karo)\s*[.!]*\s*$/i;
const SETTINGS_KEY = 'wa_bc_settings';

function bad(msg, status = 400) { return Object.assign(new Error(msg), { status }); }

function lineForProvider(name) {
  return name === wa.active().name ? 'leads' : 'guests';
}

async function getSettings() {
  const row = await SiteSetting.findOne({ key: SETTINGS_KEY }).lean();
  try { return { test_phone: '', rates: {}, ...JSON.parse(row?.value || '{}') }; } catch { return { test_phone: '', rates: {} }; }
}
async function saveSettings(patch) {
  const cur = await getSettings();
  const next = { ...cur };
  if (patch.test_phone !== undefined) next.test_phone = normalizePhone(patch.test_phone);
  if (patch.rates && typeof patch.rates === 'object') {
    next.rates = {};
    for (const k of ['MARKETING', 'UTILITY']) { const v = Number(patch.rates[k]); if (v >= 0 && v < 100) next.rates[k] = v; }
  }
  await SiteSetting.findOneAndUpdate({ key: SETTINGS_KEY }, { key: SETTINGS_KEY, value: JSON.stringify(next) }, { upsert: true });
  return next;
}

// Draft fields from the wizard → validated campaign fields.
async function resolveDraft(body) {
  const name = String(body.name || '').trim().slice(0, 80);
  if (!name) throw bad('Give the broadcast a name');
  const t = await tpl.getTemplate(String(body.template_id || ''));
  if (!t) throw bad('Pick a template');
  if (t.status !== 'APPROVED') throw bad('Only approved templates can be broadcast');
  if (t.header && !t.header.text && t.header.format !== 'TEXT') throw bad('Templates with an image/video/document header are not supported for broadcasts yet');
  let audience;
  if (body.segment_id) {
    const g = await CrmSegment.findById(body.segment_id).lean().catch(() => null);
    if (!g) throw bad('Saved group not found');
    audience = { segment_id: String(g._id), name: g.name, filters: crm.normFilters(g.filters, 'admin') };
  } else {
    const filters = crm.normFilters(body.filters || {}, 'admin');
    audience = { segment_id: '', name: body.audience_name ? String(body.audience_name).slice(0, 80) : (Object.keys(filters).length ? 'Custom filter' : 'All contacts'), filters };
  }
  const mapping = tpl.cleanMapping(body.mapping || (await tpl.getVars())[t.id] || []);
  const settings = await getSettings();
  return {
    name, provider: t.provider, line: lineForProvider(t.provider),
    template: { id: t.id, name: t.name, language: t.language, category: t.category, body: t.body, vars: t.vars },
    mapping, audience,
    skip_recent: body.skip_recent !== false,
    rate: Number(body.rate) >= 0 && body.rate !== '' && body.rate != null ? Number(body.rate) : (settings.rates[t.category] || 0),
  };
}

// Who would get it right now, and why the rest are left out.
async function plan(c) {
  const rows = await crm.filtered(c.audience.filters || {}, 'admin');
  const marketing = c.template.category === 'MARKETING';
  const skipped = { no_promo: 0, recent: 0, no_phone: 0 };
  let recent = new Set();
  if (c.skip_recent) {
    const since = new Date(Date.now() - RECENT_DAYS * 864e5);
    recent = new Set(await WACampaignRecipient.distinct('phone', { status: 'sent', sent_at: { $gte: since } }));
  }
  const send = [];
  const seen = new Set();
  for (const a of rows) {
    const s = a.summary;
    const phone = normalizePhone(s.phone);
    if (!/^\d{11,15}$/.test(phone) || seen.has(phone)) { skipped.no_phone++; continue; }
    seen.add(phone);
    if (marketing && s.no_promo) { skipped.no_promo++; continue; }
    if (recent.has(phone)) { skipped.recent++; continue; }
    const contact = { ...s, booking_list: a.bookings };
    send.push({ key: s.key, phone, name: s.name || '', params: tpl.fillVars(c.mapping || [], contact, c.template.vars || 0) });
  }
  return { send, skipped, audience_total: rows.length };
}

const render = (body, params) => String(body || '').replace(/\{\{(\d+)\}\}/g, (_, n) => params[n - 1] ?? `{{${n}}}`);

async function previewPlan(c) {
  const p = await plan(c);
  return {
    audience_total: p.audience_total, will_send: p.send.length, skipped: p.skipped,
    cost: Math.round(p.send.length * (c.rate || 0) * 100) / 100, rate: c.rate || 0,
    samples: p.send.slice(0, 5).map(r => ({ name: r.name, phone: r.phone, text: render(c.template.body, r.params) })),
  };
}

async function sendOne(c, r, sender) {
  const inbox = require('./waInbox');
  const lead = await WhatsAppLead.findOne({ phone: r.phone, line: c.line });
  const res = await inbox.deliver(
    { to: r.phone, lead, provider: wa.get(c.provider), kind: 'broadcast', sender, campaignId: c._id || null },
    { type: 'template', name: c.template.name, language: c.template.language || 'en', body: r.params },
  );
  if (res.ok && lead && c._id) {
    await WhatsAppLead.updateOne({ _id: lead._id }, { $set: { last_campaign: { id: c._id, name: c.name, at: new Date() } } });
  }
  return res;
}

async function sendTest(doc, phoneRaw, by) {
  const c = doc.toObject ? doc.toObject() : doc;
  const phone = normalizePhone(phoneRaw);
  if (!/^\d{11,15}$/.test(phone)) throw bad('Enter your WhatsApp number, e.g. 98765 43210');
  const own = await crm.lookup(phone, 'admin');
  const sample = own ? { ...own, booking_list: (await crm.get(own.key, 'admin'))?.booking_list } : null;
  const p = sample ? null : await plan(c);
  const params = sample ? tpl.fillVars(c.mapping || [], sample, c.template.vars || 0)
    : (p.send[0]?.params || tpl.fillVars(c.mapping || [], null, c.template.vars || 0));
  const res = await sendOne({ ...c, _id: null }, { phone, params }, `broadcast-test:${by || 'admin'}`);
  await saveSettings({ test_phone: phone });
  if (!res.ok) throw bad(`Test failed: ${res.error?.detail || res.error?.code || 'provider error'}`, 502);
  return { phone, text: render(c.template.body, params) };
}

// ── Lifecycle ─────────────────────────────────────────────
async function start(c, { confirm_count, schedule_at }) {
  if (c.status !== 'draft') throw bad('Only a draft can be started');
  if (!c.tested_at) throw bad('Send a test to your own number first');
  const t = await tpl.getTemplate(c.template.id, true);
  if (!t || t.status !== 'APPROVED') throw bad('This template is no longer approved');
  const p = await plan(c);
  if (Number(confirm_count) !== p.send.length) {
    throw Object.assign(bad(`The audience changed — it's now ${p.send.length} people. Check and confirm again.`, 409), { will_send: p.send.length });
  }
  if (!p.send.length) throw bad('Nobody to send to');
  let when = null;
  if (schedule_at) {
    when = new Date(schedule_at);
    if (isNaN(when) || when < Date.now() - 60e3) throw bad('Schedule time must be in the future');
    if (when > Date.now() + 30 * 864e5) throw bad('Schedule at most 30 days ahead');
  }
  await WACampaignRecipient.insertMany(p.send.map(r => ({ ...r, campaign_id: c._id, provider: c.provider })), { ordered: false });
  c.total = p.send.length;
  c.skipped = p.skipped;
  c.status = when && when > Date.now() ? 'scheduled' : 'sending';
  c.scheduled_at = when;
  if (c.status === 'sending') c.started_at = new Date();
  await c.save();
  kick();
  return c;
}

async function setState(c, action) {
  const ok = {
    pause: ['sending', 'scheduled'], resume: ['paused'], cancel: ['scheduled', 'sending', 'paused'],
  }[action];
  if (!ok || !ok.includes(c.status)) throw bad(`Can't ${action} a ${c.status} broadcast`);
  if (action === 'pause') { c.status = 'paused'; c.pause_reason = 'Paused by admin'; }
  if (action === 'resume') { c.status = c.scheduled_at && c.scheduled_at > Date.now() && !c.started_at ? 'scheduled' : 'sending'; c.pause_reason = ''; c.fail_streak = 0; if (c.status === 'sending' && !c.started_at) c.started_at = new Date(); }
  if (action === 'cancel') {
    c.status = 'cancelled'; c.finished_at = new Date();
    await WACampaignRecipient.updateMany({ campaign_id: c._id, status: 'queued' }, { $set: { status: 'cancelled' } });
  }
  await c.save();
  if (c.status === 'sending') kick();
  return c;
}

// ── Worker ────────────────────────────────────────────────
let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    const now = new Date();
    await WACampaign.updateMany({ status: 'scheduled', scheduled_at: { $lte: now } }, { $set: { status: 'sending', started_at: now } });
    // A send that was mid-flight when the server restarted: we can't know if it
    // went out, so never retry it (a double message is worse than a missing one).
    await WACampaignRecipient.updateMany({ status: 'sending', claimed_at: { $lt: new Date(Date.now() - 120e3) } },
      { $set: { status: 'failed', error: 'Interrupted by a server restart — not retried' } });

    const campaigns = await WACampaign.find({ status: 'sending' }).sort({ started_at: 1 });
    let budget = BATCH;
    for (const c of campaigns) {
      while (budget > 0) {
        const fresh = await WACampaign.findById(c._id).select('status').lean();
        if (fresh?.status !== 'sending') break;
        const r = await WACampaignRecipient.findOneAndUpdate(
          { campaign_id: c._id, status: 'queued' },
          { $set: { status: 'sending', claimed_at: new Date() } },
          { sort: { _id: 1 }, new: true });
        if (!r) {
          if (!(await WACampaignRecipient.exists({ campaign_id: c._id, status: 'sending' }))) {
            await WACampaign.updateOne({ _id: c._id, status: 'sending' }, { $set: { status: 'done', finished_at: new Date() } });
          }
          break;
        }
        budget--;
        let res;
        try { res = await sendOne(c, r, `broadcast:${c.name}`); } catch (e) { res = { ok: false, error: { detail: e.message } }; }
        await WACampaignRecipient.updateOne({ _id: r._id }, { $set: res.ok
          ? { status: 'sent', sent_at: new Date(), message_id: res.message?._id || null, error: '' }
          : { status: 'failed', message_id: res.message?._id || null, error: String(res.error?.detail || res.error?.code || 'failed').slice(0, 300) } });
        if (res.ok) await WACampaign.updateOne({ _id: c._id }, { $set: { fail_streak: 0 } });
        else {
          const u = await WACampaign.findOneAndUpdate({ _id: c._id }, { $inc: { fail_streak: 1 } }, { new: true });
          if (u.fail_streak >= MAX_FAIL_STREAK && u.status === 'sending') {
            await WACampaign.updateOne({ _id: c._id }, { $set: { status: 'paused', pause_reason: `Auto-paused: ${MAX_FAIL_STREAK} failures in a row — last error: ${String(res.error?.detail || res.error?.code || '').slice(0, 200)}` } });
            console.error(`⏸ WA broadcast "${c.name}" auto-paused after ${MAX_FAIL_STREAK} failures`);
            break;
          }
        }
      }
      if (budget <= 0) break;
    }
  } catch (e) {
    console.error('WA broadcast worker error:', e.message);
  } finally { running = false; }
}

let timer = null;
function startWorker() {
  if (timer) return;
  timer = setInterval(tick, 3000);
}
function kick() { setTimeout(tick, 50); }

// ── Report ────────────────────────────────────────────────
async function report(c) {
  const { WhatsAppMessage } = require('../db/models');
  const [rs, ms, replied, failedNoMsg] = await Promise.all([
    WACampaignRecipient.aggregate([{ $match: { campaign_id: c._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    WhatsAppMessage.aggregate([{ $match: { campaign_id: c._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    WACampaignRecipient.countDocuments({ campaign_id: c._id, replied_at: { $ne: null } }),
    WACampaignRecipient.countDocuments({ campaign_id: c._id, status: 'failed', message_id: null }),
  ]);
  const r = Object.fromEntries(rs.map(x => [x._id, x.n]));
  const m = Object.fromEntries(ms.map(x => [x._id, x.n]));
  const sent = r.sent || 0;
  return {
    total: c.total || 0, queued: (r.queued || 0) + (r.sending || 0), sent,
    delivered: (m.delivered || 0) + (m.read || 0), read: m.read || 0,
    // Provider refusals and later "failed" webhooks both land on the message; crashes have no message.
    failed: (m.failed || 0) + failedNoMsg,
    cancelled: r.cancelled || 0, replied,
    cost: Math.round(sent * (c.rate || 0) * 100) / 100,
  };
}

// ── Inbound hook (from waInbox.recordInbound) ─────────────
async function onInbound({ phone, provider, text }) {
  if (STOP_RE.test(text || '')) {
    const key = crm.keyOf(phone);
    if (key) {
      await CrmContact.updateOne({ key }, { $set: { no_promo: true, updated_by: 'Guest replied STOP' }, $setOnInsert: { key } }, { upsert: true });
      crm.invalidate();
    }
  }
  await WACampaignRecipient.findOneAndUpdate(
    { phone, provider, status: 'sent', replied_at: null, sent_at: { $gte: new Date(Date.now() - REPLY_WINDOW_H * 3600e3) } },
    { $set: { replied_at: new Date() } }, { sort: { sent_at: -1 } });
}

module.exports = { resolveDraft, plan, previewPlan, sendTest, start, setState, tick, startWorker, report, onInbound, getSettings, saveSettings, STOP_RE };
