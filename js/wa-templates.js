// ── WhatsApp Templates manager (admin.html → page-wa-templates). Backend: /api/wa/tpl ──
const TPL = { groups: [], fields: [], g: 0, status: '', q: '', open: null, contact: null, mapping: [] };
const TPL_STATUS = { APPROVED: ['✅ Approved', '#047857', '#ecfdf5'], PENDING: ['⏳ In review', '#b45309', '#fef3c7'], REJECTED: ['❌ Rejected', '#b91c1c', '#fee2e2'], PAUSED: ['⏸ Paused', '#6b7280', '#f3f4f6'], UNKNOWN: ['• Unknown', '#6b7280', '#f3f4f6'] };
const TPL_CAT = { MARKETING: 'Marketing', UTILITY: 'Utility', AUTHENTICATION: 'Login code' };

async function loadWaTemplates(fresh) {
  const box = document.getElementById('tpl-grid');
  if (!box) return;
  if (!TPL.groups.length || fresh) box.innerHTML = '<div class="wa-empty">Loading templates…</div>';
  try {
    const r = await request('GET', '/wa/tpl' + (fresh ? '?fresh=1' : ''));
    TPL.groups = r.groups || []; TPL.fields = r.fields || [];
    if (TPL.g >= TPL.groups.length) TPL.g = 0;
    tplRender();
  } catch (e) {
    box.innerHTML = `<div class="wa-empty" style="color:#dc2626">Could not load templates: ${esc(e.message)}</div>`;
  }
}

// Body text with {{n}} shown as chips (or filled values when given).
function tplBodyHtml(text, values) {
  return esc(text || '').replace(/\{\{(\d+)\}\}/g, (_, n) => values && values[n - 1] != null
    ? `<b class="tpl-filled">${esc(values[n - 1])}</b>` : `<span class="tpl-var">{{${n}}}</span>`)
    .replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/_([^_\n]+)_/g, '<i>$1</i>').replace(/\n/g, '<br>');
}
function tplBubble(t, values) {
  const h = t.header;
  const head = !h ? '' : h.text ? `<div class="tpl-b-h">${esc(h.text)}</div>`
    : `<div class="tpl-b-media">${{ IMAGE: '🖼️ Image', VIDEO: '🎬 Video', DOCUMENT: '📄 Document' }[h.format] || '🖼️ Media'}</div>`;
  const btns = (t.buttons || []).filter(b => b.text).map(b => `<div class="tpl-b-btn">${b.type === 'URL' ? '🔗 ' : b.type === 'PHONE_NUMBER' ? '📞 ' : '↩ '}${esc(b.text)}</div>`).join('');
  return `<div class="tpl-bubble">${head}<div class="tpl-b-body">${tplBodyHtml(t.body, values) || '<span style="color:#9ca3af">Message text…</span>'}</div>${t.footer ? `<div class="tpl-b-f">${esc(t.footer)}</div>` : ''}</div>${btns ? `<div class="tpl-b-btns">${btns}</div>` : ''}`;
}

function tplRender() {
  const g = TPL.groups[TPL.g];
  document.getElementById('tpl-groups').innerHTML = TPL.groups.map((x, i) =>
    `<button class="${i === TPL.g ? 'on' : ''}" onclick="TPL.g=${i};tplRender()">${esc(x.label)} <small>${x.provider === 'meta' ? 'Meta' : 'Interakt'} · ${x.templates.length}</small></button>`).join('');
  document.getElementById('tpl-new-btn').style.display = TPL.groups.some(x => x.can_create) ? '' : 'none';
  const box = document.getElementById('tpl-grid');
  const note = document.getElementById('tpl-note');
  if (!g) { box.innerHTML = '<div class="wa-empty">No WhatsApp number connected</div>'; return; }
  note.innerHTML = g.error ? `<div class="tpl-warn">⚠ ${esc(g.error)}</div>`
    : g.can_create ? '' : `<div class="tpl-info">ℹ️ Templates for this number are created in the <b>Interakt dashboard</b> (Interakt's API can't create them). After the Meta switch (Mar 2027) you'll create them here.</div>`;
  const counts = { '': g.templates.length };
  g.templates.forEach(t => { counts[t.status] = (counts[t.status] || 0) + 1; });
  document.getElementById('tpl-status').innerHTML = [['', 'All'], ['APPROVED', '✅ Approved'], ['PENDING', '⏳ In review'], ['REJECTED', '❌ Rejected']]
    .map(([k, l]) => `<button class="${TPL.status === k ? 'on' : ''}" onclick="TPL.status='${k}';tplRender()">${l} <small>${counts[k] || 0}</small></button>`).join('');
  const q = TPL.q.toLowerCase();
  const list = g.templates.filter(t => (!TPL.status || t.status === TPL.status) && (!q || t.name.includes(q) || (t.body || '').toLowerCase().includes(q)));
  if (!list.length) { box.innerHTML = `<div class="wa-empty">${g.templates.length ? 'No template matches' : 'No templates on this number yet'}</div>`; return; }
  box.innerHTML = list.map(t => {
    const [lbl, col, bg] = TPL_STATUS[t.status] || TPL_STATUS.UNKNOWN;
    const needsVars = t.status === 'APPROVED' && t.vars && t.mapping.length < t.vars;
    return `<div class="tpl-card" onclick="tplOpen('${esc(t.id)}')">
      <div class="tpl-c-top"><b>${esc(t.name)}</b><span class="tpl-st" style="color:${col};background:${bg}">${lbl}</span></div>
      <div class="tpl-c-meta">${esc(TPL_CAT[t.category] || t.category || '—')} · ${esc(t.language)}${t.vars ? ` · ${t.vars} variable${t.vars > 1 ? 's' : ''}` : ''}</div>
      <div class="tpl-c-prev">${tplBubble(t)}</div>
      ${t.rejected_reason ? `<div class="tpl-c-why">Reason: ${esc(t.rejected_reason)}</div>` : ''}
      ${needsVars ? '<div class="tpl-c-todo">⚙️ Set up variables for broadcasts</div>' : ''}
    </div>`;
  }).join('');
}

function tplFind(id) {
  for (const g of TPL.groups) { const t = g.templates.find(x => x.id === id); if (t) return t; }
  return null;
}

function tplFieldOpts(sel) {
  return TPL.fields.map(f => `<option value="${f.id}"${sel === f.id ? ' selected' : ''}>${esc(f.label)}</option>`).join('');
}
function tplMappingRow(i, m, prefix, n) {
  m = m || { src: i === 0 ? 'first_name' : 'text', value: '' };
  return `<div class="tpl-map-row"><span class="tpl-var">{{${i + 1}}}</span>
    <select id="${prefix}-src-${i}" onchange="tplMapChanged('${prefix}',${n})">${tplFieldOpts(m.src)}</select>
    <input id="${prefix}-val-${i}" placeholder="Text for everyone" value="${esc(m.value || '')}" style="${m.src === 'text' ? '' : 'display:none'}" oninput="tplMapChanged('${prefix}',${n})"></div>`;
}
function tplMappingRows(n, mapping, prefix) {
  return Array.from({ length: n }, (_, i) => tplMappingRow(i, mapping[i], prefix, n)).join('');
}
function tplReadMapping(prefix, n) {
  return Array.from({ length: n }, (_, i) => {
    const src = document.getElementById(`${prefix}-src-${i}`)?.value || 'text';
    return src === 'text' ? { src, value: document.getElementById(`${prefix}-val-${i}`)?.value || '' } : { src };
  });
}
function tplMapChanged(prefix, n) {
  for (let i = 0; i < n; i++) {
    const v = document.getElementById(`${prefix}-val-${i}`);
    if (v) v.style.display = document.getElementById(`${prefix}-src-${i}`).value === 'text' ? '' : 'none';
  }
  if (prefix === 'tplm') { clearTimeout(TPL.pt); TPL.pt = setTimeout(tplPreview, 300); }
}

function tplOpen(id) {
  const t = tplFind(id); if (!t) return;
  TPL.open = id;
  const [lbl, col, bg] = TPL_STATUS[t.status] || TPL_STATUS.UNKNOWN;
  document.getElementById('tpl-d-title').textContent = t.name;
  document.getElementById('tpl-d-body').innerHTML = `
    <div class="tpl-d-meta"><span class="tpl-st" style="color:${col};background:${bg}">${lbl}</span> ${esc(TPL_CAT[t.category] || t.category || '')} · ${esc(t.language)} · ${t.provider === 'meta' ? 'Meta' : 'Interakt'}</div>
    ${t.rejected_reason ? `<div class="tpl-warn">Meta rejected this: <b>${esc(t.rejected_reason)}</b>. Fix the wording and create it again with a new name.</div>` : ''}
    <div class="tpl-d-grid">
      <div><div class="tpl-lbl">Preview</div><div class="tpl-phone" id="tpl-d-prev">${tplBubble(t)}</div></div>
      <div>${t.vars ? `
        <div class="tpl-lbl">Fill variables from</div>
        <div class="tpl-help">Broadcasts fill these per guest. Empty values fall back to a safe word (e.g. "there") so Meta never rejects a send.</div>
        ${tplMappingRows(t.vars, t.mapping, 'tplm')}
        <div class="tpl-lbl" style="margin-top:14px">Preview for a real contact</div>
        <input id="tpl-c-q" class="tpl-in" placeholder="Search a contact by name or number…" oninput="tplContactSearch(this.value)" autocomplete="off">
        <div id="tpl-c-res" class="tpl-c-res"></div>
        <div class="tpl-d-acts"><button class="btn btn-primary btn-sm" onclick="tplSaveMapping()">Save variables</button></div>`
        : '<div class="tpl-help">This template has no variables — every guest gets exactly this text.</div>'}
      </div>
    </div>`;
  TPL.contact = null;
  showModal('tpl-detail-modal');
  if (t.vars) tplPreview();
}

async function tplContactSearch(q) {
  clearTimeout(TPL.ct);
  TPL.ct = setTimeout(async () => {
    const box = document.getElementById('tpl-c-res');
    if (!q.trim()) { box.innerHTML = ''; return; }
    try {
      const { contacts } = await api.crmContacts({ q });
      box.innerHTML = contacts.slice(0, 6).map(c => `<button onclick="TPL.contact='${c.key}';document.getElementById('tpl-c-res').innerHTML='';document.getElementById('tpl-c-q').value=${esc(JSON.stringify(c.name || c.phone))};tplPreview()">${esc(c.name || '—')} <small>+${esc(c.phone)}</small></button>`).join('') || '<div class="tpl-help">No contact found</div>';
    } catch (e) { box.innerHTML = `<div class="tpl-help">${esc(e.message)}</div>`; }
  }, 250);
}

async function tplPreview() {
  const t = tplFind(TPL.open); if (!t || !t.vars) return;
  try {
    const r = await request('POST', '/wa/tpl/preview', { id: t.id, key: TPL.contact, mapping: tplReadMapping('tplm', t.vars) });
    const el = document.getElementById('tpl-d-prev');
    if (el && TPL.open === t.id) el.innerHTML = tplBubble(t, r.params);
  } catch (_) {}
}

async function tplSaveMapping() {
  const t = tplFind(TPL.open); if (!t) return;
  try {
    const r = await request('PUT', '/wa/tpl/vars', { id: t.id, mapping: tplReadMapping('tplm', t.vars) });
    t.mapping = r.mapping;
    tplRender();
    showAdminToast('Variables saved ✓', 'success');
  } catch (e) { showAdminToast('⚠ ' + e.message, 'error'); }
}

// ── New template (Meta) ──
function tplNew() {
  document.getElementById('tpl-new-form').reset();
  document.getElementById('tpl-n-btns').innerHTML = '';
  tplNewChanged();
  showModal('tpl-new-modal');
}
function tplAddBtn(type) {
  const box = document.getElementById('tpl-n-btns');
  if (box.children.length >= 3) return;
  const row = document.createElement('div');
  row.className = 'tpl-btn-row'; row.dataset.type = type;
  row.innerHTML = `<span>${type === 'URL' ? '🔗 Link' : type === 'PHONE_NUMBER' ? '📞 Call' : '↩ Reply'}</span>
    <input class="tpl-in b-text" maxlength="25" placeholder="Button text" oninput="tplNewChanged()">
    ${type === 'URL' ? '<input class="tpl-in b-extra" placeholder="https://www.staydekho.com/…" oninput="tplNewChanged()">' : type === 'PHONE_NUMBER' ? '<input class="tpl-in b-extra" placeholder="+91…" oninput="tplNewChanged()">' : ''}
    <button type="button" class="tpl-x" onclick="this.parentElement.remove();tplNewChanged()">✕</button>`;
  box.appendChild(row);
  tplNewChanged();
}
function tplNewData() {
  const v = id => document.getElementById(id).value;
  const body = v('tpl-n-body');
  const n = Math.max(0, ...[...body.matchAll(/\{\{(\d+)\}\}/g)].map(m => +m[1]));
  return {
    name: v('tpl-n-name').trim(), category: v('tpl-n-cat'), language: v('tpl-n-lang'),
    header: v('tpl-n-header'), body, footer: v('tpl-n-footer'),
    examples: Array.from({ length: n }, (_, i) => document.getElementById(`tpl-n-ex-${i}`)?.value || ''),
    buttons: [...document.querySelectorAll('#tpl-n-btns .tpl-btn-row')].map(r => ({ type: r.dataset.type, text: r.querySelector('.b-text').value, url: r.querySelector('.b-extra')?.value, phone: r.querySelector('.b-extra')?.value })),
    mapping: tplReadMapping('tpln', n), _n: n,
  };
}
function tplInsertVar() {
  const ta = document.getElementById('tpl-n-body');
  const n = Math.max(0, ...[...ta.value.matchAll(/\{\{(\d+)\}\}/g)].map(m => +m[1])) + 1;
  const at = ta.selectionStart ?? ta.value.length;
  ta.value = ta.value.slice(0, at) + `{{${n}}}` + ta.value.slice(ta.selectionEnd ?? at);
  ta.focus(); tplNewChanged();
}
function tplNewChanged() {
  const nameEl = document.getElementById('tpl-n-name');
  const clean = nameEl.value.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
  if (clean !== nameEl.value) nameEl.value = clean;
  const d = tplNewData();
  const exBox = document.getElementById('tpl-n-vars');
  const oldEx = [...exBox.querySelectorAll('[id^="tpl-n-ex-"]')].map(i => i.value);
  const oldMap = tplReadMapping('tpln', exBox.querySelectorAll('.tpl-map-row').length);
  if (exBox.dataset.n !== String(d._n)) {
    exBox.dataset.n = d._n;
    exBox.innerHTML = d._n ? `<div class="tpl-lbl">Variables</div><div class="tpl-help">Meta needs a sample for each to review it. "Fill from" is what broadcasts use per guest.</div>` +
      Array.from({ length: d._n }, (_, i) => `<div class="tpl-ex"><label class="tpl-help">Sample for {{${i + 1}}}</label><input id="tpl-n-ex-${i}" class="tpl-in" placeholder="e.g. ${i === 0 ? 'Rahul' : 'Aravali Villa'}" value="${esc(oldEx[i] || '')}" oninput="tplNewChanged()"><label class="tpl-help">Fill from (broadcasts)</label>${tplMappingRow(i, oldMap[i], 'tpln', d._n)}</div>`).join('') : '';
    d.examples = Array.from({ length: d._n }, (_, i) => oldEx[i] || '');
  }
  document.getElementById('tpl-n-count').textContent = `${d.body.length}/1024`;
  document.getElementById('tpl-n-prev').innerHTML = tplBubble({ header: d.header ? { format: 'TEXT', text: d.header } : null, body: d.body, footer: d.footer, buttons: d.buttons }, d.examples.map((x, i) => x || `{{${i + 1}}}`));
  const cat = document.getElementById('tpl-n-cat').value;
  document.getElementById('tpl-n-cathelp').textContent = cat === 'UTILITY'
    ? 'Utility = about a booking the guest already made (confirmation, reminder, invoice). Cheaper, but Meta re-labels promos sent as Utility.'
    : 'Marketing = offers, win-back, festival wishes. Costs more per message; guests marked “no promos” never get these.';
}
async function tplSubmitNew() {
  const d = tplNewData();
  delete d._n;
  if (!confirm(`Send "${d.name || '(no name)'}" to Meta for review?\n\nReview usually takes a few minutes to 24 hours. Nothing is sent to any guest.`)) return;
  const btn = document.getElementById('tpl-n-submit');
  btn.disabled = true; btn.textContent = 'Submitting…';
  try {
    const r = await request('POST', '/wa/tpl', d);
    closeModal('tpl-new-modal');
    showAdminToast(`Submitted "${r.name}" — ${r.status === 'APPROVED' ? 'approved ✓' : 'in review ⏳'}`, 'success');
    TPL.status = '';
    TPL.g = Math.max(0, TPL.groups.findIndex(g => g.provider === 'meta'));
    loadWaTemplates(true);
  } catch (e) { alert(e.message); }
  finally { btn.disabled = false; btn.textContent = 'Submit to Meta'; }
}
