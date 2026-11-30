// Booking lists never ship the guest ID photo data itself (govt IDs, and older
// entries can be large base64 blobs) — just how many there are. The photos are
// fetched one booking at a time via GET /api/admin/bookings/:id/guest-ids.
function withGuestIdCount(b) {
  const { guest_id_photos, ...rest } = b;
  let n = 0;
  try {
    const arr = JSON.parse(guest_id_photos || '[]');
    n = Array.isArray(arr) ? arr.length : 0;
  } catch { n = 0; }
  return { ...rest, guest_id_count: n };
}

module.exports = { withGuestIdCount };
