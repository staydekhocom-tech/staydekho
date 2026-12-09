// Inbound WhatsApp media is short-lived: Meta gives only an id that needs our
// token, Interakt's links expire. Copy every file to Cloudinary once, so the
// inbox can show it forever and it survives the provider switch.
const axios = require('axios');
const wa = require('./waProvider');

let cloudinary = null;
try {
  const { v2: cld } = require('cloudinary');
  if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_CLOUD_NAME !== 'your_cloud_name') {
    cld.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
    cloudinary = cld;
  }
} catch { /* optional */ }

const MAX_BYTES = 25 * 1024 * 1024;

function upload(buffer, media_type, filename) {
  // Audio counts as "video" in Cloudinary; documents go up as raw so PDF
  // delivery restrictions on image resources don't block them.
  const resource_type = media_type === 'image' || media_type === 'sticker' ? 'image'
    : media_type === 'document' ? 'raw' : 'video';
  const opts = { folder: 'staydekho/whatsapp', resource_type };
  if (resource_type === 'raw' && filename) { opts.public_id = `${Date.now()}-${filename.replace(/[^\w.-]+/g, '_')}`; }
  return new Promise((resolve, reject) => {
    cloudinary.uploader.upload_stream(opts, (err, r) => err ? reject(err) : resolve(r.secure_url)).end(buffer);
  });
}

async function rehost(msg) {
  if (!cloudinary || !msg.media_type) return null;
  if (msg.media_url && msg.media_url.includes('res.cloudinary.com')) return null;
  let buffer, mime = msg.media_mime;
  if (msg.media_id && msg.provider === 'meta') {
    const meta = wa.get('meta');
    if (!meta.isConfigured()) return null;
    ({ buffer, mime } = await meta.downloadMedia(msg.media_id));
  } else if (msg.media_url) {
    const r = await axios.get(msg.media_url, { responseType: 'arraybuffer', maxContentLength: MAX_BYTES, timeout: 30000 });
    buffer = Buffer.from(r.data);
    mime = mime || r.headers['content-type'] || '';
  } else return null;
  if (!buffer || buffer.length > MAX_BYTES) return null;

  const url = await upload(buffer, msg.media_type, msg.media_filename);
  msg.media_url = url;
  if (mime) msg.media_mime = mime;
  await msg.save();
  require('./waInbox').events.emit('update', { lead_id: msg.lead_id?.toString() || null, message: msg.toJSON() });
  return url;
}

// res.cloudinary.com/<cloud>/<raw|image|video>/upload/v123/<public_id>[.ext]
function parseCloudinaryUrl(url) {
  const m = String(url || '').match(/^https?:\/\/res\.cloudinary\.com\/[^/]+\/(image|video|raw)\/upload\/(?:v\d+\/)?(.+)$/);
  if (!m) return null;
  const resource_type = m[1];
  const path = decodeURIComponent(m[2].split('?')[0]);
  // Raw public ids keep their extension; image/video ids don't.
  if (resource_type === 'raw') return { resource_type, public_id: path, format: undefined };
  const dot = path.lastIndexOf('.');
  return dot > 0 ? { resource_type, public_id: path.slice(0, dot), format: path.slice(dot + 1) } : { resource_type, public_id: path, format: undefined };
}

// The account blocks public delivery of PDFs/ZIPs, so documents are pulled
// through the signed download API instead of their res.cloudinary.com URL.
async function openFile(url) {
  const p = cloudinary && parseCloudinaryUrl(url);
  const tries = [];
  if (p) tries.push(cloudinary.utils.private_download_url(p.public_id, p.format, { resource_type: p.resource_type, type: 'upload', expires_at: Math.floor(Date.now() / 1000) + 300 }));
  tries.push(url);
  let lastErr;
  for (const u of tries) {
    try {
      const r = await axios.get(u, { responseType: 'stream', timeout: 30000, maxContentLength: MAX_BYTES });
      return { stream: r.data, contentType: r.headers['content-type'] || '', length: r.headers['content-length'] };
    } catch (e) { lastErr = e; }
  }
  throw new Error(`File not available (${lastErr?.response?.status || lastErr?.message || 'error'})`);
}

module.exports = { rehost, openFile, parseCloudinaryUrl };
