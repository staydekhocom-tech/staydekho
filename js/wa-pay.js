// ── Razorpay payment links in the WhatsApp inbox (admin only) ──
const WAP = { links: {}, loading: {}, msg: '' };
const payInr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const PAY_ST = { created: ['⏳ Waiting', '#b45309'], partially_paid: ['◐ Part paid', '#b45309'], paid: ['✅ Paid', '#16a34a'], expired: ['⌛ Expired', '#6b7280'], cancelled: ['✕ Cancelled', '#6b7280'] };

async function waPayOpen() {
  if (typeof waAttClose === 'function') waAttClose();
  const l = WA.byId[WA.active]; if (!l) return;
  if (document.getElementById('wa-input').disabled) { showAdminToast('24h window is closed — the guest has to message first', 'error'); return; }
  const $ = id => document.getElementById(id);
  $('pay-amount').value = ''; $('pay-desc').value = ''; $('pay-hours').value = '48';
  $('pay-booking').innerHTML = '<option value="">— Not linked to a booking —</option>';
  $('pay-msg').value = WAP.msg || "Here is your payment link for {description} – {amount}:\n{link}\n\nThe link is valid till {expiry}. We'll confirm your booking as soon as it's paid 🙏";
  $('pay-err').textContent = ''; $('pay-go').disabled = false;
  showModal('wa-pay-modal');
  try {
    const rows = await api.waLeadBookings(l.id);
    const today = new Date().toISOString().slice(0, 10);
    WAP.bookings = rows.filter(b => b.status !== 'cancelled' && String(b.checkout || '').slice(0, 10) >= today);
    $('pay-booking').innerHTML += WAP.bookings.map(b => `<option value="${b.id}">${esc(b.property || 'Villa')} · ${String(b.checkin).slice(0, 10)} → ${String(b.checkout).slice(0, 10)}${b.balance_amount ? ' · balance ' + payInr(b.balance_amount) : ''}</option>`).join('');
  } catch { /* booking list is optional */ }
}
function waPayBooking(sel) {
  const b = (WAP.bookings || []).find(x => x.id === sel.value); if (!b) return;
  const f = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const d = document.getElementById('pay-desc');
  if (!d.value) d.value = `${b.balance_amount ? 'Balance' : 'Payment'} – ${b.property || 'villa'}, ${f(b.checkin)}–${f(b.checkout)}`;
  const a = document.getElementById('pay-amount');
  if (!a.value && b.balance_amount) a.value = b.balance_amount;
}
async function waPaySend() {
  const l = WA.byId[WA.active]; if (!l) return;
  const $ = id => document.getElementById(id);
  const body = { amount: Number($('pay-amount').value), description: $('pay-desc').value.trim(), booking_id: $('pay-booking').value || null, hours: Number($('pay-hours').value), message: $('pay-msg').value };
  if (!body.amount || body.amount < 1) { $('pay-err').textContent = 'Enter the amount'; return; }
  if (!body.description) { $('pay-err').textContent = 'Add what the payment is for'; return; }
  if (!body.message.includes('{link}')) { $('pay-err').textContent = 'Keep {link} in the message'; return; }
  if (!confirm(`Create a Razorpay link for ${payInr(body.amount)} and send it to ${l.name || '+' + l.phone}?`)) return;
  $('pay-go').disabled = true; $('pay-err').textContent = '';
  try {
    const r = await api.waPayLinkCreate(l.id, body);
    WAP.msg = body.message;
    closeModal('wa-pay-modal');
    if (r.message && WA.active === l.id && !WA.msgs.some(m => m.id === r.message.id)) { WA.msgs.push(r.message); waRenderThread(true); }
    if (r.sent) showAdminToast('💳 Payment link sent', 'success');
    else { navigator.clipboard?.writeText(r.link.short_url).catch(() => {}); alert((r.error || 'WhatsApp message failed') + '\n\nLink (copied): ' + r.link.short_url); }
    delete WAP.links[l.id]; waRenderDetails();
  } catch (e) { $('pay-err').textContent = e.message; $('pay-go').disabled = false; }
}

// Details pane box; links refresh from Razorpay each time it loads.
function waPayBox(l) {
  if (!waIsAdmin()) return '';
  const links = WAP.links[l.id];
  if (!links && !WAP.loading[l.id]) waPayLoad(l.id);
  if (!links || !links.length) return '';
  return `<div class="wa-sec"><h4>💳 Payment links <a href="#" onclick="event.preventDefault();delete WAP.links['${l.id}'];waRenderDetails()" style="text-transform:none;letter-spacing:0;font-weight:600">↻</a></h4>
    ${links.map(p => { const [t, c] = PAY_ST[p.status] || [p.status, '#6b7280']; return `<div class="wa-pay-row">
      <div><b>${payInr(p.amount)}</b> <span style="color:${c};font-weight:700;font-size:12px">${t}</span><small>${esc(p.description || '')}</small>
      <small>${p.status === 'paid' && p.paid_at ? 'Paid ' + new Date(p.paid_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) + (p.payment_id ? ' · ' + esc(p.payment_id) : '') : 'Sent ' + new Date(p.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</small></div>
      <div class="wa-pay-acts"><button title="Copy link" onclick="navigator.clipboard.writeText('${esc(p.short_url)}');showAdminToast('Link copied','success')">📋</button>${p.status === 'created' ? `<button title="Cancel link" onclick="waPayCancel('${p.id || p._id}','${l.id}')">✕</button>` : ''}</div>
    </div>`; }).join('')}</div>`;
}
async function waPayLoad(id) {
  WAP.loading[id] = true;
  try { WAP.links[id] = (await api.waPayLinks(id)).links.map(p => ({ ...p, id: p.id || p._id })); } catch { WAP.links[id] = []; }
  WAP.loading[id] = false;
  if (WA.active === id) waRenderDetails();
}
async function waPayCancel(linkId, leadId) {
  if (!confirm('Cancel this payment link? The guest will no longer be able to pay with it.')) return;
  try { await api.waPayLinkCancel(linkId); delete WAP.links[leadId]; waRenderDetails(); showAdminToast('Link cancelled', 'success'); }
  catch (e) { alert(e.message); }
}
