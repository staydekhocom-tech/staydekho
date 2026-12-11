// Clean public URLs for villa pages: /villas/<slug>.
const { Property } = require('../db/models');

function baseSlug(name, location) {
  let s = String(name || '').split('|')[0];
  s = s.replace(/\bby\s+stay\s*dekho\b/ig, '').replace(/\bstaydekho\b/ig, '');
  s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const place = String(location || '').split(',')[0].trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (place && !s.split('-').includes(place.split('-')[0])) s = s ? `${s}-${place}` : place;
  s = s.slice(0, 70).replace(/-+[^-]*$/, m => (s.length >= 70 ? '' : m)).replace(/^-+|-+$/g, '');
  return s || 'villa';
}

async function uniqueSlug(base, selfId) {
  let s = base, n = 2;
  while (await Property.exists({ slug: s, ...(selfId ? { _id: { $ne: selfId } } : {}) })) s = `${base}-${n++}`;
  return s;
}

async function assign(doc) {
  if (!doc || doc.slug) return doc?.slug;
  const slug = await uniqueSlug(baseSlug(doc.name, doc.location), doc._id);
  await Property.updateOne({ _id: doc._id, $or: [{ slug: null }, { slug: { $exists: false } }] }, { $set: { slug } });
  return slug;
}

// Boot: give every property without one a slug (idempotent).
async function ensureAll() {
  const rows = await Property.find({ $or: [{ slug: null }, { slug: { $exists: false } }, { slug: '' }] }).select('_id name location slug').sort({ created_at: 1 }).lean();
  for (const r of rows) await assign({ ...r, slug: r.slug || undefined });
  return rows.length;
}

module.exports = { baseSlug, uniqueSlug, assign, ensureAll };
