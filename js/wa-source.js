// Leads Inbox → 🎯 Lead sources (admin) and the "Came from" field in Lead details.
// Keys and labels mirror backend services/waSource.js.
const WA_SOURCES = {
  instagram: '📸 Instagram', meta_ads: '📣 Facebook / Instagram ad', facebook: '👍 Facebook',
  google: '🔍 Google search', google_profile: '📍 Google profile / Maps', google_ads: '💰 Google ad',
  website: '🌐 Website (direct)', referral: '🤝 Friend or referral', repeat: '🔁 Old guest', ota: '🏨 Airbnb / Booking.com', other: 'Other',
};
const WA_SRC_LINKS = [
  ['Instagram bio or story', 'https://www.staydekho.com/w/instagram'],
  ['Google Business Profile', 'https://www.staydekho.com/w/google'],
  ['Facebook page', 'https://www.staydekho.com/w/facebook'],
];

function waSourceBox(l) {
  if (l.line === 'guests') return '';
  const s = l.source || {}, key = WA_SOURCES[s.key] ? s.key : '';
  const note = [s.web && key !== 'website' ? 'Through our website' : '', s.detail || '', key && s.by && s.by !== 'auto' ? `Set by ${s.by}` : ''].filter(Boolean).join(' · ');
  return `<div class="wa-sec"><h4>Came from <span class="wa-saved" id="wa-saved-source">Saved ✓</span></h4>
    <div class="wa-field"><select aria-label="Where this lead came from" onchange="waUpdate({source:this.value},'source')">
      <option value="">Unknown</option>${Object.entries(WA_SOURCES).map(([k, v]) => `<option value="${k}"${k === key ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
    ${note ? `<div class="ws-note">${esc(note)}</div>` : ''}</div>`;
}

function waOpenSources() { showModal('wa-src-modal'); waSourcesLoad(); }

async function waSourcesLoad() {
  const box = document.getElementById('ws-body'), days = document.getElementById('ws-days').value;
  box.innerHTML = '<div class="wa-ar-note">Loading…</div>';
  let r;
  try { r = await api.waSourceReport(days); } catch (e) { box.innerHTML = `<div class="wa-ar-note">Could not load: ${esc(e.message)}</div>`; return; }
  if (days !== document.getElementById('ws-days').value) return;
  const pct = (n, d) => (d ? Math.round(n * 100 / d) + '%' : '0%');
  const row = (x, max) => `<div class="ws-r"><div class="ws-h"><b>${esc(x.label)}</b><span>${x.leads} lead${x.leads === 1 ? '' : 's'}</span></div>
      <div class="ws-bar"><i style="width:${Math.max(2, x.leads * 100 / max)}%"></i></div>
      <small>${x.quoted} quoted · ${x.booked} booked (${pct(x.booked, x.leads)})${x.value ? ` · ${fmtMoney(x.value)}` : ''}${x.via_web ? ` · ${x.via_web} through the website` : ''}</small></div>`;
  const max = a => Math.max(1, ...a.map(x => x.leads));
  const t = r.total;
  box.innerHTML = (t.leads ? `<div class="ws-tot"><div><b>${t.leads}</b>New leads</div><div><b>${t.quoted}</b>Quoted</div><div><b>${t.booked}</b>Booked</div><div><b>${fmtMoney(t.value)}</b>Booking value</div></div>
      ${r.sources.map(x => row(x, max(r.sources))).join('')}
      ${r.villas.length ? `<h4 class="ws-t">Villas people asked about from the website</h4>${r.villas.map(x => row(x, max(r.villas))).join('')}` : ''}`
    : '<div class="wa-ar-note">No new leads in this period.</div>')
    + `<h4 class="ws-t">Links to use outside the website</h4>
      ${WA_SRC_LINKS.map(([n, u]) => `<div class="ws-l"><div><b>${n}</b><small>${u.replace('https://www.', '')}</small></div><button class="btn btn-outline btn-sm" data-u="${u}" onclick="waSrcCopy(this)">Copy</button></div>`).join('')}
      <div class="wa-ar-note">These open WhatsApp with a short "Ref" line at the end of the message. If a guest deletes that line, the lead shows as Unknown. You can set it by hand in Lead details → Came from.</div>`;
}
async function waSrcCopy(btn) {
  try { await navigator.clipboard.writeText(btn.dataset.u); btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = 'Copy'; }, 1500); }
  catch { prompt('Copy this link:', btn.dataset.u); }
}
