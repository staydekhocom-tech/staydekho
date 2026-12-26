// Guest invoice: the numbers (shared by the public HTML page and the PDF)
// and the PDF itself. The calculation was moved here verbatim from
// routes/invoice.js — change it in one place only.
const path = require('path');
const { Booking, Property, Payment } = require('../db/models');
const { stayOf, label } = require('./addons');

// Add-on rows. A proforma shows prices with GST, a tax invoice without. Add-ons
// are taxed at the stay's rate, since they are sold together with it.
const PER = { night: '/night', person: '/person', person_night: '/person/night' };
const addonLines = (b, gstRate, withGst) => (b.addons || []).map(a => ({ label: label(a), price: a.price, per: PER[a.unit] || '', shown: withGst ? a.total : Math.round(a.total / (1 + gstRate)) }));

async function invoiceData(booking) {
  const nights_  = booking.nights || 1;
  const totalAmt = Number(booking.total_amount || booking.amount || 0);
  // Slab: try 5% first; if back-calculated per-night base > ₹7500 → 18%
  let gstRate = 0.05;
  const stayAmt = stayOf(booking);   // add-ons don't push the room into the 18% slab
  if ((stayAmt / nights_) / 1.05 > 7500) gstRate = 0.18;
  const gstPct    = Math.round(gstRate * 100);
  const preGstAmt = Math.round(totalAmt / (1 + gstRate));
  const halfGst   = Math.round(((totalAmt - preGstAmt) / 2) * 100) / 100;
  const gstAmt    = halfGst * 2;

  const payment = await Payment.findOne({
    booking_id: booking._id,
    status:     'captured',
  }).sort({ created_at: -1 }).lean();

  const advanceAmt = Number(booking.amount || 0);
  const balanceAmt = Number(booking.balance_amount || 0) || Math.max(0, totalAmt - advanceAmt);
  const fullyPaid  = booking.balance_paid || booking.status === 'checked_out';
  const amtPaid    = fullyPaid ? totalAmt : (payment ? Math.round(payment.amount / 100) : advanceAmt);
  const balDue     = fullyPaid ? 0 : balanceAmt;

  const isProforma = !fullyPaid;
  const extras     = addonLines(booking, gstRate, isProforma);
  const extrasAmt  = extras.reduce((s, x) => s + x.shown, 0);
  const docType    = isProforma ? 'PROFORMA INVOICE' : 'TAX INVOICE';
  const docColor   = isProforma ? '#d97706' : '#8B1717';

  let bookingNo = booking.booking_no;
  if (!bookingNo) {
    bookingNo = await Booking.countDocuments({ created_at: { $lte: booking.created_at || new Date() } });
    Booking.findByIdAndUpdate(booking._id, { booking_no: bookingNo }).catch(() => {});
  }
  const code = `SD-${String(bookingNo).padStart(4, '0')}`;

  const invDateSrc  = isProforma ? booking.created_at : (booking.balance_paid_at || booking.created_at);
  const invYear     = new Date(invDateSrc || Date.now()).getFullYear();
  const invoiceNo   = `${isProforma ? 'PRO' : 'INV'}-${invYear}-${String(bookingNo).padStart(4, '0')}`;
  const invoiceDate = (() => { try { return new Date(invDateSrc).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }); } catch { return '—'; } })();
  const statusColor = fullyPaid && !isProforma ? '#16a34a'
    : { confirmed: '#16a34a', pending: '#d97706', cancelled: '#dc2626', checked_in: '#2563eb', checked_out: '#6b7280' }[booking.status] || '#6b7280';
  const statusLabel = fullyPaid && !isProforma ? 'Fully Paid ✓'
    : (booking.status || 'pending').replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase());
  const phone = process.env.BUSINESS_PHONE || '+91 87699 05983';
  const email = process.env.BUSINESS_EMAIL || 'info@staydekho.com';
  const gstin = process.env.BUSINESS_GSTIN || 'GSTIN: 08XXXXX0000X1ZX';

  return { nights_, stayAmt, extras, extrasAmt, totalAmt, gstRate, gstPct, preGstAmt, halfGst, gstAmt, advanceAmt, balanceAmt, fullyPaid, amtPaid, balDue,
    isProforma, docType, docColor, bookingNo, code, invoiceNo, invoiceDate, statusColor, statusLabel, phone, email, gstin };
}

// ── PDF ───────────────────────────────────────────────────
const FONT_DIR = path.join(path.dirname(require.resolve('@fontsource/noto-sans/package.json')), 'files');
const F = {
  reg: path.join(FONT_DIR, 'noto-sans-latin-400-normal.woff'),
  bold: path.join(FONT_DIR, 'noto-sans-latin-700-normal.woff'),
  // The latin subset has no ₹ glyph; latin-ext does.
  rupee: path.join(FONT_DIR, 'noto-sans-latin-ext-700-normal.woff'),
  rupeeReg: path.join(FONT_DIR, 'noto-sans-latin-ext-400-normal.woff'),
};
const INR = n => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0 });
const fmtD = s => { try { return new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }); } catch { return s || '—'; } };
const clean = s => String(s ?? '').replace(/[^\x20-\x7E\u00A0-\u024F\u20B9\u2013\u2014\u00B7\u2019\u201C\u201D\n]/g, '').trim();

function invoicePdfBuffer(booking, prop, d) {
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `${d.docType} ${d.invoiceNo} — StayDekho`, Author: 'StayDekho' } });
  doc.registerFont('r', F.reg); doc.registerFont('b', F.bold); doc.registerFont('rs', F.rupee); doc.registerFont('rsr', F.rupeeReg);
  const chunks = []; doc.on('data', c => chunks.push(c));
  const done = new Promise(res => doc.on('end', () => res(Buffer.concat(chunks))));
  const W = doc.page.width, L = 40, R = W - 40, CW = R - L;
  const RED = '#8B1717';

  // Draws text that may contain ₹ (switching font for that glyph).
  function t(str, x, y, { size = 10, bold = false, color = '#1a1a1a', align = 'left', width = 0 } = {}) {
    str = clean(str);
    const parts = str.split(/(₹)/).filter(Boolean);
    const font = p => p === '₹' ? (bold ? 'rs' : 'rsr') : (bold ? 'b' : 'r');
    doc.fontSize(size);
    const widthOf = p => doc.font(font(p)).widthOfString(p);
    const total = parts.reduce((a, p) => a + widthOf(p), 0);
    let cx = align === 'right' ? x + width - total : align === 'center' ? x + (width - total) / 2 : x;
    doc.fillColor(color);
    for (const p of parts) { doc.font(font(p)).text(p, cx, y, { lineBreak: false }); cx += widthOf(p); }
  }
  const rs = n => '₹' + INR(n);
  const box = (x, y, w, h, fill, stroke) => { doc.save().roundedRect(x, y, w, h, 6); if (fill && stroke) doc.fillAndStroke(fill, stroke); else if (fill) doc.fill(fill); else doc.stroke(stroke); doc.restore(); };

  // Header
  let y = 40;
  doc.font('b').fontSize(20); const w1 = doc.widthOfString('StayDekh');
  doc.fillColor(RED).text('StayDekh', L, y, { lineBreak: false }); doc.fillColor('#1a1a1a').text('o', L + w1, y, { lineBreak: false });
  t('Premium Group Stays · Udaipur, Rajasthan', L, y + 28, { size: 8.5, color: '#555' });
  t(`${d.phone} · ${d.email}`, L, y + 40, { size: 8.5, color: '#555' });
  t(d.gstin, L, y + 52, { size: 8.5, color: '#555' });
  t(d.docType, L, y, { size: 16, bold: true, color: d.docColor, align: 'right', width: CW });
  t(d.invoiceNo, L, y + 22, { size: 10.5, bold: true, align: 'right', width: CW });
  t(`Date: ${d.invoiceDate}`, L, y + 37, { size: 9, color: '#777', align: 'right', width: CW });
  const badge = clean(d.statusLabel.replace('✓', '').trim()).toUpperCase(); doc.font('b').fontSize(8);
  const bw = doc.widthOfString(badge) + 18;
  doc.save().roundedRect(R - bw, y + 52, bw, 15, 7.5).fill(d.statusColor).restore();
  t(badge, R - bw, y + 55.5, { size: 8, bold: true, color: '#fff', align: 'center', width: bw });
  y += 78; doc.save().moveTo(L, y).lineTo(R, y).lineWidth(2).stroke(d.docColor).restore(); y += 14;

  if (d.isProforma) {
    box(L, y, CW, 50, '#fff8e1', '#f59e0b');
    t('This is a Proforma Invoice (Advance Receipt)', L + 12, y + 8, { size: 9.5, bold: true, color: '#92400e' });
    t(`Confirms your advance payment of ${rs(d.amtPaid)} (${d.totalAmt ? Math.round(d.amtPaid / d.totalAmt * 100) : 0}% of total). A Final Tax Invoice will be issued after full payment at check-in.`, L + 12, y + 22, { size: 8.5, color: '#92400e' });
    t(`Balance due at check-in: ${rs(d.balDue)}`, L + 12, y + 34, { size: 8.5, bold: true, color: '#92400e' });
    y += 62;
  }

  // Bill to / booking details
  const half = (CW - 14) / 2;
  const rows = (x, yy, title, list) => {
    box(x, yy, half, 22 + 5 * 15, '#fafafa', '#e8e8e8');
    t(title.toUpperCase(), x + 12, yy + 8, { size: 7.5, bold: true, color: RED });
    list.forEach(([k, v, hi], i) => {
      t(k, x + 12, yy + 22 + i * 15, { size: 9, color: '#777' });
      t(v || '—', x + 70, yy + 22 + i * 15, { size: hi ? 10 : 9, bold: true, color: hi ? RED : '#1a1a1a', align: 'right', width: half - 82 });
    });
  };
  const n = d.nights_, g = booking.guests || 1;
  rows(L, y, 'Bill To', [['Name', booking.guest_name], ['Email', booking.guest_email], ['Phone', booking.guest_phone]]);
  rows(L + half + 14, y, 'Booking Details', [['Booking ID', d.code], ['Check-in', fmtD(booking.checkin)], ['Check-out', fmtD(booking.checkout)], ['Duration', `${n} Night${n > 1 ? 's' : ''}`], ['Guests', `${g} Guest${g > 1 ? 's' : ''}`, true]]);
  y += 22 + 5 * 15 + 14;

  const bill = booking.billing;
  if (bill && (bill.name || bill.gstin || bill.address)) {
    const addr = clean(bill.address); doc.font('b').fontSize(9);
    const ah = addr ? doc.heightOfString(addr, { width: CW - 94 }) : 0, two = [['Company', bill.name], ['GSTIN', bill.gstin]].filter(x => x[1]);
    const h = 22 + two.length * 15 + (ah ? ah + 3 : 0) + 6;
    box(L, y, CW, h, '#fafafa', '#e8e8e8');
    t('GST BILL FOR', L + 12, y + 8, { size: 7.5, bold: true, color: RED });
    let by = y + 22;
    for (const [k, v] of two) { t(k, L + 12, by, { size: 9, color: '#777' }); t(v, L + 82, by, { size: 9, bold: true }); by += 15; }
    if (addr) { t('Address', L + 12, by, { size: 9, color: '#777' }); doc.font('b').fontSize(9).fillColor('#1a1a1a').text(addr, L + 82, by, { width: CW - 94 }); }
    y += h + 14;
  }

  // Line item
  const cols = [L, L + CW * 0.5, L + CW * 0.7, L + CW * 0.8];
  doc.save().rect(L, y, CW, 22).fill(d.docColor).restore();
  ['DESCRIPTION', 'RATE', 'NIGHTS'].forEach((h, i) => t(h, cols[i] + 10, y + 7, { size: 8, bold: true, color: '#fff' }));
  t('AMOUNT', L, y + 7, { size: 8, bold: true, color: '#fff', align: 'right', width: CW - 10 });
  y += 30;
  t(prop.name || 'Accommodation', cols[0] + 10, y, { size: 10, bold: true });
  t(`${prop.location || ''} · ${prop.beds || '—'} Beds · Up to ${prop.guests || '—'} Guests`, cols[0] + 10, y + 15, { size: 8, color: '#888' });
  t(`${rs(Math.round(d.stayAmt / n))}/night`, cols[1] + 10, y, { size: 9.5 });
  t(String(n), cols[2] + 10, y, { size: 9.5 });
  t(rs((d.isProforma ? d.totalAmt : (d.totalAmt - d.gstAmt)) - d.extrasAmt), L, y, { size: 9.5, bold: true, align: 'right', width: CW - 10 });
  y += 32;
  for (const x of d.extras) {
    // The terms need the rest of the page.
    if (d.extras.length > 6 && d.extras.indexOf(x) === 5) {
      const rest = d.extras.slice(5);
      t(`${rest.length} more add-ons`, cols[0] + 10, y, { size: 9.5 });
      t(rs(rest.reduce((s, r) => s + r.shown, 0)), L, y, { size: 9.5, bold: true, align: 'right', width: CW - 10 }); y += 16; break;
    }
    t(x.label, cols[0] + 10, y, { size: 9.5 }); t(`${rs(x.price)}${x.per}`, cols[1] + 10, y, { size: 9 });
    t(rs(x.shown), L, y, { size: 9.5, bold: true, align: 'right', width: CW - 10 }); y += 16;
  }
  doc.save().moveTo(L, y).lineTo(R, y).lineWidth(0.5).stroke('#eee').restore(); y += 10;

  // Totals
  const tx = R - 230, tw = 230;
  const trow = (k, v, o = {}) => { t(k, tx, y, { size: o.size || 9.5, color: o.color || '#555', bold: o.bold }); t(v, tx, y, { size: o.size || 9.5, bold: true, align: 'right', width: tw, color: o.color || '#1a1a1a' }); y += 17; };
  if (!d.isProforma) {
    trow(`Accommodation (${n} night${n > 1 ? 's' : ''})${d.extras.length ? ' + add-ons' : ''}`, rs(d.totalAmt - d.gstAmt), { bold: true });
    trow(`CGST @ ${d.gstPct / 2}%`, rs(d.halfGst), { color: '#777', size: 8.5 });
    trow(`SGST @ ${d.gstPct / 2}%`, rs(d.halfGst), { color: '#777', size: 8.5 });
    trow(`Total GST (${d.gstPct}%)`, rs(d.gstAmt), { bold: true });
  }
  doc.save().roundedRect(tx - 12, y - 2, tw + 12, 26, 5).fill(d.docColor).restore();
  t(d.isProforma ? 'Total Amount' : 'Grand Total', tx, y + 5, { size: 11, bold: true, color: '#fff' });
  t(rs(d.totalAmt), tx, y + 5, { size: 11, bold: true, color: '#fff', align: 'right', width: tw - 10 });
  y += 40;

  // Payment summary
  box(L, y, CW, 52, '#f9f5f5', '#f0e0e0');
  const third = CW / 3;
  [[rs(d.totalAmt), 'TOTAL AMOUNT', RED], [rs(d.amtPaid), d.isProforma ? 'ADVANCE PAID' : 'AMOUNT PAID', '#16a34a'],
   [rs(d.balDue), d.balDue > 0 ? (d.isProforma ? 'DUE AT CHECK-IN' : 'BALANCE DUE') : 'FULLY PAID', d.balDue > 0 ? '#dc2626' : '#16a34a']]
    .forEach(([v, k, c], i) => { t(v, L + i * third, y + 10, { size: 14, bold: true, color: c, align: 'center', width: third }); t(k, L + i * third, y + 33, { size: 7.5, color: '#888', align: 'center', width: third }); });
  y += 66;

  if (booking.notes) {
    doc.font('r').fontSize(8.5);
    const h = doc.heightOfString(clean(booking.notes), { width: CW - 24 }) + 28;
    box(L, y, CW, h, '#fffbeb', '#fde68a');
    t('BOOKING NOTES', L + 12, y + 8, { size: 8, bold: true, color: '#92400e' });
    doc.fillColor('#555').text(clean(booking.notes), L + 12, y + 21, { width: CW - 24 });
    y += h + 10;
  }

  // Terms
  const terms = [
    'Timing: Check-in 12:00 PM (Noon) · Check-out 10:00 AM. Early check-in / late check-out subject to availability & may incur extra charges.',
    'ID Proof: All guests must carry a valid government photo ID (Aadhaar / Passport / DL / Voter ID) at check-in. Primary guest must be 18+.',
    'Occupancy: As per booked property limit. Extra guests need prior approval & may incur additional charges.',
    'Advance Non-Refundable: The advance amount is strictly non-refundable under all circumstances, including cancellation or no-show.',
    "Cancellation: Balance payments, if any, are refunded as per StayDekho's cancellation policy within 5–7 business days.",
    "Property Care: Guests are liable for any loss or damage to the property or its assets. StayDekho is not responsible for guests' personal belongings.",
    'House Rules: No smoking indoors. No loud music / parties after 10:00 PM unless pre-approved. Please respect the property & neighbours.',
    'Tax: GST charged as per prevailing Indian hotel accommodation rates. SAC: 996311.',
    'Jurisdiction: All disputes subject to Udaipur, Rajasthan jurisdiction.',
    d.isProforma ? 'Note: This Proforma Invoice confirms the advance only. A Final Tax Invoice will be issued after full payment at check-in.'
      : 'Note: This is a computer-generated Final Tax Invoice & requires no physical signature. Payment received in full — thank you for choosing StayDekho.',
  ];
  doc.font('r').fontSize(7.5);
  const colW = (CW - 24 - 16) / 2;
  const hs = terms.map((x, i) => doc.heightOfString(`${i + 1}. ${x}`, { width: colW }) + 3);
  const leftH = hs.slice(0, 5).reduce((a, b) => a + b, 0), rightH = hs.slice(5).reduce((a, b) => a + b, 0);
  const th = Math.max(leftH, rightH) + 30;
  if (y + th > doc.page.height - 70) { doc.addPage(); y = 40; }
  box(L, y, CW, th, '#fafafa', '#e8e8e8');
  t('TERMS & CONDITIONS', L + 12, y + 8, { size: 8, bold: true, color: '#333' });
  let ly = y + 22, ry = y + 22;
  terms.forEach((x, i) => {
    const left = i < 5, xx = left ? L + 12 : L + 12 + colW + 16, yy = left ? ly : ry;
    const [head, ...rest] = x.split(':');
    doc.font('b').fontSize(7.5).fillColor('#333').text(`${i + 1}. ${head}:`, xx, yy, { width: colW, continued: true }).font('r').fillColor('#555').text(rest.join(':'));
    if (left) ly += hs[i]; else ry += hs[i];
  });
  y += th + 10;

  if (prop.caretaker_name || prop.caretaker_phone) {
    box(L, y, CW, 34, '#fafafa', '#e8e8e8');
    t('PROPERTY CONTACT', L + 12, y + 7, { size: 8, bold: true, color: '#333' });
    t(`${prop.caretaker_name || ''}${prop.caretaker_phone ? ` · ${prop.caretaker_phone}` : ''}`, L + 12, y + 19, { size: 9, color: '#555' });
    y += 44;
  }

  doc.save().moveTo(L, y).lineTo(R, y).lineWidth(0.5).stroke('#e8e8e8').restore();
  t(`StayDekho · Udaipur, Rajasthan · ${d.phone}`, L, y + 8, { size: 8, color: '#aaa' });
  t(`${d.invoiceNo} · Generated ${new Date().toLocaleDateString('en-IN')}`, L, y + 8, { size: 8, color: '#aaa', align: 'right', width: CW });
  doc.end();
  return done;
}

async function invoicePdf(bookingId) {
  const booking = await Booking.findById(bookingId).lean();
  if (!booking) throw Object.assign(new Error('Booking not found'), { status: 404 });
  const prop = (await Property.findById(booking.property_id).lean()) || {};
  const d = await invoiceData(booking);
  const buffer = await invoicePdfBuffer(booking, prop, d);
  return { buffer, filename: `StayDekho-${d.invoiceNo}.pdf`, data: d, booking };
}

module.exports = { addonLines, invoiceData, invoicePdf, invoicePdfBuffer };
