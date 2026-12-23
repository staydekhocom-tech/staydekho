// ── Automations (admin.html → page-wa-automations). Backend: /api/wa/automations ──
const AU = { d: null, tpls: [], leadsProvider: '', open: null, kw: [] };
const auApi = (m, p, b) => request(m, '/wa/automations' + p, b);
const auSw = (on, onchange, dis) => `<label class="au-sw${dis ? ' dis' : ''}"><input type="checkbox" ${on ? 'checked' : ''} ${dis ? 'disabled' : ''} onchange="${onchange}"><i></i></label>`;
const auWeek = w => {
  const bits = [w.sent ? `${w.sent} sent` : '', w.failed ? `<b class="bad">${w.failed} failed</b>` : '', w.skipped ? `${w.skipped} skipped` : ''].filter(Boolean);
  return bits.length ? `Last 7 days: ${bits.join(' · ')}` : 'Nothing sent in the last 7 days';
};

async function loadAutomations() {
  const box = document.getElementById('au-body');
  if (!box) return;
  if (!AU.d) box.innerHTML = '<div class="wa-empty">Loading…</div>';
  try {
    const [d, t] = await Promise.all([auApi('GET', '/'), request('GET', '/wa/tpl').catch(() => ({ groups: [], fields: [] }))]);
    AU.d = d;
    AU.kw = JSON.parse(JSON.stringify(d.config.keywords || []));
    if (typeof TPL !== 'undefined' && !TPL.fields.length) TPL.fields = t.fields || [];
    AU.leadsProvider = (t.groups || []).find(g => g.lines.includes('leads'))?.provider || '';
    AU.tpls = (t.groups || []).flatMap(g => g.templates.filter(x => x.status === 'APPROVED' && !(x.header && !x.header.text && x.header.format !== 'TEXT')).map(x => ({ ...x, group: g.label })));
    auRender();
  } catch (e) { box.innerHTML = `<div class="wa-empty" style="color:#dc2626">Could not load: ${esc(e.message)}</div>`; }
}

function auRender() {
  const d = AU.d, c = d.config;
  document.getElementById('au-body').innerHTML = `
    <div class="au-card au-rails">
      <div><b>🛡️ Safety rules</b><div class="tpl-help">Apply to the journeys below. Booking messages keep their fixed times.</div></div>
      <div class="au-rails-f">
        <label>No messages between <input id="au-qs" type="time" class="tpl-in" value="${c.quiet_start}"> and <input id="au-qe" type="time" class="tpl-in" value="${c.quiet_end}"></label>
        <label>Max <select id="au-cap" class="tpl-in">${[1, 2, 3].map(n => `<option ${c.daily_cap === n ? 'selected' : ''}>${n}</option>`).join('')}</select> automated message${c.daily_cap > 1 ? 's' : ''} per guest per day</label>
        <button class="btn btn-outline btn-sm" onclick="auSaveRails()">Save</button>
      </div>
      ${d.quiet_now ? '<div class="tpl-help">🌙 Quiet hours right now — due journeys wait until they end.</div>' : ''}
    </div>

    <div class="au-h">📅 Booking messages <span>already running — switch off any you don't want</span></div>
    <div class="au-card au-list">
      ${d.builtins.map(b => `<div class="au-row"><div><b>${esc(b.label)}</b><small>${esc(b.when)} · ${auWeek(b.week)}</small></div>${auSw(b.enabled, `auBuiltin('${b.id}',this.checked)`)}</div>`).join('')}
      ${d.events.map(b => `<div class="au-row"><div><b>${esc(b.label)}</b><small>${esc(b.when)} · ${auWeek(b.week)}</small></div><span class="au-always">Always on</span></div>`).join('')}
    </div>

    <div class="au-h">🏡 Villa quotes <span>preparing them and following up</span></div>
    <div id="au-quote">${auQuote()}</div>

    <div class="au-h">🔁 Journeys <span>approved template + timing; all start OFF</span></div>
    <div class="au-jlist" id="au-journeys">${d.journeys.map(auJourney).join('')}</div>

    <div class="au-h">💬 Keyword replies <span>instant text reply when a guest's message contains a word</span></div>
    <div class="au-card">
      <div id="au-kw">${auKwRows()}</div>
      <div class="bc-foot" style="margin-top:10px"><button class="btn btn-outline btn-sm" onclick="auKwAdd()">+ Add reply</button><div style="display:flex;gap:8px;align-items:center"><span class="tpl-help">${auWeek(d.keyword_week)}</span><button class="btn btn-primary btn-sm" onclick="auKwSave()">Save replies</button></div></div>
    </div>`;
}

// ── Quote follow-up ──
const AU_Q = {
  opened: { label: 'Opened, but not booked', unit: 'hours after the guest opened the quote' },
  unopened: { label: 'Not opened yet', unit: 'hours after the quote was sent' },
};
const AU_Q_SAMPLE = { name: 'Asha', dates: '14 Jan – 16 Jan', villa: 'Karni Nivvas, Indra Valley', link: 'https://www.staydekho.com/q/…' };
const auQFill = t => esc(t.replace(/\{(name|dates|villa|link)\}/g, (_, k) => AU_Q_SAMPLE[k]));
function auQuote() {
  const q = AU.d.config.quote, w = AU.d.quote_week;
  if (!q) return '';
  return `<div class="au-card au-list"><div class="au-row"><div><b>Get the quote ready when a guest shares dates</b><small>Reads check-in, check-out and guests from the chat, picks up to 3 free villas and alerts whoever has the chat. Nothing goes to the guest until someone presses Send.</small></div>${auSw(q.auto, "auQFlag('auto',this.checked)")}</div>
    <div class="au-row"><div><b>Tell us when a guest opens the quote</b><small>Alert on the phone of whoever has the chat, or admins if nobody does. At most once an hour per quote, not in quiet hours.</small></div>${auSw(q.alert, "auQFlag('alert',this.checked)")}</div></div>
    <div class="au-jlist" style="margin-top:12px">${Object.entries(AU_Q).map(([k, m]) => { const c = q[k], open = AU.open === 'q_' + k; return `<div class="au-card au-j ${c.enabled ? 'on' : ''}">
      <div class="au-row" style="border:0;padding:0"><div style="cursor:pointer" onclick="auQOpen('${k}')"><b>${m.label}</b><small>One message, ${c.hours} ${m.unit}</small><small>${auWeek(w[k])} · <a onclick="event.stopPropagation();auLog('quote_${k}','${m.label}')">log</a></small></div>
      <div style="display:flex;gap:10px;align-items:center"><button class="btn btn-outline btn-sm" onclick="auQOpen('${k}')">${open ? 'Close' : 'Set up'}</button>${auSw(c.enabled, `auQToggle('${k}',this)`)}</div></div>
      ${open ? `<div class="au-ed"><div class="tpl-d-grid"><div>
        <label class="tpl-lbl">When<div class="bc-row au-when"><input id="auq-h" type="number" class="tpl-in" style="max-width:90px" min="1" max="20" value="${c.hours}"><span class="tpl-help">${m.unit}</span></div></label>
        <label class="tpl-lbl" style="margin-top:10px">Message<textarea id="auq-t" class="tpl-in" rows="8" maxlength="1000" oninput="document.getElementById('auq-p').innerHTML=auQFill(this.value)">${esc(c.text)}</textarea></label>
        <div class="tpl-help">Filled in for each guest: {name} {dates} {villa} {link}</div>
        <div class="tpl-help" style="margin-top:8px">Not sent if the guest or your team has written since the quote, it is booked, the villas are gone, a newer quote went out, or the 24h reply window has closed. No template needed.</div>
      </div><div><div class="tpl-lbl">Preview</div><div class="tpl-phone"><div class="tpl-bubble" id="auq-p" style="white-space:pre-line;overflow-wrap:anywhere">${auQFill(c.text)}</div></div></div></div>
      <div class="bc-foot" style="justify-content:flex-end"><button class="btn btn-primary btn-sm" onclick="auQSave('${k}')">Save</button></div></div>` : ''}
    </div>`; }).join('')}</div>`;
}
const auQDraw = () => { document.getElementById('au-quote').innerHTML = auQuote(); };
function auQRead(k) {
  if (AU.open !== 'q_' + k || !document.getElementById('auq-t')) return {};
  return { hours: Number(document.getElementById('auq-h').value), text: document.getElementById('auq-t').value };
}
function auQOpen(k) {
  if (AU.open && !AU.open.startsWith('q_')) { auReadEd(AU.open); AU.open = null; auRefresh(); }
  AU.open = AU.open === 'q_' + k ? null : 'q_' + k; auQDraw();
}
async function auQFlag(k, on) { await auPut({ quote: { [k]: on } }, on ? 'Switched on ✓' : 'Switched off'); auQDraw(); }
async function auQSave(k) { if (await auPut({ quote: { [k]: auQRead(k) } }, 'Saved ✓')) auQDraw(); }
async function auQToggle(k, el) {
  const on = el.checked;
  if (on && !confirm(`Switch on “${AU_Q[k].label}”?\n\nGuests who get a quote from now on will be messaged automatically (quiet hours and the daily limit apply).`)) { el.checked = false; return; }
  if (await auPut({ quote: { [k]: { ...auQRead(k), enabled: on } } }, on ? 'Switched on ✓' : 'Switched off')) auQDraw(); else el.checked = !on;
}

function auJourney(j) {
  const c = AU.d.config.journeys[j.id];
  const t = AU.tpls.find(x => x.id === c.template_id);
  const open = AU.open === j.id;
  const sub = [j.param ? `${c[j.param]} ${j.unit}` : 'On the day', t ? `📝 ${t.name}` : '<span class="bad">no template yet</span>'].join(' · ');
  return `<div class="au-card au-j ${c.enabled ? 'on' : ''}">
    <div class="au-row" style="border:0;padding:0">
      <div style="cursor:pointer" onclick="auOpen('${j.id}')"><b>${esc(j.label)}</b><small>${esc(j.desc)} · ${sub}</small><small>${auWeek(j.week)} · <a onclick="event.stopPropagation();auLog('${j.id}','${esc(j.label)}')">log</a></small></div>
      <div style="display:flex;gap:10px;align-items:center"><button class="btn btn-outline btn-sm" onclick="auOpen('${j.id}')">${open ? 'Close' : 'Set up'}</button>${auSw(c.enabled, `auToggle('${j.id}',this)`)}</div>
    </div>
    ${open ? auEditor(j, c, t) : ''}
  </div>`;
}

function auEditor(j, c, t) {
  const list = AU.tpls.filter(x => !j.leadsOnly || x.provider === AU.leadsProvider);
  const groups = [...new Set(list.map(x => x.group))];
  return `<div class="au-ed">
    <div class="tpl-d-grid">
      <div>
        ${j.param ? `<label class="tpl-lbl">When<div class="bc-row au-when"><input id="au-p" type="number" class="tpl-in" style="max-width:90px" min="${j.min}" max="${j.max}" value="${c[j.param]}"><span class="tpl-help">${esc(j.unit)}</span></div></label>` : ''}
        <label class="tpl-lbl" style="margin-top:10px">Template${j.leadsOnly ? ' (Leads number)' : ''}<select id="au-t" class="tpl-in" onchange="auReadEd('${j.id}');auRefresh()">
          <option value="">— Pick an approved template —</option>
          ${groups.map(g => `<optgroup label="${esc(g)}">${list.filter(x => x.group === g).map(x => `<option value="${esc(x.id)}" ${x.id === c.template_id ? 'selected' : ''}>${esc(x.name)} · ${x.category === 'MARKETING' ? 'Marketing' : 'Utility'}</option>`).join('')}</optgroup>`).join('')}
        </select></label>
        ${!list.length ? `<div class="tpl-warn" style="margin-top:8px">No approved template${j.leadsOnly ? ' on the Leads number' : ''} yet — create one in 📝 WA Templates.</div>` : ''}
        ${t && t.vars ? `<div class="tpl-lbl" style="margin-top:10px">Fill variables from</div>${tplMappingRows(t.vars, c.mapping.length === t.vars ? c.mapping : t.mapping, 'aum')}` : ''}
        ${j.id === 'lead_followup_1' ? `<label class="bc-check"><input id="au-q" type="checkbox" ${c.only_quoted ? 'checked' : ''}> Only leads marked “Quoted”</label>` : ''}
        ${t && t.category === 'MARKETING' ? '<div class="tpl-info" style="margin-top:8px">Marketing template — “🚫 No promos” contacts are skipped.</div>' : ''}
        <div class="tpl-help" style="margin-top:8px">${j.leadsOnly ? 'Stops automatically when the guest replies, books, or the lead is marked Won/Lost.' : j.id === 'post_stay' || j.id === 'trip_anniversary' ? 'Skipped if they already have an upcoming booking.' : ''}</div>
      </div>
      <div><div class="tpl-lbl">Preview</div><div class="tpl-phone">${t ? tplBubble(t) : '<div class="tpl-help">Pick a template</div>'}</div></div>
    </div>
    <div class="bc-foot" style="flex-wrap:wrap">
      <div class="bc-row" style="margin:0"><input id="au-tp" class="tpl-in" placeholder="Your WhatsApp number" value="${esc(AU.testPhone || '')}"><button class="btn btn-outline btn-sm" onclick="auTest('${j.id}')">Send test</button></div>
      <button class="btn btn-primary btn-sm" onclick="auSaveJourney('${j.id}')">Save</button>
    </div>
  </div>`;
}

function auReadEd(id) {
  const j = AU.d.journeys.find(x => x.id === id), c = AU.d.config.journeys[id], v = x => document.getElementById(x);
  if (!v('au-t')) return c;
  const prevT = c.template_id;
  c.template_id = v('au-t').value;
  const t = AU.tpls.find(x => x.id === c.template_id);
  c.mapping = t && t.vars && prevT === c.template_id ? tplReadMapping('aum', t.vars) : (t?.mapping || []);
  if (j.param && v('au-p')) c[j.param] = Number(v('au-p').value);
  if (v('au-q')) c.only_quoted = v('au-q').checked;
  return c;
}
function auRefresh() { document.getElementById('au-journeys').innerHTML = AU.d.journeys.map(auJourney).join(''); }
function auOpen(id) {
  if (AU.open?.startsWith('q_')) { AU.open = null; auQDraw(); }
  if (AU.open) auReadEd(AU.open);
  AU.open = AU.open === id ? null : id;
  auRefresh();
}
async function auPut(body, okMsg) {
  try { AU.d = await auApi('PUT', '/', body); if (okMsg) showAdminToast(okMsg, 'success'); return true; }
  catch (e) { alert(e.message); return false; }
}
function auJourneyBody(id, extra) {
  const c = AU.d.config.journeys[id], j = AU.d.journeys.find(x => x.id === id);
  return { journeys: { [id]: { template_id: c.template_id, mapping: c.mapping, only_quoted: c.only_quoted, ...(j.param ? { [j.param]: c[j.param] } : {}), ...extra } } };
}
async function auSaveJourney(id) {
  auReadEd(id);
  if (await auPut(auJourneyBody(id), 'Saved ✓')) { AU.kw = JSON.parse(JSON.stringify(AU.d.config.keywords)); auRefresh(); }
}
async function auToggle(id, el) {
  if (AU.open === id) auReadEd(id);
  const on = el.checked;
  if (on && !confirm(`Switch on “${AU.d.journeys.find(x => x.id === id).label}”?\n\nIt will start messaging real guests automatically (quiet hours and the daily limit apply). Send yourself a test first if you haven't.`)) { el.checked = false; return; }
  if (!(await auPut(auJourneyBody(id, { enabled: on }), on ? 'Switched on ✓' : 'Switched off'))) el.checked = !on;
  else auRefresh();
}
async function auBuiltin(id, on) {
  if (!on && !confirm('Switch this off? Guests will stop getting it until you switch it back on.')) { auRender(); return; }
  await auPut({ builtins: { [id]: on } }, on ? 'Switched on ✓' : 'Switched off');
  auRender();
}
async function auSaveRails() {
  if (await auPut({ quiet_start: document.getElementById('au-qs').value, quiet_end: document.getElementById('au-qe').value, daily_cap: Number(document.getElementById('au-cap').value) }, 'Saved ✓')) auRender();
}
async function auTest(id) {
  auReadEd(id);
  const phone = document.getElementById('au-tp').value;
  AU.testPhone = phone;
  if (!(await auPut(auJourneyBody(id)))) return;
  try { await auApi('POST', `/${id}/test`, { phone }); showAdminToast('Test sent — check your WhatsApp ✓', 'success'); auRefresh(); }
  catch (e) { alert(e.message); }
}

// ── Keyword replies ──
function auKwRows() {
  if (!AU.kw.length) return '<div class="tpl-help">No keyword replies yet. Example: <b>location, map, address</b> → your Google Maps link.</div>';
  return AU.kw.map((r, i) => `<div class="au-kw">
    <div class="au-kw-top">${auSw(r.enabled, `AU.kw[${i}].enabled=this.checked`)}<input class="tpl-in" value="${esc(r.keywords.join(', '))}" placeholder="location, map, address" onchange="AU.kw[${i}].keywords=this.value.split(',')"><button class="btn btn-outline btn-sm" onclick="AU.kw.splice(${i},1);document.getElementById('au-kw').innerHTML=auKwRows()">✕</button></div>
    <textarea class="tpl-in" rows="3" placeholder="Reply. {name} = guest's first name" onchange="AU.kw[${i}].reply=this.value">${esc(r.reply)}</textarea>
    <div class="au-kw-opts">
      <label class="bc-check" style="margin:0"><input type="checkbox" ${r.lines.includes('leads') ? 'checked' : ''} onchange="auKwLine(${i},'leads',this.checked)"> Leads inbox</label>
      <label class="bc-check" style="margin:0"><input type="checkbox" ${r.lines.includes('guests') ? 'checked' : ''} onchange="auKwLine(${i},'guests',this.checked)"> Guest messages</label>
      <label class="bc-check" style="margin:0"><input type="checkbox" ${r.skip_if_team ? 'checked' : ''} onchange="AU.kw[${i}].skip_if_team=this.checked"> Not if the team replied in the last 30 min</label>
    </div>
  </div>`).join('');
}
function auKwLine(i, line, on) { const l = AU.kw[i].lines.filter(x => x !== line); if (on) l.push(line); AU.kw[i].lines = l; }
function auKwAdd() { AU.kw.push({ enabled: false, keywords: [], reply: '', lines: ['leads'], skip_if_team: true }); document.getElementById('au-kw').innerHTML = auKwRows(); }
async function auKwSave() {
  if (await auPut({ keywords: AU.kw }, 'Keyword replies saved ✓')) { AU.kw = JSON.parse(JSON.stringify(AU.d.config.keywords)); document.getElementById('au-kw').innerHTML = auKwRows(); }
}

// ── Log ──
async function auLog(id, label) {
  showModal('au-log-modal');
  document.getElementById('au-log-title').textContent = label + ' — log';
  const box = document.getElementById('au-log-body');
  box.innerHTML = '<div class="wa-empty">Loading…</div>';
  try {
    const { log } = await auApi('GET', `/log?automation=${encodeURIComponent(id)}`);
    box.innerHTML = log.length ? `<div class="bc-rlist">${log.map(l => `<div class="bc-r"><div><b>${esc(l.name || '—')}</b><span>+${esc(l.phone)} · ${bcWhen(l.at)}</span></div><div class="bc-r-st ${l.status === 'sent' ? 'sent' : l.status === 'failed' ? 'failed' : 'queued'}">${{ sent: '✓ Sent', failed: '✕ Failed', skipped: '— Skipped', sending: '… Sending' }[l.status]}${l.reason && l.status !== 'sent' ? `<small>${esc(l.reason)}</small>` : ''}</div></div>`).join('')}</div>` : '<div class="tpl-help">Nothing yet.</div>';
  } catch (e) { box.innerHTML = `<div class="tpl-warn">${esc(e.message)}</div>`; }
}
