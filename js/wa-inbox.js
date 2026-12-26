/* ═══════════════════════════════════════════════════════
   StayDekho WhatsApp Inbox — admin.html → page-wa-inbox
   Live (SSE) team inbox with lead scoring, follow-ups,
   quick replies, 24h window timer and push alerts.
   Relies on admin.html globals: api, esc, showPage,
   showModal, closeModal, showAdminToast, currentUser,
   isTeamOnly, teamHas.
═══════════════════════════════════════════════════════ */
const WA = {
  leads: [], byId: {}, active: null, msgs: [], view: 'all', stage: 'all', sort: 'recent',
  line: 'leads', bk: {}, logFilter: '',
  me: null, agents: [], qr: [], qrSel: 0, replyTo: null, es: null, live: false,
  booted: false, pollTimer: null, tick: null, templates: null, lostOpen: false, deferredInstall: null,
};

const WA_STAGES = {
  new:       { label: 'New',       color: '#2563eb' },
  contacted: { label: 'Contacted', color: '#d97706' },
  quoted:    { label: 'Quoted',    color: '#7c3aed' },
  converted: { label: 'Converted', color: '#16a34a' },
  lost:      { label: 'Lost',      color: '#9ca3af' },
};
const WA_TEMP = {
  hot:  { icon: '🔥', label: 'Hot lead',  color: '#dc2626' },
  warm: { icon: '🌤', label: 'Warm lead', color: '#f59e0b' },
  cold: { icon: '❄️', label: 'Cold lead', color: '#3b82f6' },
  won:  { icon: '✅', label: 'Converted', color: '#16a34a' },
  lost: { icon: '❌', label: 'Lost',      color: '#9ca3af' },
};
const WA_LOST_REASONS = ['Price too high', 'Dates not available', 'Booked elsewhere', 'No response', 'Just enquiring', 'Other'];
const WA_AV_COLORS = ['#8B1717', '#0f766e', '#7c3aed', '#c2410c', '#1d4ed8', '#be185d', '#4d7c0f', '#0369a1'];
const WA_WINDOW_MS = 24 * 3600e3;

// ── helpers ─────────────────────────────────────────────
const waIsAdmin = () => currentUser().role === 'admin';
const waCanUse = () => waIsAdmin() || (isTeamOnly() && (teamHas('whatsapp') || teamHas('wa_guests')));
// Two inboxes share this page: 'leads' (sales number) and 'guests' (booking
// notification number). WA.leads holds both; every view filters by WA.line.
const waLineOf = l => l.line || 'leads';
// Leads Inbox can be narrowed to one member (admin); everything on the page follows.
const waOwnerOn = () => !!WA.owner && WA.line === 'leads';
const waL = () => WA.leads.filter(l => waLineOf(l) === WA.line && (!waOwnerOn() || String(l.assigned_to_id || '') === WA.owner));
// Admin looking at a chat that belongs to someone else: it stays unread for them.
const waSilent = l => waIsAdmin() && !!l.assigned_to_id && !!WA.me && !waMine(l);
const waIsGuests = () => WA.line === 'guests';
const waT = d => (d ? new Date(d).getTime() : 0);
function waDur(ms) {
  ms = Math.max(0, ms);
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h' + (m % 60 && h < 10 ? ' ' + (m % 60) + 'm' : '');
  return Math.floor(h / 24) + 'd';
}
function waListTime(d) {
  if (!d) return '';
  const t = new Date(d), now = new Date();
  if (t.toDateString() === now.toDateString()) return t.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (t.toDateString() === y.toDateString()) return 'Yesterday';
  if (now - t < 6 * 864e5) return t.toLocaleDateString('en-IN', { weekday: 'short' });
  return t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}
const waClock = d => new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
function waDayLabel(d) {
  const t = new Date(d), now = new Date();
  if (t.toDateString() === now.toDateString()) return 'Today';
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (t.toDateString() === y.toDateString()) return 'Yesterday';
  return t.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: t.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
const waName = l => l.name || ('+' + l.phone);
const waFirst = l => (l.name || '').trim().split(/\s+/)[0] || '';
function waAvColor(l) { let h = 0; for (const c of String(l.phone || l.id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return WA_AV_COLORS[h % WA_AV_COLORS.length]; }
function waAvatar(l, sm) {
  const t = waLineOf(l) === 'leads' ? WA_TEMP[l.temp] || null : null;
  return `<div class="wa-av${sm ? ' sm' : ''}" style="background:${waAvColor(l)}">${esc(waName(l).replace('+', '').trim().charAt(0).toUpperCase() || '?')}${t && !sm ? `<span class="t">${t.icon}</span>` : ''}</div>`;
}
function waLinkify(html) {
  return html.replace(/(https?:\/\/[^\s<]+)/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
}
const waINR = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const waPhoneFmt = p => (String(p).startsWith('91') && String(p).length === 12 ? `+91 ${String(p).slice(2, 7)} ${String(p).slice(7)}` : '+' + p);
const waIsMobile = () => window.matchMedia('(max-width:900px)').matches;

// Derived, time-dependent flags (recomputed each render so badges age live).
function waNeeds(l) { return !!l.awaiting_since && !['converted', 'lost'].includes(l.status); }
function waFuDue(l) { return l.follow_up_at && waT(l.follow_up_at) <= Date.now(); }
function waWindowLeft(l) { return l.last_inbound_at ? WA_WINDOW_MS - (Date.now() - waT(l.last_inbound_at)) : null; }
const waMine = l => WA.me && String(l.assigned_to_id || '') === WA.me.id;

// ── boot / data ─────────────────────────────────────────
async function waBoot() {
  if (WA.booted || typeof api === 'undefined' || !api.isLoggedIn() || !waCanUse()) return;
  WA.booted = true;
  try { WA.me = await api.waMe(); } catch { WA.me = { id: currentUser().id || currentUser()._id, role: currentUser().role }; }
  api.waAgents().then(a => { WA.agents = a; if (WA.active) waRenderHeader(); }).catch(() => {});
  api.waQuickReplies().then(q => { WA.qr = q; }).catch(() => {});
  await waRefreshLeads(true);
  waLoadFailed7();
  waConnect();
  WA.tick = setInterval(() => { waRenderList(); waRenderInsights(); if (WA.active) { waRenderWindow(); } }, 60000);
  window.addEventListener('hashchange', waHandleHash);
  waHandleHash();
  waRegisterSW(false);
}

function loadWaLeads(line) {  // called by showPage('wa-inbox' | 'wa-guests')
  line = line === 'guests' ? 'guests' : 'leads';
  if (line !== WA.line) {
    WA.line = line; WA.view = 'all'; WA.stage = 'all';
    const open = WA.byId[WA.active];
    if (open && waLineOf(open) !== line) waResetThread();
  }
  waApplyLine();
  if (!WA.booted) { waBoot(); }
  else waRefreshLeads();
  if (waIsAdmin()) { waLoadConn(); if (!waIsGuests()) { waLoadAutoReplyBtn(); if (typeof waLoadAssignBtn === 'function') waLoadAssignBtn(); } }
  waRenderPushBtn();
}

function waApplyLine() {
  const g = waIsGuests();
  const title = document.getElementById('wa-title');
  if (title) title.textContent = g ? '🔔 Guest Messages' : '💬 Leads Inbox';
  const hello = document.getElementById('wa-hello');
  if (hello) {
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    const first = (currentUser().name || '').trim().split(/\s+/)[0];
    hello.textContent = `${h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'}${first ? ', ' + first : ''}`;
  }
  document.querySelectorAll('.wa-leads-only').forEach(el => { el.style.display = g ? 'none' : ''; });
  const ar = document.getElementById('wa-ar-btn'); if (ar) ar.style.display = g || !waIsAdmin() ? 'none' : '';
  const as = document.getElementById('wa-as-btn'); if (as) as.style.display = g || !waIsAdmin() ? 'none' : '';
  waRenderOwnerSel();
  const tv = document.getElementById('wa-team-btn'); if (tv) tv.style.display = g || !waIsAdmin() ? 'none' : '';
  const sr = document.getElementById('wa-src-btn'); if (sr) sr.style.display = g || !waIsAdmin() ? 'none' : '';
  const log = document.getElementById('wa-log-btn'); if (log) log.style.display = g && waIsAdmin() ? '' : 'none';
  const funnel = document.getElementById('wa-funnel'); if (funnel) funnel.style.display = g ? 'none' : '';
  const search = document.getElementById('wa-search');
  if (search) search.placeholder = g ? 'Search guest name, number, message…' : 'Search name, number, message, notes…';
  if (WA.sort === 'hot' && g) WA.sort = 'recent';
  const so = document.getElementById('wa-sort'); if (so) so.value = WA.sort;
}

function waResetThread() {
  const was = WA.active;
  WA.active = null; WA.msgs = [];
  waCloseThread(true);
  const hdr = document.getElementById('wa-thread-hdr');
  if (hdr) hdr.innerHTML = '<span style="color:#667781;font-weight:600;font-size:14px">Select a conversation</span>';
  const body = document.getElementById('wa-thread-body'); if (body) body.innerHTML = '';
  const win = document.getElementById('wa-window'); if (win) win.style.display = 'none';
  if (location.hash === '#wa=' + was) history.replaceState(history.state, '', location.pathname + location.search);
}

async function waRefreshLeads(quiet) {
  try {
    const leads = await api.waLeads();
    WA.leads = leads; WA.byId = {};
    leads.forEach(l => { WA.byId[l.id] = l; });
    waRenderAll();
  } catch (e) {
    if (!quiet) document.getElementById('wa-lead-list').innerHTML = `<div class="wa-empty" style="color:#dc2626">Failed to load: ${esc(e.message)}</div>`;
  }
}

function waUpsertLead(l) {
  if (!l || !l.id) return;
  const prev = WA.byId[l.id];
  if (prev) Object.assign(prev, l); else { WA.leads.push(l); WA.byId[l.id] = l; }
}

function waRenderAll() {
  waRenderInsights(); waRenderFunnel(); waRenderChips(); waRenderList(); waRenderBadge();
  if (WA.active) { waRenderHeader(); waRenderWindow(); waRenderDetails(); }
}

let waRaf = null;
function waRenderSoon() {
  if (waRaf) return;
  waRaf = requestAnimationFrame(() => { waRaf = null; waRenderAll(); });
}

// ── insights + funnel ───────────────────────────────────
function waMetrics() {
  const L = waL(), now = Date.now();
  const open = L.filter(l => !['converted', 'lost'].includes(l.status));
  const needs = L.filter(waNeeds);
  const oldest = needs.reduce((m, l) => Math.max(m, now - waT(l.awaiting_since)), 0);
  const d30 = L.filter(l => now - waT(l.first_inbound_at || l.created_at) < 30 * 864e5);
  const conv30 = d30.filter(l => l.status === 'converted').length;
  const fr = L.filter(l => l.first_reply_at && l.first_inbound_at && now - waT(l.first_inbound_at) < 7 * 864e5)
    .map(l => waT(l.first_reply_at) - waT(l.first_inbound_at)).filter(x => x >= 0).sort((a, b) => a - b);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return {
    needs: needs.length, oldest,
    hot: open.filter(l => l.temp === 'hot').length,
    fu: L.filter(waFuDue).length,
    newToday: L.filter(l => waT(l.first_inbound_at || l.created_at) >= today.getTime()).length,
    conv: d30.length ? Math.round(conv30 / d30.length * 100) : 0, conv30, d30: d30.length,
    medReply: fr.length ? fr[Math.floor(fr.length / 2)] : null,
    pipeline: L.filter(l => l.status === 'quoted').reduce((s, l) => s + (l.quote_amount || 0), 0),
    unread: L.filter(l => l.unread).length,
  };
}

function waRenderInsights() {
  const box = document.getElementById('wa-insights');
  if (!box) return;
  const m = waMetrics();
  if (waIsGuests()) return waRenderGuestInsights(box, m);
  const tile = (view, icon, label, val, sub, alert) => `
    <div class="wa-kpi${alert ? ' alert' : ''}${view && WA.view === view ? ' sel' : ''}" ${view ? `onclick="waSetView('${view}')"` : ''}>
      <div class="k-top">${icon} ${label}</div><div class="k-val">${val}</div><div class="k-sub">${sub}</div>
    </div>`;
  box.innerHTML =
    tile('needs', '⏳', 'Needs reply', m.needs, m.needs ? `Oldest waiting ${waDur(m.oldest)}` : 'All caught up 🎉', m.needs > 0) +
    tile('hot', '🔥', 'Hot leads', m.hot, 'Most likely to book') +
    tile('followup', '⏰', 'Follow-ups due', m.fu, m.fu ? 'Ping them now' : 'Nothing due', m.fu > 0) +
    tile(null, '🆕', 'New today', m.newToday, `${waL().length} total chats`) +
    tile('converted', '✅', 'Conversion 30d', m.conv + '%', `${m.conv30} of ${m.d30} leads`) +
    tile(null, '⚡', 'First reply', m.medReply === null ? '—' : waDur(m.medReply), 'Median, last 7 days') +
    (waIsAdmin() ? tile(null, '💰', 'Quoted pipeline', m.pipeline ? waINR(m.pipeline) : '—', 'Sum of open quotes') : '');
}

function waRenderGuestInsights(box, m) {
  const tile = (view, icon, label, val, sub, alert) => `
    <div class="wa-kpi${alert ? ' alert' : ''}${view && WA.view === view ? ' sel' : ''}" ${view ? `onclick="waSetView('${view}')"` : ''}>
      <div class="k-top">${icon} ${label}</div><div class="k-val">${val}</div><div class="k-sub">${sub}</div>
    </div>`;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const active = waL().filter(l => waT(l.last_msg_at) >= today.getTime()).length;
  box.innerHTML =
    tile('needs', '⏳', 'Needs reply', m.needs, m.needs ? `Oldest waiting ${waDur(m.oldest)}` : 'All caught up 🎉', m.needs > 0) +
    tile('unread', '✉️', 'Unread', m.unread, 'Guest messages not opened', m.unread > 0) +
    tile(null, '💬', 'Active today', active, `${waL().length} guest chats`) +
    (waIsAdmin() ? `<div class="wa-kpi${WA.failed7 ? ' alert' : ''}" onclick="waOpenSentLog('failed')">
      <div class="k-top">📤 Failed sends</div><div class="k-val">${WA.failed7 ?? '—'}</div><div class="k-sub">Booking messages not delivered (7d)</div></div>` : '');
}

function waRenderFunnel() {
  const box = document.getElementById('wa-funnel');
  if (!box || waIsGuests()) return;
  const L = waL(), total = L.length || 1;
  // Funnel counts are cumulative: a converted lead also passed contacted + quoted.
  const reached = { new: L.length,
    contacted: L.filter(l => ['contacted', 'quoted', 'converted'].includes(l.status)).length,
    quoted: L.filter(l => ['quoted', 'converted'].includes(l.status)).length,
    converted: L.filter(l => l.status === 'converted').length };
  const now = { new: 0, contacted: 0, quoted: 0, converted: 0, lost: 0 };
  L.forEach(l => { now[l.status || 'new'] = (now[l.status || 'new'] || 0) + 1; });
  const stage = (k, i) => {
    const pct = Math.round((k === 'lost' ? now.lost : reached[k]) / total * 100);
    const s = WA_STAGES[k];
    return `${i ? '<span class="wa-stage-arrow">›</span>' : ''}<div class="wa-stage${WA.stage === k ? ' sel' : ''}" onclick="waSetStage('${k}')" title="${now[k]} currently in ${s.label}">
      <div class="s-lbl"><span>${s.label}</span><span>${pct}%</span></div>
      <div class="s-val">${now[k]}</div>
      <div class="s-bar"><i style="width:${pct}%;background:${s.color}"></i></div></div>`;
  };
  box.innerHTML = ['new', 'contacted', 'quoted', 'converted', 'lost'].map(stage).join('');
}

function waSetView(v) { WA.view = WA.view === v ? 'all' : v; if (v === 'converted') { WA.view = 'all'; WA.stage = WA.stage === 'converted' ? 'all' : 'converted'; } waRenderAll(); }
function waSetStage(s) { WA.stage = WA.stage === s ? 'all' : s; waRenderAll(); }

// ── list ────────────────────────────────────────────────
const WA_VIEWS = [
  ['all', 'All', () => true],
  ['unread', 'Unread', l => l.unread],
  ['needs', '⏳ Needs reply', waNeeds],
  ['hot', '🔥 Hot', l => l.temp === 'hot'],
  ['mine', '👤 Mine', waMine],
  ['unassigned', 'Unassigned', l => !l.assigned_to_id],
  ['followup', '⏰ Follow-up', l => !!l.follow_up_at],
];

function waSetOwner(id, view) { WA.owner = id || ''; WA.view = view || 'all'; WA.stage = 'all'; waRenderAll(); }
function waRenderOwnerSel() {
  const s = document.getElementById('wa-owner-sel');
  if (!s) return;
  s.style.display = waIsAdmin() && !waIsGuests() ? '' : 'none';
  const people = new Map((WA.agents || []).filter(a => a.role === 'team' && (a.lines || []).includes('leads')).map(a => [a.id, a.name]));
  WA.leads.forEach(l => { if (l.assigned_to_id && waLineOf(l) === 'leads' && !people.has(String(l.assigned_to_id))) people.set(String(l.assigned_to_id), l.assigned_to || 'Member'); });
  if (WA.owner && !people.has(WA.owner)) people.set(WA.owner, 'Member');
  const html = '<option value="">👥 All members</option>' + [...people].sort((a, b) => a[1].localeCompare(b[1])).map(([id, n]) => `<option value="${esc(id)}">👤 ${esc(n)}</option>`).join('');
  if (s._html !== html) { s.innerHTML = s._html = html; }
  s.value = WA.owner || '';
  s.classList.toggle('on', !!WA.owner);
}

function waRenderChips() {
  waRenderOwnerSel();
  const box = document.getElementById('wa-chips');
  if (!box) return;
  const L = waL();
  box.innerHTML = WA_VIEWS.filter(([k]) => !(waIsGuests() && k === 'hot')).map(([k, label, fn]) => {
    const n = k === 'all' ? L.length : L.filter(fn).length;
    return `<button class="wa-chip${WA.view === k ? ' sel' : ''}" onclick="WA.view='${k}';waRenderAll()">${label}<span class="n">${n}</span></button>`;
  }).join('');
  const st = document.getElementById('wa-stage-sel');
  if (st) st.value = WA.stage;
}

function waFiltered() {
  const q = (document.getElementById('wa-search')?.value || '').trim().toLowerCase();
  const fn = (WA_VIEWS.find(v => v[0] === WA.view) || WA_VIEWS[0])[2];
  let L = waL().filter(l => fn(l)
    && (waIsGuests() || WA.stage === 'all' || (l.status || 'new') === WA.stage)
    && (!q || (l.name || '').toLowerCase().includes(q) || (l.phone || '').includes(q.replace(/\D/g, '') || '§') || (l.last_message || '').toLowerCase().includes(q) || (l.notes || '').toLowerCase().includes(q)));
  const recent = (a, b) => waT(b.last_msg_at) - waT(a.last_msg_at);
  if (WA.sort === 'recent') L.sort(recent);
  else if (WA.sort === 'hot') L.sort((a, b) => (b.score || 0) - (a.score || 0) || recent(a, b));
  else if (WA.sort === 'waiting') L.sort((a, b) => (waNeeds(b) - waNeeds(a)) || (waT(a.awaiting_since) - waT(b.awaiting_since)) || recent(a, b));
  else {
    // Smart: chats waiting on us first (hottest, then longest-waiting), then
    // due follow-ups, then everything else by latest activity.
    const rank = l => (waNeeds(l) ? 2 : waFuDue(l) ? 1 : 0);
    L.sort((a, b) => rank(b) - rank(a) || (rank(a) === 2 ? ((b.score || 0) - (a.score || 0)) || (waT(a.awaiting_since) - waT(b.awaiting_since)) : 0) || recent(a, b));
  }
  return L;
}

function waRenderList() {
  const list = document.getElementById('wa-lead-list');
  if (!list) return;
  const L = waFiltered();
  const cnt = document.getElementById('wa-count');
  if (cnt) cnt.textContent = `${L.length} chat${L.length === 1 ? '' : 's'}`;
  if (!waL().length) {
    list.innerHTML = waOwnerOn() ? '<div class="wa-empty">No chats with this member</div>' : waIsGuests()
      ? '<div class="wa-empty">🔔<br>No guest chats yet.<br>When a guest replies to a booking message, it shows up here.</div>'
      : '<div class="wa-empty">💬<br>No lead chats yet.<br>New messages will appear here instantly.</div>';
    return;
  }
  if (!L.length) { list.innerHTML = '<div class="wa-empty">No chats match this filter</div>'; return; }
  const now = Date.now();
  list.innerHTML = L.map(l => {
    const needs = waNeeds(l);
    const wait = needs ? now - waT(l.awaiting_since) : 0;
    const t = WA_TEMP[l.temp];
    const st = WA_STAGES[l.status || 'new'];
    const prevTick = l.last_direction === 'outbound' ? '<span style="color:#8696a0">✓ </span>' : '';
    const lead = waLineOf(l) === 'leads';
    const tags = [
      lead && t && l.temp !== 'won' && l.temp !== 'lost' ? `<span class="wa-tag ${l.temp}">${t.icon} ${l.score}</span>` : '',
      lead ? `<span class="wa-tag ${l.status === 'converted' ? 'won' : l.status === 'lost' ? 'lost' : ''}" style="${['converted', 'lost'].includes(l.status) ? '' : `color:${st.color}`}">${st.label}</span>` : '',
      needs ? `<span class="wa-tag wait${wait < 30 * 60000 ? ' ok' : ''}">⏳ ${waDur(wait)}</span>` : '',
      l.aq?.key && !l.aq.dismissed && l.aq.villas?.length && !['converted', 'lost'].includes(l.status) ? '<span class="wa-tag aq">🏡 Quote ready</span>' : '',
      l.follow_up_at ? `<span class="wa-tag fu">⏰ ${waFuDue(l) ? 'Due' : waListTime(l.follow_up_at)}</span>` : '',
      l.guests ? `<span class="wa-tag">👥 ${l.guests}</span>` : '',
      l.assigned_to ? `<span class="wa-tag">👤 ${esc(l.assigned_to.split(' ')[0])}</span>` : '',
    ].join('');
    return `<div class="wa-item${l.unread ? ' unread' : ''}${needs ? ' needs' : ''}${WA.active === l.id ? ' active' : ''}" onclick="waOpen('${l.id}')">
      ${waAvatar(l)}
      <div class="wa-item-main">
        <div class="wa-item-row"><span class="wa-item-name">${esc(waName(l))}</span><span class="wa-item-time">${waListTime(l.last_msg_at)}</span></div>
        <div class="wa-item-row"><div class="wa-item-prev">${prevTick}${esc(waPreview(l.last_message) || 'No messages yet')}</div>${l.unread ? '<span class="wa-dot"></span>' : ''}</div>
        <div class="wa-tags">${tags}</div>
      </div></div>`;
  }).join('');
}

function waRenderBadge() {
  // Other members' unread chats are theirs to answer — not in an admin's count.
  const n = WA.leads.filter(l => l.unread && !waSilent(l)).length;
  [['wa-unread-badge', 'm-badge-leads', 'leads'], ['wa-unread-badge-g', 'm-badge-guests', 'guests']].forEach(([id, mid, line]) => {
    const c = WA.leads.filter(l => l.unread && !waSilent(l) && waLineOf(l) === line).length;
    const badge = document.getElementById(id);
    if (badge) { badge.textContent = c; badge.style.display = c ? 'inline-block' : 'none'; }
    const mb = document.getElementById(mid);
    if (mb) { mb.textContent = c > 99 ? '99+' : c; mb.classList.toggle('on', c > 0); }
  });
  const base = document.title.replace(/^\(\d+\)\s*/, '');
  document.title = n ? `(${n}) ${base}` : base;
}

// ── thread ──────────────────────────────────────────────
async function waOpen(id, fromHash) {
  if (!WA.byId[id]) {
    try { waUpsertLead(await api.waLead(id)); } catch { showAdminToast('Chat not found or not assigned to you', 'error'); return; }
  }
  const want = waLineOf(WA.byId[id]);
  if (want !== WA.line || !document.getElementById('page-wa-inbox')?.classList.contains('active')) showPage(want === 'guests' ? 'wa-guests' : 'wa-inbox');
  const changed = WA.active !== id;
  WA.active = id; WA.replyTo = null; WA.lostOpen = false; waSelClear();
  if (!fromHash && !appPhone() && location.hash !== '#wa=' + id) location.hash = 'wa=' + id;
  const app = document.getElementById('wa-app');
  if (waIsMobile()) { app.classList.add('thread-open'); document.body.classList.add('wa-lock'); }
  waRenderReplying(); waBatchBar();
  waRenderHeader(); waRenderWindow(); waRenderDetails(); waRenderList();
  const body = document.getElementById('wa-thread-body');
  if (changed) { WA.msgs = []; body.innerHTML = '<div class="wa-sk-thread"><i></i><i class="o"></i><i></i><i class="o w"></i></div>'; }
  const input = document.getElementById('wa-input');
  if (input && !waIsMobile()) input.focus();
  try {
    const lead = WA.byId[id];
    if (lead.unread && !waSilent(lead)) { lead.unread = false; waRenderList(); waRenderBadge(); api.waMarkRead(id).catch(() => {}); }
    const msgs = await api.waMessages(id);
    if (WA.active !== id) return;
    WA.msgs = msgs;
    waRenderThread(true);
  } catch (e) {
    body.innerHTML = `<div class="wa-thread-empty" style="color:#dc2626">Failed to load: ${esc(e.message)}</div>`;
  }
}

function waCloseThread(fromHash) {
  const app = document.getElementById('wa-app');
  app && app.classList.remove('thread-open');
  document.body.classList.remove('wa-lock');
  waSelClear(); waCloseDetails();
  if (!fromHash && !appPhone() && /^#wa=/.test(location.hash)) history.back();
}

function waHandleHash(e) {
  if (e?.isTrusted && appPhone()) return;  // back on a phone is js/app-back.js
  WA.hashDone = true;
  const m = location.hash.match(/^#wa=([a-f0-9]{24})/);
  if (m) { if (m[1] !== WA.active || (waIsMobile() && !document.getElementById('wa-app')?.classList.contains('thread-open'))) waOpen(m[1], true); }
  else if (location.hash === '#wa') { showPage('wa-inbox'); }
  else if (document.getElementById('wa-app')?.classList.contains('thread-open')) waCloseThread(true);
}

function waRenderHeader() {
  const hdr = document.getElementById('wa-thread-hdr');
  const l = WA.byId[WA.active];
  if (!hdr || !l) return;
  const stageOpts = Object.entries(WA_STAGES).map(([k, s]) => `<option value="${k}" ${(l.status || 'new') === k ? 'selected' : ''}>${s.label}</option>`).join('');
  let assign = '';
  if (waIsAdmin()) {
    assign = `<select onchange="waAssign(this.value)" title="Assign chat"><option value="">👤 Unassigned</option>${WA.agents.map(a => `<option value="${a.id}" ${String(l.assigned_to_id || '') === a.id ? 'selected' : ''}>👤 ${esc(a.name)}</option>`).join('')}</select>`;
  } else if (!l.assigned_to_id) {
    assign = `<button class="btn btn-primary btn-sm" onclick="waAssign(WA.me.id)">Take chat</button>`;
  }
  const isLead = waLineOf(l) === 'leads';
  const t = isLead ? WA_TEMP[l.temp] : null;
  hdr.innerHTML = `<button class="wa-back" onclick="waCloseThread()">←</button>
    ${waAvatar(l, true)}
    <div class="wa-hdr-info" onclick="waOpenDetails()" style="cursor:pointer">
      <div class="wa-hdr-name">${esc(waName(l))} ${t ? `<span class="wa-tag ${l.temp}" style="vertical-align:2px">${t.icon} ${l.score}</span>` : ''}</div>
      <div class="wa-hdr-sub">${waPhoneFmt(l.phone)}${l.assigned_to ? ' · 👤 ' + esc(l.assigned_to) : ''}${waSilent(l) && l.unread ? ' · 👁 still unread for them' : ''}</div>
      <div class="wa-hdr-sub2">${waHdrStatus(l)}</div>
    </div>
    <div class="wa-hdr-actions">
      ${isLead ? `<select onchange="waUpdate({status:this.value})" title="Pipeline stage">${stageOpts}</select>` : ''}
      ${assign}
      <a class="wa-ibtn" href="tel:+${esc(l.phone)}" title="Call">📞</a>
      <button class="wa-ibtn wa-info-btn" onclick="waOpenDetails()" title="Lead details">ℹ️</button>
    </div>`;
}

// Phone header second line: temperature + how long they've waited.
function waHdrStatus(l) {
  const bits = [];
  const t = waLineOf(l) === 'leads' && WA_TEMP[l.temp];
  if (t && !['won', 'lost'].includes(l.temp)) bits.push(`<span style="color:${t.color}">${t.icon} ${esc(t.label.split(' ')[0])} ${l.score}</span>`);
  if (waNeeds(l)) bits.push(`<span style="color:#dc2626">waiting ${waDur(Date.now() - waT(l.awaiting_since))}</span>`);
  else bits.push(esc(waPhoneFmt(l.phone)));
  return bits.join(' · ');
}

function waRenderNextBar() {
  const bar = document.getElementById('wa-nba-bar');
  const l = WA.byId[WA.active];
  if (!bar) return;
  if (!l || waLineOf(l) !== 'leads') { bar.classList.remove('on'); return; }
  bar.innerHTML = `<b>Next step</b><span>${esc(waNextAction(l))}</span>`;
  bar.classList.add('on');
}

function waRenderQChips(closed) {
  const box = document.getElementById('wa-qchips');
  if (!box) return;
  if (closed || !WA.active) { box.innerHTML = ''; return; }
  box.innerHTML = '<button onclick="waBookingForm()">📝 Booking details</button>' + WA.qr.slice(0, 10).map(q => `<button onclick="waPickQr('${q.id}')">${esc(q.title || '/' + q.shortcut)}</button>`).join('');
}

function waRenderWindow() {
  const bar = document.getElementById('wa-window');
  const l = WA.byId[WA.active];
  const input = document.getElementById('wa-input'), send = document.getElementById('wa-send-btn');
  if (!bar || !l) return;
  const left = waWindowLeft(l);
  let closed = false;
  if (left === null) { bar.style.display = 'none'; }
  else if (left <= 0) {
    closed = true;
    bar.className = 'wa-window closed'; bar.style.display = 'flex';
    bar.innerHTML = `<span>🔒 24h window closed — free replies are blocked. Re-open the chat with a template.</span><button onclick="waOpenTemplate()">Send template</button>`;
  } else {
    bar.className = 'wa-window ' + (left < 3 * 3600e3 ? 'soon' : 'open'); bar.style.display = 'flex';
    bar.innerHTML = `<span>${left < 3 * 3600e3 ? '⚠️' : '🟢'} Free reply window: <b>${waDur(left)}</b> left</span><span style="font-weight:500;opacity:.8">${left < 3 * 3600e3 ? 'Reply or set a follow-up' : ''}</span>`;
  }
  waRenderQChips(closed);
  waRenderNextBar();
  if (typeof waAiRender === 'function') waAiRender();
  if (typeof waqBar === 'function') waqBar(closed);
  if (input) { input.disabled = closed; input.placeholder = closed ? (waIsMobile() ? 'Window closed — use 📋' : 'Window closed — use 📋 template') : (waIsMobile() ? 'Message' : 'Type a message  ·  / for quick replies'); }
  if (send) send.disabled = closed;
}

function waMediaHtml(m) {
  const t = m.media_type || m.type;
  if (t === 'location' && m.location && m.location.lat != null) {
    return `<a class="doc" href="https://maps.google.com/?q=${m.location.lat},${m.location.lng}" target="_blank" rel="noopener">📍 ${esc(m.location.name || 'Shared location')}</a>`;
  }
  if (!['image', 'video', 'audio', 'document', 'sticker'].includes(t)) return '';
  if (!m.media_url) return `<div class="doc">${({ image: '📷 Photo', video: '🎥 Video', audio: '🎤 Voice note', document: '📄 Document', sticker: '🙂 Sticker' })[t]} <span style="font-weight:500;color:#667781">loading…</span></div>`;
  const u = esc(m.media_url);
  if (t === 'document') return m.id && !m._local
    ? `<a class="doc" href="#" onclick="event.stopPropagation();return waOpenDoc(event,'${esc(m.id)}','${esc((m.media_filename || 'document').replace(/'/g, ''))}')">📄 ${esc(m.media_filename || 'Document')}</a>`
    : `<a class="doc" href="${u}" target="_blank" rel="noopener">📄 ${esc(m.media_filename || 'Document')}</a>`;
  if (t === 'video') return `<video src="${u}" controls preload="metadata"></video>`;
  if (t === 'audio') return `<audio src="${u}" controls preload="metadata"></audio>`;
  const thumb = typeof cldUrl === 'function' ? cldUrl(m.media_url, 560) : m.media_url;
  return `<img class="media" src="${esc(thumb)}" loading="lazy" onclick="waLightbox('${u}'${m._local ? '' : `,'${esc(m.id)}'`})" style="${t === 'sticker' ? 'width:140px;background:none' : ''}"/>`;
}

// Documents come through our API with the login header, then open from a
// blob URL — the raw Cloudinary link is blocked for PDFs.
async function waOpenDoc(ev, id, filename) {
  ev.preventDefault();
  const mobile = waIsMobile();
  // Open the tab now, inside the click, so popup blockers allow it.
  const win = mobile ? null : window.open('', '_blank');
  if (win) win.document.write('<p style="font-family:sans-serif;padding:20px">Opening document…</p>');
  try {
    const r = await api.waMediaFile(id);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
    const url = URL.createObjectURL(await r.blob());
    if (win) win.location.href = url;
    else { const a = document.createElement('a'); a.href = url; a.download = filename || 'document'; document.body.appendChild(a); a.click(); a.remove(); }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    if (win) win.close();
    showAdminToast('Could not open document: ' + e.message, 'error');
  }
  return false;
}

function waTicks(m) {
  if (m.direction !== 'outbound') return '';
  if (m.status === 'failed') return '<span class="tk fail" title="Not delivered">⚠</span>';
  if (m.status === 'read') return '<span class="tk read" title="Read">✓✓</span>';
  if (m.status === 'delivered') return '<span class="tk" title="Delivered">✓✓</span>';
  if (m.status === 'pending') return '<span class="tk" title="Sending">🕓</span>';
  return '<span class="tk" title="Sent">✓</span>';
}

// Polls, edited messages and the like: WhatsApp tells us one came, never what is in it.
const WA_UNKNOWN = /^(?:message type (?:is )?(?:unknown|not|currently)|unsupported message)/i;
const waUnknownKind = t => (String(t).match(/^Unsupported message: (.+)$/) || [])[1] || '';
const waPreview = t => (WA_UNKNOWN.test(t || '') ? '⚠️ Message can’t be shown' : t);
function waAskAgain() {
  const input = document.getElementById('wa-input'); if (!input) return;
  if (input.disabled) { showAdminToast('24h window is closed. Send a template first.', 'error'); return; }
  if (input.value.trim() && !confirm('Replace the text you have typed?')) return;
  input.value = 'Hi! Your last message did not open on our side. Could you please type it again? 🙏';
  waInputChange(input); input.focus();
}

function waMsgHtml(m, byWamid) {
  const out = m.direction === 'outbound';
  const cls = ['wa-msg', out ? 'out' : 'in'];
  if (m.status === 'failed') cls.push('failed');
  if (m.status === 'pending' && m._local) cls.push('pending');
  if (m.kind === 'notification' || m.kind === 'broadcast') cls.push('note');
  if (WA.sel?.has(m.id)) cls.push('picked');
  const q = m.reply_to && byWamid[m.reply_to];
  const quote = m.reply_to ? `<div class="quote" onclick="waJump('${esc(m.reply_to)}')">${q ? esc((q.direction === 'inbound' ? '' : 'You: ') + (q.text || '📎 Media')).slice(0, 140) : '↩ Replying to an earlier message'}</div>` : '';
  const who = out && m.sender === 'auto-reply' ? '🤖 Auto-reply'
    : out && m.sender === 'auto:keyword' ? '🤖 Keyword reply'
    : out && /^auto:lead_followup/.test(m.sender || '') ? '🤖 Auto follow-up'
    : out && /^auto(-test)?:/.test(m.sender || '') ? '🤖 Automation'
    : out && m.kind === 'broadcast' ? '📣 Broadcast' + (String(m.sender || '').startsWith('broadcast:') ? ' · ' + esc(m.sender.slice(10)) : '')
    : out && m.kind === 'notification' ? '🔔 Auto notification' + (m.template_name ? ' · ' + esc(m.template_name) : '')
    : out && m.sender && !['system', 'admin'].includes(m.sender) && WA.me && m.sender !== currentUser().name ? esc(m.sender) : '';
  let text = m.text || '';
  if (m.type === 'template' && !text) text = '📋 ' + (m.template_name || 'Template') + (m.template_params?.length ? ' — ' + m.template_params.join(', ') : '');
  const unknown = !out && WA_UNKNOWN.test(text), kind = unknown && waUnknownKind(text);
  if (unknown) text = '';
  const unk = unknown ? `<div class="wa-unk"><b>⚠️ ${kind ? `Guest sent ${esc(kind)}` : 'This message can’t be shown'}</b>WhatsApp does not share what is in it${kind ? '' : '. It is often a poll or an edited message'}.<button onclick="event.stopPropagation();waAskAgain()">Ask to type it again</button></div>` : '';
  const err = m.status === 'failed' ? `<div class="err">⚠ Not delivered${m.error && (m.error.detail || m.error.title) ? ': ' + esc(m.error.detail || m.error.title) : ''}</div>` : '';
  const resend = m.status === 'failed' && !m._local && out && m.media_url && (m.kind || 'chat') === 'chat'
    ? `<div><button class="wa-resend" ${m._busy ? 'disabled' : ''} onclick="event.stopPropagation();waResend('${esc(m.id)}')">${m._busy ? 'Sending…' : '↻ Send again'}</button></div>` : '';
  const btn = (cls, icon, label, fn) => `<button class="${cls}" title="${label}" onclick="event.stopPropagation();${fn}">${icon}<span> ${label}</span></button>`;
  const id = esc(m.id);
  const acts = (m.wa_message_id && !m._local ? btn('rp', '↩', 'Reply', `waSetReply('${id}')`) : '')
    + (waCanForward(m, text) ? btn('fw', '↪', 'Forward', `waForwardMsg('${id}')`) : '')
    + (waHasFile(m) && !m._local ? btn('dl', '⬇', 'Download', `waDownloadMsg('${id}',this)`) : '')
    + (text ? btn('cp', '⧉', 'Copy', 'waCopyMsg(this)') + btn('sel', '', 'Select part', 'waSelectMsg(this)') : '')
    + (text && !m._local && waIsAdmin() && sdBk.isForm(text) ? btn('bk', '➕', 'Add booking', `waBookingFrom('${id}')`) : '')
    + (m._local ? '' : btn('pk', '☑', 'Select', `waPick('${id}')`));
  return `<div class="${cls.join(' ')}" id="wam-${esc(m.id)}" data-wamid="${esc(m.wa_message_id || '')}" onclick="waTapMsg(this)">
    ${who ? `<div class="who">${who}</div>` : ''}${quote}${waMediaHtml(m)}${unk}
    ${text ? `<span class="txt">${waLinkify(esc(text))}</span>` : ''}
    <span class="meta">${waClock(m.created_at)}${waTicks(m)}</span>${err}${resend}
    ${acts ? `<div class="acts">${acts}</div>` : ''}
  </div>`;
}

function waRenderThread(scroll) {
  const body = document.getElementById('wa-thread-body');
  if (!body) return;
  // Redrawing would wipe text the user is selecting; draw once the selection is gone.
  if (!scroll && waSelecting()) { WA.redraw = true; return; }
  WA.redraw = false;
  if (!WA.msgs.length) { body.innerHTML = '<div class="wa-thread-empty"><span class="big">💬</span>No messages yet</div>'; return; }
  const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 120;
  const byWamid = {};
  WA.msgs.forEach(m => { if (m.wa_message_id) byWamid[m.wa_message_id] = m; });
  let day = '', html = '';
  for (const m of WA.msgs) {
    const d = waDayLabel(m.created_at);
    if (d !== day) { day = d; html += `<div class="wa-day">${d}</div>`; }
    html += waMsgHtml(m, byWamid);
  }
  body.innerHTML = html;
  if (scroll || nearBottom) {
    body.scrollTop = body.scrollHeight;
    // Photos have no height until they load; follow them down unless the user scrolled up.
    let at = body.scrollTop;
    body.querySelectorAll('img.media').forEach(im => {
      if (!im.complete) im.addEventListener('load', () => { if (body.scrollTop >= at - 5) { body.scrollTop = body.scrollHeight; at = body.scrollTop; } }, { once: true });
    });
  }
}

function waJump(wamid) {
  const el = document.querySelector(`#wa-thread-body [data-wamid="${CSS.escape(wamid)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

function waSelecting() {
  const s = window.getSelection();
  return !!s && !s.isCollapsed && !!document.getElementById('wa-thread-body')?.contains(s.anchorNode);
}
document.addEventListener('selectionchange', () => { if (WA.redraw && !waSelecting()) waRenderThread(); });

async function waCopyText(text) {
  try { await navigator.clipboard.writeText(text); } catch {
    const t = document.createElement('textarea');
    t.value = text; t.readOnly = true; t.style.cssText = 'position:fixed;top:0;opacity:0';
    (document.querySelector('dialog[open]') || document.body).append(t); t.select();
    const ok = document.execCommand('copy'); t.remove();
    if (!ok) { showAdminToast('Could not copy. Use "Select part" instead.', 'error'); return; }
  }
  showAdminToast('Copied', 'success');
}
const waMsgText = btn => btn.closest('.wa-msg').querySelector('.txt').textContent;
function waCopyMsg(btn) {
  waCopyText(waMsgText(btn));
  btn.closest('.wa-msg').classList.remove('tap');
}
function waSelectMsg(btn) {
  const d = document.createElement('dialog');
  d.className = 'wa-seldlg';
  d.innerHTML = `<b>Select the part you need</b><textarea readonly></textarea><div><button type="button" class="no">Close</button><button type="button" class="ok">Copy</button></div>`;
  const t = d.querySelector('textarea');
  t.value = waMsgText(btn);
  d.querySelector('.no').onclick = () => d.close();
  d.querySelector('.ok').onclick = async () => { await waCopyText(t.value.slice(t.selectionStart, t.selectionEnd) || t.value); d.close(); };
  d.onclose = () => d.remove();
  document.body.append(d); d.showModal();
  t.style.height = Math.min(t.scrollHeight + 4, window.innerHeight * 0.55) + 'px';
  t.setSelectionRange(0, 0);
}

// Phone: tapping a message shows its buttons, one at a time.
function waTapMsg(el) {
  if (waSelecting()) return;
  const on = !el.classList.contains('tap');
  document.querySelectorAll('#wa-thread-body .wa-msg.tap').forEach(x => x.classList.remove('tap'));
  el.classList.toggle('tap', on);
  if (on && waIsMobile()) el.querySelector('.acts')?.scrollIntoView({ block: 'nearest' });
}

function waSetReply(msgId) {
  if (document.getElementById('wa-input')?.disabled) { showAdminToast('24-hour window is closed. Send a template instead.', 'error'); return; }
  document.querySelectorAll('#wa-thread-body .wa-msg.tap').forEach(x => x.classList.remove('tap'));
  WA.replyTo = WA.msgs.find(m => m.id === msgId) || null;
  waRenderReplying();
  document.getElementById('wa-input')?.focus();
}
function waRenderReplying() {
  const box = document.getElementById('wa-replying');
  if (!box) return;
  const m = WA.replyTo;
  box.classList.toggle('on', !!m);
  box.innerHTML = m ? `<div class="q">↩ ${esc((m.direction === 'inbound' ? '' : 'You: ') + (m.text || '📎 Media'))}</div><button class="wa-ibtn" onclick="WA.replyTo=null;waRenderReplying()">✕</button>` : '';
}

function waLightbox(url, msgId) {
  const lb = document.getElementById('wa-lightbox');
  lb.innerHTML = `<img src="${esc(url)}"/>${msgId ? `<button onclick="event.stopPropagation();waDownloadMsg('${esc(msgId)}',this)">⬇ Download</button>` : ''}`;
  lb.classList.add('on');
}

// ── composer ────────────────────────────────────────────
function waInputKey(e) {
  const pop = document.getElementById('wa-qr-pop');
  if (pop.classList.contains('on')) {
    const items = pop.querySelectorAll('.wa-qr-item');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      WA.qrSel = (WA.qrSel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(items.length, 1);
      items.forEach((it, i) => it.classList.toggle('sel', i === WA.qrSel));
      return;
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && items.length) { e.preventDefault(); items[WA.qrSel]?.click(); return; }
    if (e.key === 'Escape') { pop.classList.remove('on'); return; }
  }
  if (e.key === 'Enter' && !e.shiftKey && !waIsMobile()) { e.preventDefault(); waSend(); }
}

function waInputChange(el) {
  el.style.height = 'auto';
  if (!el.value) el.classList.remove('tall');   // tall = the booking details message is being checked
  el.style.height = Math.min(el.scrollHeight, el.classList.contains('tall') ? innerHeight * .42 : 130) + 'px';
  const m = el.value.match(/^\/(\w*)$/);
  if (m) waShowQr(m[1]); else document.getElementById('wa-qr-pop').classList.remove('on');
}

function waFillTemplateVars(text) {
  const l = WA.byId[WA.active] || {};
  return text.replace(/\{name\}/gi, waFirst(l) || 'there').replace(/\{guests\}/gi, l.guests || '').replace(/\{dates\}/gi, l.trip_text || '');
}

function waShowQr(filter) {
  const pop = document.getElementById('wa-qr-pop');
  const f = (filter || '').toLowerCase();
  const list = WA.qr.filter(q => !f || q.shortcut.startsWith(f) || (q.title || '').toLowerCase().includes(f));
  WA.qrSel = 0;
  pop.innerHTML = `<div class="wa-qr-hd"><span>⚡ Quick replies</span>${waIsAdmin() ? '<a style="cursor:pointer;color:var(--red)" onclick="waOpenQuickReplies()">Manage</a>' : ''}</div>` +
    (list.length ? list.map((q, i) => `<div class="wa-qr-item${i === 0 ? ' sel' : ''}" onclick="waPickQr('${q.id}')"><b>/${esc(q.shortcut)}</b> ${esc(q.title || '')}<div>${esc(q.text)}</div></div>`).join('')
      : '<div class="wa-empty" style="padding:14px">No quick reply matches</div>');
  pop.classList.add('on');
}
function waToggleQr() {
  const pop = document.getElementById('wa-qr-pop');
  if (pop.classList.contains('on')) pop.classList.remove('on'); else waShowQr('');
}
function waPickQr(id) {
  const q = WA.qr.find(x => x.id === id);
  const input = document.getElementById('wa-input');
  if (!q || !input) return;
  input.value = waFillTemplateVars(q.text);
  document.getElementById('wa-qr-pop').classList.remove('on');
  waInputChange(input);
  input.focus();
}

async function waSend() {
  const input = document.getElementById('wa-input');
  const text = input.value.trim();
  const id = WA.active;
  if (!text || !id || input.disabled) return;
  input.value = ''; waInputChange(input);
  if (typeof mHaptic === 'function') mHaptic(12);
  const replyTo = WA.replyTo;
  WA.replyTo = null; waRenderReplying();
  const temp = { id: 'tmp' + Date.now(), _local: true, direction: 'outbound', kind: 'chat', type: 'text', text, status: 'pending', created_at: new Date().toISOString(), reply_to: replyTo?.wa_message_id || '', sender: currentUser().name };
  WA.msgs.push(temp); waRenderThread(true);
  try {
    const r = await api.waReplyTo(id, text, replyTo?.wa_message_id);
    const i = WA.msgs.indexOf(temp);
    if (r.message) {
      const already = WA.msgs.findIndex(m => m.id === r.message.id);
      if (already >= 0) WA.msgs.splice(i, 1); else WA.msgs[i] = r.message;
    } else temp.status = 'sent';
  } catch (e) {
    temp.status = 'failed'; temp.error = { detail: e.message };
    if (/window closed/i.test(e.message)) { const l = WA.byId[id]; if (l) l.last_inbound_at = new Date(Date.now() - WA_WINDOW_MS - 1000).toISOString(); waRenderWindow(); }
    showAdminToast('⚠ ' + e.message, 'error');
  }
  if (WA.active === id) waRenderThread(true);
}

const WA_ACCEPT = {
  image: 'image/jpeg,image/png,image/webp',
  document: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv',
  video: 'video/*',
  audio: 'audio/*,.mp3,.m4a,.aac,.ogg,.opus,.amr',
};
function waAttToggle() {
  if (document.getElementById('wa-input').disabled) { showAdminToast('24h window is closed — use a 📋 template', 'error'); return; }
  document.getElementById('wa-att-pay').style.display = waIsAdmin() ? '' : 'none';
  document.getElementById('wa-att-inv').style.display = waIsAdmin() || (currentUser().permissions || []).includes('bookings') ? '' : 'none';
  document.getElementById('wa-qr-pop')?.classList.remove('on');
  document.getElementById('wa-att-pop').classList.toggle('on');
}
async function waSendInvoice(bookingId) {
  const l = WA.byId[WA.active]; if (!l) return;
  if (document.getElementById('wa-input').disabled) { showAdminToast('24h window is closed — the guest has to message first', 'error'); return; }
  if (!confirm(`Send the invoice PDF to ${l.name || '+' + l.phone} on WhatsApp?`)) return;
  showAdminToast('Making invoice PDF…', 'success');
  try {
    const r = await api.waSendInvoice(l.id, bookingId);
    if (r.message && WA.active === l.id && !WA.msgs.some(m => m.id === r.message.id)) { WA.msgs.push(r.message); waRenderThread(true); }
    showAdminToast('🧾 Invoice sent', 'success');
  } catch (e) { showAdminToast('Invoice not sent: ' + e.message, 'error'); }
}
// 📎 → Invoice: pick one of this number's bookings.
async function waPickInvoice() {
  waAttClose();
  const l = WA.byId[WA.active]; if (!l) return;
  let rows;
  try { rows = (WA.bk[l.id] && WA.bk[l.id].length ? WA.bk[l.id] : await api.waLeadBookings(l.id)).filter(b => b.status !== 'cancelled'); }
  catch (e) { showAdminToast(e.message, 'error'); return; }
  if (!rows.length) { showAdminToast('No booking found with this phone number', 'error'); return; }
  if (rows.length === 1) return waSendInvoice(rows[0].id);
  const f = d => new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' });
  const pick = prompt('Which booking?\n' + rows.map((b, i) => `${i + 1}. ${b.property || 'Villa'} · ${f(b.checkin)} → ${f(b.checkout)}`).join('\n'), '1');
  const b = rows[Number(pick) - 1];
  if (b) waSendInvoice(b.id);
}
function waAttClose() { document.getElementById('wa-att-pop')?.classList.remove('on'); }
document.addEventListener('click', e => { if (!e.target.closest('#wa-att-pop') && !e.target.closest('[onclick="waAttToggle()"]')) waAttClose(); });
function waPickFile(kind) {
  waAttClose();
  const inp = document.getElementById('wa-media-input');
  inp.accept = WA_ACCEPT[kind] || ''; inp.multiple = kind === 'image'; inp.click();
}
function waFilesPicked(inp) {
  const files = [...inp.files];
  if (files.length > 1) { waPhOpen(files); inp.value = ''; }
  else waSendFile(files[0]);
}

// WhatsApp takes JPG/PNG up to 5 MB: those go out untouched. Bigger ones (and
// WebP) become the sharpest JPG that fits. If the browser can't read the file,
// send it as it is.
const WA_IMG_MAX = 5 * 1024 * 1024;
const WA_IMG_STEPS = [[4096, 0.92], [4096, 0.85], [3200, 0.88], [2560, 0.86], [2048, 0.82]];
async function waPrepImage(file) {
  if (!/^image\//.test(file.type) || (/^image\/(jpeg|png)$/.test(file.type) && file.size <= WA_IMG_MAX)) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement('canvas');
    let blob = null, side = 0;
    for (const [max, q] of WA_IMG_STEPS) {
      if (side !== max) {
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k); side = max;
        const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
        x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      }
      blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
      if (blob && blob.size <= WA_IMG_MAX) break;
    }
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch { return file; } finally { URL.revokeObjectURL(url); }
}

// ── Several photos at once ──────────────────────────────
// WhatsApp has no album in its API: every photo is its own message, sent one
// after the other so they arrive in order.
const WA_MAX_PHOTOS = 30;
const WA_SLOW_WAITS = [10e3, 30e3, 60e3];
let waPh = null;  // picked, not sent yet
const waSleep = ms => new Promise(r => setTimeout(r, ms));
const waTooFast = e => e?.status === 429 || String(e?.data?.code || e?.code || '') === '429' || /131056|rate limit|too many/i.test([e?.message, e?.detail, e?.title, e?.code, e?.data?.code].join(' '));

function waPhOpen(files) {
  if (!WA.active) return;
  if (document.getElementById('wa-input').disabled) { showAdminToast('24-hour window is closed. Send a template instead.', 'error'); return; }
  if (WA.batch && !WA.batch.done) { showAdminToast('Photos are still being sent. Wait for them to finish.', 'error'); return; }
  const extra = files.length - WA_MAX_PHOTOS;
  waPh = { id: WA.active, items: files.slice(0, WA_MAX_PHOTOS).map(file => ({ file, thumb: URL.createObjectURL(file), state: 'wait' })) };
  const note = document.getElementById('wph-note');
  note.style.display = extra > 0 ? '' : 'none';
  note.textContent = `You picked ${files.length}. Only the first ${WA_MAX_PHOTOS} are added.`;
  document.getElementById('wph-cap').value = document.getElementById('wa-input').value.trim();
  waPhRender(); showModal('wa-ph-modal');
}
function waPhRender() {
  const n = waPh.items.length;
  document.getElementById('wph-title').textContent = `Send photos to ${waName(WA.byId[waPh.id] || {})}`;
  document.getElementById('wph-grid').innerHTML = waPh.items.map((it, i) => `<div><img src="${it.thumb}" alt=""><span>${i + 1}</span><button title="Remove" aria-label="Remove photo ${i + 1}" onclick="waPhRemove(${i})">✕</button></div>`).join('');
  document.getElementById('wph-send').textContent = `Send ${n} photo${n === 1 ? '' : 's'}`;
}
function waPhRemove(i) {
  URL.revokeObjectURL(waPh.items[i].thumb); waPh.items.splice(i, 1);
  if (waPh.items.length) waPhRender(); else waPhClose();
}
function waPhClose() {
  waPh?.items.forEach(it => URL.revokeObjectURL(it.thumb));
  waPh = null; closeModal('wa-ph-modal');
}
function waPhSend() {
  if (!waPh?.items.length) return;
  const input = document.getElementById('wa-input'), mine = WA.active === waPh.id;
  waPh.items[0].caption = document.getElementById('wph-cap').value.trim();
  if (mine) {
    waPh.items[0].reply_to = WA.replyTo?.wa_message_id || '';
    WA.replyTo = null; waRenderReplying(); input.value = ''; waInputChange(input);
  }
  WA.batch = { id: waPh.id, name: waName(WA.byId[waPh.id] || {}), items: waPh.items };
  waPhClose(); waBatchRun();
}

async function waBatchRun() {
  const b = WA.batch, todo = b.items.filter(it => it.state !== 'sent');
  todo.forEach(it => { it.state = 'wait'; });
  b.done = false; b.stop = false; b.note = '';
  waBatchBar();
  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  // Uploads run a little ahead of the sending, so there is no gap between photos.
  const upload = it => (it.up ||= waPrepImage(it.file).then(f => api.waUpload(f)).catch(async e => {
    if (e.status && e.status < 500 && e.status !== 429) throw e;
    await waSleep(4000);
    return waPrepImage(it.file).then(f => api.waUpload(f));
  }));
  for (let i = 0; i < todo.length && !b.stop; i++) {
    const it = todo[i];
    todo.slice(i, i + 3).forEach(x => upload(x).catch(() => {}));
    it.state = 'sending'; waBatchBar();
    try {
      const up = await upload(it);
      await waBatchSend(b, it, up);
      it.state = 'sent';
    } catch (e) {
      it.state = 'failed'; it.err = e.message;
      if (!it.sentUp) it.up = null;
      if (e.data?.code === 'window_closed' || e.status === 401 || e.status === 404) b.stop = true;
    }
    waBatchBar();
  }
  todo.forEach(it => { if (it.state === 'wait') { it.state = 'failed'; it.err = 'Stopped'; } });
  b.done = true; lock?.release?.().catch(() => {});
  const bad = b.items.filter(it => it.state === 'failed').length;
  waBatchBar();
  showAdminToast(bad ? `${b.items.length - bad} of ${b.items.length} photos sent` : `✓ ${b.items.length} photos sent to ${b.name}`, bad ? 'error' : 'success');
  if (!bad) setTimeout(() => { if (WA.batch === b && b.done) { WA.batch = null; waBatchBar(); } }, 4000);
}

async function waBatchSend(b, it, up) {
  it.sentUp = up;
  for (let n = 0; ; n++) {
    try {
      const r = await api.waSendMedia(b.id, up.url, it.caption || '', up.media_type, { filename: up.filename, mime: up.mime, reply_to: it.reply_to || '', retry_of: it.failedId });
      waDropMsg(it.failedId); it.failedId = null; it.msgId = r.message?.id;
      if (r.message && WA.active === b.id && !WA.msgs.some(m => m.id === r.message.id)) { WA.msgs.push(r.message); waRenderThread(true); }
      return;
    } catch (e) {
      if (e.data?.message?.id) { waDropMsg(it.failedId); it.failedId = e.data.message.id; }
      if (!waTooFast(e) || n >= WA_SLOW_WAITS.length || b.stop) throw e;
      b.note = 'WhatsApp asked to slow down, waiting…'; waBatchBar();
      await waSleep(WA_SLOW_WAITS[n]);
      b.note = '';
    }
  }
}
function waDropMsg(id) {
  const i = id ? WA.msgs.findIndex(m => m.id === id) : -1;
  if (i >= 0) { WA.msgs.splice(i, 1); waRenderThread(); }
}
function waBatchStop() { if (WA.batch) { WA.batch.stop = true; WA.batch.note = 'Stopping…'; waBatchBar(); } }
function waBatchHide() { WA.batch = null; waBatchBar(); }
function waBatchBar() {
  const box = document.getElementById('wa-batch'), b = WA.batch;
  if (!box) return;
  box.classList.toggle('on', !!b);
  if (!b) { box.innerHTML = ''; return; }
  const n = b.items.length, sent = b.items.filter(it => it.state === 'sent').length, bad = b.items.filter(it => it.state === 'failed').length;
  const to = WA.active === b.id ? '' : ` to ${esc(b.name)}`;
  box.classList.toggle('bad', !!(b.done && bad));
  const why = [...new Set(b.items.filter(it => it.state === 'failed').map(it => it.err))][0];
  box.innerHTML = b.done
    ? (bad ? `<span>⚠ ${sent} of ${n} photos sent${to}, ${bad} not sent${why ? ` (${esc(why)})` : ''}</span><button class="btn btn-primary btn-sm" onclick="waBatchRun()">Send ${bad} again</button><button class="wa-ibtn" aria-label="Close" onclick="waBatchHide()">✕</button>`
      : `<span>✓ ${n} photos sent${to}</span>`)
    : `<span>🖼 ${sent} of ${n} photos sent${to}${b.note ? ` · ${esc(b.note)}` : ''}</span><button class="btn btn-outline btn-sm" onclick="waBatchStop()">Stop</button><i><b style="width:${Math.round(sent / n * 100)}%"></b></i>`;
}
window.addEventListener('beforeunload', e => { if (WA.batch && !WA.batch.done) { e.preventDefault(); e.returnValue = ''; } });

// "Send again" on a photo, video, audio or document that was not delivered.
async function waResend(msgId) {
  const m = WA.msgs.find(x => x.id === msgId), id = WA.active;
  if (!m || m._busy) return;
  if (document.getElementById('wa-input')?.disabled) { showAdminToast('24-hour window is closed. Send a template instead.', 'error'); return; }
  m._busy = true; waRenderThread();
  await waResendMedia(id, m);
  m._busy = false;
  if (WA.active === id) waRenderThread();
}
async function waResendMedia(leadId, m) {
  try {
    const r = await api.waSendMedia(leadId, m.media_url, m.text || '', m.media_type || m.type, { filename: m.media_filename, mime: m.media_mime, reply_to: m.reply_to || '', retry_of: m.id });
    const it = WA.batch?.items.find(x => x.failedId === m.id || x.msgId === m.id);
    if (it) { it.state = 'sent'; it.failedId = null; it.msgId = r.message?.id; if (WA.batch.done && WA.batch.items.every(x => x.state === 'sent')) WA.batch = null; waBatchBar(); }
    waDropMsg(m.id);
    if (r.message && WA.active === leadId && !WA.msgs.some(x => x.id === r.message.id)) { WA.msgs.push(r.message); waRenderThread(true); }
  } catch (e) {
    // The new attempt logs its own failure and replaces the old row.
    const nm = e.data?.message;
    if (nm?.id) {
      const it = WA.batch?.items.find(x => x.failedId === m.id || x.msgId === m.id);
      if (it) { it.failedId = nm.id; it.state = 'failed'; it.err = e.message; waBatchBar(); }
      waDropMsg(m.id);
      if (WA.active === leadId && !WA.msgs.some(x => x.id === nm.id)) { WA.msgs.push(nm); waRenderThread(); }
    }
    showAdminToast('Not sent: ' + e.message, 'error');
  }
}
// Captions go with photos/videos/documents; WhatsApp drops them on audio.
async function waSendFile(file) {
  const fileInput = document.getElementById('wa-media-input');
  if (!file || !WA.active) return;
  const id = WA.active, input = document.getElementById('wa-input');
  const caption = input.value.trim();
  const replyTo = WA.replyTo?.wa_message_id || '';
  WA.replyTo = null; waRenderReplying();
  const temp = { id: 'tmp' + Date.now(), _local: true, reply_to: replyTo, direction: 'outbound', kind: 'chat', type: 'text', text: `📎 ${file.name} — uploading…`, status: 'pending', created_at: new Date().toISOString(), sender: currentUser().name };
  WA.msgs.push(temp); waRenderThread(true);
  const drop = () => { const i = WA.msgs.indexOf(temp); if (i >= 0) WA.msgs.splice(i, 1); };
  try {
    const up = await api.waUpload(await waPrepImage(file));
    temp.text = `📎 ${file.name} — sending…`; if (WA.active === id) waRenderThread(true);
    const r = await api.waSendMedia(id, up.url, up.media_type === 'audio' ? '' : caption, up.media_type, { filename: up.filename, mime: up.mime, reply_to: replyTo });
    if (caption && up.media_type !== 'audio' && input.value.trim() === caption) { input.value = ''; waInputChange(input); }
    drop();
    if (r.message && !WA.msgs.some(m => m.id === r.message.id)) WA.msgs.push(r.message);
  } catch (e) {
    temp.status = 'failed'; temp.text = `📎 ${file.name}`; temp.error = { detail: e.message };
    showAdminToast('Not sent: ' + e.message, 'error');
  } finally {
    fileInput.value = '';
    if (WA.active === id) waRenderThread(true);
  }
}

// ── details pane ────────────────────────────────────────
function waOpenDetails() {
  document.getElementById('wa-detail').classList.add('open');
  document.getElementById('wa-dp-backdrop').classList.add('open');
}
function waCloseDetails() {
  document.getElementById('wa-detail')?.classList.remove('open');
  document.getElementById('wa-dp-backdrop')?.classList.remove('open');
}

function waNextAction(l) {
  const now = Date.now();
  const left = waWindowLeft(l);
  if (l.status === 'converted') return 'Booking won 🎉 Ask for a Google review after checkout.';
  if (l.status === 'lost') return 'Marked lost. If they write again it re-opens automatically.';
  if (waNeeds(l)) {
    const w = now - waT(l.awaiting_since);
    return `Guest is waiting ${waDur(w)} — reply now. ${w > 3600e3 ? 'Leads go cold fast after the first hour.' : 'Fast replies convert best.'}`;
  }
  if (left !== null && left > 0 && left < 3 * 3600e3) return `Free window closes in ${waDur(left)} — send your offer or a question now, else you'll need a template.`;
  if (waFuDue(l)) return 'Follow-up is due — check in with them.';
  if (!(l.signals?.dates || l.travel_date)) return 'No dates yet — ask for travel dates & group size (/dates).';
  if (!l.guests) return 'Ask how many guests are coming to suggest the right villa.';
  if (l.status !== 'quoted' && (l.signals?.price || l.temp === 'hot')) return 'They care about price — share 2-3 villa options with a clear quote, then mark Quoted.';
  if (l.status === 'quoted' && l.last_direction === 'outbound' && now - waT(l.last_msg_at) > 864e5) return `Quote sent ${waDur(now - waT(l.last_msg_at))} ago with no reply — follow up (a small weekday discount often helps).`;
  if (l.status === 'quoted') return 'Quote is out — set a follow-up so it doesn\'t slip.';
  return 'Keep the conversation going — share photos/reels of the villa.';
}

function waRenderDetails() {
  const box = document.getElementById('wa-detail');
  const l = WA.byId[WA.active];
  if (!box) return;
  if (!l) { box.innerHTML = `<div class="wa-empty">Select a chat to see ${waIsGuests() ? 'guest' : 'lead'} details</div>`; return; }
  if (waLineOf(l) === 'guests') return waRenderGuestDetails(box, l);
  const t = WA_TEMP[l.temp] || WA_TEMP.cold;
  const score = l.temp === 'won' ? 100 : l.temp === 'lost' ? 0 : (l.score || 0);
  const steps = ['new', 'contacted', 'quoted', 'converted'];
  const curIdx = steps.indexOf(l.status || 'new');
  const fuDue = waFuDue(l);
  const d = v => (v ? new Date(v) : null);
  const dateVal = v => (d(v) ? d(v).toISOString().slice(0, 10) : '');
  const fuVal = v => { if (!v) return ''; const x = new Date(v); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
  const firstReply = l.first_reply_at && l.first_inbound_at ? waDur(waT(l.first_reply_at) - waT(l.first_inbound_at)) : '—';
  box.innerHTML = `<div class="wa-dp">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <div style="font-weight:800;font-size:14px">Lead details</div>
      <button class="wa-ibtn wa-dp-close" onclick="waCloseDetails()">✕</button>
    </div>
    ${l.assign_missed?.length ? `<div class="wa-missed">↪ No reply in time from ${esc([...new Set(l.assign_missed.map(m => m.name))].join(', '))}${l.assigned_to ? `. Now with ${esc(l.assigned_to)}` : ''}</div>` : ''}
    ${waCrmBox(l)}
    ${typeof waAiDetailsBox === 'function' ? waAiDetailsBox(l) : ''}
    ${typeof waQuoteBox === 'function' ? waQuoteBox(l) : ''}${typeof waPayBox === 'function' ? waPayBox(l) : ''}
    <div class="wa-sec">
      <div class="wa-score">
        <div class="wa-ring" style="background:conic-gradient(${t.color} ${score * 3.6}deg,#f1f1f1 0)"><b>${score}</b></div>
        <div><div class="lbl" style="color:${t.color}">${t.icon} ${t.label}</div><div class="sub">Chance to book, from chat signals</div></div>
      </div>
      <div class="wa-reasons">${(l.reasons || []).map(r => `<span>${esc(r)}</span>`).join('') || '<span>No signals yet</span>'}</div>
      <div class="wa-nba"><small>👉 Next best action</small>${esc(waNextAction(l))}</div>
    </div>
    <div class="wa-sec">
      <h4>Pipeline</h4>
      <div class="wa-steps">${steps.map((s, i) => `<button class="${l.status === 'lost' ? '' : i < curIdx ? 'done' : i === curIdx ? 'cur' : ''}" onclick="waUpdate({status:'${s}'})">${WA_STAGES[s].label}</button>`).join('')}</div>
      <div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center">
        <span style="font-size:12px;color:var(--gray-500)">${l.status === 'lost' ? '❌ Lost' + (l.lost_reason ? ': ' + esc(l.lost_reason) : '') : ''}</span>
        <button class="wa-chip" onclick="WA.lostOpen=!WA.lostOpen;waRenderDetails()">${l.status === 'lost' ? 'Change reason' : 'Mark lost'}</button>
      </div>
      ${WA.lostOpen ? `<div class="wa-lost-row">${WA_LOST_REASONS.map(r => `<button class="${l.lost_reason === r ? 'sel' : ''}" onclick="WA.lostOpen=false;waUpdate({status:'lost',lost_reason:'${r}'})">${r}</button>`).join('')}</div>` : ''}
    </div>
    <div class="wa-sec">
      <h4>Trip <span class="wa-saved" id="wa-saved-trip">Saved ✓</span></h4>
      <div class="wa-grid2">
        <div class="wa-field"><label>Travel date</label><input type="date" value="${dateVal(l.travel_date)}" onchange="waUpdate({travel_date:this.value,trip_text:''},'trip')"></div>
        <div class="wa-field"><label>Guests</label><input type="number" min="1" value="${l.guests || ''}" placeholder="e.g. 12" onchange="waUpdate({guests:this.value},'trip')"></div>
        <div class="wa-field"><label>Budget (₹)</label><input type="number" min="0" step="500" value="${l.budget || ''}" placeholder="—" onchange="waUpdate({budget:this.value},'trip')"></div>
        ${waIsAdmin() ? `<div class="wa-field"><label>Quote (₹)</label><input type="number" min="0" step="500" value="${l.quote_amount || ''}" placeholder="—" onchange="waUpdate({quote_amount:this.value},'trip')"></div>` : ''}
      </div>
      ${l.trip_text ? `<div style="font-size:11px;color:var(--gray-400);margin-top:4px">Guest wrote: “${esc(l.trip_text)}”</div>` : ''}
    </div>
    ${typeof waSourceBox === 'function' ? waSourceBox(l) : ''}
    <div class="wa-sec">
      <h4>Follow-up</h4>
      ${l.follow_up_at ? `<div class="wa-fu-state ${fuDue ? 'due' : 'later'}"><span>${fuDue ? '⏰ Due ' + waDur(Date.now() - waT(l.follow_up_at)) + ' ago' : '⏰ ' + new Date(l.follow_up_at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span><a onclick="waUpdate({follow_up_at:null,follow_up_note:''})">${fuDue ? 'Done ✓' : 'Clear'}</a></div>` : ''}
      <div class="wa-fu-btns">
        <button onclick="waFollowUp(1)">+1 hour</button><button onclick="waFollowUp('tom')">Tomorrow 10 AM</button>
        <button onclick="waFollowUp(72)">In 3 days</button><button onclick="waFollowUp(168)">Next week</button>
      </div>
      <div class="wa-field"><input type="datetime-local" value="${fuVal(l.follow_up_at)}" onchange="waUpdate({follow_up_at:this.value?new Date(this.value).toISOString():null})"></div>
      <div class="wa-field"><input placeholder="What to follow up on…" value="${esc(l.follow_up_note || '')}" onchange="waUpdate({follow_up_note:this.value})"></div>
    </div>
    <div class="wa-sec">
      <h4>Private notes <span class="wa-saved" id="wa-saved-notes">Saved ✓</span></h4>
      <div class="wa-field"><textarea rows="4" placeholder="Only your team sees this…" onchange="waUpdate({notes:this.value},'notes')">${esc(l.notes || '')}</textarea></div>
    </div>
    <div class="wa-sec">
      <h4>Activity</h4>
      <div class="wa-stats">
        <div><b>${l.first_inbound_at ? waListTime(l.first_inbound_at) : '—'}</b><span>First message</span></div>
        <div><b>${firstReply}</b><span>Our first reply</span></div>
        <div><b>${l.msgs_in || 0}</b><span>Messages from guest</span></div>
        <div><b>${l.msgs_out || 0}</b><span>Our replies</span></div>
      </div>
      <div class="wa-field" style="margin-top:10px"><label>Name</label><input value="${esc(l.name || '')}" placeholder="Guest name" onchange="waUpdate({name:this.value})"></div>
    </div>
  </div>`;
}

// ── guest chat details (notification number) ────────────
const WA_BK_STATUS = { pending: ['Pending', '#d97706'], confirmed: ['Confirmed', '#16a34a'], checked_in: ['Checked in', '#2563eb'], checked_out: ['Checked out', '#6b7280'], cancelled: ['Cancelled', '#dc2626'] };
// CRM summary for this number (Contacts page). Cached per phone; refetched on reload.
function waCrmBox(l) {
  WA.crm = WA.crm || {};
  const k = String(l.phone || '').replace(/\D/g, '').slice(-10);
  if (k.length < 10) return '';
  const r = WA.crm[k];
  if (r === undefined) {
    WA.crm[k] = null;
    api.crmLookup(l.phone).then(x => { WA.crm[k] = x; }).catch(() => { WA.crm[k] = { contact: null }; })
      .finally(() => { if (WA.active === l.id) waRenderDetails(); });
    return '';
  }
  const c = r?.contact;
  if (!c || (!c.bookings && !c.tags.length && !(c.lines || []).includes(waLineOf(l) === 'guests' ? 'leads' : 'guests'))) {
    return r?.can_open ? `<div class="wa-crm"><a onclick="crmOpenFromInbox('${k}')">📇 Open contact profile →</a></div>` : '';
  }
  const bits = [];
  if (c.stays >= 2) bits.push(`🔁 Repeat guest · ${c.stays} stays`);
  else if (c.stays === 1) bits.push('🏡 Stayed once');
  else if (c.bookings) bits.push(`📋 ${c.bookings} booking${c.bookings > 1 ? 's' : ''}`);
  if (c.spent) bits.push(waINR(c.spent));
  const chips = [
    c.next_stay ? `<span class="crm-chip up">📅 Next ${new Date(c.next_stay + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>` : '',
    c.last_stay ? `<span class="crm-chip stay">Last ${new Date(c.last_stay + 'T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}</span>` : '',
    ...c.tags.slice(0, 4).map(t => `<span class="crm-chip tag">${esc(t)}</span>`),
    c.no_promo ? '<span class="crm-chip nopromo">🚫 No promos</span>' : '',
  ].join('');
  return `<div class="wa-crm">${bits.length ? `<b>${bits.join(' · ')}</b>` : ''}${c.fav_property ? `<span>❤️ ${esc(c.fav_property)}</span>` : ''}${chips ? `<div class="crm-chips">${chips}</div>` : ''}${r.can_open ? `<a onclick="crmOpenFromInbox('${k}')">📇 Full profile →</a>` : ''}</div>`;
}

function waRenderGuestDetails(box, l) {
  const bk = WA.bk[l.id];
  if (bk === undefined) {
    WA.bk[l.id] = null;
    api.waLeadBookings(l.id).then(r => { WA.bk[l.id] = r; }).catch(() => { WA.bk[l.id] = []; })
      .finally(() => { if (WA.active === l.id) waRenderDetails(); });
  }
  const fmt = d => (d ? new Date(d + (String(d).length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—');
  const today = new Date().toISOString().slice(0, 10);
  const card = b => {
    const [lbl, col] = WA_BK_STATUS[b.status] || [b.status, '#6b7280'];
    const live = b.status !== 'cancelled' && b.checkout >= today;
    const money = b.total_amount != null
      ? `<div class="bk-money">Total ${waINR(b.total_amount)}${b.balance_amount ? ` · ${b.balance_paid ? '✅ Balance paid' : `<b style="color:#dc2626">Balance due ${waINR(b.balance_amount)}</b>`}` : ''}</div>` : '';
    return `<div class="wa-bk${live ? ' live' : ''}">
      <div class="bk-top"><b>${b.booking_no ? 'SD-' + String(b.booking_no).padStart(4, '0') : 'Booking'}</b><span style="color:${col}">● ${esc(lbl)}</span></div>
      <div class="bk-prop">🏡 ${esc(b.property || 'Property')}</div>
      <div class="bk-dates">📅 ${fmt(b.checkin)} → ${fmt(b.checkout)} · ${b.nights || '?'}N · 👥 ${b.guests || '?'}${b.platform && b.platform !== 'direct' ? ' · ' + esc(b.platform.replace('_', '.')) : ''}</div>
      ${money}${b.total_amount != null && b.status !== 'cancelled' ? `<button class="wa-bk-inv" onclick="waSendInvoice('${b.id}')">🧾 Send invoice PDF</button>` : ''}</div>`;
  };
  box.innerHTML = `<div class="wa-dp">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <div style="font-weight:800;font-size:14px">Guest details</div>
      <button class="wa-ibtn wa-dp-close" onclick="waCloseDetails()">✕</button>
    </div>
    ${waCrmBox(l)}
    ${typeof waAiDetailsBox === 'function' ? waAiDetailsBox(l) : ''}
    ${typeof waQuoteBox === 'function' ? waQuoteBox(l) : ''}${typeof waPayBox === 'function' ? waPayBox(l) : ''}
    <div class="wa-sec">
      <h4>Bookings</h4>
      ${bk == null ? '<div class="wa-empty" style="padding:10px">Loading…</div>'
        : bk.length ? bk.map(card).join('')
        : '<div style="font-size:12px;color:var(--gray-400)">No booking found for this number. They may have booked with a different phone.</div>'}
    </div>
    <div class="wa-sec">
      <h4>Follow-up</h4>
      ${l.follow_up_at ? `<div class="wa-fu-state ${waFuDue(l) ? 'due' : 'later'}"><span>⏰ ${waFuDue(l) ? 'Due now' : new Date(l.follow_up_at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span><a onclick="waUpdate({follow_up_at:null,follow_up_note:''})">${waFuDue(l) ? 'Done ✓' : 'Clear'}</a></div>` : ''}
      <div class="wa-fu-btns"><button onclick="waFollowUp(1)">+1 hour</button><button onclick="waFollowUp('tom')">Tomorrow 10 AM</button></div>
      <div class="wa-field"><input placeholder="What to follow up on…" value="${esc(l.follow_up_note || '')}" onchange="waUpdate({follow_up_note:this.value})"></div>
    </div>
    <div class="wa-sec">
      <h4>Private notes <span class="wa-saved" id="wa-saved-notes">Saved ✓</span></h4>
      <div class="wa-field"><textarea rows="4" placeholder="Only your team sees this…" onchange="waUpdate({notes:this.value},'notes')">${esc(l.notes || '')}</textarea></div>
    </div>
    <div class="wa-sec">
      <div class="wa-stats">
        <div><b>${l.msgs_in || 0}</b><span>Messages from guest</span></div>
        <div><b>${l.msgs_out || 0}</b><span>Our replies</span></div>
      </div>
      <div class="wa-field" style="margin-top:10px"><label>Name</label><input value="${esc(l.name || '')}" placeholder="Guest name" onchange="waUpdate({name:this.value})"></div>
    </div>
  </div>`;
}

// ── sent log (admin): every notification the system sent ─
const WA_ST_ICON = { pending: '🕓', sent: '✓', delivered: '✓✓', read: '🔵✓✓', failed: '❌' };
async function waLoadFailed7() {
  if (!waIsAdmin()) return;
  try {
    const rows = await api.waNotifications('failed');
    WA.failed7 = rows.filter(r => Date.now() - waT(r.created_at) < 7 * 864e5).length;
    if (waIsGuests()) waRenderInsights();
  } catch { /* leave as — */ }
}
async function waOpenSentLog(filter) {
  WA.logFilter = filter || '';
  showModal('wa-log-modal');
  const chips = document.getElementById('wa-log-chips');
  chips.innerHTML = [['', 'All'], ['failed', '❌ Failed'], ['delivered', '✓✓ Delivered'], ['read', '🔵 Read']]
    .map(([k, lbl]) => `<button class="wa-chip${WA.logFilter === k ? ' sel' : ''}" onclick="waOpenSentLog('${k}')">${lbl}</button>`).join('');
  const list = document.getElementById('wa-log-list');
  list.innerHTML = '<div class="wa-empty">Loading…</div>';
  try {
    const rows = await api.waNotifications(WA.logFilter);
    const name = r => { const l = r.lead_id && WA.byId[r.lead_id]; return l ? esc(waName(l)) + ' · ' : ''; };
    list.innerHTML = rows.length ? rows.map(r => `<div class="wa-log-row${r.status === 'failed' ? ' failed' : ''}">
      <div class="c"><b>${name(r)}${waPhoneFmt(r.to_phone)}</b>
        <div>${esc(r.template_name ? '📋 ' + r.template_name : (r.text || '').slice(0, 120))}</div>
        ${r.status === 'failed' && r.error ? `<div class="err">⚠ ${esc(r.error.detail || r.error.title || r.error.code || 'Failed')}</div>` : ''}</div>
      <div class="s"><span>${WA_ST_ICON[r.status] || ''} ${esc(r.status)}</span><small>${new Date(r.created_at).toDateString() === new Date().toDateString() ? waClock(r.created_at) : waListTime(r.created_at) + ' ' + waClock(r.created_at)}</small></div>
    </div>`).join('') : '<div class="wa-empty">Nothing here 🎉</div>';
  } catch (e) { list.innerHTML = `<div class="wa-empty" style="color:#dc2626">${esc(e.message)}</div>`; }
}

async function waUpdate(body, savedKey) {
  const id = WA.active;
  if (!id) return;
  try {
    const l = await api.waUpdateLead(id, body);
    waUpsertLead(l);
    waRenderAll();
    if (savedKey) { const el = document.getElementById('wa-saved-' + savedKey); if (el) { el.classList.add('on'); setTimeout(() => el.classList.remove('on'), 1500); } }
    if (body.status === 'converted') showAdminToast('🎉 Marked converted!', 'success');
  } catch (e) {
    showAdminToast('Not saved: ' + e.message, 'error');
  }
}

function waFollowUp(h) {
  let t;
  if (h === 'tom') { t = new Date(); t.setDate(t.getDate() + 1); t.setHours(10, 0, 0, 0); }
  else t = new Date(Date.now() + h * 3600e3);
  waUpdate({ follow_up_at: t.toISOString() });
  showAdminToast('⏰ Follow-up set — you\'ll get a reminder', 'success');
}

async function waAssign(userId) {
  try {
    const l = await api.waAssignUser(WA.active, userId || '');
    waUpsertLead(l); waRenderAll();
    showAdminToast(userId ? `Assigned to ${l.assigned_to}` : 'Unassigned', 'success');
  } catch (e) { showAdminToast(e.message, 'error'); }
}

// ── templates ───────────────────────────────────────────
async function waOpenTemplate() {
  if (!WA.active) return;
  showModal('wa-template-modal');
  const sel = document.getElementById('wat-select');
  document.getElementById('wat-name').value = '';
  document.getElementById('wat-params').value = '';
  document.getElementById('wat-vars').innerHTML = '';
  document.getElementById('wat-preview').innerHTML = '';
  // Templates belong to one number, so the list depends on which line this chat is on.
  const line = waLineOf(WA.byId[WA.active] || {});
  WA.tplByLine = WA.tplByLine || {};
  if (!WA.tplByLine[line]) {
    sel.innerHTML = '<option>Loading templates…</option>';
    try {
      const r = await api.waTemplates(line);
      WA.tplByLine[line] = (r.templates || []).filter(t => !t.status || /approved/i.test(t.status));
    } catch { WA.tplByLine[line] = []; }
  }
  WA.templates = WA.tplByLine[line];
  sel.innerHTML = '<option value="">— Pick an approved template —</option>' + WA.templates.map((t, i) => `<option value="${i}">${esc(t.name)} (${esc(t.language || 'en')})</option>`).join('') + '<option value="manual">✏️ Type template name manually</option>';
  document.getElementById('wat-manual').style.display = WA.templates.length ? 'none' : 'block';
  if (!WA.templates.length) sel.value = 'manual';
}

function waTplBody(t) {
  if (!t) return '';
  if (typeof t.body === 'string') return t.body;
  const c = (t.components || []).find(x => x.type === 'BODY');
  return c ? c.text : '';
}

function waPickTemplate(v) {
  const manual = v === 'manual';
  document.getElementById('wat-manual').style.display = manual ? 'block' : 'none';
  const varsBox = document.getElementById('wat-vars');
  const prev = document.getElementById('wat-preview');
  if (manual || v === '') { varsBox.innerHTML = ''; prev.innerHTML = ''; return; }
  const t = WA.templates[+v];
  const body = waTplBody(t);
  const n = Math.max(0, ...[...body.matchAll(/\{\{(\d+)\}\}/g)].map(m => +m[1]));
  const l = WA.byId[WA.active] || {};
  varsBox.innerHTML = Array.from({ length: n }, (_, i) => `<div class="form-grp"><label class="form-lbl">{{${i + 1}}}</label><input class="form-ctrl wat-var" oninput="waTplPreview()" value="${i === 0 ? esc(waFirst(l)) : ''}"/></div>`).join('');
  document.getElementById('wat-lang').value = t.language || 'en';
  waTplPreview();
}

function waTplPreview() {
  const v = document.getElementById('wat-select').value;
  const t = WA.templates?.[+v];
  if (!t) return;
  const vals = [...document.querySelectorAll('.wat-var')].map(i => i.value);
  const text = waTplBody(t).replace(/\{\{(\d+)\}\}/g, (_, n) => vals[n - 1] || `{{${n}}}`);
  document.getElementById('wat-preview').innerHTML = `<div class="wa-tpl-preview"><div class="wa-msg out"><span class="txt">${esc(text)}</span></div></div>`;
}

async function submitWaTemplate() {
  const v = document.getElementById('wat-select').value;
  let name, params;
  if (v === 'manual' || v === '') {
    name = document.getElementById('wat-name').value.trim();
    params = document.getElementById('wat-params').value.split('\n').map(s => s.trim());
  } else {
    name = WA.templates[+v].name;
    params = [...document.querySelectorAll('.wat-var')].map(i => i.value.trim());
    if (params.some(p => !p)) { alert('Fill every variable'); return; }
  }
  if (!name) { alert('Pick or type a template'); return; }
  const lang = document.getElementById('wat-lang').value.trim() || 'en';
  try {
    const r = await api.waSendTemplate(WA.active, name, lang, params);
    closeModal('wa-template-modal');
    if (r.message && !WA.msgs.some(m => m.id === r.message.id)) { WA.msgs.push(r.message); waRenderThread(true); }
    showAdminToast('Template sent ✓', 'success');
  } catch (e) { alert('Template not sent: ' + e.message); }
}

// ── quick replies manager ───────────────────────────────
async function waOpenQuickReplies() {
  document.getElementById('wa-qr-pop')?.classList.remove('on');
  showModal('wa-qr-modal');
  try { WA.qr = await api.waQuickReplies(); } catch { /* keep cache */ }
  waRenderQrManager();
}
function waRenderQrManager() {
  const admin = waIsAdmin();
  document.getElementById('wa-qr-form').style.display = admin ? 'block' : 'none';
  document.getElementById('wa-qr-list').innerHTML = WA.qr.map(q => `<div class="wa-qr-row"><div class="c"><b>/${esc(q.shortcut)}</b> <span style="font-size:12px;font-weight:700">${esc(q.title || '')}</span><div>${esc(q.text)}</div></div>
    ${admin ? `<button class="btn btn-outline btn-sm" onclick="waEditQr('${q.id}')">Edit</button><button class="btn btn-outline btn-sm" onclick="waDeleteQr('${q.id}')">🗑</button>` : ''}</div>`).join('') || '<div class="wa-empty">No quick replies yet</div>';
}
function waEditQr(id) {
  const q = WA.qr.find(x => x.id === id); if (!q) return;
  document.getElementById('wqr-id').value = q.id;
  document.getElementById('wqr-short').value = q.shortcut;
  document.getElementById('wqr-title').value = q.title || '';
  document.getElementById('wqr-text').value = q.text;
  document.getElementById('wqr-save').textContent = 'Update';
}
async function waSaveQr() {
  const id = document.getElementById('wqr-id').value;
  const body = { shortcut: document.getElementById('wqr-short').value, title: document.getElementById('wqr-title').value, text: document.getElementById('wqr-text').value };
  try {
    if (id) await api.waEditQuickReply(id, body); else await api.waAddQuickReply(body);
    ['wqr-id', 'wqr-short', 'wqr-title', 'wqr-text'].forEach(k => { document.getElementById(k).value = ''; });
    document.getElementById('wqr-save').textContent = 'Add';
    WA.qr = await api.waQuickReplies(); waRenderQrManager();
  } catch (e) { alert(e.message); }
}
async function waDeleteQr(id) {
  if (!confirm('Delete this quick reply?')) return;
  try { await api.waDeleteQuickReply(id); WA.qr = WA.qr.filter(q => q.id !== id); waRenderQrManager(); } catch (e) { alert(e.message); }
}

// ── auto-reply settings (admin) ─────────────────────────
async function waLoadAutoReplyBtn() {
  const b = document.getElementById('wa-ar-btn');
  if (!b) return;
  b.style.display = '';
  try { WA.ar = await api.waAutoReply(); } catch { return; }
  b.textContent = WA.ar.enabled ? '🤖 Auto-reply: On' : '🤖 Auto-reply: Off';
  b.classList.toggle('on', !!WA.ar.enabled);
}
async function waOpenAutoReply() {
  showModal('wa-ar-modal');
  try { WA.ar = await api.waAutoReply(); } catch (e) { alert(e.message); return; }
  const c = WA.ar, $ = id => document.getElementById(id);
  $('war-enabled').checked = !!c.enabled;
  $('war-delay').value = String(c.delay_min);
  if (!$('war-delay').value) $('war-delay').value = '2';
  $('war-msg').value = c.message;
  $('war-night').checked = !!c.night_enabled;
  $('war-ns').value = c.night_start; $('war-ne').value = c.night_end;
  $('war-nmsg').value = c.night_message;
  if (!$('war-test-phone').value) $('war-test-phone').value = currentUser().phone || '';
  waArSync();
  $('war-enabled').onchange = waArSync; $('war-night').onchange = waArSync;
  waArCatchupLoad();
}
async function waArCatchupLoad() {
  const box = document.getElementById('war-catchup'); if (!box) return;
  box.innerHTML = '<div class="wa-ar-note">Checking missed chats…</div>';
  try {
    const r = WA.arCatch = await api.waArCatchup();
    if (!r.count) { box.innerHTML = '<div class="wa-ar-note">✅ No missed chats — every chat from the last 24h has a message from us.</div>'; return; }
    box.innerHTML = `<div class="wa-ar-note" style="background:#fffbeb;color:#78350f"><b>📨 ${r.count} chat${r.count > 1 ? 's' : ''} from the last 24h never got any message from us.</b> Send them the message above (night message if it's night now)?
      <div style="max-height:150px;overflow:auto;margin:8px 0;font-size:12px">${r.items.map(i => `<label style="display:flex;gap:6px;align-items:flex-start;margin:3px 0"><input type="checkbox" class="war-cu" value="${i.id}" checked> <span><b>${esc(i.name || '…' + i.phone_tail)}</b> — ${esc(i.last_message)}</span></label>`).join('')}</div>
      <button class="btn btn-primary btn-sm" onclick="waArCatchupSend()">Send to ticked chats</button></div>`;
  } catch (e) { box.innerHTML = `<div class="wa-ar-note">Could not check missed chats: ${esc(e.message)}</div>`; }
}
async function waArCatchupSend() {
  const boxes = [...document.querySelectorAll('.war-cu')];
  const exclude = boxes.filter(b => !b.checked).map(b => b.value);
  const n = boxes.length - exclude.length; if (!n) return;
  if (!confirm(`Send the saved auto-reply message to ${n} guest${n > 1 ? 's' : ''} now? (Save first if you edited the message.)`)) return;
  const box = document.getElementById('war-catchup');
  box.innerHTML = '<div class="wa-ar-note">Sending…</div>';
  try {
    const r = await api.waArCatchupSend(n, exclude);
    showAdminToast(`📨 Sent to ${r.sent}${r.failed ? ` · ${r.failed} failed` : ''}`, r.failed ? 'error' : 'success');
    waArCatchupLoad();
  } catch (e) { alert(e.message); waArCatchupLoad(); }
}
function waArSync() {
  const on = document.getElementById('war-enabled').checked;
  const st = document.getElementById('war-state');
  st.textContent = on ? 'ON' : 'OFF'; st.style.color = on ? '#16a34a' : '#dc2626';
  document.getElementById('war-night-box').style.display = document.getElementById('war-night').checked ? 'block' : 'none';
}
async function waSaveAutoReply() {
  const $ = id => document.getElementById(id);
  const body = {
    enabled: $('war-enabled').checked, delay_min: Number($('war-delay').value),
    message: $('war-msg').value, night_enabled: $('war-night').checked,
    night_start: $('war-ns').value, night_end: $('war-ne').value, night_message: $('war-nmsg').value,
  };
  if (body.enabled && !WA.ar?.enabled && !confirm('Turn ON auto-reply? New guests who message and get no reply within ' + body.delay_min + ' min will receive this message automatically.')) return;
  try {
    WA.ar = await api.waSaveAutoReply(body);
    closeModal('wa-ar-modal');
    showAdminToast(WA.ar.enabled ? '🤖 Auto-reply is ON' : 'Auto-reply saved (OFF)', 'success');
    waLoadAutoReplyBtn();
  } catch (e) { alert(e.message); }
}
async function waTestAutoReply() {
  const phone = document.getElementById('war-test-phone').value.trim();
  if (!phone) { alert('Enter your WhatsApp number'); return; }
  try {
    await api.waTestAutoReply(phone, document.getElementById('war-msg').value);
    showAdminToast('Test message sent to ' + phone + ' 📤', 'success');
  } catch (e) { alert('Test not sent: ' + e.message); }
}

// ── live updates ────────────────────────────────────────
function waSetLive(on) {
  WA.live = on;
  const el = document.getElementById('wa-live');
  if (el) { el.classList.toggle('on', on); el.textContent = on ? 'Live' : '○ Reconnecting…'; }
}

async function waConnect() {
  if (!window.EventSource) return waStartPolling();
  try { WA.es && WA.es.close(); } catch { /* ignore */ }
  let url;
  try { url = await api.waStreamUrl(); }
  catch {
    waSetLive(false); waStartPolling();
    WA.retryMs = Math.min(120000, (WA.retryMs || 5000) * 2);
    setTimeout(() => { if (api.isLoggedIn()) waConnect(); }, WA.retryMs);
    return;
  }
  const es = new EventSource(url);
  WA.es = es;
  let fails = 0;
  es.onopen = () => { fails = 0; WA.retryMs = 0; waSetLive(true); waStopPolling(); };
  es.onerror = () => {
    waSetLive(false);
    if (++fails >= 3) { waStartPolling(); }
    // A 401 (expired login) closes the stream for good — retry with backoff
    // instead of hammering the server; polling keeps the inbox fresh meanwhile.
    if (es.readyState === EventSource.CLOSED) {
      waStartPolling();
      // First retry is quick (the stream ticket may simply have expired),
      // then back off.
      WA.retryMs = WA.retryMs ? Math.min(120000, WA.retryMs * 2) : 1500;
      setTimeout(() => { if (api.isLoggedIn()) waConnect(); }, WA.retryMs);
    }
  };
  es.addEventListener('message', e => waOnMessage(JSON.parse(e.data)));
  es.addEventListener('status', e => waOnMsgUpdate(JSON.parse(e.data)));
  es.addEventListener('update', e => waOnMsgUpdate(JSON.parse(e.data)));
  es.addEventListener('lead', e => { waUpsertLead(JSON.parse(e.data).lead); waRenderSoon(); });
  es.addEventListener('lead-hidden', e => {
    const id = JSON.parse(e.data).id;
    WA.leads = WA.leads.filter(l => l.id !== id); delete WA.byId[id];
    if (WA.active === id) { WA.active = null; waCloseThread(true); }
    waRenderSoon();
  });
}

function waStartPolling() {
  if (WA.pollTimer) return;
  WA.pollTimer = setInterval(async () => {
    const before = WA.leads.filter(l => l.unread).length;
    await waRefreshLeads(true);
    if (WA.leads.filter(l => l.unread).length > before) waDing();
    if (WA.active && document.visibilityState === 'visible') {
      try { const msgs = await api.waMessages(WA.active); if (msgs.length !== WA.msgs.length || JSON.stringify(msgs.map(m => m.status)) !== JSON.stringify(WA.msgs.map(m => m.status))) { WA.msgs = msgs; waRenderThread(); } } catch { /* next tick */ }
    }
  }, 20000);
}
function waStopPolling() { if (WA.pollTimer) { clearInterval(WA.pollTimer); WA.pollTimer = null; } }

function waOnMessage({ lead, message }) {
  if (lead) waUpsertLead(lead);
  const l = lead && WA.byId[lead.id];
  const viewing = l && WA.active === l.id && document.visibilityState === 'visible' && document.getElementById('page-wa-inbox')?.classList.contains('active');
  if (l && WA.active === l.id && !WA.msgs.some(m => m.id === message.id)) {
    // Replace our optimistic bubble if this is the echo of it.
    const tmp = WA.msgs.findIndex(m => m._local && m.text === message.text && message.direction === 'outbound');
    if (tmp >= 0) WA.msgs.splice(tmp, 1, message); else WA.msgs.push(message);
    waRenderThread();
  }
  if (message.direction === 'inbound') {
    if (viewing) { if (!waSilent(l)) { l.unread = false; api.waMarkRead(l.id).catch(() => {}); } }
    else {
      waDing();
      if (l) showAdminToast(`${waLineOf(l) === 'guests' ? '🔔 Guest' : '💬'} ${waName(l)}: ${(message.text || 'sent a ' + (message.media_type || 'message')).slice(0, 60)}`, 'success');
    }
  }
  waRenderSoon();
}

function waOnMsgUpdate({ message }) {
  if (!message) return;
  const m = WA.msgs.find(x => x.id === message.id);
  if (m) { Object.assign(m, message); if (WA.active) waRenderThread(); }
  if (message.status === 'failed' && message.direction === 'outbound') {
    // Accepted first, refused later for being too fast: try once more by itself.
    const it = WA.batch?.items.find(x => x.msgId === message.id);
    if (it && !it.again && message.media_url && waTooFast(message.error)) {
      it.again = true;
      setTimeout(() => waResendMedia(message.lead_id, message), 90e3);
      return;
    }
    const l = message.lead_id && WA.byId[message.lead_id];
    showAdminToast(`⚠ Message to ${l ? waName(l) : '+' + message.to_phone} not delivered${message.error?.detail ? ': ' + message.error.detail : ''}`, 'error');
  }
}

let waAudio = null;
function waDing() {
  try {
    waAudio = waAudio || new (window.AudioContext || window.webkitAudioContext)();
    const t = waAudio.currentTime;
    [[880, 0], [1320, 0.12]].forEach(([f, d]) => {
      const o = waAudio.createOscillator(), g = waAudio.createGain();
      o.frequency.value = f; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.18, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.22);
      o.connect(g).connect(waAudio.destination); o.start(t + d); o.stop(t + d + 0.25);
    });
  } catch { /* audio blocked until first click — fine */ }
}

// ── diagnostics line (admin) ────────────────────────────
async function waLoadConn() {
  const el = document.getElementById('wa-conn');
  if (!el) return;
  try {
    const h = await api.waHealth();
    const p = h.providers || {}, meta = p.meta || {};
    const metaTxt = !meta.configured ? 'not set' : meta.ok ? `${meta.phone?.display_phone_number || '?'} (${meta.phone?.verified_name || ''}, quality ${meta.phone?.quality_rating || '?'})` : `error: ${meta.error?.detail || '?'}`;
    const ikTxt = !p.interakt?.configured ? 'not set' : p.interakt.ok ? 'connected' : `error: ${p.interakt.error?.detail || '?'}`;
    const failed = (h.last7d || []).filter(r => r.status === 'failed').reduce((a, r) => a + r.count, 0);
    el.innerHTML = `Chats via <b>${esc(h.active)}</b> · Notifications via <b>${esc(h.notifications)}</b> · Meta: ${esc(metaTxt)} · Interakt: ${esc(ikTxt)}${failed ? ` · <span style="color:#dc2626;font-weight:700">${failed} failed sends (7d)</span>` : ''}`;
  } catch (e) { el.textContent = 'Connection status unavailable: ' + e.message; }
}

// ── PWA: install + push ─────────────────────────────────
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); WA.deferredInstall = e;
  const b = document.getElementById('wa-install-btn'); if (b) b.style.display = 'inline-flex';
});
async function waInstall() {
  if (!WA.deferredInstall) return;
  WA.deferredInstall.prompt();
  await WA.deferredInstall.userChoice.catch(() => {});
  WA.deferredInstall = null;
  document.getElementById('wa-install-btn').style.display = 'none';
}

async function waRegisterSW(prompt) {
  if (!('serviceWorker' in navigator)) return null;
  try { return await navigator.serviceWorker.register('/sw-admin.js', { scope: '/admin' }); }
  catch (e) { if (prompt) showAdminToast('Service worker failed: ' + e.message, 'error'); return null; }
}

function waUrlB64(b64) {
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

function waSameBytes(a, b) { return a.length === b.length && a.every((v, i) => v === b[i]); }

async function waRenderPushBtn() {
  const b = document.getElementById('wa-notif-btn');
  if (!b) return;
  if (!('PushManager' in window) || !('serviceWorker' in navigator)) {
    b.textContent = /iphone|ipad/i.test(navigator.userAgent) ? '📲 Add to Home Screen for alerts' : '🔕 Alerts not supported';
    b.disabled = !/iphone|ipad/i.test(navigator.userAgent);
    b.onclick = () => alert('iPhone: tap Share → "Add to Home Screen", open StayDekho from the home screen, then tap "Enable alerts" there.');
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration('/admin');
  const sub = reg && await reg.pushManager.getSubscription();
  if (sub && Notification.permission === 'granted') { b.textContent = '🔔 Alerts on'; b.onclick = waTestPush; }
  else { b.textContent = '🔔 Enable alerts'; b.onclick = waEnablePush; }
}

async function waEnablePush() {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { alert('Notifications are blocked. Allow them in browser site settings and try again.'); return; }
    const reg = await waRegisterSW(true);
    if (!reg) return;
    await navigator.serviceWorker.ready;
    const { key } = await api.waPushKey();
    const appKey = waUrlB64(key);
    let sub = await reg.pushManager.getSubscription();
    // A subscription made with an older server key can't receive pushes.
    const old = sub?.options?.applicationServerKey;
    if (sub && old && !waSameBytes(new Uint8Array(old), appKey)) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
    await api.waPushSubscribe(sub.toJSON());
    showAdminToast('🔔 Alerts on — you\'ll get new WhatsApp messages on this device', 'success');
    waRenderPushBtn();
  } catch (e) { alert('Could not enable alerts: ' + e.message); }
}
async function waTestPush() {
  try {
    const r = await api.waPushTest();
    if (r.sent) showAdminToast('Test alert sent 🔔', 'success');
    else waEnablePush();
  }
  catch (e) { showAdminToast(e.message, 'error'); }
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data?.type === 'wa-open') { const h = new URL(e.data.url).hash; if (h) appGoHash(h); }
  });
}

// Auto-start once the admin shell has logged in, so the sidebar badge, sound
// and toasts work on every admin page, not only inside the inbox.
document.addEventListener('DOMContentLoaded', () => setTimeout(waBoot, 800));
if (document.readyState !== 'loading') setTimeout(waBoot, 800);

// ── phone gestures: pull-to-refresh on the list, edge-swipe back in a chat ──
(function waGestures() {
  if (!('ontouchstart' in window)) return;
  const ptr = () => document.getElementById('wa-ptr');
  const onInbox = () => document.getElementById('page-wa-inbox')?.classList.contains('active') && !document.body.classList.contains('wa-lock');
  let y0 = null, pulled = 0, busy = false;
  window.addEventListener('touchstart', e => {
    y0 = onInbox() && window.scrollY <= 0 && !busy ? e.touches[0].clientY : null; pulled = 0;
  }, { passive: true });
  window.addEventListener('touchmove', e => {
    if (y0 === null) return;
    pulled = Math.max(0, e.touches[0].clientY - y0);
    const el = ptr(); if (!el) return;
    el.classList.toggle('on', pulled > 12);
    el.classList.toggle('ready', pulled > 80);
    el.textContent = pulled > 80 ? '↻ Release to refresh' : '↓ Pull to refresh';
    el.style.transform = `translate(-50%, ${Math.min(pulled, 110) * 0.5}px)`;
  }, { passive: true });
  window.addEventListener('touchend', async () => {
    const el = ptr();
    if (y0 !== null && pulled > 80 && el) {
      busy = true; el.textContent = 'Refreshing…'; el.classList.add('spin');
      if (typeof mHaptic === 'function') mHaptic(10);
      await waRefreshLeads(true).catch(() => {});
      busy = false; el.classList.remove('spin');
    }
    if (el) { el.classList.remove('on', 'ready'); el.style.transform = ''; }
    y0 = null; pulled = 0;
  });

  // Swipe a message to the right to reply to it. Starts away from the left
  // edge, which is the back gesture below.
  let sw = null;
  const swEnd = () => { if (sw) { sw.el.style.transform = ''; sw.el.classList.remove('swipe', 'ready'); } sw = null; };
  document.addEventListener('touchstart', e => {
    swEnd();
    const t = e.touches[0], el = e.touches.length === 1 && t.clientX >= 28 && e.target.closest?.('#wa-thread-body .wa-msg');
    if (el && !WA.sel && el.querySelector('.rp') && !e.target.closest('audio,video')) sw = { el, x: t.clientX, y: t.clientY, dx: 0, on: false };
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (!sw) return;
    const t = e.touches[0], dx = t.clientX - sw.x, dy = Math.abs(t.clientY - sw.y);
    if (!sw.on) {
      if (dy > 10 || dx < -10) { swEnd(); return; }
      if (dx < 12) return;
      sw.on = true; sw.el.classList.add('swipe');
    }
    e.preventDefault();  // keep the thread from scrolling mid-swipe
    const was = sw.dx >= 60;
    sw.dx = Math.max(0, dx);
    sw.el.style.transform = `translateX(${Math.min(sw.dx, 80)}px)`;
    sw.el.classList.toggle('ready', sw.dx >= 60);
    if (!was && sw.dx >= 60 && typeof mHaptic === 'function') mHaptic(12);
  }, { passive: false });
  document.addEventListener('touchend', () => {
    const hit = sw && sw.on && sw.dx >= 60 && sw.el.id.slice(4);
    swEnd();
    if (hit) waSetReply(hit);
  });
  document.addEventListener('touchcancel', swEnd);

  // Swipe right from the left edge closes the chat, like a native back gesture.
  let sx = null, sy = 0;
  document.addEventListener('touchstart', e => {
    const t = e.touches[0];
    sx = document.body.classList.contains('wa-lock') && t.clientX < 28 ? t.clientX : null; sy = t.clientY;
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (sx === null) return;
    const t = e.changedTouches[0];
    if (t.clientX - sx > 80 && Math.abs(t.clientY - sy) < 60) waCloseThread();
    sx = null;
  });
})();
