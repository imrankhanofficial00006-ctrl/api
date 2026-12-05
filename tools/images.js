const crypto = require('crypto');

// Pure-Buffer RIFF/WebP EXIF helper for WhatsApp sticker pack/author metadata
function vp8Info(type, data) {
  if (type === 'VP8 ' && data.length >= 10) {
    return { w: data.readUInt16LE(6) & 0x3fff, h: data.readUInt16LE(8) & 0x3fff, alpha: false };
  }
  if (type === 'VP8L' && data.length >= 5) {
    const bits = data.readUInt32LE(1);
    return { w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1, alpha: !!((bits >>> 28) & 1) };
  }
  return null;
}
function riffChunk(type, data) {
  const sz = Buffer.alloc(4);
  sz.writeUInt32LE(data.length);
  return Buffer.concat([Buffer.from(type, 'ascii'), sz, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}
function stickerExif(pack, author) {
  const meta = {
    'sticker-pack-id': crypto.randomBytes(16).toString('hex'),
    'sticker-pack-name': String(pack || ''),
    'sticker-pack-publisher': String(author || ''),
    emojis: ['']
  };
  const json = Buffer.from(JSON.stringify(meta), 'utf8');
  const head = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00]);
  const exif = Buffer.concat([head, Buffer.alloc(4), Buffer.from([0x16, 0x00, 0x00, 0x00]), json]);
  exif.writeUInt32LE(json.length, 14);
  return exif;
}
function attachStickerExif(webp, pack, author) {
  if (!Buffer.isBuffer(webp) || webp.length < 20 || webp.toString('ascii', 0, 4) !== 'RIFF' || webp.toString('ascii', 8, 12) !== 'WEBP') return webp;
  const chunks = [];
  let off = 12;
  while (off + 8 <= webp.length) {
    const type = webp.toString('ascii', off, off + 4);
    const size = webp.readUInt32LE(off + 4);
    const end = off + 8 + size + (size % 2);
    if (end > webp.length + 1) break;
    chunks.push({ type, data: webp.subarray(off + 8, off + 8 + size) });
    off = end;
  }
  const kept = chunks.filter(c => c.type !== 'EXIF');
  const vp8xIdx = kept.findIndex(c => c.type === 'VP8X');
  if (vp8xIdx >= 0) {
    const d = Buffer.from(kept[vp8xIdx].data);
    d[0] |= 0x08;
    kept[vp8xIdx] = { type: 'VP8X', data: d };
  } else {
    const img = kept.find(c => c.type === 'VP8 ' || c.type === 'VP8L');
    const info = (img && vp8Info(img.type, img.data)) || { w: 512, h: 512, alpha: true };
    const d = Buffer.alloc(10);
    d[0] = 0x08 | (info.alpha ? 0x10 : 0);
    d.writeUIntLE(info.w - 1, 4, 3);
    d.writeUIntLE(info.h - 1, 7, 3);
    kept.unshift({ type: 'VP8X', data: d });
  }
  kept.push({ type: 'EXIF', data: stickerExif(pack, author) });
  const body = Buffer.concat(kept.map(c => riffChunk(c.type, c.data)));
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

const { axios, get, need, fail, esc, wrap, tsp, card, dataUri, T, safeUrl, safeOpts, clean, cap } = require('../lib/h');
const F = 'Arial,Helvetica,sans-serif';
const WM = (x, y, c = '#6b6b8a', a = 'end') => `<text x="${x}" y="${y}" text-anchor="${a}" font-size="16" fill="${c}" font-family="${F}">ABDUL X TECH</text>`;

module.exports = [
  T('nulis', 'AI Handwriting', 'image', 'Text on ruled paper. Add format=png for PNG.', ['text', 'format'], q => {
    need(q, 'text');
    const lines = wrap(cap(q.text), 42), h = Math.max(300, lines.length * 42 + 120);
    const rules = lines.concat(['']).map((_, i) => `<line x1="30" x2="770" y1="${100 + i * 42}" y2="${100 + i * 42}" stroke="#9ec5ee" stroke-width="1.5"/>`).join('');
    return card(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="800" height="${h}"><rect width="800" height="${h}" fill="#fffdf5"/><line x1="70" x2="70" y1="0" y2="${h}" stroke="#f0a0a0" stroke-width="2"/>${rules}<text font-size="30" font-style="italic" fill="#1a237e" font-family="'Segoe Script','Comic Sans MS',cursive">${tsp(lines, 85, 92, 42)}</text>${WM(780, h - 14, '#bbb')}</svg>`, q);
  }),
  T('txt2img', 'Text to Image', 'image', 'Generate an image from a prompt.', ['prompt'], q => { need(q, 'prompt'); return { __redirect: `https://image.pollinations.ai/prompt/${encodeURIComponent(q.prompt)}?nologo=true` }; }),
  T('qrcodegenerator', 'QR Code Generator', 'image', 'Make a QR code PNG.', ['text'], async q => { need(q, 'text'); return { __bin: await require('qrcode').toBuffer(q.text, { width: 512, margin: 2 }), type: 'image/png' }; }),
  T('readqr', 'QR Code Reader', 'image', 'Read a QR code from an image URL.', ['url'], async q => {
    need(q, 'url');
    const Jimp = require('jimp'), jsQR = require('jsqr');
    const buf = (await axios.get(safeUrl(q.url), { ...safeOpts, responseType: 'arraybuffer' })).data;
    const im = await Jimp.read(Buffer.from(buf)), { data, width, height } = im.bitmap;
    const r = jsQR(new Uint8ClampedArray(data), width, height);
    if (!r) fail('No QR code found', 404);
    return { text: r.data };
  }),
  T('emojimix', 'Emoji Mix', 'image', 'Mix two emojis. Example: 😀 and 😍.', ['emoji1', 'emoji2'], async q => {
    need(q, 'emoji1', 'emoji2');
    if (!process.env.TENOR_API_KEY) fail('Set TENOR_API_KEY in Railway Variables (Google Cloud key with the Tenor API enabled).', 501);
    const d = await get('https://tenor.googleapis.com/v2/featured', { params: { key: process.env.TENOR_API_KEY, contentfilter: 'high', media_filter: 'png_transparent', component: 'proactive', collection: 'emoji_kitchen_v5', q: `${q.emoji1}_${q.emoji2}` } });
    const u = d.results?.[0]?.media_formats?.png_transparent?.url;
    if (!u) fail('This combination is not available', 404);
    return { url: u };
  }),
  T('welcome-goodbye-image', 'Welcome / Goodbye Card', 'image', 'Card with avatar. type = welcome or goodbye.', ['name', 'group', 'avatar', 'type', 'format'], async q => {
    need(q, 'name');
    const bye = q.type === 'goodbye', av = q.avatar ? await dataUri(q.avatar).catch(() => null) : null;
    const [a, b] = bye ? ['#f43f5e', '#7c3aed'] : ['#6366f1', '#06b6d4'];
    return card(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="900" height="420"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient><clipPath id="c"><circle cx="450" cy="120" r="70"/></clipPath></defs><rect width="900" height="420" rx="30" fill="url(#g)"/><circle cx="450" cy="120" r="76" fill="#fff"/>${av ? `<image xlink:href="${av}" x="380" y="50" width="140" height="140" clip-path="url(#c)" preserveAspectRatio="xMidYMid slice"/>` : `<circle cx="450" cy="120" r="70" fill="#ddd"/>`}<text x="450" y="250" text-anchor="middle" font-size="44" font-weight="700" fill="#fff" font-family="${F}">${bye ? 'GOODBYE' : 'WELCOME'}</text><text x="450" y="305" text-anchor="middle" font-size="36" fill="#fff" font-family="${F}">${esc(cap(q.name, 60))}</text><text x="450" y="350" text-anchor="middle" font-size="24" fill="#ffffffcc" font-family="${F}">${esc(cap(q.group, 80))}</text>${WM(880, 405, '#ffffffaa')}</svg>`, q);
  }),
  T('brat', 'Brat Style Text', 'image', 'Brat album style text image.', ['text', 'format'], q => {
    need(q, 'text');
    const lines = wrap(cap(q.text, 300).toLowerCase(), 14), fs = lines.length > 4 ? 70 : 100;
    return card(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="800" height="800"><defs><filter id="b"><feGaussianBlur stdDeviation="2"/></filter></defs><rect width="800" height="800" fill="#8ace00"/><text font-size="${fs}" fill="#000" filter="url(#b)" font-family="${F}">${tsp(lines, 40, 120, fs * 1.1)}</text></svg>`, q);
  }),
  T('qc', 'Quote Card', 'image', 'Quote card image.', ['text', 'name', 'format'], q => {
    need(q, 'text');
    const lines = wrap(cap(q.text), 36), h = 170 + lines.length * 44;
    return card(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="800" height="${h}"><rect width="800" height="${h}" rx="28" fill="#1b1730"/><text x="40" y="70" font-size="30" font-weight="700" fill="#a78bfa" font-family="${F}">${esc(cap(q.name || 'Anonymous', 60))}</text><text font-size="32" fill="#fff" font-family="${F}">${tsp(lines, 40, 128, 44)}</text>${WM(760, h - 20)}</svg>`, q);
  }),
  T('vcc', 'VCard Generator', 'image', 'Contact card (.vcf) file.', ['name', 'phone', 'email', 'org'], q => {
    need(q, 'name', 'phone');
    const v = `BEGIN:VCARD\nVERSION:3.0\nFN:${clean(q.name)}\nTEL;TYPE=CELL:${clean(q.phone)}\n${q.email ? `EMAIL:${clean(q.email)}\n` : ''}${q.org ? `ORG:${clean(q.org)}\n` : ''}END:VCARD\n`;
    return { __bin: Buffer.from(v), type: 'text/vcard', filename: clean(q.name).replace(/\W+/g, '_') + '.vcf' };
  }),
  T('removebg', 'Remove Background', 'image', 'Remove image background (needs remove.bg key).', ['url'], async q => {
    need(q, 'url');
    if (!process.env.REMOVEBG_API_KEY) fail('Set REMOVEBG_API_KEY in Railway Variables.', 501);
    const r = await axios.post('https://api.remove.bg/v1.0/removebg', { image_url: safeUrl(q.url), size: 'auto' }, { headers: { 'X-Api-Key': process.env.REMOVEBG_API_KEY }, responseType: 'arraybuffer' });
    return { __bin: Buffer.from(r.data), type: 'image/png' };
  }),
  T('imgtourl', 'Img to url', 'image', 'Upload an image URL to Catbox and get a link.', ['url'], async q => {
    need(q, 'url');
    const src = await axios.get(safeUrl(q.url), { ...safeOpts, responseType: 'arraybuffer', maxContentLength: 10e6 });
    const ct = String(src.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(png|jpe?g|gif|webp|bmp)$/.test(ct)) fail('URL is not a supported image (png, jpg, gif, webp, bmp)');
    const f = new FormData();
    f.append('reqtype', 'fileupload');
    f.append('fileToUpload', new Blob([src.data], { type: ct }), 'image.' + ct.split('/')[1].replace('jpeg', 'jpg'));
    const r = await fetch('https://catbox.moe/user/api.php', { method: 'POST', body: f });
    return { url: (await r.text()).trim() };
  }),
  T('tweet', 'Fake Tweet Card', 'image', 'Tweet style image.', ['name', 'username', 'text', 'avatar', 'format'], async q => {
    need(q, 'name', 'text');
    const lines = wrap(cap(q.text), 46), h = 190 + lines.length * 34, av = q.avatar ? await dataUri(q.avatar).catch(() => null) : null;
    return card(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="700" height="${h}"><defs><clipPath id="c"><circle cx="60" cy="60" r="28"/></clipPath></defs><rect width="700" height="${h}" rx="22" fill="#000" stroke="#2f3336"/>${av ? `<image xlink:href="${av}" x="32" y="32" width="56" height="56" clip-path="url(#c)"/>` : `<circle cx="60" cy="60" r="28" fill="#333"/>`}<text x="105" y="56" font-size="22" font-weight="700" fill="#e7e9ea" font-family="${F}">${esc(cap(q.name, 60))}</text><text x="105" y="84" font-size="19" fill="#71767b" font-family="${F}">@${esc((q.username || q.name).replace(/^@/, ''))}</text><text font-size="26" fill="#e7e9ea" font-family="${F}">${tsp(lines, 32, 140, 34)}</text>${WM(670, h - 18)}</svg>`, q);
  }),
  T('ssweb', 'Website Screenshot', 'image', 'Screenshot of any website.', ['url'], q => { need(q, 'url'); return { __redirect: 'https://image.thum.io/get/width/1280/crop/800/' + safeUrl(q.url) }; }),
  T('ocr', 'Image OCR (Gemini Vision)', 'image', 'Extract text from an image URL (max 5 MB) using Gemini Vision.', ['url'], async q => {
    need(q, 'url');
    const key = process.env.GEMINI_API_KEY;
    if (!key) fail('Set GEMINI_API_KEY in Railway Variables (free at aistudio.google.com).', 501);
    const target = safeUrl(q.url);
    const MAX_IMG = 5 * 1024 * 1024;
    let img;
    try {
      img = await axios.get(target, {
        ...safeOpts,
        responseType: 'arraybuffer',
        timeout: 15000,
        maxContentLength: MAX_IMG,
        maxBodyLength: MAX_IMG
      });
    } catch (e) {
      if (e.status) throw e;
      if (/maxContentLength|maxBodyLength/i.test(String(e.message || ''))) fail('Image exceeds maximum size of 5 MB', 413);
      fail(`Could not download image (${e.message})`, 502);
    }
    const buf = Buffer.from(img.data);
    if (!buf.length) fail('Image is empty', 400);
    if (buf.length > MAX_IMG) fail('Image exceeds maximum size of 5 MB', 413);
    const mime = String(img.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(jpeg|jpg|png|webp|gif|bmp|heic|heif)$/i.test(mime)) fail('URL must point to a valid image (jpg, png, webp, gif)');

    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    const prompt = 'Extract all visible text from this image accurately, preserving line breaks. Return strictly valid JSON with keys "text" (string, empty string if no text) and "language" (ISO name like "English", "Urdu", "Arabic", "Mixed", or "Unknown"). Do not include markdown fences or extra commentary.';
    const r = await axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
      {
        contents: [{
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mime === 'image/jpg' ? 'image/jpeg' : mime, data: buf.toString('base64') } }
          ]
        }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 }
      },
      { timeout: 45000, maxContentLength: 2e6 }
    );
    const raw = (r.data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
    let extracted = '';
    let language = 'Unknown';
    try {
      const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      extracted = String(parsed.text || '').trim();
      language = clean(parsed.language || 'Unknown').slice(0, 40) || 'Unknown';
    } catch {
      extracted = raw;
    }
    return { text: extracted, language, char_count: extracted.length };
  }),
  T('sticker', 'Image to WhatsApp Sticker', 'image', 'Convert an image URL to a 512x512 WebP sticker (optional pack & author EXIF).', ['url', 'pack', 'author'], async q => {
    need(q, 'url');
    const target = safeUrl(q.url);
    const pack = q.pack !== undefined ? clean(q.pack).slice(0, 64) : '';
    const author = q.author !== undefined ? clean(q.author).slice(0, 64) : '';
    const MAX_IMG = 10 * 1024 * 1024;
    let img;
    try {
      img = await axios.get(target, {
        ...safeOpts,
        responseType: 'arraybuffer',
        timeout: 15000,
        maxContentLength: MAX_IMG,
        maxBodyLength: MAX_IMG
      });
    } catch (e) {
      if (e.status) throw e;
      if (/maxContentLength|maxBodyLength/i.test(String(e.message || ''))) fail('Image exceeds maximum size of 10 MB', 413);
      fail(`Could not download image (${e.message})`, 502);
    }
    const buf = Buffer.from(img.data);
    if (!buf.length) fail('Image is empty', 400);
    if (buf.length > MAX_IMG) fail('Image exceeds maximum size of 10 MB', 413);
    const mime = String(img.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/[a-z0-9.+-]+$/i.test(mime)) fail('URL is not an image');

    const sharp = require('sharp');
    let webp = await sharp(buf, { animated: false, limitInputPixels: 40000000 })
      .rotate()
      .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp({ quality: 82 })
      .toBuffer();
    if (pack || author) {
      try { webp = attachStickerExif(webp, pack, author); } catch {}
    }
    return { __bin: webp, type: 'image/webp', filename: 'sticker.webp' };
  })
];
