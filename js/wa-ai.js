// ── AI assistant: inbox helpers + admin page (page-wa-ai). Backend: /api/wa/ai ──
const WAI = { st: null, stLoading: false, busy: '', last: null, panel: {}, s: null, cmp: null, teach: null };
const aiApi = (m, p, b) => request(m, '/wa/ai' + p, b);
const aiInr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

async function waAiLoadStatus() {
  if (WAI.st || WAI.stLoading) return;
  WAI.stLoading = true;
  try { WAI.st = await aiApi('GET', '/status'); } catch { WAI.st = { can_use: false }; }
  WAI.stLoading = false;
  waAiRender(); if (typeof waRenderDetails === 'function') waRenderDetails();
}

// Called from waRenderWindow on every chat switch / tick.
function waAiRender() {
  const btn = document.getElementById('wa-ai-btn'), bar = document.getElementById('wa-ai-bar');
  if (!btn || !bar) return;
  if (!WAI.st) { waAiLoadStatus(); btn.style.display = 'none'; bar.innerHTML = ''; return; }
  const l = WA.byId[WA.active];
  btn.style.display = WAI.st.can_use && l ? '' : 'none';
  bar.className = 'wa-ai-bar';
  if (!l) { bar.innerHTML = ''; return; }
  if (WAI.busy === l.id) { bar.classList.add('on'); bar.innerHTML = '<span class="wa-ai-spin"></span><span>✨ Writing a reply…</span>'; return; }
  if (WAI.last && WAI.last.lead === l.id) {
    bar.classList.add('on');
    bar.innerHTML = `<span>✨ AI draft in the box — edit it, then send.</span><div class="wa-ai-acts">${[['shorter', 'Shorter'], ['warmer', 'Warmer'], ['detail', 'More detail']].map(([k, t]) => `<button onclick="waAiSuggest('${k}')">${t}</button>`).join('')}<button onclick="waAiSuggest()">↻ New</button><small>${esc(WAI.last.model.replace('Claude ', ''))} · ${aiInr(WAI.last.cost_inr)}</small><button class="x" onclick="WAI.last=null;waAiRender()">✕</button></div>`;
    return;
  }
  const ai = l.ai || {};
  if (ai.draft) {
    bar.classList.add('on', 'test');
    bar.innerHTML = `<div class="wa-ai-draft"><b>🤖 AI test mode — this is what it would have sent${ai.draft_at ? ' (' + new Date(ai.draft_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) + ')' : ''}:</b><div>${esc(ai.draft)}</div></div><div class="wa-ai-acts">${WAI.st.can_use ? '<button onclick="waAiUseDraft()">Use as reply</button>' : ''}<button class="x" onclick="waAiDismiss()">✕</button></div>`;
    return;
  }
  if (ai.handoff_at) {
    bar.classList.add('on', 'hand');
    bar.innerHTML = `<span>🔥 <b>AI handed this chat to you:</b> ${esc(ai.handoff_reason || 'needs the team')}</span><div class="wa-ai-acts"><button class="x" onclick="waAiDismiss(true)">Got it</button></div>`;
    return;
  }
  bar.innerHTML = '';
}

async function waAiSuggest(tweak) {
  const l = WA.byId[WA.active]; if (!l || WAI.busy) return;
  const input = document.getElementById('wa-input');
  if (input.disabled) { showAdminToast('24h window is closed — use a 📋 template', 'error'); return; }
  const draft = input.value.trim();
  if (tweak && !draft) { tweak = undefined; }
  WAI.busy = l.id; waAiRender();
  try {
    const r = await aiApi('POST', `/leads/${l.id}/suggest`, tweak ? { tweak, draft } : {});
    if (WA.active === l.id) { input.value = r.text; waInputChange(input); input.focus(); }
    WAI.last = { lead: l.id, ...r };
  } catch (e) { showAdminToast('✨ ' + e.message, 'error'); }
  WAI.busy = ''; waAiRender();
}
function waAiUseDraft() {
  const l = WA.byId[WA.active], input = document.getElementById('wa-input');
  if (!l?.ai?.draft || input.disabled) return;
  input.value = l.ai.draft.split('\n\n→ Would hand over:')[0]; waInputChange(input); input.focus();
  waAiDismiss();
}
async function waAiDismiss(handoff) {
  const l = WA.byId[WA.active]; if (!l) return;
  l.ai = { ...(l.ai || {}), draft: '', ...(handoff ? { handoff_at: null } : {}) };
  waAiRender();
  aiApi('POST', `/leads/${l.id}/dismiss`, { handoff: !!handoff }).catch(() => {});
}

// Details pane box (leads + guests).
function waAiDetailsBox(l) {
  if (!WAI.st?.can_use) return '';
  const p = WAI.panel[l.id] || {};
  const f = p.extract?.fields;
  const rows = f ? [['Name', f.name], ['Check-in', f.checkin], ['Check-out', f.checkout], ['Dates as said', f.trip_text], ['Guests', f.guests], ['Budget', f.budget ? '₹' + Number(f.budget).toLocaleString('en-IN') : ''], ['Occasion', f.occasion], ['Villa asked about', f.villa_interest]].filter(r => r[1]) : [];
  return `<div class="wa-sec wa-ai-sec">
    <h4>✨ AI</h4>
    <div class="wa-ai-acts" style="margin:0">
      <button onclick="waAiPanel('extract')" ${p.busy ? 'disabled' : ''}>${p.busy === 'extract' ? 'Reading…' : '📋 Fill trip from chat'}</button>
      <button onclick="waAiPanel('summary')" ${p.busy ? 'disabled' : ''}>${p.busy === 'summary' ? 'Reading…' : '📝 Summary'}</button>
    </div>
    ${p.summary ? `<div class="wa-ai-out">${esc(p.summary.text)}</div>` : ''}
    ${f ? (rows.length ? `<div class="wa-ai-out"><div class="wa-ai-kv">${rows.map(([k, v]) => `<span>${k}</span><b>${esc(String(v))}</b>`).join('')}</div><button class="btn btn-primary btn-sm" style="margin-top:8px" onclick="waAiSaveExtract()">Save to lead</button></div>` : '<div class="wa-ai-out">Nothing clear in the chat yet.</div>') : ''}
  </div>`;
}
async function waAiPanel(kind) {
  const l = WA.byId[WA.active]; if (!l) return;
  const p = WAI.panel[l.id] = WAI.panel[l.id] || {};
  p.busy = kind; waRenderDetails();
  try { p[kind] = await aiApi('POST', `/leads/${l.id}/${kind}`); }
  catch (e) { showAdminToast('✨ ' + e.message, 'error'); }
  p.busy = ''; if (WA.active === l.id) waRenderDetails();
}
async function waAiSaveExtract() {
  const l = WA.byId[WA.active]; const f = WAI.panel[l.id]?.extract?.fields; if (!f) return;
  const body = {};
  if (f.guests) body.guests = f.guests;
  if (f.budget) body.budget = f.budget;
  if (f.checkin) { body.travel_date = f.checkin; body.trip_text = f.trip_text || ''; }
  if (f.name && !l.name) body.name = f.name;
  const extra = [f.occasion && `Occasion: ${f.occasion}`, f.villa_interest && `Asked about: ${f.villa_interest}`].filter(x => x && !(l.notes || '').includes(x));
  if (extra.length) body.notes = [l.notes, ...extra].filter(Boolean).join('\n');
  if (!Object.keys(body).length) { showAdminToast('Nothing new to save', 'success'); return; }
  WAI.panel[l.id].extract = null;
  await waUpdate(body, 'trip');
  showAdminToast('Saved to lead ✓', 'success');
}

// ── Admin page ───────────────────────────────────────────
async function loadAiPage() {
  const box = document.getElementById('ai-body'); if (!box) return;
  if (!WAI.s) box.innerHTML = '<div class="wa-empty">Loading…</div>';
  try { WAI.s = await aiApi('GET', '/settings'); WAI.ex = JSON.parse(JSON.stringify(WAI.s.config.playbook.examples || [])); aiRender(); aiLoadLog(); }
  catch (e) { box.innerHTML = `<div class="wa-empty" style="color:#dc2626">Could not load: ${esc(e.message)}</div>`; }
}

function aiRender() {
  const d = WAI.s, c = d.config, a = c.auto, sp = d.spend;
  const pct = c.monthly_limit_inr ? Math.min(100, Math.round(sp.inr / c.monthly_limit_inr * 100)) : 0;
  const KIND = { suggest: 'Reply drafts', extract: 'Trip fill', summary: 'Summaries', auto: 'Auto-replies', auto_test: 'Auto (test)', compare: 'Compare test', teach: 'Teacher examples' };
  const mopt = (v, allowSame) => `${allowSame ? `<option value="" ${!v ? 'selected' : ''}>Same as every chat</option>` : ''}${Object.entries(d.models).map(([k, m]) => `<option value="${k}" ${v === k ? 'selected' : ''}>${m.label}</option>`).join('')}`;
  document.getElementById('ai-body').innerHTML = `
    ${!d.configured ? `<div class="tpl-warn">Not connected yet. Create an API key at <b>console.anthropic.com</b> (separate from your Claude subscription), add credit with auto-reload OFF, then set <code>ANTHROPIC_API_KEY</code> in Railway → Variables.</div>` : ''}
    <div class="au-card">
      <div class="au-row" style="padding-top:0"><div><b>AI assistant</b><small>✨ button in the inbox: drafts a reply you edit and send yourself</small></div>${auSw(c.enabled, 'aiSet({enabled:this.checked})')}</div>
      <div class="au-row"><div><b>Team can use it</b><small>Off = only admins see the ✨ buttons</small></div>${auSw(c.team_access, 'aiSet({team_access:this.checked})')}</div>
      <div class="au-row" style="border:0;padding-bottom:0"><div style="width:100%"><b>This month: ${aiInr(sp.inr)}${c.monthly_limit_inr ? ` of ${aiInr(c.monthly_limit_inr)}` : ''}</b>
        <div class="bc-prog" style="margin:6px 0"><i style="width:${pct}%;${pct >= 90 ? 'background:#dc2626' : ''}"></i></div>
        <small>${Object.entries(sp.by_kind || {}).map(([k, v]) => `${KIND[k] || k}: ${v.n} (${aiInr(v.inr)})`).join(' · ') || 'Nothing used yet'}</small></div></div>
    </div>

    <div class="au-h">🧠 Model & budget</div>
    <div class="au-card ai-grid">
      <label class="tpl-lbl">Every chat<select id="ai-model" class="tpl-in">${mopt(c.model)}</select></label>
      <label class="tpl-lbl">🔥 Hot leads<select id="ai-hot" class="tpl-in">${mopt(c.hot_model, true)}</select></label>
      <label class="tpl-lbl">Monthly limit (₹)<input id="ai-limit" class="tpl-in" type="number" min="0" step="500" value="${c.monthly_limit_inr}"></label>
      <label class="tpl-lbl">$1 = ₹<input id="ai-usd" class="tpl-in" type="number" min="50" step="0.5" value="${c.usd_inr}"></label>
      <div class="tpl-help" style="grid-column:1/-1">Haiku ≈ ₹0.1 per reply, Opus ≈ ₹3. When the limit is reached every ✨ button and auto-reply stops until next month (or until you raise it).</div>
    </div>

    <div class="au-h">📘 Playbook <span>what the AI should know and how your team writes</span></div>
    <div class="au-card">
      <label class="tpl-lbl">Rules (always followed)<textarea id="ai-rules" class="tpl-in" rows="4" placeholder="e.g. Advance is 30%, balance at check-in.\nAlways ask whether it's family or friends before suggesting a villa.\nLoud music allowed till 10 PM only.">${esc(c.playbook.rules)}</textarea></label>
      <label class="tpl-lbl" style="margin-top:10px">Standard answers<textarea id="ai-faqs" class="tpl-in" rows="4" placeholder="Pets: not allowed.\nCheck-in 12 PM, check-out 11 AM. Early check-in on request.\nAirport is 25 km from most villas.">${esc(c.playbook.faqs)}</textarea></label>
      <div class="tpl-lbl" style="margin-top:12px">Example replies (${WAI.ex.length}/40) — the AI copies this tone</div>
      <div id="ai-ex">${aiExRows()}</div>
      <div class="bc-foot" style="margin-top:8px;flex-wrap:wrap"><button class="btn btn-outline btn-sm" onclick="WAI.ex.push({guest:'',reply:''});document.getElementById('ai-ex').innerHTML=aiExRows()">+ Add example</button><button class="btn btn-outline btn-sm" onclick="aiTeach()">✨ Get 10 examples from Opus (~₹30)</button></div>
    </div>

    <div class="au-h">🤖 AI auto-reply <span>answers simple questions by itself; money & bookings go to the team</span></div>
    <div class="au-card">
      <div class="au-row" style="padding-top:0"><div><b>Auto-reply</b><small>${a.mode === 'test' ? 'Test mode: writes what it would send into the chat, sends nothing' : '<span class="bad">Live: messages guests by itself</span>'}</small></div>${auSw(a.enabled, 'aiSet({auto:{enabled:this.checked}})')}</div>
      <div class="ai-grid" style="margin-top:10px">
        <label class="tpl-lbl">Mode<select id="ai-mode" class="tpl-in"><option value="test" ${a.mode === 'test' ? 'selected' : ''}>🧪 Test — don't send</option><option value="live" ${a.mode === 'live' ? 'selected' : ''}>🟢 Live — send to guests</option></select></label>
        <label class="tpl-lbl">When<select id="ai-when" class="tpl-in" onchange="aiWhenUi()"><option value="night" ${a.when === 'night' ? 'selected' : ''}>Only at night</option><option value="unanswered" ${a.when === 'unanswered' ? 'selected' : ''}>Whenever nobody replies in time</option></select></label>
        <label class="tpl-lbl ai-night">Night from<input id="ai-ns" type="time" class="tpl-in" value="${a.night_start}"></label>
        <label class="tpl-lbl ai-night">to<input id="ai-ne" type="time" class="tpl-in" value="${a.night_end}"></label>
        <label class="tpl-lbl ai-day">Wait (minutes)<input id="ai-delay" type="number" class="tpl-in" min="2" max="120" value="${a.delay_min}"></label>
        <label class="tpl-lbl">Max AI replies per chat<input id="ai-max" type="number" class="tpl-in" min="1" max="6" value="${a.max_per_chat}"></label>
      </div>
      <div class="au-kw-opts" style="margin-top:10px">
        <label class="bc-check" style="margin:0"><input id="ai-l-leads" type="checkbox" ${a.lines.includes('leads') ? 'checked' : ''}> 💬 Leads inbox</label>
        <label class="bc-check" style="margin:0"><input id="ai-l-guests" type="checkbox" ${a.lines.includes('guests') ? 'checked' : ''}> 🔔 Guest messages</label>
      </div>
      <div class="tpl-help" style="margin-top:8px">Never quotes prices or confirms bookings — it says the team will get back and you get a 🔥 notification. Stays out of a chat for an hour after a teammate replies.</div>
      <div class="tpl-lbl" style="margin-top:12px">Recent auto-replies</div>
      <div id="ai-log" class="bc-rlist"><div class="tpl-help" style="padding:10px">Loading…</div></div>
    </div>

    <div class="bc-foot"><span class="tpl-help">Saves model, playbook and auto-reply settings</span><button class="btn btn-primary" onclick="aiSave()">Save</button></div>

    <div class="au-h">⚖️ Compare test <span>Haiku vs Opus on your real chats, names hidden</span></div>
    <div class="au-card"><div class="bc-row" style="margin:0;align-items:center"><select id="ai-cmp-n" class="tpl-in" style="max-width:140px"><option value="5">5 chats (~₹16)</option><option value="10" selected>10 chats (~₹32)</option><option value="20">20 chats (~₹64)</option></select><button class="btn btn-outline btn-sm" onclick="aiCompare()">Run compare</button></div><div class="tpl-help" style="margin-top:6px">Pick the better reply each time; the score and which model was which show at the end.</div></div>`;
  aiWhenUi();
}
function aiWhenUi() {
  const night = document.getElementById('ai-when')?.value === 'night';
  document.querySelectorAll('.ai-night').forEach(e => { e.style.display = night ? '' : 'none'; });
  document.querySelectorAll('.ai-day').forEach(e => { e.style.display = night ? 'none' : ''; });
}
function aiExRows() {
  if (!WAI.ex.length) return '<div class="tpl-help">No examples yet. Add 10–20 of your best real replies, or let Opus write some from your chats.</div>';
  return WAI.ex.map((e, i) => `<div class="au-kw"><div class="au-kw-top"><input class="tpl-in" value="${esc(e.guest)}" placeholder="Guest said (optional)" onchange="WAI.ex[${i}].guest=this.value"><button class="btn btn-outline btn-sm" onclick="WAI.ex.splice(${i},1);document.getElementById('ai-ex').innerHTML=aiExRows()">✕</button></div><textarea class="tpl-in" rows="2" placeholder="Your reply" onchange="WAI.ex[${i}].reply=this.value">${esc(e.reply)}</textarea></div>`).join('');
}
async function aiPut(body, ok) {
  try { WAI.s = await aiApi('PUT', '/settings', body); WAI.st = null; if (ok) showAdminToast(ok, 'success'); return true; }
  catch (e) { alert(e.message); return false; }
}
async function aiSet(body) {
  if (body.auto?.enabled && document.getElementById('ai-mode').value === 'live' && !confirm('Switch on LIVE auto-reply? The AI will message guests by itself.')) { aiRender(); return; }
  if (await aiPut(body, 'Saved ✓')) aiRender();
}
async function aiSave() {
  const v = id => document.getElementById(id).value;
  const mode = v('ai-mode');
  if (mode === 'live' && WAI.s.config.auto.mode !== 'live' && !confirm('Switch auto-reply to LIVE? The AI will send messages to guests by itself (when auto-reply is on).')) return;
  const lines = [['ai-l-leads', 'leads'], ['ai-l-guests', 'guests']].filter(([id]) => document.getElementById(id).checked).map(x => x[1]);
  const body = {
    model: v('ai-model'), hot_model: v('ai-hot'), monthly_limit_inr: Number(v('ai-limit')), usd_inr: Number(v('ai-usd')),
    playbook: { rules: v('ai-rules'), faqs: v('ai-faqs'), examples: WAI.ex.filter(e => (e.reply || '').trim()) },
    auto: { mode, when: v('ai-when'), night_start: v('ai-ns'), night_end: v('ai-ne'), delay_min: Number(v('ai-delay')), max_per_chat: Number(v('ai-max')), lines },
  };
  if (await aiPut(body, 'Saved ✓')) { WAI.ex = JSON.parse(JSON.stringify(WAI.s.config.playbook.examples)); aiRender(); aiLoadLog(); }
}
async function aiLoadLog() {
  const box = document.getElementById('ai-log'); if (!box) return;
  try {
    const { log } = await aiApi('GET', '/log?limit=30');
    box.innerHTML = log.length ? log.map(r => `<div class="bc-r"><div style="flex:1"><b>${r.kind === 'auto_test' ? '🧪 Would send' : r.action === 'handoff' ? '🔥 Handed over' : '🤖 Sent'}</b><span style="white-space:pre-wrap;color:#374151;font-size:12.5px">${esc(r.text || '')}</span></div><div class="bc-r-st"><small style="color:#9ca3af">${bcWhen(r.at)}</small></div></div>`).join('') : '<div class="tpl-help" style="padding:10px">Nothing yet.</div>';
  } catch (e) { box.innerHTML = `<div class="tpl-warn">${esc(e.message)}</div>`; }
}

// Compare: blind A/B on real chats.
async function aiCompare() {
  const n = Number(document.getElementById('ai-cmp-n').value);
  if (!confirm(`Run the compare test on ${n} recent chats? Costs about ₹${Math.round(n * 3.2)}.`)) return;
  showModal('ai-cmp-modal');
  const body = document.getElementById('ai-cmp-body');
  body.innerHTML = '<div class="wa-empty"><span class="wa-ai-spin"></span> Both models are writing replies… (up to a minute)</div>';
  try { const { items } = await aiApi('POST', '/compare', { n }); WAI.cmp = { items, votes: {} }; aiCmpRender(); }
  catch (e) { body.innerHTML = `<div class="tpl-warn">${esc(e.message)}</div>`; }
}
function aiCmpRender() {
  const { items, votes } = WAI.cmp, done = Object.keys(votes).length === items.length;
  const tally = { opus: 0, haiku: 0 };
  Object.entries(votes).forEach(([i, s]) => { tally[items[i][s].model]++; });
  document.getElementById('ai-cmp-body').innerHTML = (done ? `<div class="bc-sum" style="margin-bottom:12px"><div class="bc-big"><b>${tally.haiku}–${tally.opus}</b><span>Haiku – Opus</span></div><div class="bc-sum-r"><div>${tally.haiku >= tally.opus ? 'Haiku did as well or better — keep Haiku for every chat.' : tally.opus - tally.haiku >= 4 ? 'Opus was clearly better — consider Opus for every chat or at least hot leads.' : 'Opus was a bit better — Opus for 🔥 hot leads is a good mix.'}</div></div></div>` : `<div class="tpl-help" style="margin-bottom:10px">${Object.keys(votes).length}/${items.length} picked</div>`)
    + items.map((it, i) => `<div class="ai-cmp">
      <div class="tpl-help"><b>${esc(it.lead_name)}</b> wrote: “${esc(it.guest)}”</div>
      <div class="ai-cmp-ab">${['a', 'b'].map(s => `<button class="${votes[i] === s ? 'on' : ''}" onclick="WAI.cmp.votes[${i}]='${s}';aiCmpRender()"><small>${done ? (it[s].model === 'opus' ? 'Opus' : 'Haiku') : s.toUpperCase()}</small>${esc(it[s].text)}</button>`).join('')}</div>
      ${it.actual ? `<div class="tpl-help">Your team actually sent: “${esc(it.actual)}”</div>` : ''}
    </div>`).join('');
}

// Teacher examples from Opus.
async function aiTeach() {
  if (!confirm('Ask Opus to write ideal replies for 10 recent chats? Costs about ₹30. You pick which ones to keep.')) return;
  showModal('ai-cmp-modal');
  const body = document.getElementById('ai-cmp-body');
  body.innerHTML = '<div class="wa-empty"><span class="wa-ai-spin"></span> Opus is writing…</div>';
  try {
    const { items } = await aiApi('POST', '/teach', { n: 10 });
    WAI.teach = items.filter(x => x.reply);
    body.innerHTML = `<div class="tpl-help" style="margin-bottom:8px">Tick the replies that sound like StayDekho. Edit later in the playbook.</div>` + WAI.teach.map((x, i) => `<label class="ai-teach"><input type="checkbox" id="ai-t-${i}" checked><div><div class="tpl-help">Guest: “${esc(x.guest)}”</div><div>${esc(x.reply)}</div></div></label>`).join('') + `<div class="bc-foot"><span></span><button class="btn btn-primary" onclick="aiTeachAdd()">Add ticked to playbook</button></div>`;
  } catch (e) { body.innerHTML = `<div class="tpl-warn">${esc(e.message)}</div>`; }
}
function aiTeachAdd() {
  const add = WAI.teach.filter((_, i) => document.getElementById('ai-t-' + i).checked).map(x => ({ guest: x.guest, reply: x.reply }));
  WAI.ex = [...WAI.ex, ...add].slice(0, 40);
  closeModal('ai-cmp-modal');
  document.getElementById('ai-ex').innerHTML = aiExRows();
  showAdminToast(`${add.length} examples added — press Save`, 'success');
}
