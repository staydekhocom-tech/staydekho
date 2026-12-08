// Every WhatsApp number in our DB is stored as plain digits with country
// code (919876543210). Bare 10-digit numbers are assumed Indian.
function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = '91' + d;
  return d;
}

module.exports = { normalizePhone };
