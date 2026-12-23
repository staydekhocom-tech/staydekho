// Admin → 🎁 Add-ons for Quotes. Backend: services/addons.js.
const QA = { rows: null, villas: [], dirty: false };
const QA_UNITS = { booking: 'one price per booking', night: 'per night', person: 'per person', person_night: 'per person, per night', item: 'per piece' };
const QA_IDEAS = [['Bonfire', 'night'], ['BBQ setup', 'booking'], ['Decoration', 'booking'], ['Breakfast', 'person_night'], ['Dinner', 'person'], ['Cake', 'item']];

async function qaLoad() {
  if (QA.dirty) return qaRender();
  const box = document.getElementById('qa-body');
  if (!QA.rows) box.innerHTML = '<div class="wa-empty">Loading…</div>';
  try { const d = await request('GET', '/wa/addons'); QA.rows = d.addons; QA.villas = d.villas; qaRender(); }
  catch (e) { box.innerHTML = `<div class="wa-empty" style="color:#dc2626">Could not load: ${esc(e.message)}</div>`; }
}

function qaRender() {
  const have = new Set(QA.rows.map(r => r.name.trim().toLowerCase())), ideas = QA_IDEAS.filter(([n]) => !have.has(n.toLowerCase()));
  document.getElementById('qa-body').innerHTML = `
    <div class="qa-list">${QA.rows.map(qaRow).join('') || '<div class="qa-card qa-none">No add-ons yet. Until you add one, the quote page looks the same as before.</div>'}</div>
    <div class="qa-ideas"><button class="btn btn-outline btn-sm" onclick="qaAdd('', 'booking')">+ New add-on</button>${ideas.map(([n, u]) => `<button class="btn btn-outline btn-sm" onclick="qaAdd('${n}','${u}')">+ ${n}</button>`).join('')}</div>
    <div class="qa-save"><button class="btn btn-primary" id="qa-go" onclick="qaSave()" ${QA.dirty ? '' : 'disabled'}>Save</button><span id="qa-msg" role="status">${QA.dirty ? 'Not saved yet' : ''}</span></div>
    <div class="qa-card qa-help"><b>How it works</b><ul>
      <li>Guests see these under each free villa on the quote page. Quotes you already sent show them too.</li>
      <li>Prices should include GST. The guest pays 30% of the new total now and the rest later, as with the stay.</li>
      <li>Add-on money stays with StayDekho. The owner's 70% is worked out on the stay only.</li>
      <li>What the guest picked shows in the booking, Today, the morning report and the invoice.</li></ul></div>`;
}

function qaRow(r, i) {
  const some = !!r.villas.length || r.pick;
  return `<div class="qa-card${r.active ? '' : ' off'}">
    <div class="qa-top"><label class="qa-on"><input type="checkbox" ${r.active ? 'checked' : ''} onchange="qaSet(${i},'active',this.checked);qaRender()"> ${r.active ? 'Shown to guests' : 'Hidden'}</label>
      <button class="btn btn-outline btn-sm" onclick="qaDel(${i})">Remove</button></div>
    <div class="qa-f">
      <label>Name<input class="form-ctrl" maxlength="60" value="${esc(r.name)}" placeholder="e.g. Bonfire" oninput="qaSet(${i},'name',this.value)"></label>
      <label>Price (₹, with GST)<input class="form-ctrl" type="number" inputmode="numeric" min="1" step="1" value="${r.price || ''}" oninput="qaSet(${i},'price',Number(this.value))"></label>
      <label>Charged<select class="form-ctrl" onchange="qaSet(${i},'unit',this.value)">${Object.entries(QA_UNITS).map(([k, v]) => `<option value="${k}"${k === r.unit ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
    </div>
    <label class="qa-w">What is included (optional)<input class="form-ctrl" maxlength="140" value="${esc(r.note || '')}" placeholder="e.g. Wood and setup for 2 hours" oninput="qaSet(${i},'note',this.value)"></label>
    <label class="qa-w">Villas<select class="form-ctrl" onchange="QA.rows[${i}].pick=this.value==='some';qaSet(${i},'villas',[]);qaRender()"><option value="all">All villas</option><option value="some"${some ? ' selected' : ''}>Only some villas</option></select></label>
    ${some ? `<div class="qa-v">${QA.villas.map(v => `<label><input type="checkbox" ${r.villas.includes(v.id) ? 'checked' : ''} onchange="qaVilla(${i},'${v.id}',this.checked)"> ${esc(v.name)}</label>`).join('')}</div>` : ''}
  </div>`;
}
function qaTouch() { QA.dirty = true; const b = document.getElementById('qa-go'); if (b) b.disabled = false; const m = document.getElementById('qa-msg'); if (m) { m.textContent = 'Not saved yet'; m.className = ''; } }
function qaSet(i, k, v) { QA.rows[i][k] = v; qaTouch(); }
function qaVilla(i, id, on) { const r = QA.rows[i]; r.villas = r.villas.filter(x => x !== id); if (on) r.villas.push(id); qaTouch(); }
function qaAdd(name, unit) {
  QA.rows.push({ name, price: '', unit, note: '', active: true, villas: [] }); QA.dirty = true; qaRender();
  const c = [...document.querySelectorAll('#qa-body .qa-f')].pop(); c.querySelectorAll('input')[name ? 1 : 0].focus();
}
function qaDel(i) { if (QA.rows[i].id && !confirm(`Remove "${QA.rows[i].name}"? Bookings that already have it don't change.`)) return; QA.rows.splice(i, 1); QA.dirty = true; qaRender(); }
async function qaSave() {
  const msg = document.getElementById('qa-msg'), fail = t => { msg.textContent = t; msg.className = 'bad'; };
  const none = QA.rows.find(r => r.pick && !r.villas.length);
  if (none) return fail(`${none.name || 'New add-on'}: tick at least one villa`);
  const btn = document.getElementById('qa-go'); btn.disabled = true; msg.textContent = 'Saving…'; msg.className = '';
  try {
    const d = await request('PUT', '/wa/addons', { addons: QA.rows.map(({ pick, ...r }) => r) });
    QA.rows = d.addons; QA.dirty = false; qaRender(); document.getElementById('qa-msg').textContent = 'Saved ✓';
  } catch (e) { btn.disabled = false; fail(e.message); }
}
