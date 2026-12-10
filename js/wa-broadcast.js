// ── Broadcasts (admin.html → page-wa-broadcasts). Backend: /api/wa/broadcasts ──
const BC = { list: [], segs: [], tpls: [], fields: [], settings: { test_phone: '', rates: {} }, w: null, plan: null, rep: null, repFilter: '', timer: null };
const BC_ST = {
  draft: ['📝 Draft', '#6b7280', '#f3f4f6'], scheduled: ['🕒 Scheduled', '#1d4ed8', '#eff6ff'], sending: ['📤 Sending', '#047857', '#ecfdf5'],
  paused: ['⏸ Paused', '#b45309', '#fef3c7'], done: ['✅ Done', '#047857', '#ecfdf5'], cancelled: ['⛔ Stopped', '#b91c1c', '#fee2e2'],
};
const bcApi = (m, p, b) => request(m, '/wa/broadcasts' + p, b);
const bcInr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const bcWhen = d => d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';

async function loadBroadcasts() {
  const box = document.getElementById('bc-list');
  if (!box) return;
  if (!BC.list.length) box.innerHTML = '<div class="wa-empty">Loading…</div>';
  try {
    BC.list = (await bcApi('GET', '/')).campaigns;
    bcRenderList();
  } catch (e) { box.innerHTML = `<div class="wa-empty" style="color:#dc2626">Could not load: ${esc(e.message)}</div>`; }
  clearTimeout(BC.timer);
  if (BC.list.some(c => ['sending', 'scheduled'].includes(c.status)) && document.getElementById('page-wa-broadcasts')?.classList.contains('active')) {
    BC.timer = setTimeout(loadBroadcasts, 6000);
  }
}

function bcStats(r, c) {
  const pct = c.total ? Math.min(100, Math.round(((c.total - (r.queued || 0) - (r.cancelled || 0)) / c.total) * 100)) : 0;
  const tile = (v, l, cls) => `<div class="bc-stat ${cls || ''}"><b>${v}</b><span>${l}</span></div>`;
  return { pct, html: [
    tile(r.sent || 0, 'Sent'), tile(r.delivered || 0, 'Delivered'), tile(r.read || 0, 'Read'),
    tile(r.replied || 0, 'Replied', 'good'), tile(r.failed || 0, 'Failed', r.failed ? 'bad' : ''), tile(c.rate ? bcInr(r.cost) : '—', 'Est. cost'),
  ].join('') };
}

function bcRenderList() {
  const box = document.getElementById('bc-list');
  if (!BC.list.length) {
    box.innerHTML = `<div class="bc-empty"><div style="font-size:40px">📣</div><b>No broadcasts yet</b><span>Send one approved template to a saved Contacts group — e.g. a Diwali offer to last year's December guests.</span><button class="btn btn-primary btn-sm" onclick="bcNew()">+ New broadcast</button></div>`;
    return;
  }
  box.innerHTML = BC.list.map(c => {
    const [lbl, col, bg] = BC_ST[c.status] || BC_ST.draft;
    const r = c.report || {};
    const s = bcStats(r, c);
    const acts = [];
    if (c.status === 'draft') acts.push(`<button class="btn btn-primary btn-sm" onclick="bcEdit('${c.id}')">Continue</button>`, `<button class="btn btn-outline btn-sm" onclick="bcDelete('${c.id}')">Delete</button>`);
    if (c.status === 'sending' || c.status === 'scheduled') acts.push(`<button class="btn btn-outline btn-sm" onclick="bcAction('${c.id}','pause')">⏸ Pause</button>`);
    if (c.status === 'paused') acts.push(`<button class="btn btn-primary btn-sm" onclick="bcAction('${c.id}','resume')">▶ Resume</button>`);
    if (['sending', 'scheduled', 'paused'].includes(c.status)) acts.push(`<button class="btn btn-outline btn-sm bc-stop" onclick="bcAction('${c.id}','cancel')">Stop</button>`);
    if (c.status !== 'draft') acts.push(`<button class="btn btn-outline btn-sm" onclick="bcReport('${c.id}')">Report</button>`);
    const when = c.status === 'scheduled' ? `Sends ${bcWhen(c.scheduled_at)}` : c.started_at ? `Started ${bcWhen(c.started_at)}` : `Created ${bcWhen(c.created_at)}`;
    return `<div class="bc-card">
      <div class="bc-c-top"><div><b>${esc(c.name)}</b><div class="bc-c-sub">📝 ${esc(c.template?.name || '')} · 👥 ${esc(c.audience?.name || '')}${c.total ? ` · ${c.total} people` : ''}</div></div><span class="tpl-st" style="color:${col};background:${bg}">${lbl}</span></div>
      ${c.pause_reason && c.status === 'paused' ? `<div class="tpl-warn" style="margin:0">${esc(c.pause_reason)}</div>` : ''}
      ${c.status !== 'draft' ? `<div class="bc-prog"><i style="width:${s.pct}%"></i></div><div class="bc-stats">${s.html}</div>` : ''}
      <div class="bc-c-foot"><span>${when}${c.created_by ? ' · by ' + esc(c.created_by) : ''}</span><div class="bc-acts">${acts.join('')}</div></div>
    </div>`;
  }).join('');
}

async function bcAction(id, action) {
  const c = BC.list.find(x => x.id === id);
  if (action === 'cancel' && !confirm(`Stop "${c?.name}"? People not reached yet won't get it. This can't be undone.`)) return;
  try { await bcApi('POST', `/${id}/${action}`); loadBroadcasts(); }
  catch (e) { showAdminToast('⚠ ' + e.message, 'error'); }
}
async function bcDelete(id) {
  if (!confirm('Delete this draft?')) return;
  try { await bcApi('DELETE', `/${id}`); loadBroadcasts(); } catch (e) { showAdminToast('⚠ ' + e.message, 'error'); }
}

// ── Wizard ────────────────────────────────────────────────
async function bcLoadPickers() {
  const [segs, tpls, settings] = await Promise.all([
    api.crmSegments().catch(() => ({ segments: [] })),
    request('GET', '/wa/tpl').catch(() => ({ groups: [], fields: [] })),
    bcApi('GET', '/settings').catch(() => BC.settings),
  ]);
  BC.segs = segs.segments || [];
  BC.fields = tpls.fields || [];
  if (typeof TPL !== 'undefined' && !TPL.fields.length) TPL.fields = BC.fields;
  BC.tpls = (tpls.groups || []).flatMap(g => g.templates.filter(t => t.status === 'APPROVED' && !(t.header && !t.header.text && t.header.format !== 'TEXT')).map(t => ({ ...t, group: g.label })));
  BC.settings = settings;
}

async function bcNew() {
  BC.w = { id: null, step: 1, name: '', segment_id: '', template_id: '', mapping: [], skip_recent: true, rate: '', tested_at: null, test_phone: '' };
  await bcOpenWizard();
}
async function bcEdit(id) {
  const c = BC.list.find(x => x.id === id); if (!c) return;
  BC.w = { id, step: 3, name: c.name, segment_id: c.audience?.segment_id || '', template_id: c.template?.id || '', mapping: c.mapping || [], skip_recent: c.skip_recent, rate: c.rate || '', tested_at: c.tested_at, test_phone: c.test_phone };
  await bcOpenWizard();
}
async function bcOpenWizard() {
  showModal('bc-modal');
  document.getElementById('bc-body').innerHTML = '<div class="wa-empty">Loading…</div>';
  await bcLoadPickers();
  bcRenderStep();
}

function bcTpl() { return BC.tpls.find(t => t.id === BC.w.template_id); }
function bcDraftBody() {
  const w = BC.w;
  return { name: w.name, segment_id: w.segment_id || undefined, audience_name: w.segment_id ? undefined : 'All contacts', template_id: w.template_id, mapping: w.mapping, skip_recent: w.skip_recent, rate: w.rate === '' ? undefined : Number(w.rate) };
}
function bcReadStep() {
  const w = BC.w, v = id => document.getElementById(id);
  if (w.step === 1) { w.name = v('bc-name').value.trim(); w.segment_id = v('bc-seg').value; }
  if (w.step === 2) {
    w.template_id = v('bc-tpl').value;
    const t = bcTpl();
    if (t && t.vars) w.mapping = tplReadMapping('bcm', t.vars);
    w.skip_recent = v('bc-skip').checked;
    w.rate = v('bc-rate').value;
  }
}

function bcRenderStep() {
  const w = BC.w;
  document.getElementById('bc-steps').innerHTML = ['Who', 'Message', 'Test & send'].map((s, i) => `<span class="${w.step === i + 1 ? 'on' : w.step > i + 1 ? 'done' : ''}">${w.step > i + 1 ? '✓' : i + 1} ${s}</span>`).join('<i></i>');
  const body = document.getElementById('bc-body');
  if (w.step === 1) {
    body.innerHTML = `
      <label class="tpl-lbl">Broadcast name<input id="bc-name" class="tpl-in" value="${esc(w.name)}" placeholder="e.g. Diwali offer — Dec 2025 guests"></label>
      <label class="tpl-lbl" style="margin-top:12px">Send to<select id="bc-seg" class="tpl-in">
        <option value="">Everyone in Contacts</option>
        ${BC.segs.map(g => `<option value="${g.id}"${w.segment_id === g.id ? ' selected' : ''}>📁 ${esc(g.name)} · ${g.count} people</option>`).join('')}
      </select></label>
      <div class="tpl-help" style="margin-top:6px">Groups come from <a onclick="closeModal('bc-modal');showPage('contacts')" style="color:#8B1717;font-weight:700;cursor:pointer">📇 Contacts → filters → 💾 Save group</a>.</div>
      <div class="bc-foot"><span></span><button class="btn btn-primary" onclick="bcNext()">Next →</button></div>`;
  } else if (w.step === 2) {
    const t = bcTpl();
    const groups = [...new Set(BC.tpls.map(x => x.group))];
    body.innerHTML = BC.tpls.length ? `
      <div class="tpl-d-grid">
        <div>
          <label class="tpl-lbl">Approved template<select id="bc-tpl" class="tpl-in" onchange="bcReadStep();BC.w.mapping=[];bcRenderStep()">
            <option value="">— Pick one —</option>
            ${groups.map(g => `<optgroup label="${esc(g)}">${BC.tpls.filter(x => x.group === g).map(x => `<option value="${esc(x.id)}"${w.template_id === x.id ? ' selected' : ''}>${esc(x.name)} · ${x.category === 'MARKETING' ? 'Marketing' : x.category === 'UTILITY' ? 'Utility' : esc(x.category)}</option>`).join('')}</optgroup>`).join('')}
          </select></label>
          ${t && t.vars ? `<div class="tpl-lbl" style="margin-top:12px">Fill variables from</div>${tplMappingRows(t.vars, w.mapping.length ? w.mapping : t.mapping, 'bcm')}` : ''}
          ${t && t.category === 'MARKETING' ? '<div class="tpl-info" style="margin-top:10px">Marketing template — contacts marked “🚫 No promos” (or who replied STOP) are left out automatically.</div>' : ''}
          <label class="bc-check"><input id="bc-skip" type="checkbox" ${w.skip_recent ? 'checked' : ''}> Skip people who got a broadcast in the last 7 days</label>
          <label class="tpl-lbl" style="margin-top:10px">Cost per message (₹, for the estimate)<input id="bc-rate" class="tpl-in" type="number" min="0" step="0.01" value="${esc(String(w.rate !== '' ? w.rate : (t ? (BC.settings.rates?.[t.category] ?? '') : '')))}" placeholder="from your Meta / Interakt bill"></label>
        </div>
        <div><div class="tpl-lbl">Preview</div><div class="tpl-phone">${t ? tplBubble(t) : '<div class="tpl-help">Pick a template</div>'}</div></div>
      </div>
      <div class="bc-foot"><button class="btn btn-outline" onclick="bcBack()">← Back</button><button class="btn btn-primary" onclick="bcNext()">Next →</button></div>`
      : `<div class="tpl-warn">No approved template yet. Create one in <a onclick="closeModal('bc-modal');showPage('wa-templates')" style="font-weight:700;cursor:pointer">📝 WA Templates</a> and wait for approval.</div><div class="bc-foot"><button class="btn btn-outline" onclick="bcBack()">← Back</button><span></span></div>`;
  } else {
    const p = BC.plan;
    const sk = p?.skipped || {};
    const skipBits = [sk.no_promo ? `${sk.no_promo} said no promos` : '', sk.recent ? `${sk.recent} got one this week` : '', sk.no_phone ? `${sk.no_phone} without a valid number` : ''].filter(Boolean);
    const tested = !!w.tested_at;
    body.innerHTML = !p ? '<div class="wa-empty">Counting…</div>' : `
      <div class="bc-sum">
        <div class="bc-big"><b>${p.will_send}</b><span>will get this message</span></div>
        <div class="bc-sum-r">
          <div>👥 ${p.audience_total} in “${esc(BC.segs.find(g => g.id === w.segment_id)?.name || 'Everyone')}”${skipBits.length ? ` · left out: ${skipBits.join(', ')}` : ''}</div>
          <div>📝 ${esc(bcTpl()?.name || '')} · 💰 ${p.rate ? `about <b>${bcInr(p.cost)}</b> (${bcInr(p.rate)} × ${p.will_send})` : 'add a rate in step 2 for a cost estimate'}</div>
        </div>
      </div>
      <div class="tpl-lbl" style="margin-top:14px">What a few people will see</div>
      <div class="bc-samples">${p.samples.map(s => `<div><div class="bc-s-who">${esc(s.name || '+' + s.phone)}</div><div class="tpl-bubble">${tplBodyHtml(s.text)}</div></div>`).join('') || '<div class="tpl-help">Nobody matches</div>'}</div>
      <div class="bc-test ${tested ? 'ok' : ''}">
        <div class="tpl-lbl">1 · Send a test to your own WhatsApp</div>
        <div class="bc-row"><input id="bc-test-phone" class="tpl-in" value="${esc(w.test_phone || BC.settings.test_phone || '')}" placeholder="Your number, e.g. 98765 43210"><button class="btn btn-outline" id="bc-test-btn" onclick="bcTest()">Send test</button></div>
        <div class="tpl-help">${tested ? `✅ Test sent ${bcWhen(w.tested_at)} — check it on your phone before sending.` : 'Required before sending. Only this number gets it.'}</div>
      </div>
      <div class="bc-test">
        <div class="tpl-lbl">2 · Send</div>
        <label class="bc-check"><input id="bc-later" type="checkbox" onchange="document.getElementById('bc-at').style.display=this.checked?'':'none'"> Schedule for later</label>
        <input id="bc-at" class="tpl-in" type="datetime-local" style="display:none;max-width:260px">
      </div>
      <div class="bc-foot"><button class="btn btn-outline" onclick="bcBack()">← Back</button>
        <button class="btn btn-primary" id="bc-go" ${tested && p.will_send ? '' : 'disabled'} onclick="bcStart()">📣 Send to ${p.will_send} ${p.will_send === 1 ? 'person' : 'people'}</button></div>`;
  }
}

function bcBack() { bcReadStep(); BC.w.step--; bcRenderStep(); }
async function bcNext() {
  bcReadStep();
  const w = BC.w;
  if (w.step === 1 && !w.name) { alert('Give it a name'); return; }
  if (w.step === 2) {
    const t = bcTpl();
    if (!t) { alert('Pick a template'); return; }
    if (t.vars && w.mapping.some(m => m.src === 'text' && !m.value.trim())) { alert('Fill the fixed text for every variable'); return; }
    if (!(await bcSaveDraft())) return;
  }
  w.step++;
  BC.plan = null;
  bcRenderStep();
  if (w.step === 3) bcLoadPlan();
}
async function bcSaveDraft() {
  try {
    const r = w => (w.id ? bcApi('PUT', `/${w.id}`, bcDraftBody()) : bcApi('POST', '/', bcDraftBody()));
    const { campaign } = await r(BC.w);
    BC.w.id = campaign.id; BC.w.tested_at = campaign.tested_at;
    return true;
  } catch (e) { alert(e.message); return false; }
}
async function bcLoadPlan() {
  try { BC.plan = await bcApi('GET', `/${BC.w.id}/plan`); }
  catch (e) { BC.plan = null; document.getElementById('bc-body').innerHTML = `<div class="tpl-warn">${esc(e.message)}</div><div class="bc-foot"><button class="btn btn-outline" onclick="bcBack()">← Back</button></div>`; return; }
  if (BC.w.step === 3) bcRenderStep();
}
async function bcTest() {
  const phone = document.getElementById('bc-test-phone').value;
  const btn = document.getElementById('bc-test-btn');
  btn.disabled = true; btn.textContent = 'Sending…';
  try {
    const r = await bcApi('POST', `/${BC.w.id}/test`, { phone });
    BC.w.tested_at = r.campaign.tested_at; BC.w.test_phone = r.phone;
    showAdminToast('Test sent — check your WhatsApp ✓', 'success');
    bcRenderStep();
  } catch (e) { alert(e.message); btn.disabled = false; btn.textContent = 'Send test'; }
}
async function bcStart() {
  const p = BC.plan; if (!p) return;
  const later = document.getElementById('bc-later').checked;
  const at = document.getElementById('bc-at').value;
  if (later && !at) { alert('Pick a date and time'); return; }
  const when = later ? new Date(at) : null;
  const msg = `Send "${bcTpl()?.name}" to ${p.will_send} people${when ? ' on ' + bcWhen(when) : ' now'}?${p.rate ? `\n\nEstimated cost: ${bcInr(p.cost)}` : ''}\n\nMessages go out slowly in the background. You can pause or stop any time.`;
  if (!confirm(msg)) return;
  const btn = document.getElementById('bc-go');
  btn.disabled = true; btn.textContent = 'Starting…';
  try {
    await bcApi('POST', `/${BC.w.id}/start`, { confirm_count: p.will_send, schedule_at: when ? when.toISOString() : undefined });
    closeModal('bc-modal');
    showAdminToast(when ? 'Broadcast scheduled ✓' : 'Broadcast started 📣', 'success');
    loadBroadcasts();
  } catch (e) {
    alert(e.message);
    if (e.message.includes('audience changed')) { BC.plan = null; bcRenderStep(); bcLoadPlan(); }
    else { btn.disabled = false; btn.textContent = `📣 Send to ${p.will_send} people`; }
  }
}

// ── Report ────────────────────────────────────────────────
async function bcReport(id, filter) {
  BC.rep = id; BC.repFilter = filter || '';
  showModal('bc-rep-modal');
  const body = document.getElementById('bc-rep-body');
  if (!filter) body.innerHTML = '<div class="wa-empty">Loading…</div>';
  try {
    const { campaign: c, recipients } = await bcApi('GET', `/${id}${BC.repFilter ? '?status=' + BC.repFilter : ''}`);
    if (BC.rep !== id) return;
    const s = bcStats(c.report, c);
    const [lbl, col, bg] = BC_ST[c.status] || BC_ST.draft;
    document.getElementById('bc-rep-title').textContent = c.name;
    const tabs = [['', 'All'], ['sent', 'Sent'], ['replied', 'Replied'], ['failed', 'Failed'], ['queued', 'Waiting']];
    body.innerHTML = `
      <div class="tpl-d-meta"><span class="tpl-st" style="color:${col};background:${bg}">${lbl}</span> 📝 ${esc(c.template?.name || '')} · 👥 ${esc(c.audience?.name || '')} · ${c.total} people</div>
      ${c.pause_reason && c.status === 'paused' ? `<div class="tpl-warn">${esc(c.pause_reason)}</div>` : ''}
      <div class="bc-prog"><i style="width:${s.pct}%"></i></div>
      <div class="bc-stats">${s.html}</div>
      ${Object.values(c.skipped || {}).some(Boolean) ? `<div class="tpl-help" style="margin-top:6px">Left out at start: ${[c.skipped.no_promo ? c.skipped.no_promo + ' no-promo' : '', c.skipped.recent ? c.skipped.recent + ' recent' : '', c.skipped.no_phone ? c.skipped.no_phone + ' bad number' : ''].filter(Boolean).join(', ')}</div>` : ''}
      <div class="tpl-tabs sm" style="margin:14px 0 8px">${tabs.map(([k, l]) => `<button class="${BC.repFilter === k ? 'on' : ''}" onclick="bcReport('${id}','${k}')">${l}</button>`).join('')}</div>
      <div class="bc-rlist">${recipients.map(r => `<div class="bc-r"><div><b>${esc(r.name || '—')}</b><span>+${esc(r.phone)}</span></div><div class="bc-r-st ${r.status}">${r.replied_at ? '💬 Replied' : { sent: '✓ Sent', failed: '✕ Failed', queued: '… Waiting', sending: '… Sending', cancelled: '— Stopped' }[r.status] || r.status}${r.error ? `<small>${esc(r.error)}</small>` : ''}</div></div>`).join('') || '<div class="tpl-help">Nobody here</div>'}</div>
      <div class="tpl-help" style="margin-top:8px">Delivered/read come from WhatsApp receipts and can take a while. Replies land in the 💬 Leads Inbox.</div>`;
    clearTimeout(BC.rt);
    if (['sending', 'scheduled'].includes(c.status)) BC.rt = setTimeout(() => { if (document.getElementById('bc-rep-modal').classList.contains('open') && BC.rep === id) bcReport(id, BC.repFilter); }, 5000);
  } catch (e) { body.innerHTML = `<div class="tpl-warn">${esc(e.message)}</div>`; }
}
