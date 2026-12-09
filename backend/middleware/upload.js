// ── Property image uploads → Cloudinary ───────────────────
// Files are held in memory, checked by their real content (magic bytes, not
// just the extension a client claims), then streamed to Cloudinary. Each
// file's `path` is set to the Cloudinary https URL, same as before.
const cloudinary = require('cloudinary').v2;
const multer = require('multer');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key:    process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

const MAX_MB = 15;
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp'];

// Real file type from the first bytes — a renamed .exe/.html is rejected.
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

const mem = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 70 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME.includes(file.mimetype)) return cb(null, true);
    const err = new Error('Only JPG, PNG or WEBP images are allowed');
    err.status = 400;
    cb(err);
  },
});

function uploadOne(file) {
  return new Promise((resolve, reject) => {
    if (!sniffImage(file.buffer)) {
      const err = new Error(`"${String(file.originalname).slice(0, 60)}" is not a valid image file`);
      err.status = 400;
      return reject(err);
    }
    const stream = cloudinary.uploader.upload_stream(
      { folder: 'staydekho_uploads', resource_type: 'image', allowed_formats: ['jpg', 'png', 'jpeg', 'webp'] },
      (err, result) => {
        if (err) return reject(err);
        file.path = result.secure_url;
        file.filename = result.public_id;
        delete file.buffer;           // free memory as soon as it's uploaded
        resolve();
      }
    );
    stream.end(file.buffer);
  });
}

async function toCloudinary(req, _res, next) {
  try {
    const files = req.file ? [req.file]
      : Array.isArray(req.files) ? req.files
      : req.files ? Object.values(req.files).flat() : [];
    for (let i = 0; i < files.length; i += 5) {          // 5 at a time
      await Promise.all(files.slice(i, i + 5).map(uploadOne));
    }
    next();
  } catch (e) {
    next(e);
  }
}

// Same call shape as multer: upload.array('images', 70) / upload.single('x')
module.exports = {
  array:  (name, max) => [mem.array(name, max), toCloudinary],
  single: (name)      => [mem.single(name), toCloudinary],
};
