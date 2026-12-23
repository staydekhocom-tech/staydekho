/* Inbox → 👥 Auto-assign (admin): split new leads between the team. */
const WAS = { data: null, old: null };

async function waLoadAssignBtn() {
  const b = document.getElementById('wa-as-btn');
  if (!b) return;
  try { WAS.data = await api.waAutoAssign(); } catch { return; }
  waAsBtn();
}
function waAsBtn() {
  const b = document.getElementById('wa-as-btn'); if (!b || !WAS.data) return;
  b.textContent = WAS.data.enabled ? '👥 Auto-assign: On' : '👥 Auto-assign: Off';
  b.classList.toggle('on', !!WAS.data.enabled);
}

async function waOpenAssign() {
  showModal('wa-as-modal');
  const box = document.getElementById('was-people');
  box.innerHTML = '<div class="wa-ar-note">Loading…</div>';
  try { WAS.data = await api.waAutoAssign(); } catch (e) { box.innerHTML = `<div class="wa-ar-note">Could not load: ${esc(e.message)}</div>`; return; }
  waAsFill();
  waAsOld();
}

function waAsFill() {
  const d = WAS.data, $ = id => document.getElementById(id);
  $('was-enabled').checked = d.enabled;
  $('was-admin').checked = d.admin_alerts;
  const mv = $('was-move'), v = String(d.move_min || 0);
  if (![...mv.options].some(o => o.value === v)) mv.add(new Option(`${v} minutes`, v));
  mv.value = v;
  $('was-people').innerHTML = d.people.map(p => `
    <div class="was-p ${p.selected ? 'on' : ''}" data-id="${esc(p.id)}">
      <label class="was-name"><input type="checkbox" class="was-sel" ${p.selected ? 'checked' : ''} onchange="waAsSync()">
        <span><b>${esc(p.name)}</b>${p.role === 'admin' ? ' <small>(admin)</small>' : ''}
        <br><small>${p.selected ? (p.leave ? '🌴 On leave' : p.on_duty ? '🟢 On duty' : '🌙 Off duty now') + ` · ${p.today} today · ` : ''}${p.alerts ? '🔔 Alerts on' : '<span class="was-warn">🔕 Phone alerts are off</span>'}</small></span></label>
      <div class="was-opts">
        <label>Share <select class="form-ctrl was-w">${[1, 2, 3, 4, 5].map(n => `<option value="${n}" ${n === p.weight ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="was-h"><span>Hours</span> <input type="time" class="form-ctrl was-s" aria-label="Start time" value="${esc(p.start)}"> – <input type="time" class="form-ctrl was-e" aria-label="End time" value="${esc(p.end)}"></label>
        <label><input type="checkbox" class="was-l" ${p.leave ? 'checked' : ''}> On leave</label>
      </div>
    </div>`).join('');
  $('was-wait').style.display = d.waiting ? '' : 'none';
  $('was-wait').textContent = `⏳ ${d.waiting} new lead${d.waiting === 1 ? ' is' : 's are'} waiting for someone to come on duty.`;
  waAsSync();
}

function waAsSync() {
  const on = document.getElementById('was-enabled').checked;
  const st = document.getElementById('was-state');
  st.textContent = on ? 'ON' : 'OFF'; st.style.color = on ? '#16a34a' : '#dc2626';
  document.querySelectorAll('.was-p').forEach(r => r.classList.toggle('on', r.querySelector('.was-sel').checked));
}

function waAsBody() {
  return {
    enabled: document.getElementById('was-enabled').checked,
    admin_alerts: document.getElementById('was-admin').checked,
    move_min: Number(document.getElementById('was-move').value),
    members: [...document.querySelectorAll('.was-p')].filter(r => r.querySelector('.was-sel').checked).map(r => ({
      id: r.dataset.id, weight: Number(r.querySelector('.was-w').value), leave: r.querySelector('.was-l').checked,
      start: r.querySelector('.was-s').value, end: r.querySelector('.was-e').value,
    })),
  };
}

async function waSaveAssign() {
  const body = waAsBody();
  if (body.enabled && !WAS.data?.enabled && !confirm(`Turn ON auto-assign? New leads will be split between ${body.members.length} member${body.members.length === 1 ? '' : 's'}. Each lead will be visible only to its member and admins.`)) return;
  try {
    WAS.data = await api.waSaveAutoAssign(body);
    waAsFill(); waAsBtn();
    showAdminToast(WAS.data.enabled ? '👥 Auto-assign is ON' : 'Saved (auto-assign is OFF)', 'success');
  } catch (e) { alert(e.message); }
}

async function waAsOld() {
  const btn = document.getElementById('was-old-btn');
  btn.disabled = true; btn.textContent = 'Checking…';
  try {
    WAS.old = (await api.waAssignOld(document.getElementById('was-old-days').value)).count;
    btn.disabled = !WAS.old;
    btn.textContent = WAS.old ? `Split ${WAS.old} chat${WAS.old === 1 ? '' : 's'}` : 'None unassigned';
  } catch { btn.textContent = 'Could not check'; }
}
async function waAsSplitOld() {
  if (!confirm(`Split ${WAS.old} unassigned chat${WAS.old === 1 ? '' : 's'} between the saved members now? Members on leave are skipped.`)) return;
  try {
    const r = await api.waAssignOldSplit(document.getElementById('was-old-days').value, WAS.old);
    showAdminToast(`👥 ${r.assigned} assigned — ${r.by.map(b => `${b.name}: ${b.count}`).join(', ')}`, 'success');
    WAS.data = await api.waAutoAssign(); waAsFill();
  } catch (e) { alert(e.message); }
  waAsOld();
}

// ── Team view (admin): one line per member ──────────────
function waOpenTeam() { showModal('wa-team-modal'); waTeamLoad(); }

async function waTeamLoad() {
  const box = document.getElementById('wt-body'), days = document.getElementById('wt-days').value;
  box.innerHTML = '<div class="wa-ar-note">Loading…</div>';
  let r;
  try { r = await api.waTeamReport(days); } catch (e) { box.innerHTML = `<div class="wa-ar-note">Could not load: ${esc(e.message)}</div>`; return; }
  if (days !== document.getElementById('wt-days').value) return;
  const duty = { on: '🟢 On duty', off: '🌙 Off duty', leave: '🌴 On leave' };
  const cell = (label, val, cls = '') => `<div class="wt-c ${cls}"><small>${label}</small><b>${val}</b></div>`;
  const row = (m, id) => `<div class="wt-r" role="button" tabindex="0" data-id="${esc(id)}">
      <div class="wt-n"><b>${esc(m.name)}</b><small>${m.role === 'admin' ? 'Admin' : m.role === 'none' ? '⚠ No inbox access now' : duty[m.duty] || ''}</small></div>
      ${cell('New', m.received)}${cell('Open', m.open)}
      ${cell('Waiting', m.waiting ? `${m.waiting} <i>${waDur(m.longest_wait_ms)}</i>` : '0', m.waiting ? 'bad' : '')}
      ${id === 'none' ? cell('Usual reply', '—') : cell('Usual reply', m.replies ? waDur(m.reply_ms).replace('just now', '&lt;1m') : '—')}
      ${id === 'none' ? cell('Missed', '—') : cell('Missed', m.missed || 0, m.missed ? 'bad' : '')}
      ${cell('Won', m.won, m.won ? 'good' : '')}${cell('Lost', m.lost)}
      ${m.quoted || m.bookings ? `<div class="wt-s">🏡 ${m.quoted} guest${m.quoted === 1 ? '' : 's'} quoted · ${m.opened} opened it · <b>${m.bookings} booking${m.bookings === 1 ? '' : 's'}${m.value ? ' · ' + fmtMoney(m.value) : ''}</b></div>` : ''}
    </div>`;
  const u = r.unassigned;
  box.innerHTML = (r.members.map(m => row(m, m.id)).join('') || '<div class="wa-ar-note">No team member has Leads Inbox access yet. Add one in Staff → Dashboard Access.</div>')
    + (u.open || u.received || u.bookings ? row({ ...u, name: 'Unassigned', role: '', duty: '' }, 'none') : '');
  box.querySelectorAll('.wt-r').forEach(el => {
    const go = () => { closeModal('wa-team-modal'); waSetOwner(el.dataset.id === 'none' ? '' : el.dataset.id, el.dataset.id === 'none' ? 'unassigned' : 'all'); };
    el.onclick = go; el.onkeydown = e => { if (e.key === 'Enter') go(); };
  });
}
