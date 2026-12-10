// ── Contacts CRM (admin.html → page-contacts). Backend: routes/crm.js ──
const CRM = { list: [], q: '', f: {}, segId: '', more: false, active: null, detail: null, timer: null };

const CRM_STATUS = { pending: ['Pending', '#b45309'], confirmed: ['Confirmed', '#15803d'], checked_in: ['Checked in', '#1d4ed8'], checked_out: ['Checked out', '#6b7280'], cancelled: ['Cancelled', '#dc2626'] };
const CRM_PLAT = { direct: 'Direct', airbnb: 'Airbnb', booking_com: 'Booking.com', agoda: 'Agoda', mmt_goibibo: 'MMT/Goibibo', walkin: 'Walk-in' };
const CRM_COLORS = ['#8B1717', '#b45309', '#047857', '#1d4ed8', '#7c3aed', '#be185d', '#0f766e', '#4d7c0f'];

function crmIsAdmin() { return currentUser().role === 'admin'; }
function crmInr(n) {
  n = Number(n || 0);
  if (n >= 1e5) return '₹' + (n / 1e5).toFixed(n >= 1e6 ? 0 : 1).replace(/\.0$/, '') + 'L';
  return '₹' + n.toLocaleString('en-IN');
}
function crmDate(d, withYear) {
  if (!d) return '—';
  const x = new Date(String(d).length === 10 ? d + 'T00:00:00' : d);
  if (isNaN(x)) return '—';
  return x.toLocaleDateString('en-IN', withYear || x.getFullYear() !== new Date().getFullYear() ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
}
function crmAgo(d) {
  const ms = Date.now() - new Date(d).getTime();
  if (!d || isNaN(ms)) return '';
  const day = 864e5;
  if (ms < day) return 'Today';
  if (ms < 2 * day) return 'Yesterday';
  if (ms < 30 * day) return Math.floor(ms / day) + 'd ago';
  if (ms < 365 * day) return Math.floor(ms / (30 * day)) + 'mo ago';
  return Math.floor(ms / (365 * day)) + 'y ago';
}
function crmPhoneFmt(p) {
  const d = String(p || '');
  return d.length === 12 && d.startsWith('91') ? `+91 ${d.slice(2, 7)} ${d.slice(7)}` : '+' + d;
}
function crmColor(key) { return CRM_COLORS[Number(String(key).slice(-2)) % CRM_COLORS.length]; }
function crmInitial(c) { return esc(((c.name || '').trim()[0] || '#').toUpperCase()); }

function crmIstMonth(offsetYears = 0) {
  const d = new Date(Date.now() + 5.5 * 3600e3);
  return `${d.getUTCFullYear() + offsetYears}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
const CRM_QUICK = [
  ['', 'All'],
  ['repeat', '🔁 Repeat'],
  ['upcoming', '📅 Upcoming'],
  ['winback', '💤 Win-back'],
  ['lastyear', '🗓️ Last year this month'],
  ['occasions', '🎂 Birthdays this month'],
  ['leads', '💬 Leads not booked'],
];

function crmParams() {
  const p = { ...CRM.f };
  if (CRM.q.trim()) p.q = CRM.q.trim();
  Object.keys(p).forEach(k => { if (p[k] === '' || p[k] == null || p[k] === false) delete p[k]; });
  return p;
}

async function loadContacts() {
  const box = document.getElementById('crm-list');
  if (!box) return;
  CRM.f = CRM.f || {};
  crmRenderFilters();
  if (!CRM.segments) crmLoadSegments();
  if (!CRM.list.length) box.innerHTML = '<div class="wa-sk"><i class="av"></i><div><i></i><i></i></div></div>'.repeat(6);
  const seq = (CRM.seq = (CRM.seq || 0) + 1);
  try {
    const { contacts, facets } = await api.crmContacts(crmParams());
    if (seq !== CRM.seq) return;
    CRM.list = contacts;
    CRM.facets = facets || CRM.facets;
    crmRenderList();
    crmRenderFilters();
    if (CRM.active && !document.getElementById('crm-profile').dataset.key) crmOpen(CRM.active);
  } catch (e) {
    if (seq === CRM.seq) box.innerHTML = `<div class="wa-empty" style="color:#dc2626">Failed to load: ${esc(e.message)}</div>`;
  }
}

function crmSearch(v) {
  CRM.q = v;
  clearTimeout(CRM.timer);
  CRM.timer = setTimeout(loadContacts, 250);
}

function crmQuickKey() {
  if (CRM.f.quick) return CRM.f.quick;
  if (CRM.f.month && CRM.f.month === crmIstMonth(-1)) return 'lastyear';
  return '';
}
function crmSetQuick(k) {
  const cur = crmQuickKey();
  delete CRM.f.quick; delete CRM.f.winback_months;
  if (cur === 'lastyear') delete CRM.f.month;
  if (k === 'lastyear') CRM.f.month = crmIstMonth(-1);
  else if (k) CRM.f.quick = k;
  if (k === 'winback') CRM.f.winback_months = 6;
  CRM.segId = '';
  loadContacts();
}
function crmSetF(k, v) {
  if (v === '' || v == null || v === false) delete CRM.f[k]; else CRM.f[k] = v;
  CRM.segId = '';
  clearTimeout(CRM.timer);
  CRM.timer = setTimeout(loadContacts, k === 'min_spent' || k === 'winback_months' ? 400 : 0);
}
function crmClearFilters() {
  CRM.f = {}; CRM.segId = '';
  loadContacts();
}
function crmToggleMore() {
  CRM.more = !CRM.more;
  crmRenderFilters();
}
function crmFilterCount() {
  return Object.keys(CRM.f).filter(k => !['quick', 'winback_months'].includes(k) && !(k === 'month' && crmQuickKey() === 'lastyear')).length;
}

function crmRenderFilters() {
  const box = document.getElementById('crm-filters');
  if (!box) return;
  const f = CRM.f, fc = CRM.facets || { properties: [], tags: [], platforms: [] }, qk = crmQuickKey();
  const n = crmFilterCount();
  const opt = (list, val) => list.map(o => `<option value="${esc(o.id ?? o)}"${String(val || '') === String(o.id ?? o) ? ' selected' : ''}>${esc(o.name ?? o)}</option>`).join('');
  const segs = CRM.segments || [];
  const active = document.activeElement?.id;
  box.innerHTML = `
    <div class="crm-qchips">${CRM_QUICK.map(([k, l]) => `<button class="${qk === k ? 'on' : ''}" onclick="crmSetQuick('${k}')">${l}</button>`).join('')}
      <button class="more${CRM.more || n ? ' on' : ''}" onclick="crmToggleMore()">⚙️ Filters${n ? ` · ${n}` : ''}</button></div>
    ${CRM.more ? `<div class="crm-more">
      ${qk === 'winback' ? `<label>Not stayed for<span class="crm-inline"><input id="crm-x-wb" type="number" min="1" max="36" value="${f.winback_months || 6}" oninput="crmSetF('winback_months', this.value)"> months</span></label>` : ''}
      <label>Villa<select onchange="crmSetF('property', this.value)"><option value="">Any villa</option>${opt(fc.properties, f.property)}</select></label>
      <label>Booked via<select onchange="crmSetF('platform', this.value)"><option value="">Any source</option>${opt(fc.platforms, f.platform)}</select></label>
      <label>Tag<select onchange="crmSetF('tag', this.value)"><option value="">Any tag</option>${opt(['Repeat', 'Upcoming', 'Lead', ...fc.tags.filter(t => !['repeat', 'upcoming', 'lead'].includes(t.toLowerCase()))], f.tag)}</select></label>
      <label>Stayed in month<input id="crm-x-month" type="month" value="${esc(f.month || '')}" onchange="crmSetF('month', this.value)"></label>
      ${crmIsAdmin() ? `<label>Spent at least (₹)<input id="crm-x-spent" type="number" min="0" step="5000" value="${f.min_spent || ''}" placeholder="e.g. 50000" oninput="crmSetF('min_spent', this.value)"></label>` : ''}
      <label class="crm-check"><input type="checkbox" ${f.promo_ok ? 'checked' : ''} onchange="crmSetF('promo_ok', this.checked)"> Hide “no promos” contacts</label>
      ${n || qk ? '<button class="crm-clear" onclick="crmClearFilters()">✕ Clear all</button>' : ''}
    </div>` : ''}
    <div class="crm-segbar">
      <select onchange="crmApplySegment(this.value)"><option value="">📁 Saved groups${segs.length ? ` (${segs.length})` : ''}</option>${segs.map(g => `<option value="${g.id}"${CRM.segId === g.id ? ' selected' : ''}>${esc(g.name)} · ${g.count}</option>`).join('')}</select>
      ${CRM.segId ? `<button title="Delete this group" onclick="crmDeleteSegment()">🗑</button>` : (n || qk ? `<button onclick="crmSaveSegment()">💾 Save group</button>` : '')}
      ${crmIsAdmin() ? `<button onclick="crmExport()" title="Download as Excel/CSV">⬇ Export</button>` : ''}
    </div>`;
  if (active && active.startsWith('crm-x-')) { const el = document.getElementById(active); if (el) { el.focus(); try { const l = el.value.length; el.setSelectionRange?.(l, l); } catch (_) {} } }
}

async function crmLoadSegments() {
  CRM.segments = CRM.segments || [];
  try { CRM.segments = (await api.crmSegments()).segments; crmRenderFilters(); } catch (_) {}
}
function crmApplySegment(id) {
  const g = (CRM.segments || []).find(x => x.id === id);
  CRM.segId = g ? id : '';
  CRM.f = g ? { ...g.filters } : {};
  if (g && g.filters.q) { CRM.q = g.filters.q; delete CRM.f.q; const el = document.getElementById('crm-q'); if (el) el.value = CRM.q; }
  CRM.more = !!(g && crmFilterCount());
  loadContacts();
}
async function crmSaveSegment() {
  const name = prompt('Name this group (e.g. "Dec 2025 guests"):');
  if (!name || !name.trim()) return;
  try {
    const { segment } = await api.crmSaveSegment({ name: name.trim(), filters: crmParams() });
    CRM.segments = [segment, ...(CRM.segments || [])];
    CRM.segId = segment.id;
    crmRenderFilters();
    showAdminToast(`Saved “${segment.name}” · ${segment.count} contacts`, 'success');
  } catch (e) { showAdminToast('⚠ ' + e.message, 'error'); }
}
async function crmDeleteSegment() {
  const g = (CRM.segments || []).find(x => x.id === CRM.segId);
  if (!g || !confirm(`Delete saved group “${g.name}”? Contacts are not affected.`)) return;
  try {
    await api.crmDeleteSegment(g.id);
    CRM.segments = CRM.segments.filter(x => x.id !== g.id);
    CRM.segId = '';
    crmRenderFilters();
  } catch (e) { showAdminToast('⚠ ' + e.message, 'error'); }
}
async function crmExport() {
  try {
    const res = await fetch(API + '/crm/export?' + new URLSearchParams(crmParams()), { headers: { Authorization: 'Bearer ' + getToken() } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Export failed');
    const name = (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'staydekho-contacts.csv';
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (e) { showAdminToast('⚠ ' + e.message, 'error'); }
}

function crmRenderList() {
  const box = document.getElementById('crm-list');
  const count = document.getElementById('crm-count');
  if (count) count.textContent = `${CRM.list.length} contact${CRM.list.length === 1 ? '' : 's'}`;
  if (!CRM.list.length) { box.innerHTML = `<div class="wa-empty">${CRM.q || Object.keys(CRM.f || {}).length ? 'No contact matches these filters' : 'No contacts yet'}</div>`; return; }
  box.innerHTML = CRM.list.slice(0, 400).map(c => {
    const chips = [];
    if (c.stays) chips.push(`<span class="crm-chip stay">🏡 ${c.stays} stay${c.stays > 1 ? 's' : ''}</span>`);
    if (c.next_stay) chips.push(`<span class="crm-chip up">📅 ${crmDate(c.next_stay)}</span>`);
    c.auto_tags.filter(t => t === 'Lead').forEach(t => chips.push(`<span class="crm-chip lead">${t}</span>`));
    c.tags.slice(0, 3).forEach(t => chips.push(`<span class="crm-chip tag">${esc(t)}</span>`));
    const right = crmIsAdmin() && c.spent ? `<b class="crm-spent">${crmInr(c.spent)}</b>` : '';
    return `<div class="crm-item${CRM.active === c.key ? ' active' : ''}" onclick="crmOpen('${c.key}')">
      <div class="wa-av" style="background:${crmColor(c.key)}">${crmInitial(c)}</div>
      <div class="crm-item-main">
        <div class="crm-row"><span class="crm-name">${esc(c.name || crmPhoneFmt(c.phone))}</span><span class="crm-when">${crmAgo(c.last_activity)}</span></div>
        <div class="crm-row"><span class="crm-sub">${esc(crmPhoneFmt(c.phone))}${c.source ? ' · ' + esc(c.source) : ''}</span>${right}</div>
        ${chips.length ? `<div class="crm-chips">${chips.join('')}</div>` : ''}
      </div></div>`;
  }).join('');
}

async function crmOpen(key) {
  CRM.active = key;
  document.querySelectorAll('.crm-item').forEach(el => el.classList.toggle('active', el.getAttribute('onclick') === `crmOpen('${key}')`));
  const pane = document.getElementById('crm-profile');
  pane.dataset.key = key;
  pane.innerHTML = '<div class="crm-loading"><div class="wa-sk-thread"><i></i><i class="o"></i><i></i></div></div>';
  document.getElementById('crm-wrap').classList.add('open');
  if (window.matchMedia('(max-width:900px)').matches) document.body.classList.add('crm-lock');
  try {
    const { contact } = await api.crmContact(key);
    if (CRM.active !== key) return;
    CRM.detail = contact;
    crmRenderProfile();
  } catch (e) {
    pane.innerHTML = `<div class="crm-empty">${esc(e.message)}<br><button class="btn btn-outline btn-sm" onclick="crmClose()" style="margin-top:10px">Back</button></div>`;
  }
}

function crmClose() {
  CRM.active = null; CRM.detail = null;
  const pane = document.getElementById('crm-profile');
  if (pane) { delete pane.dataset.key; pane.innerHTML = '<div class="crm-empty"><span style="font-size:42px">📇</span>Pick a contact to see their full history</div>'; }
  document.getElementById('crm-wrap')?.classList.remove('open');
  document.body.classList.remove('crm-lock');
  document.querySelectorAll('.crm-item.active').forEach(el => el.classList.remove('active'));
}

function crmContactLinks(c) {
  const intl = String(c.phone || '');
  if (intl.length < 10) return '';
  const first = (c.name || '').trim().split(/\s+/)[0];
  const hi = encodeURIComponent(`Hi${first ? ' ' + first : ''}, this is StayDekho.`);
  return `<a class="crm-act call" href="tel:+${intl}">📞 Call</a><a class="crm-act wa" href="https://wa.me/${intl}?text=${hi}" target="_blank" rel="noopener">💬 WhatsApp</a>`;
}

function crmRenderProfile() {
  const c = CRM.detail, m = c.manual;
  const pane = document.getElementById('crm-profile');
  const admin = crmIsAdmin();
  const tags = [
    ...c.auto_tags.map(t => `<span class="crm-chip auto">${t === 'Repeat' ? '🔁 ' : t === 'Upcoming' ? '📅 ' : ''}${esc(t)}</span>`),
    ...c.tags.map(t => `<span class="crm-chip tag">${esc(t)}</span>`),
    c.no_promo ? '<span class="crm-chip nopromo">🚫 No promos</span>' : '',
  ].join('');
  const stat = (v, l, cls) => `<div class="crm-stat${cls ? ' ' + cls : ''}"><b>${v}</b><span>${l}</span></div>`;
  const stats = [
    stat(c.stays, c.stays === 1 ? 'Stay' : 'Stays', 'hi'),
    admin ? stat(crmInr(c.spent), 'Total spent', 'money') : '',
    stat(c.last_stay ? crmDate(c.last_stay) : '—', 'Last stay'),
    stat(c.next_stay ? crmDate(c.next_stay) : '—', 'Next stay', c.next_stay ? 'up' : ''),
    stat(c.avg_guests ?? '—', 'Avg group'),
    stat(esc(c.source || '—'), 'First came via'),
  ].join('');

  const events = [
    ...c.booking_list.map(b => ({ t: b.checkin, kind: 'b', b })),
    ...c.chats.map(ch => ({ t: (ch.last_msg_at || '').slice(0, 10), kind: 'c', ch })),
  ].sort((x, y) => String(y.t).localeCompare(String(x.t)));
  const timeline = events.map(e => {
    if (e.kind === 'b') {
      const b = e.b; const [lbl, col] = CRM_STATUS[b.status] || [b.status, '#6b7280'];
      const money = admin && b.total_amount != null ? ` · ${crmInr(b.total_amount)}` : '';
      return `<div class="crm-ev"><div class="crm-dot" style="background:${col}"></div><div class="crm-ev-body">
        <div class="crm-ev-top"><b>🏡 ${esc(b.property || 'Property')}</b><span style="color:${col}">${lbl}</span></div>
        <div class="crm-ev-sub">${crmDate(b.checkin, true)} → ${crmDate(b.checkout)} · ${b.nights || '?'}N · 👥 ${b.guests || '?'} · ${esc(CRM_PLAT[b.platform] || 'Direct')}${money}${b.booking_no ? ` · SD-${String(b.booking_no).padStart(4, '0')}` : ''}</div>
        ${b.guest_id_count ? `<button class="crm-id-btn" onclick="openGuestIds('${b.id}', ${esc(JSON.stringify(c.name || ''))})">🪪 Guest IDs (${b.guest_id_count})</button>` : ''}
      </div></div>`;
    }
    const ch = e.ch;
    const line = ch.line === 'guests' ? '🔔 Guest Messages' : '💬 Leads Inbox';
    return `<div class="crm-ev"><div class="crm-dot" style="background:#25d366"></div><div class="crm-ev-body">
      <div class="crm-ev-top"><b>${line}</b><a onclick="crmOpenChat('${ch.id}')">Open chat →</a></div>
      <div class="crm-ev-sub">${crmDate(ch.last_msg_at, true)} · ${ch.msgs_in + ch.msgs_out} messages${ch.line === 'leads' && ch.status ? ' · ' + esc(ch.status) : ''}</div>
      ${ch.last_message ? `<div class="crm-ev-quote">${esc(ch.last_message)}</div>` : ''}
    </div></div>`;
  }).join('') || '<div class="wa-empty">No bookings or chats yet</div>';

  pane.innerHTML = `
    <div class="crm-p-hdr">
      <button class="crm-back" onclick="crmClose()" aria-label="Back">←</button>
      <div class="wa-av" style="background:${crmColor(c.key)};width:52px;height:52px;font-size:20px">${crmInitial(c)}</div>
      <div class="crm-p-id"><div class="crm-p-name">${esc(c.name || 'Unknown')}</div><div class="crm-p-sub">${esc(crmPhoneFmt(c.phone))}${c.email ? ' · ' + esc(c.email) : ''}</div></div>
    </div>
    <div class="crm-acts">${crmContactLinks(c)}</div>
    ${tags ? `<div class="crm-tags">${tags}</div>` : ''}
    <div class="crm-stats">${stats}</div>
    ${c.fav_property ? `<div class="crm-fav">❤️ Favourite villa: <b>${esc(c.fav_property)}</b></div>` : ''}
    <div class="crm-sec"><h4>Timeline</h4><div class="crm-tl">${timeline}</div></div>
    <div class="crm-sec"><h4>Details <span class="wa-saved" id="crm-saved">Saved ✓</span></h4>
      <div class="crm-form">
        <label>Name<input id="crm-f-name" value="${esc(m.name || c.name || '')}" placeholder="Guest name"></label>
        <label>Email<input id="crm-f-email" type="email" value="${esc(m.email || c.email || '')}" placeholder="name@example.com"></label>
        <label>City<input id="crm-f-city" value="${esc(m.city)}" placeholder="e.g. Ahmedabad"></label>
        <label>Birthday<input id="crm-f-birthday" type="date" value="${esc(m.birthday)}"></label>
        <label>Anniversary<input id="crm-f-anniversary" type="date" value="${esc(m.anniversary)}"></label>
        <label class="full">Tags <small>comma separated — e.g. VIP, Corporate, Wedding</small><input id="crm-f-tags" value="${esc(m.tags.join(', '))}" placeholder="VIP, Corporate"></label>
        <div class="crm-quick-tags full">${['VIP', 'Corporate', 'Family', 'Wedding', 'Friends trip', 'Influencer'].map(t => `<button type="button" onclick="crmAddTag('${t}')">+ ${t}</button>`).join('')}</div>
        <label class="full">Private notes<textarea id="crm-f-notes" rows="3" placeholder="Only your team sees this…">${esc(m.notes)}</textarea></label>
        <label class="full crm-check"><input id="crm-f-nopromo" type="checkbox" ${m.no_promo ? 'checked' : ''}> Don't send promotional messages to this contact</label>
      </div>
      <div class="crm-save-row"><span class="crm-edited">${m.updated_by ? `Last edited by ${esc(m.updated_by)} · ${crmAgo(m.updated_at)}` : ''}</span><button class="btn btn-primary btn-sm" id="crm-save-btn" onclick="crmSave()">Save</button></div>
    </div>
    <div class="crm-foot">First seen ${crmDate(c.first_seen, true)}${c.has_account ? ' · Has a website account' : ''}</div>`;
}

function crmAddTag(t) {
  const el = document.getElementById('crm-f-tags');
  const cur = el.value.split(',').map(x => x.trim()).filter(Boolean);
  if (!cur.some(x => x.toLowerCase() === t.toLowerCase())) cur.push(t);
  el.value = cur.join(', ');
}

async function crmSave() {
  const key = CRM.active; if (!key) return;
  const v = id => document.getElementById(id).value;
  const btn = document.getElementById('crm-save-btn');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const { contact } = await api.crmSave(key, {
      name: v('crm-f-name'), email: v('crm-f-email'), city: v('crm-f-city'),
      birthday: v('crm-f-birthday'), anniversary: v('crm-f-anniversary'),
      tags: v('crm-f-tags').split(',').map(x => x.trim()).filter(Boolean),
      notes: v('crm-f-notes'), no_promo: document.getElementById('crm-f-nopromo').checked,
    });
    if (CRM.active !== key) return;
    CRM.detail = contact;
    const i = CRM.list.findIndex(x => x.key === key);
    if (i >= 0) { const { manual, booking_list, chats, account, ...summary } = contact; CRM.list[i] = summary; crmRenderList(); }
    crmRenderProfile();
    const s = document.getElementById('crm-saved'); if (s) { s.classList.add('on'); setTimeout(() => s.classList.remove('on'), 1600); }
  } catch (e) {
    showAdminToast('⚠ ' + e.message, 'error');
    btn.disabled = false; btn.textContent = 'Save';
  }
}

function crmOpenChat(leadId) {
  document.body.classList.remove('crm-lock');
  location.hash = 'wa=' + leadId;
}

// From the inbox side panel.
function crmOpenFromInbox(key) {
  if (typeof waCloseThread === 'function' && document.body.classList.contains('wa-lock')) waCloseThread();
  if (typeof waCloseDetails === 'function') waCloseDetails();
  showPage('contacts');
  crmOpen(key);
}
