// Razorpay payment links from the WhatsApp inbox: create, send in the chat,
// keep the status in step (webhook when configured, refresh on view anyway).
const crypto = require('crypto');
const { WAPayLink, WhatsAppLead, User } = require('../db/models');
const inbox = require('./waInbox');

let client = null;
function rzp() {
  if (client) return client;
  const key_id = process.env.RAZORPAY_KEY_ID, key_secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key_id || !key_secret) throw Object.assign(new Error('Razorpay keys are not set on the server'), { status: 503 });
  const Razorpay = require('razorpay');
  return new Razorpay({ key_id, key_secret });
}
const rzpErr = e => e?.error?.description || e?.error?.reason || e?.message || 'Razorpay error';

const inr = n => '₹' + Number(n).toLocaleString('en-IN');
const fmtDate = d => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const DEFAULT_MSG = "Here is your payment link for {description} – {amount}:\n{link}\n\nThe link is valid till {expiry}. We'll confirm your booking as soon as it's paid 🙏";

function render(tpl, l) {
  return String(tpl || DEFAULT_MSG)
    .replace(/\{description\}/g, l.description).replace(/\{amount\}/g, inr(l.amount))
    .replace(/\{expiry\}/g, fmtDate(l.expire_at)).replace(/\{link\}/g, l.short_url);
}

async function create({ lead, amount, description, booking_id, hours, message, user }) {
  amount = Math.round(Number(amount));
  if (!Number.isFinite(amount) || amount < 1 || amount > 500000) throw Object.assign(new Error('Amount must be between ₹1 and ₹5,00,000'), { status: 400 });
  description = String(description || '').trim().slice(0, 200);
  if (!description) throw Object.assign(new Error('Add what the payment is for'), { status: 400 });
  if (message && !String(message).includes('{link}')) throw Object.assign(new Error('The message must contain {link}'), { status: 400 });
  hours = Math.min(Math.max(Number(hours) || 48, 1), 24 * 30);
  const expire = new Date(Date.now() + hours * 3600e3);
  const ref = 'wa' + crypto.randomBytes(6).toString('hex');
  let link;
  try {
    link = await rzp().paymentLink.create({
      amount: amount * 100, currency: 'INR', accept_partial: false, description,
      customer: { name: (lead.name || 'Guest').slice(0, 50), contact: '+' + lead.phone },
      // We send it on WhatsApp ourselves; Razorpay's own SMS/email would duplicate it.
      notify: { sms: false, email: false }, reminder_enable: false,
      expire_by: Math.floor(expire.getTime() / 1000), reference_id: ref,
      notes: { source: 'wa_inbox', lead_id: String(lead._id), booking_id: booking_id ? String(booking_id) : '' },
    });
  } catch (e) { throw Object.assign(new Error('Razorpay: ' + rzpErr(e)), { status: 502 }); }
  const doc = await WAPayLink.create({
    lead_id: lead._id, booking_id: booking_id || null, rzp_id: link.id, short_url: link.short_url,
    amount, description, status: link.status || 'created', expire_at: expire, created_by: user?.name || 'admin',
  });
  const r = await inbox.deliver({ lead, kind: 'chat', sender: user?.name || 'admin' }, { type: 'text', text: render(message, doc) });
  return { link: doc.toJSON(), sent: r };
}

function apply(doc, l) {
  const before = doc.status;
  doc.status = l.status || doc.status;
  doc.amount_paid = Math.round((l.amount_paid || 0) / 100);
  const pay = (l.payments || []).find(p => p.status === 'captured') || (l.payments || [])[0];
  if (pay?.payment_id) doc.payment_id = pay.payment_id;
  if (doc.status === 'paid' && !doc.paid_at) doc.paid_at = new Date();
  return before !== 'paid' && doc.status === 'paid';
}

async function notifyPaid(doc) {
  const lead = await WhatsAppLead.findById(doc.lead_id);
  if (lead) inbox.events.emit('lead', { lead: lead.toJSON() });
  const admins = (await User.find({ role: 'admin' }).select('_id').lean()).map(u => u._id);
  require('./waPush').sendTo(admins, {
    title: `💳 Paid ${inr(doc.amount_paid || doc.amount)} · ${lead?.name || (lead ? '+' + lead.phone : 'guest')}`,
    body: doc.description, tag: `wa-pay-${doc._id}`, url: lead ? `/admin.html#wa=${lead._id}` : '/admin.html',
  }).catch(() => {});
}

// Pending links are re-checked whenever the chat's list is opened.
async function list(leadId) {
  const docs = await WAPayLink.find({ lead_id: leadId }).sort({ created_at: -1 }).limit(20);
  await Promise.all(docs.filter(d => ['created', 'partially_paid'].includes(d.status)).slice(0, 5).map(async d => {
    try {
      if (apply(d, await rzp().paymentLink.fetch(d.rzp_id))) { await d.save(); notifyPaid(d); }
      else if (d.isModified()) await d.save();
    } catch { /* keep last known status */ }
  }));
  return docs.map(d => d.toJSON());
}

async function cancel(id) {
  const d = await WAPayLink.findById(id);
  if (!d) throw Object.assign(new Error('Not found'), { status: 404 });
  if (d.status !== 'created') throw Object.assign(new Error(`Link is ${d.status}`), { status: 409 });
  try { apply(d, await rzp().paymentLink.cancel(d.rzp_id)); }
  catch (e) { throw Object.assign(new Error('Razorpay: ' + rzpErr(e)), { status: 502 }); }
  await d.save();
  return d.toJSON();
}

// From the existing Razorpay webhook (payment_link.* events).
async function onWebhook(event) {
  const l = event?.payload?.payment_link?.entity;
  if (!l?.id) return;
  const d = await WAPayLink.findOne({ rzp_id: l.id });
  if (!d) return;
  if (apply(d, l)) { await d.save(); notifyPaid(d); } else await d.save();
}

module.exports = { create, list, cancel, onWebhook, render, DEFAULT_MSG, _setClient: c => { client = c; } };
