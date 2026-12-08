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

module.exports = { rehost };
