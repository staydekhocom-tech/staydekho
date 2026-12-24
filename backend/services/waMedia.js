// Inbound WhatsApp media is short-lived: Meta gives only an id that needs our
// token, Interakt's links expire. Copy every file to Cloudinary once, so the
// inbox can show it forever and it survives the provider switch.
const axios = require('axios');
const crypto = require('crypto');
const { Readable } = require('stream');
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
// Our Cloudinary plan refuses raw files over 10 MB, so a bigger document is
// stored in pieces: "<url>?parts=3" is that file plus <public_id>.p2 and .p3.
const PART_BYTES = 9.5 * 1024 * 1024;
const MAX_PARTS = Math.ceil(MAX_BYTES / PART_BYTES);

function upload(buffer, media_type, filename) {
  // Audio counts as "video" in Cloudinary; documents go up as raw so PDF
  // delivery restrictions on image resources don't block them.
  const resource_type = media_type === 'image' || media_type === 'sticker' ? 'image'
    : media_type === 'document' ? 'raw' : 'video';
  const opts = { folder: 'staydekho/whatsapp', resource_type };
  if (resource_type === 'raw' && filename) { opts.public_id = `${Date.now()}-${filename.replace(/[^\w.-]+/g, '_')}`; }
  if (resource_type === 'raw' && buffer.length > PART_BYTES) return uploadParts(buffer, opts);
  return put(buffer, opts);
}
const put = (buffer, opts) => new Promise((resolve, reject) => {
  cloudinary.uploader.upload_stream(opts, (err, r) => err ? reject(err) : resolve(r.secure_url)).end(buffer);
});
async function uploadParts(buffer, opts) {
  const id = opts.public_id || `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const n = Math.ceil(buffer.length / PART_BYTES);
  const urls = await Promise.all(Array.from({ length: n }, (_, i) =>
    put(buffer.subarray(i * PART_BYTES, (i + 1) * PART_BYTES), { ...opts, public_id: i ? `${id}.p${i + 1}` : id })));
  return `${urls[0]}?parts=${n}`;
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
  const parts = p?.resource_type === 'raw' ? Number(String(url).match(/\?parts=(\d{1,2})$/)?.[1] || 1) : 1;
  if (parts > 1) return openParts(p, parts);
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

// Joined in memory (25 MB at most) so a missing piece is an error up front,
// never a cut-off file for the guest.
async function openParts(p, n) {
  if (n > MAX_PARTS) throw new Error('File not available (parts)');
  try {
    const bufs = await Promise.all(Array.from({ length: n }, (_, i) => axios.get(
      cloudinary.utils.private_download_url(i ? `${p.public_id}.p${i + 1}` : p.public_id, undefined, { resource_type: 'raw', type: 'upload', expires_at: Math.floor(Date.now() / 1000) + 300 }),
      { responseType: 'arraybuffer', timeout: 30000, maxContentLength: MAX_BYTES }).then(r => Buffer.from(r.data))));
    const all = Buffer.concat(bufs);
    return { stream: Readable.from([all]), contentType: '', length: all.length };
  } catch (e) { throw new Error(`File not available (${e.response?.status || e.message})`); }
}

// What the inbox may send, by extension. WhatsApp itself caps video/audio at
// 16 MB and only plays mp4/3gp video, so other video goes out as .mp4
// (Cloudinary converts on delivery).
const SEND_TYPES = {
  pdf: ['document', 'application/pdf'], doc: ['document', 'application/msword'],
  docx: ['document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xls: ['document', 'application/vnd.ms-excel'], xlsx: ['document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ppt: ['document', 'application/vnd.ms-powerpoint'], pptx: ['document', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  txt: ['document', 'text/plain'], csv: ['document', 'text/csv'],
  jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'], png: ['image', 'image/png'], webp: ['image', 'image/webp'],
  mp4: ['video', 'video/mp4'], '3gp': ['video', 'video/3gpp'], mov: ['video', 'video/mp4'], webm: ['video', 'video/mp4'], mkv: ['video', 'video/mp4'],
  mp3: ['audio', 'audio/mpeg'], m4a: ['audio', 'audio/mp4'], aac: ['audio', 'audio/aac'], ogg: ['audio', 'audio/ogg'], opus: ['audio', 'audio/ogg'], amr: ['audio', 'audio/amr'],
};
const SEND_LIMIT = { image: 5, video: 16, audio: 16, document: 25 };  // MB

async function uploadForSend(buffer, originalname) {
  if (!cloudinary) throw Object.assign(new Error('File storage is not configured'), { status: 503 });
  const ext = String(originalname || '').split('.').pop().toLowerCase();
  const t = SEND_TYPES[ext];
  if (!t) throw Object.assign(new Error('This file type can’t be sent on WhatsApp. Use PDF, Word, Excel, PowerPoint, photo, mp4 video or audio.'), { status: 400 });
  const [media_type, mime] = t;
  if (buffer.length > SEND_LIMIT[media_type] * 1024 * 1024) throw Object.assign(new Error(`WhatsApp allows ${media_type}s up to ${SEND_LIMIT[media_type]} MB`), { status: 400 });
  let url = await upload(buffer, media_type, originalname);
  if (media_type === 'video' && !/\.(mp4|3gp)$/i.test(url)) url = url.replace(/\.[a-z0-9]+$/i, '.mp4');
  return { url, media_type, mime, filename: String(originalname).replace(/[\r\n"]/g, '_').slice(0, 120), size: buffer.length };
}

// Short-lived public link for the provider to fetch a stored file from us.
const sig = s => crypto.createHmac('sha256', process.env.JWT_SECRET || 'dev').update('wa-file:' + s).digest('base64url');
// Interakt reads the file type from the end of the link, so it must end in
// the real file name ("….pdf"), never in the signature.
function signFileLink(base, url, mime, filename, hours = 12) {
  const payload = Buffer.from(JSON.stringify({ u: url, m: mime || '', e: Date.now() + hours * 3600e3 })).toString('base64url');
  const ext = [filename, url].map(x => String(x || '').replace(/\?parts=\d+$/, '').match(/\.([a-z0-9]{2,5})$/i)?.[1]).find(Boolean) || 'pdf';
  const name = String(filename || '').replace(/\.[^.]*$/, '').normalize('NFKD').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'file';
  return `${base}/api/wa/f/${payload}.${sig(payload)}/${name}.${ext.toLowerCase()}`;
}
function readFileToken(token) {
  const [payload, s] = String(token || '').split('.');
  if (!payload || !s) return null;
  const a = Buffer.from(sig(payload)), b = Buffer.from(s);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let d; try { d = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return null; }
  return d && d.e > Date.now() && parseCloudinaryUrl(d.u) ? d : null;
}

module.exports = { rehost, openFile, parseCloudinaryUrl, uploadForSend, signFileLink, readFileToken, upload, isConfigured: () => !!cloudinary };
