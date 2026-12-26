// ── Morning report (admin.html → page-morning). Backend: /api/wa/morning ──
const MR = { d: null, c: null };
const mrDay = (d, o) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC', ...o });
const mrAgo = d => { const m = Math.max(0, Math.round((Date.now() - new Date(d)) / 60e3)); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`; };
const MR_WHY = { booked: 'Booked', blocked: 'Blocked in calendar', ota: 'Booked on Airbnb / other site' };
const mrInr = n => '₹' + Number(n || 0).toLocaleString('en-IN');

async function loadMorning() {
  const box = document.getElementById('mr-body'); if (!box) return;
  if (!MR.d) box.innerHTML = '<div class="wa-empty">Loading…</div>';
  try { const r = await request('GET', '/wa/morning'); MR.d = r.report; MR.c = r.config; mrRender(); }
  catch (e) { box.innerHTML = `<div class="wa-empty" style="color:#dc2626">Could not load: ${esc(e.message)}</div>`; }
}
function mrChat(id) { appGoHash('#wa=' + id); }

function mrRender() {
  const r = MR.d, c = MR.c, e = r.empty;
  document.getElementById('mr-date').textContent = mrDay(r.date, { weekday: 'long', month: 'long' });
  const tile = (n, label, to, hot) => `<button class="mr-tile${hot && n ? ' hot' : ''}" onclick="document.getElementById('${to}').scrollIntoView({behavior:'smooth',block:'start'})"><b>${n}</b><span>${label}</span></button>`;
  const chat = (l, sub) => `<button class="mr-row" onclick="mrChat('${esc(l.id)}')"><span><b>${esc(l.name)}</b><small>${sub}${l.to ? ` · 👤 ${esc(l.to.split(' ')[0])}` : ''}</small></span><i>›</i></button>`;
  const list = (id, title, n, rows, empty, more) => `<section class="card mr-sec" id="${id}"><h3>${title}${n === null ? '' : ` <em>${n}</em>`}</h3>${rows.length ? rows.join('') : `<p class="mr-none">${empty}</p>`}${more || ''}</section>`;
  const booking = b => `<div class="mr-row"><span><b>${esc(b.guest || '—')}</b><small>🏡 ${esc(b.villa)} · 👥 ${esc(String(b.guests || '?'))}</small>${b.addons ? `<small>🎁 ${esc(b.addons)}</small>` : ''}</span>${b.due ? `<strong>${mrInr(b.due)} to collect</strong>` : ''}</div>`;
  const inbox = n => (n > 8 ? `<button class="btn btn-outline btn-sm" style="margin-top:10px" onclick="showPage('wa-inbox')">See all ${n}</button>` : '');
  document.getElementById('mr-body').innerHTML = `
    <div class="mr-tiles">${tile(r.checkins.length, 'Check-ins', 'mr-in')}${tile(r.checkouts.length, 'Check-outs', 'mr-out')}${tile(r.waiting.count, 'Chats waiting', 'mr-wait', 1)}${tile(r.followups.count, 'Follow-ups due', 'mr-fu', 1)}${tile(r.opened.count, 'Quotes opened', 'mr-open')}${tile(e.total, 'Empty nights', 'mr-empty')}</div>
    <p class="mr-y">Yesterday: ${r.yesterday.leads} new lead${r.yesterday.leads === 1 ? '' : 's'}, ${r.yesterday.quotes} guest${r.yesterday.quotes === 1 ? '' : 's'} got a quote, ${r.yesterday.bookings} booking${r.yesterday.bookings === 1 ? '' : 's'} added.</p>
    <section class="card mr-sec" id="mr-empty"><h3>🌙 Empty nights, next ${e.days.length} days <em>${e.total}</em></h3>
      ${e.unlinked ? `<p class="mr-warn">${e.unlinked} villa${e.unlinked === 1 ? ' has' : 's have'} no Airbnb/Booking.com calendar linked (marked *), so a night booked there still shows as empty. <a onclick="showPage('ical')">Link calendars</a></p>` : ''}
      <div class="mr-grid-w"><table class="mr-grid"><thead><tr><th>Villa</th>${e.days.map(d => `<th class="${[0, 5, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay()) ? 'we' : ''}"><small>${mrDay(d, { weekday: 'short', day: undefined, month: undefined })}</small>${Number(d.slice(8))}</th>`).join('')}<th></th></tr></thead><tbody>
        ${e.villas.map(v => `<tr><td><b>${esc(v.name)}${v.linked ? '' : ' *'}</b><small>Sleeps ${esc(String(v.sleeps))} · ${v.free} empty</small></td>${v.nights.map((n, i) => `<td class="n ${n ? 'busy' : 'free'}" title="${mrDay(e.days[i])}: ${n ? MR_WHY[n] || n : 'Empty'}">${n ? '×' : '✓'}</td>`).join('')}<td>${v.free ? `<button class="btn btn-outline btn-sm" onclick="mrOffer('${esc(v.id)}')">Offer</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div><p class="mr-key"><i class="free">✓</i> Empty <i class="busy">×</i> Booked or blocked</p></section>
    <div class="mr-cols">
      ${list('mr-soon', '🎯 Asked for these days, not booked', r.soon.length, r.soon.map(l => chat(l, `${mrDay(new Date(+new Date(l.trip) + 5.5 * 3600e3).toISOString().slice(0, 10))}${l.guests ? ` · 👥 ${l.guests}` : ''}`)), 'No open lead has asked for the next 10 days.')}
      ${list('mr-wait', '💬 Waiting for a reply', r.waiting.count, r.waiting.list.map(l => chat(l, `Waiting ${mrAgo(l.since)}`)), 'Everyone has been answered.', inbox(r.waiting.count))}
      ${list('mr-fu', '⏰ Follow-ups due today', r.followups.count, r.followups.list.map(l => chat(l, esc(l.note || 'Follow up'))), 'No follow-ups due today.', inbox(r.followups.count))}
      ${list('mr-open', '👀 Opened the quote, not booked', r.opened.count, r.opened.list.map(l => chat(l, `${mrDay(l.checkin)} – ${mrDay(l.checkout)} · 👥 ${l.guests} · opened ${mrAgo(l.opened_at)} ago`)), 'No open quotes right now.')}
      ${list('mr-in', '⬇️ Check-ins today', r.checkins.length, r.checkins.map(booking), 'No check-ins today.')}
      ${list('mr-out', '⬆️ Check-outs today', r.checkouts.length, r.checkouts.map(b => booking({ ...b, due: 0 })), 'No check-outs today.')}
    </div>
    <section class="card mr-sec mr-set"><h3>🔔 Morning alert</h3><div><label><input type="checkbox" id="mr-on" ${c.enabled ? 'checked' : ''} onchange="mrSave()"> Send it to admins every day at</label> <input type="time" id="mr-time" class="form-ctrl" value="${esc(c.time)}" onchange="mrSave()"> <button class="btn btn-outline btn-sm" onclick="mrTest()">Send one now</button></div></section>`;
}
async function mrSave() {
  try { MR.c = (await request('PUT', '/wa/morning', { enabled: document.getElementById('mr-on').checked, time: document.getElementById('mr-time').value })).config; showAdminToast('Saved ✓', 'success'); }
  catch (e) { showAdminToast(e.message, 'error'); }
}
async function mrTest() {
  try { const { sent } = await request('POST', '/wa/morning/test'); if (sent) showAdminToast('Alert sent 🔔', 'success'); else showAdminToast('No phone has alerts on. Turn them on in Leads Inbox first.', 'error'); }
  catch (e) { showAdminToast(e.message, 'error'); }
}

// ── Offer for one villa's empty nights ──
function mrRanges(v) {
  const days = MR.d.empty.days, out = [];
  v.nights.forEach((n, i) => { if (n) return; const last = out[out.length - 1]; if (last && last.b === i) last.b = i + 1; else out.push({ a: i, b: i + 1 }); });
  const next = d => new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
  return out.map(x => `${mrDay(days[x.a])} – ${mrDay(next(days[x.b - 1]))}`);
}
function mrOffer(id) {
  const v = MR.d.empty.villas.find(x => x.id === id); if (!v) return;
  const link = `https://www.staydekho.com/${v.slug ? 'villas/' + encodeURIComponent(v.slug) : 'property.html?id=' + v.id}`;
  document.getElementById('mr-o-title').textContent = `Offer: ${v.name}`;
  document.getElementById('mr-o-text').value = [`*${v.name}*${v.location ? ', ' + v.location : ''} 🏡`, `${v.beds ? `${v.beds} bedroom${v.beds > 1 ? 's' : ''} · ` : ''}up to ${v.sleeps} guests`, '', 'Open dates:', ...mrRanges(v).map(x => `📅 ${x}`), '', ...(v.from ? [`From ${mrInr(v.from)} per night + GST`] : []), `Photos and details: ${link}`].join('\n');
  showModal('mr-offer-modal');
}
async function mrCopy() {
  const t = document.getElementById('mr-o-text');
  try { await navigator.clipboard.writeText(t.value); showAdminToast('Copied ✓', 'success'); } catch { t.select(); showAdminToast('Press and hold the text to copy it', 'error'); }
}
async function mrShare() {
  const text = document.getElementById('mr-o-text').value;
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
}
async function mrBroadcast() {
  const name = document.getElementById('mr-o-title').textContent.replace('Offer: ', '');
  closeModal('mr-offer-modal'); showPage('wa-broadcasts');
  await bcNew(); BC.w.name = `Empty nights: ${name}`.slice(0, 80); bcRenderStep();
}

// The alert opens /admin.html#morning.
function mrHash() {
  if (location.hash !== '#morning' || isTeamOnly()) return;
  history.replaceState(history.state, '', location.pathname + location.search);
  showPage('morning'); window.scrollTo(0, 0);
}
window.addEventListener('hashchange', mrHash);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(mrHash, 0)); else setTimeout(mrHash, 0);
