// ── Villa quotes in the WhatsApp inbox: dates → free villas → preview → send ──
const WAQ = { lead: null, data: null, picked: [], step: 1, lists: {}, at: {}, loading: {}, seq: 0 };
const qInr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const Q_WHY = { booked: 'Booked', blocked: 'Blocked in calendar', ota: 'Booked on Airbnb / other site', small: 'Too small', price: 'Price not set' };
const q$ = id => document.getElementById(id);
const qDay = d => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

// ── Quote prepared from the chat (backend: services/waAutoQuote) ──
function waqBar(closed) {
  const bar = q$('wa-quote-bar'), l = WA.byId[WA.active]; if (!bar) return;
  const a = l?.aq, on = !closed && a?.key && !a.dismissed && !['converted', 'lost'].includes(l.status);
  bar.className = `wa-ai-bar wq-bar${on ? ' on' : ''}`;
  if (!on) { bar.innerHTML = ''; return; }
  const n = a.villas.length, who = a.kids ? `${a.guests} guests (${a.adults ? a.adults + ' adults + ' : 'with '}${a.kids} kid${a.kids > 1 ? 's' : ''})` : `${a.guests} guest${a.guests > 1 ? 's' : ''}`;
  bar.innerHTML = `<span><b>${n ? '🏡 Quote ready' : '📅 No villa free'}</b> · ${qDay(a.checkin)} – ${qDay(a.checkout)} · ${who}${n ? `<br><small>${a.villas.map(v => `${esc(v.name)} ${qInr(v.total)}`).join(' · ')}</small>` : '<br><small>Offer the guest other dates.</small>'}</span>
    <div class="wa-ai-acts"><button class="${n ? 'go' : ''}" onclick="waqReady()">${n ? 'Check & send' : 'Try other dates'}</button><button class="x" aria-label="Hide" onclick="waqDismiss()">✕</button></div>`;
}
async function waqReady() {
  const l = WA.byId[WA.active], a = l?.aq; if (!a?.key) return;
  waQuoteOpen();
  if (WAQ.lead !== l.id) return;
  q$('wq-in').value = a.checkin; waqCheckin(); q$('wq-out').value = a.checkout; q$('wq-guests').value = a.guests;
  await waqLoad();
  if (!WAQ.data || WAQ.lead !== l.id || WAQ.step !== 1 || WAQ.picked.length) return;
  // Loaded fresh, so a villa taken since then simply isn't picked.
  WAQ.picked = a.villas.map(v => v.id).filter(id => WAQ.data.free.some(f => f.id === id));
  if (WAQ.picked.length) waqNext(); else waqRender();
}
function waqDismiss() {
  const l = WA.byId[WA.active]; if (!l?.aq) return;
  l.aq.dismissed = true; waqBar(); waRenderList();
  api.waQuoteDismiss(l.id).catch(e => showAdminToast(e.message, 'error'));
}

function waQuoteOpen() {
  waAttClose();
  const l = WA.byId[WA.active]; if (!l) return;
  if (q$('wa-input').disabled) { showAdminToast('24h window is closed. Send a template first.', 'error'); return; }
  Object.assign(WAQ, { lead: l.id, data: null, picked: [], step: 1 });
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const trip = l.travel_date ? new Date(l.travel_date).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '';
  q$('wq-in').min = today; q$('wq-in').value = trip >= today ? trip : '';
  q$('wq-out').value = ''; q$('wq-guests').value = l.guests || '';
  q$('wq-title').textContent = `🏡 Quote for ${waName(l)}`;
  q$('wq-hint').textContent = l.trip_text ? `Guest wrote: ${l.trip_text}` : '';
  waqCheckin(); waqRender(); showModal('wa-quote-modal');
}
function waqCheckin() {
  const v = q$('wq-in').value; if (!v) return;
  const next = new Date(v + 'T12:00:00Z'); next.setUTCDate(next.getUTCDate() + 1);
  const min = next.toISOString().slice(0, 10);
  q$('wq-out').min = min;
  if (q$('wq-out').value && q$('wq-out').value < min) q$('wq-out').value = '';
}
const waqTrip = () => ({ checkin: q$('wq-in').value, checkout: q$('wq-out').value, guests: q$('wq-guests').value });

async function waqLoad() {
  const t = waqTrip(), seq = ++WAQ.seq;
  WAQ.data = null; WAQ.picked = [];
  if (!t.checkin || !t.checkout || !(Number(t.guests) > 0)) { waqRender(); return; }
  q$('wq-body').innerHTML = '<div class="wa-empty">Checking dates and prices…</div>'; q$('wq-foot').innerHTML = '';
  try {
    const d = await api.waQuoteOptions(t);
    if (seq !== WAQ.seq) return;
    WAQ.data = d; waqRender();
  } catch (e) { if (seq === WAQ.seq) q$('wq-body').innerHTML = `<div class="wa-empty" style="color:#dc2626">${esc(e.message)}</div>`; }
}

function waqRender() {
  const d = WAQ.data, body = q$('wq-body'), foot = q$('wq-foot');
  q$('wq-trip').style.display = WAQ.step === 1 ? '' : 'none';
  if (!d) { body.innerHTML = '<div class="wa-empty">Pick the dates and number of guests to see free villas.</div>'; foot.innerHTML = ''; return; }
  if (WAQ.step === 2) return waqPreview();
  const card = v => {
    const on = WAQ.picked.includes(v.id);
    return `<button class="wq-card${on ? ' on' : ''}" onclick="waqPick('${esc(v.id)}')" aria-pressed="${on}">
      ${v.image ? `<img src="${esc(v.image.replace(/f_jpg,q_90,w_2048,c_limit/, 'f_auto,q_auto,w_240'))}" alt="" loading="lazy">` : '<i>🏡</i>'}
      <span class="wq-in"><b>${esc(v.name)}</b><small>${esc(String(v.beds))} BHK · sleeps ${esc(String(v.sleeps))}</small>
      <span><strong>${qInr(v.total)}</strong> <small>${qInr(v.per_person)}/person</small></span></span>
      <em>${on ? WAQ.picked.indexOf(v.id) + 1 : ''}</em></button>`;
  };
  const out = d.out.map(v => `<div><span>${esc(v.name)}</span><span>${Q_WHY[v.why] || esc(v.why)}${v.why === 'small' ? ` (sleeps ${esc(String(v.sleeps))})` : ''}</span></div>`).join('');
  body.innerHTML = `<div class="wq-sub">${d.free.length} villa${d.free.length === 1 ? '' : 's'} free · ${d.trip.nights} night${d.trip.nights > 1 ? 's' : ''} · prices include GST</div>
    ${d.free.map(card).join('') || '<div class="wa-empty">No villa is free for these dates and guests.</div>'}
    ${out ? `<details class="wq-out"><summary>Not available (${d.out.length})</summary>${out}</details>` : ''}`;
  const n = WAQ.picked.length;
  foot.innerHTML = d.free.length ? `<button class="btn btn-primary" style="width:100%;justify-content:center" ${n ? '' : 'disabled'} onclick="waqNext()">${n ? `Preview ${n} villa${n > 1 ? 's' : ''}` : `Pick up to ${d.max} villas`}</button>` : '';
}
function waqPick(id) {
  const i = WAQ.picked.indexOf(id);
  if (i >= 0) WAQ.picked.splice(i, 1);
  else if (WAQ.picked.length >= WAQ.data.max) { showAdminToast(`Up to ${WAQ.data.max} villas in one quote`, 'error'); return; }
  else WAQ.picked.push(id);
  const b = q$('wq-body'), top = b.scrollTop; waqRender(); b.scrollTop = top;
}
function waqNext() {
  const t = WAQ.data.trip, n = WAQ.picked.length;
  WAQ.items = WAQ.picked.map(id => { const v = WAQ.data.free.find(x => x.id === id); return { v, discount: 0, text: v.text }; });
  WAQ.intro = `Here ${n > 1 ? `are ${n} villas` : 'is a villa'} available for ${qDay(t.checkin)} – ${qDay(t.checkout)} 😊`;
  WAQ.step = 2; waqRender(); q$('wq-body').scrollTop = 0;
}
function waqBack() { WAQ.step = 1; waqRender(); }

function waqPreview() {
  const admin = waIsAdmin();
  q$('wq-body').innerHTML = `<label class="form-lbl">First message<textarea class="form-ctrl" rows="2" maxlength="1000" oninput="WAQ.intro=this.value">${esc(WAQ.intro)}</textarea></label>
    ${WAQ.items.map((it, i) => `<div class="wq-prev">
      ${it.v.image ? `<img src="${esc(it.v.image.replace(/f_jpg,q_90,w_2048,c_limit/, 'f_auto,q_auto,w_560'))}" alt="">` : ''}
      <textarea class="form-ctrl" id="wq-t${i}" rows="9" maxlength="1024" aria-label="Message for ${esc(it.v.name)}" oninput="WAQ.items[${i}].text=this.value;waqGrow(this)">${esc(it.text)}</textarea>
      ${admin ? `<label class="wq-disc">Discount ₹<input class="form-ctrl" type="number" min="0" step="100" inputmode="numeric" placeholder="0" value="${it.discount || ''}" oninput="waqDiscount(${i},this.value)"><span id="wq-n${i}">${waqNet(it)}</span></label>` : ''}
    </div>`).join('')}
    <div class="wa-ar-note">🔗 The guest also gets one link with everything: all photos, amenities, rules, these prices and a button to pay the 30% advance. It works for 7 days.</div>
    <div class="wa-ar-note">This doesn't hold the dates.${admin ? ' The pay button on the guest\'s link takes the discounted price.' : ''}</div>`;
  q$('wq-foot').innerHTML = `<div id="wq-err"></div><div style="display:flex;gap:8px"><button class="btn btn-outline" onclick="waqBack()">Back</button><button class="btn btn-primary" id="wq-go" style="flex:1;justify-content:center" onclick="waqSend()">Send quote</button></div>`;
  WAQ.items.forEach((_, i) => waqGrow(q$('wq-t' + i)));
}
function waqGrow(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; }
const waqNet = it => (it.discount ? `Guest pays ${qInr(it.v.total - it.discount)}` : '');
function waqDiscount(i, val) {
  const it = WAQ.items[i], d = Math.max(0, Math.round(Number(val) || 0));
  if (d >= it.v.total) { q$('wq-n' + i).textContent = 'Too much'; return; }
  it.discount = d;
  // Only the two price lines change, so other edits to the message stay.
  const net = it.v.total - d, box = q$('wq-t' + i);
  const line = d ? `💰 Special price: *${qInr(net)}* (GST included), ${qInr(d)} off` : `💰 Total: *${qInr(net)}* (GST included)`;
  it.text = box.value.replace(/^💰.*$/mu, () => line).replace(/^Advance to book:.*$/m, () => `Advance to book: ${qInr(Math.round(net * 0.3))}`);
  box.value = it.text; waqGrow(box); q$('wq-n' + i).textContent = waqNet(it);
}
async function waqSend() {
  const go = q$('wq-go'), err = q$('wq-err'), id = WAQ.lead;
  go.disabled = true; go.textContent = 'Sending…'; err.textContent = '';
  const add = ms => { (ms || []).forEach(m => { if (WA.active === id && !WA.msgs.some(x => x.id === m.id)) WA.msgs.push(m); }); if (WA.active === id) waRenderThread(true); };
  try {
    const t = WAQ.data.trip;
    const r = await api.waQuoteSend(id, { checkin: t.checkin, checkout: t.checkout, guests: t.guests, intro: WAQ.intro,
      items: WAQ.items.map(it => ({ property_id: it.v.id, price: it.v.total, discount: it.discount, text: it.text })) });
    closeModal('wa-quote-modal'); add(r.messages);
    if (r.lead) waUpsertLead(r.lead);
    if (WA.active === id) waqBar();
    delete WAQ.lists[id]; waRenderHeader(); waRenderDetails(); waRenderList();
    if (r.failed.length) showAdminToast(`${r.failed.map(f => f.name).join(', ')} not delivered. Use ↻ Send again in the chat.`, 'error');
    else showAdminToast('🏡 Quote sent', 'success');
  } catch (e) {
    add(e.data?.messages);
    if (e.data?.code === 'changed') { showAdminToast(e.message, 'error'); WAQ.step = 1; await waqLoad(); return; }
    err.textContent = e.message; go.disabled = false; go.textContent = 'Send quote';
  }
}

function waqOpened(k) {
  if (!k) return '';
  const when = k.opened_at ? new Date(k.opened_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  const txt = k.booked ? '<span style="color:#15803d;font-weight:600">✅ Booked, advance paid online</span>' : k.opens ? `<span style="color:#15803d;font-weight:600">👁 Opened ${k.opens > 1 ? k.opens + ' times, last ' : ''}${when}</span>` : k.expired ? 'Link expired, never opened' : 'Not opened yet';
  return `<small>${txt} · <a href="${esc(k.url)}" target="_blank" rel="noopener">View page</a></small>`;
}
// Details pane: what was quoted, by whom, and whether the guest looked at it.
function waQuoteBox(l) {
  const rows = WAQ.lists[l.id];
  // Asked again after a minute, so "opened" shows up without a reload.
  if (!WAQ.loading[l.id] && !(rows && Date.now() - WAQ.at[l.id] < 60e3)) {
    WAQ.loading[l.id] = true;
    const before = JSON.stringify(rows || []);
    api.waQuotes(l.id).then(r => { WAQ.lists[l.id] = Array.isArray(r) ? r : []; }).catch(() => { WAQ.lists[l.id] = rows || []; })
      .finally(() => { WAQ.at[l.id] = Date.now(); delete WAQ.loading[l.id]; if (WA.active === l.id && JSON.stringify(WAQ.lists[l.id]) !== before) waRenderDetails(); });
  }
  if (!rows || !rows.length) return '';
  return `<div class="wa-sec"><h4>🏡 Quotes sent</h4>${rows.map(q => `<div class="wa-pay-row"><div><b>${esc(q.property_name)}</b><small>${qDay(q.checkin)} – ${qDay(q.checkout)} · ${q.guests} guests</small><small>${esc(q.by || '')} · ${new Date(q.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</small>${waqOpened(q.link)}</div><div style="text-align:right"><b>${qInr(q.total)}</b>${q.discount ? `<small>${qInr(q.discount)} off</small>` : ''}</div></div>`).join('')}</div>`;
}
