process.env.YTDL_NO_UPDATE = '1';
const { axios, get, need, fail, cap, T, UA, safeUrl, safeOpts, sget, flag } = require('../lib/h');
const cheerio = require('cheerio');
const ytdl = require('@distube/ytdl-core');
const JSZip = require('jszip');
const ytcookies = require('../lib/ytcookies');

function ytdlOpts() {
  const agent = ytcookies.getAgent();
  return agent ? { agent } : {};
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

async function cobalt(url, extra = {}) {
  const base = process.env.COBALT_API_URL;
  if (!base) fail('Set COBALT_API_URL (your own cobalt instance) in Railway Variables.', 501);
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (process.env.COBALT_API_KEY) headers.Authorization = 'Api-Key ' + process.env.COBALT_API_KEY;
  return (await axios.post(base, { url, ...extra }, { headers, timeout: 25000 })).data;
}
async function yt(q, type) {
  need(q, 'url');
  if (!ytdl.validateURL(q.url)) fail('Invalid YouTube URL');
  const t = type || q.type || 'all';
  const audio = t === 'mp3';
  const opts = ytdlOpts();
  try {
    if (flag(q.stream)) {
      const info = await ytdl.getInfo(q.url, opts);
      const f = ytdl.chooseFormat(info.formats, { filter: audio ? 'audioonly' : 'audioandvideo', quality: audio ? 'highestaudio' : 'highest' });
      const mime = (f.mimeType || '').split(';')[0] || (audio ? 'audio/mp4' : 'video/mp4');
      return { __stream: ytdl.downloadFromInfo(info, { format: f, ...opts }), type: mime, filename: `${audio ? 'audio' : 'video'}.${f.container || (audio ? 'm4a' : 'mp4')}` };
    }
    const info = await ytdl.getInfo(q.url, opts);
    const d = info.videoDetails;
    const pick = filter => { try { return ytdl.chooseFormat(info.formats, { filter }).url; } catch { return null; } };
    const r = { note: 'Links work only from the server IP. Add &stream=1 to download through this API. Audio is m4a/webm (not converted to MP3).', title: d.title, author: d.author.name, seconds: d.lengthSeconds, thumbnail: d.thumbnails.at(-1).url };
    if (t !== 'mp4') r.audio = pick('audioonly');
    if (t !== 'mp3') r.video = pick('audioandvideo');
    return r;
  } catch (e) {
    if (e.status) throw e;
    // YouTube changes often and blocks datacenter IPs. Use cobalt if you configured it.
    if (process.env.COBALT_API_URL) return cobalt(q.url, audio ? { downloadMode: 'audio' } : { videoQuality: q.quality || '720' });
    fail(`YouTube extraction failed (${e.message}). Upload fresh cookies at /admin/yt-cookies or set COBALT_API_URL for a fallback.`, 502);
  }
}

async function ytInfo(q) {
  need(q, 'url');
  if (!ytdl.validateURL(q.url)) fail('Invalid YouTube URL');
  const opts = ytdlOpts();
  try {
    const info = await ytdl.getInfo(q.url, opts);
    const d = info.videoDetails || {};
    const secs = Number(d.lengthSeconds) || 0;
    const seen = new Set();
    const formats = [];
    for (const f of info.formats || []) {
      const kind = f.hasVideo && f.hasAudio ? 'video+audio' : f.hasVideo ? 'video' : f.hasAudio ? 'audio' : 'other';
      const quality = f.qualityLabel || (f.audioBitrate ? `${f.audioBitrate}kbps` : (f.quality || 'unknown'));
      const key = `${kind}:${f.container || ''}:${quality}`;
      if (seen.has(key)) continue;
      seen.add(key);
      formats.push({
        itag: f.itag,
        type: kind,
        container: f.container || null,
        quality,
        fps: f.fps || null,
        audio_bitrate: f.audioBitrate || null,
        mime: (f.mimeType || '').split(';')[0] || null,
        size_bytes: f.contentLength ? Number(f.contentLength) : null
      });
      if (formats.length >= 20) break;
    }
    return {
      id: d.videoId || null,
      url: d.video_url || q.url,
      title: d.title || null,
      channel: d.author?.name || d.ownerChannelName || null,
      channel_url: d.author?.channel_url || null,
      duration_seconds: secs,
      duration: fmtDuration(secs),
      views: Number(d.viewCount) || 0,
      publish_date: d.publishDate || d.uploadDate || null,
      description: cap(d.description || '', 1500),
      thumbnail: (d.thumbnails && d.thumbnails.length) ? d.thumbnails[d.thumbnails.length - 1].url : null,
      is_live: !!d.isLiveContent,
      formats
    };
  } catch (e) {
    if (e.status) throw e;
    fail(`YouTube info lookup failed (${e.message}). Upload fresh cookies at /admin/yt-cookies if YouTube blocked this server.`, 502);
  }
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}

function parseJson3Captions(data) {
  const events = Array.isArray(data?.events) ? data.events : [];
  const lines = [];
  for (const ev of events) {
    if (!Array.isArray(ev.segs)) continue;
    const text = decodeEntities(ev.segs.map(s => s.utf8 || '').join('')).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const startSec = Math.max(0, Math.floor((Number(ev.tStartMs) || 0) / 1000));
    lines.push({ start_sec: startSec, timestamp: fmtDuration(startSec), text });
  }
  return lines;
}

function parseXmlCaptions(xml) {
  const $ = cheerio.load(String(xml || ''), { xmlMode: true });
  const lines = [];
  $('text').each((_, el) => {
    const startSec = Math.max(0, Math.floor(Number($(el).attr('start')) || 0));
    const text = decodeEntities($(el).text()).replace(/\s+/g, ' ').trim();
    if (!text) return;
    lines.push({ start_sec: startSec, timestamp: fmtDuration(startSec), text });
  });
  return lines;
}

async function ytTranscript(q) {
  need(q, 'url');
  if (!ytdl.validateURL(q.url)) fail('Invalid YouTube URL');
  const reqLang = q.lang !== undefined && String(q.lang).trim() !== '' ? String(q.lang).trim().toLowerCase() : '';
  if (reqLang && !/^[a-z]{2,8}(?:-[a-z0-9]{2,8})?$/.test(reqLang)) {
    fail("Invalid 'lang' code (e.g. en, ur, hi, ar, en-us)");
  }
  const opts = ytdlOpts();
  let info;
  try {
    info = await ytdl.getInfo(q.url, opts);
  } catch (e) {
    if (e.status) throw e;
    fail(`YouTube transcript lookup failed (${e.message}). Upload fresh cookies at /admin/yt-cookies if YouTube blocked this server.`, 502);
  }

  const tracks = info.player_response?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  if (!tracks.length) fail('No captions or transcript available for this video.', 404);

  const avail = [...new Set(tracks.map(t => String(t.languageCode || '').toLowerCase()).filter(Boolean))];
  const pickTrack = lang => {
    const exact = tracks.filter(t => String(t.languageCode || '').toLowerCase() === lang);
    if (exact.length) return exact.find(t => t.kind !== 'asr') || exact[0];
    const pref = tracks.filter(t => String(t.languageCode || '').toLowerCase().startsWith(lang + '-'));
    if (pref.length) return pref.find(t => t.kind !== 'asr') || pref[0];
    return null;
  };

  let track = null;
  if (reqLang) {
    track = pickTrack(reqLang);
    if (!track) fail(`No captions found for language '${reqLang}'. Available languages: ${avail.join(', ')}`, 404);
  } else {
    track = pickTrack('en') || tracks.find(t => t.kind !== 'asr') || tracks[0];
  }
  if (!track?.baseUrl) fail('Caption track URL missing for this video.', 404);

  const capUrl = new URL(safeUrl(track.baseUrl));
  capUrl.searchParams.set('fmt', 'json3');

  let lines = [];
  try {
    const res = await axios.get(safeUrl(capUrl.href), {
      ...safeOpts,
      headers: { 'User-Agent': UA },
      timeout: 15000,
      maxContentLength: 5 * 1024 * 1024
    });
    if (typeof res.data === 'object' && res.data?.events) {
      lines = parseJson3Captions(res.data);
    } else if (typeof res.data === 'string' && res.data.trim().startsWith('{')) {
      lines = parseJson3Captions(JSON.parse(res.data));
    } else {
      lines = parseXmlCaptions(res.data);
    }
  } catch (e) {
    // Fallback to default XML caption endpoint if fmt=json3 failed
    try {
      const res = await axios.get(safeUrl(track.baseUrl), {
        ...safeOpts,
        headers: { 'User-Agent': UA },
        timeout: 15000,
        maxContentLength: 5 * 1024 * 1024,
        responseType: 'text'
      });
      lines = parseXmlCaptions(res.data);
    } catch (e2) {
      if (e2.status) throw e2;
      fail(`Failed to fetch caption track (${e2.message})`, 502);
    }
  }

  if (!lines.length) fail('Captions track is empty for this video.', 404);
  const plainFull = lines.map(l => l.text).join(' ').replace(/\s+/g, ' ').trim();
  const MAX_TEXT = 50000;
  const d = info.videoDetails || {};
  return {
    id: d.videoId || null,
    url: d.video_url || q.url,
    title: d.title || null,
    language: track.languageCode || reqLang || 'unknown',
    language_name: track.name?.simpleText || track.name?.runs?.[0]?.text || track.languageCode || 'Unknown',
    is_auto: track.kind === 'asr',
    available_languages: avail,
    line_count: lines.length,
    lines: lines.slice(0, 1500),
    plain_text: plainFull.slice(0, MAX_TEXT),
    truncated: plainFull.length > MAX_TEXT || lines.length > 1500
  };
}

async function tikwm(q) {
  need(q, 'url');
  const d = (await get('https://www.tikwm.com/api/', { params: { url: q.url, hd: 1 } })).data;
  if (!d) fail('Video not found', 404);
  return d;
}
async function og(url) {
  const $ = cheerio.load(await sget(url));
  const m = p => $(`meta[property="${p}"]`).attr('content');
  return { title: m('og:title'), image: m('og:image'), video: m('og:video') || m('og:video:url') || m('og:video:secure_url') };
}

module.exports = [
  T('ytdl', 'YouTube Downloader', 'downloader', 'Download YouTube videos or audio by link.', ['url', 'type', 'stream'], q => yt(q)),
  T('ytmp3', 'YouTube MP3 Downloader', 'downloader', 'YouTube audio (m4a/webm, not converted to MP3).', ['url', 'stream'], q => yt(q, 'mp3')),
  T('ytmp4', 'YouTube MP4 Downloader', 'downloader', 'YouTube link to MP4 video.', ['url', 'stream'], q => yt(q, 'mp4')),
  T('yttranscript', 'YouTube Transcript', 'downloader', 'YouTube video captions as timestamped lines and plain text. Optional lang (en, ur, ar...).', ['url', 'lang'], q => ytTranscript(q)),
  T('ytinfo', 'YouTube Video Info', 'downloader', 'YouTube video metadata (title, channel, duration, views, publish date, description, thumbnail, formats).', ['url'], q => ytInfo(q)),
  T('ytmp4v2', 'YouTube MP4 V2', 'downloader', 'YouTube MP4 through a cobalt instance (more stable).', ['url'], async q => { need(q, 'url'); return cobalt(q.url, { videoQuality: q.quality || '720' }); }),
  T('ttdl', 'TikTok Downloader', 'downloader', 'TikTok video without watermark.', ['url'], async q => { const d = await tikwm(q); return { title: d.title, author: d.author?.nickname, video: d.play, hd: d.hdplay, music: d.music, cover: d.cover }; }),
  T('twitterdl', 'Twitter / X Downloader', 'downloader', 'Photos and videos from a tweet.', ['url'], async q => {
    need(q, 'url');
    const id = (q.url.match(/status\/(\d+)/) || [])[1]; if (!id) fail('Invalid tweet URL');
    const t = (await get(`https://api.fxtwitter.com/i/status/${id}`)).tweet;
    return { text: t.text, author: t.author?.name, media: (t.media?.all || []).map(m => ({ type: m.type, url: m.url })) };
  }),
  T('igdl', 'Instagram Downloader', 'downloader', 'Instagram reels, posts, stories.', ['url'], async q => { need(q, 'url'); return cobalt(q.url); }),
  T('fbdl', 'Facebook Downloader', 'downloader', 'Facebook public videos.', ['url'], async q => { need(q, 'url'); return cobalt(q.url); }),
  T('pinterest-video', 'Pinterest Video/GIF', 'downloader', 'Pinterest video or GIF.', ['url'], async q => { need(q, 'url'); const r = await og(q.url); if (!r.video) fail('No video found on this pin', 404); return r; }),
  T('pinterest-photo', 'Pinterest Photo', 'downloader', 'Pinterest photo (original quality).', ['url'], async q => { need(q, 'url'); const r = await og(q.url); return { title: r.title, image: (r.image || '').replace(/\/\d+x\//, '/originals/') }; }),
  T('capcut', 'CapCut Downloader', 'downloader', 'CapCut template video (best effort).', ['url'], async q => { need(q, 'url'); const r = await og(q.url); if (!r.video) fail('Video not found (page may need login)', 404); return r; }),
  T('mediafire', 'MediaFire Downloader', 'downloader', 'MediaFire direct link.', ['url'], async q => {
    need(q, 'url');
    const html = await sget(q.url);
    const scr = (html.match(/data-scrambled-url="([^"]+)"/) || [])[1];
    const link = scr ? Buffer.from(scr, 'base64').toString() : (html.match(/href="(https?:\/\/download[^"]+)"/) || [])[1];
    if (!link) fail('Download link not found', 404);
    const $ = cheerio.load(html);
    return { filename: $('.dl-btn-label').attr('title') || link.split('/').pop(), size: $('#downloadButton').text().replace(/\s+/g, ' ').trim(), download: link };
  }),
  T('gitclone', 'GitHub Repo Zip', 'downloader', 'Zip link of a GitHub repo. Add redirect=1 to download.', ['url', 'redirect'], q => {
    need(q, 'url');
    const m = q.url.match(/github\.com\/([^/]+)\/([^/#?]+)/); if (!m) fail('Invalid GitHub URL');
    const repo = m[2].replace(/\.git$/, '');
    const zip = `https://api.github.com/repos/${encodeURIComponent(m[1])}/${encodeURIComponent(repo)}/zipball`;
    return flag(q.redirect) ? { __redirect: zip } : { owner: m[1], repo, download: zip };
  }),
  T('web2zip', 'Website to Zip', 'downloader', 'Save a web page and its assets as a zip.', ['url'], async q => {
    need(q, 'url');
    const page = safeUrl(q.url), $ = cheerio.load(await sget(page)), zip = new JSZip(), base = new URL(page);
    const els = $('link[rel=stylesheet],script[src],img[src]').toArray().slice(0, 25);
    await Promise.all(els.map(async (el, i) => {
      const attr = el.attribs.href ? 'href' : 'src';
      try {
        const u = safeUrl(new URL(el.attribs[attr], base).href);
        const buf = (await axios.get(u, { ...safeOpts, responseType: 'arraybuffer', timeout: 10000, headers: { 'User-Agent': UA } })).data;
        const name = `assets/${i}_${(u.split('?')[0].split('/').pop() || 'file').slice(0, 40)}`;
        zip.file(name, buf); $(el).attr(attr, name);
      } catch {}
    }));
    zip.file('index.html', $.html());
    return { __bin: await zip.generateAsync({ type: 'nodebuffer' }), type: 'application/zip', filename: base.hostname + '.zip' };
  })
];
