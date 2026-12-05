// Tools that WhatsApp MD bots commonly call from outside APIs (AI chat, AI photo edit, TTS, stalkers, anime, lyrics...).
const { axios, get, need, fail, T, safeUrl, safeOpts, cap, clean, UA } = require('../lib/h');

async function llm(prompt, system, model) {
  const gk = process.env.GROQ_API_KEY, gem = process.env.GEMINI_API_KEY;
  if (!gk && !gem) fail('Set GROQ_API_KEY (console.groq.com) or GEMINI_API_KEY (aistudio.google.com) in Railway Variables.', 501);
  if (gk) {
    try {
      const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }];
      const r = await axios.post('https://api.groq.com/openai/v1/chat/completions', { model: model || process.env.GPT_MODEL || 'openai/gpt-oss-120b', messages }, { headers: { Authorization: 'Bearer ' + gk }, timeout: 60000 });
      return r.data.choices[0].message.content;
    } catch (e) { if (!gem) throw e; }
  }
  const m = process.env.GEMINI_MODEL || 'gemini-2.5-flash', body = { contents: [{ parts: [{ text: prompt }] }] };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const r = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${gem}`, body, { timeout: 60000 });
  return r.data.candidates[0].content.parts.map(p => p.text || '').join('');
}

const STYLES = {
  hijab: 'Edit this photo so the person wears a tasteful, modest hijab (headscarf) that fits naturally. Keep the face, identity, expression, pose, lighting and background unchanged.',
  ghibli: 'Redraw this photo in the style of a hand-painted Studio Ghibli anime film. Keep the same people, composition and pose.',
  figure: 'Turn the person in this photo into a realistic collectible PVC figurine standing on a desk, with a product box behind it. Keep the likeness.',
  japanese: 'Restyle the person in this photo as Japanese anime artwork. Keep identity, pose and clothing.',
  blonde: "Change the person's hair color to natural blonde. Keep everything else identical.",
  mekah: 'Place the person in front of the Kaaba at Masjid al-Haram in Mecca, realistic and respectful. Keep the face unchanged.',
  hd: 'Enhance this photo: sharpen details, reduce noise, improve clarity and lighting. Keep the content identical.',
  cartoon: 'Turn this photo into a clean 3D cartoon-style illustration. Keep identity and pose.',
  sketch: 'Turn this photo into a detailed pencil sketch. Keep the composition.'
};

const chunks = (t, n) => { const out = []; let l = ''; for (const w of t.split(/\s+/)) { if (l && (l + ' ' + w).length > n) { out.push(l); l = w; } else l = l ? l + ' ' + w : w; } if (l) out.push(l); return out; };
const jikan = p => get('https://api.jikan.moe/v4' + p, { timeout: 20000 }).then(r => r.data);
const anime = a => ({ title: a.title, japanese: a.title_japanese, type: a.type, episodes: a.episodes, status: a.status, score: a.score, rank: a.rank, year: a.year, season: a.season, genres: (a.genres || []).map(g => g.name), synopsis: cap(a.synopsis, 700), image: a.images?.jpg?.large_image_url, url: a.url });
const num = n => (n === undefined || n === null ? undefined : n);

module.exports = [
  T('aichat', 'AI Chat (any model)', 'ai', 'General AI chat. text = your message, optional system = instructions, model = model name.', ['text', 'system', 'model'], async q => {
    need(q, 'text');
    // gpt-promt style: "prompt" = instructions, "text" = the user's message
    const sys = q.system || (q.prompt && q.prompt !== q.text ? q.prompt : undefined);
    return llm(q.text, sys, q.model);
  }),


  T('editfoto', 'AI Photo Edit', 'image', 'Edit a photo with AI. url = image link, prompt = what to change, or style = hijab | ghibli | figure | japanese | blonde | mekah | hd | cartoon | sketch.', ['url', 'prompt', 'style'], async q => {
    need(q, 'url');
    const key = process.env.GEMINI_API_KEY; if (!key) fail('Set GEMINI_API_KEY in Railway Variables (free at aistudio.google.com).', 501);
    const prompt = clean(q.prompt) || STYLES[String(q.style || '').toLowerCase()];
    if (!prompt) fail("Give a 'prompt' (what to change) or a 'style': " + Object.keys(STYLES).join(', '));
    const img = await axios.get(safeUrl(q.url), { ...safeOpts, responseType: 'arraybuffer', timeout: 20000, maxContentLength: 8e6 });
    const mime = String(img.headers['content-type'] || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!/^image\//.test(mime)) fail('URL is not an image');
    const model = process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image';
    const r = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
      { contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: Buffer.from(img.data).toString('base64') } }] }], generationConfig: { responseModalities: ['IMAGE', 'TEXT'] } }, { timeout: 90000 });
    const parts = r.data.candidates?.[0]?.content?.parts || [], p = parts.find(x => x.inlineData || x.inline_data);
    if (!p) fail('The AI returned no image: ' + cap(parts.map(x => x.text || '').join(' ') || 'blocked by safety filters', 200), 502);
    const d = p.inlineData || p.inline_data;
    return { __bin: Buffer.from(d.data, 'base64'), type: d.mimeType || d.mime_type || 'image/png' };
  }),

  T('tts', 'Text to Speech', 'tools', 'Text to speech MP3. lang = en, ur, hi, ar, id ... (auto-detected if empty).', ['text', 'lang'], async q => {
    need(q, 'text');
    const text = clean(q.text).slice(0, 1000);
    const lang = String(q.lang || (/[\u0600-\u06FF]/.test(text) ? 'ur' : /[\u0900-\u097F]/.test(text) ? 'hi' : 'en')).replace(/[^a-zA-Z-]/g, '').slice(0, 8) || 'en';
    const bufs = [];
    for (const part of chunks(text, 180)) {
      const r = await axios.get('https://translate.google.com/translate_tts', { params: { ie: 'UTF-8', q: part, tl: lang, client: 'tw-ob' }, responseType: 'arraybuffer', headers: { 'User-Agent': UA, Referer: 'https://translate.google.com/' }, timeout: 20000 });
      bufs.push(Buffer.from(r.data));
    }
    return { __bin: Buffer.concat(bufs), type: 'audio/mpeg', filename: 'tts.mp3' };
  }),

  T('aio', 'All-in-One Downloader', 'downloader', 'Paste any supported link (YouTube, TikTok, Instagram, Facebook, X/Twitter, CapCut, MediaFire).', ['url'], async q => {
    need(q, 'url');
    const h = new URL(safeUrl(q.url)).hostname.replace(/^www\./, '');
    const map = [[/youtu\.?be/, 'ytdl'], [/tiktok|douyin/, 'ttdl'], [/instagram/, 'igdl'], [/facebook|fb\.watch|fb\.com/, 'fbdl'], [/twitter|(^|\.)x\.com$/, 'twitterdl'], [/capcut/, 'capcut'], [/mediafire/, 'mediafire']];
    const hit = map.find(([re]) => re.test(h));
    if (!hit) fail('Unsupported site: ' + h);
    const tool = require('./index').find(t => t.name === hit[1]);
    return tool.run({ url: q.url });
  }),

  T('ttstalk', 'TikTok Profile Stalk', 'tools', 'TikTok profile info by username.', ['username'], async q => {
    need(q, 'username');
    const u = String(q.username).replace(/^@/, '').trim();
    const d = (await get('https://www.tikwm.com/api/user/info', { params: { unique_id: u }, timeout: 20000 }));
    if (d.code !== 0 || !d.data) fail('TikTok user not found', 404);
    const { user, stats } = d.data;
    return { username: user.uniqueId, nickname: user.nickname, bio: user.signature, verified: user.verified, private: user.privateAccount, avatar: user.avatarLarger, followers: stats.followerCount, following: stats.followingCount, likes: stats.heartCount, videos: stats.videoCount };
  }),

  T('robloxstalk', 'Roblox Player Stalk', 'tools', 'Roblox profile info by username.', ['username'], async q => {
    need(q, 'username');
    const ids = (await axios.post('https://users.roblox.com/v1/usernames/users', { usernames: [clean(q.username)], excludeBannedUsers: false }, { timeout: 15000 })).data.data;
    if (!ids.length) fail('Roblox user not found', 404);
    const id = ids[0].id;
    const [p, f, fo] = await Promise.allSettled([get(`https://users.roblox.com/v1/users/${id}`), get(`https://friends.roblox.com/v1/users/${id}/friends/count`), get(`https://friends.roblox.com/v1/users/${id}/followers/count`)]);
    const u = p.status === 'fulfilled' ? p.value : {};
    return { id, username: u.name || ids[0].name, display_name: u.displayName, description: cap(u.description, 400), created: u.created, banned: u.isBanned, friends: f.value?.count, followers: fo.value?.count, profile: `https://www.roblox.com/users/${id}/profile` };
  }),

  T('lyrics', 'Song Lyrics', 'searching', 'Find song lyrics. text = song name (and artist).', ['text'], async q => {
    need(q, 'text');
    const r = await get('https://lrclib.net/api/search', { params: { q: q.text }, timeout: 20000 });
    const s = (Array.isArray(r) ? r : []).find(x => x.plainLyrics);
    if (!s) fail('Lyrics not found', 404);
    return { title: s.trackName, artist: s.artistName, album: s.albumName, lyrics: s.plainLyrics };
  }),

  T('lifefact', 'Random Fact', 'fun', 'A random interesting fact.', [], async () => {
    const r = await get('https://uselessfacts.jsph.pl/api/v2/facts/random', { params: { language: 'en' }, timeout: 15000 });
    return r.text;
  }),

  T('usernamegen', 'Username Generator', 'tools', 'Cool username ideas. text = a word or name to build on (optional).', ['text'], async q => {
    const base = (clean(q.text) || 'cool').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'cool';
    const pre = ['x', 'the', 'real', 'its', 'mr', 'dark', 'pro', 'neo'], suf = ['x', 'official', 'xd', 'zone', 'hub', 'king', 'ify', '_', 'gg'], r = n => Math.floor(Math.random() * n);
    const out = new Set();
    while (out.size < 10) out.add([`${pre[r(8)]}_${base}`, `${base}${suf[r(9)]}`, `${base}${10 + r(990)}`, `${base}.${suf[r(9)]}`, `${pre[r(8)]}${base}${r(99)}`][r(5)]);
    return [...out];
  }),

  T('phishcheck', 'Link Safety Check', 'tools', 'Quick heuristic check of a link for phishing signs (not a guarantee).', ['url'], async q => {
    need(q, 'url');
    let u; try { u = new URL(/^https?:\/\//i.test(q.url) ? q.url : 'https://' + q.url); } catch { fail('Invalid URL'); }
    const h = u.hostname.toLowerCase(), flags = [];
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) flags.push('Uses a raw IP address');
    if (h.includes('xn--')) flags.push('Punycode (look-alike characters)');
    if (h.split('.').length > 4) flags.push('Many subdomains');
    if (/@/.test(u.href.split('?')[0])) flags.push("Contains '@' in the address");
    if (/\.(tk|ml|ga|cf|gq|xyz|top|click|zip|mov|work|loan)$/.test(h)) flags.push('Often-abused domain ending');
    if (/(login|verify|secure|account|update|bank|wallet|free|gift|claim|prize)/.test(h)) flags.push('Suspicious keyword in domain');
    if (u.protocol !== 'https:') flags.push('Not HTTPS');
    if (/(bit\.ly|tinyurl|t\.co|cutt\.ly|is\.gd|rb\.gy)$/.test(h)) flags.push('Shortened link, real target hidden');
    return { host: h, risk: flags.length >= 3 ? 'high' : flags.length ? 'medium' : 'low', flags, note: 'Heuristic only. Always be careful with unknown links.' };
  }),

  T('animeinfo', 'Anime Info', 'fun', 'Anime details. text = anime name.', ['text'], async q => {
    need(q, 'text');
    const d = await jikan('/anime?limit=1&sfw=true&q=' + encodeURIComponent(q.text));
    if (!d.length) fail('Anime not found', 404);
    return anime(d[0]);
  }),
  T('topanime', 'Top Anime', 'fun', 'Top ranked anime list. limit = 1-25.', ['limit'], async q => (await jikan('/top/anime?sfw=true&limit=' + Math.min(25, Math.max(1, parseInt(q.limit, 10) || 10)))).map(a => ({ rank: a.rank, title: a.title, score: a.score, episodes: a.episodes, url: a.url }))),
  T('animeseason', 'Anime This Season', 'fun', 'Anime airing this season.', ['limit'], async q => (await jikan('/seasons/now?sfw=true&limit=' + Math.min(25, Math.max(1, parseInt(q.limit, 10) || 10)))).map(a => ({ title: a.title, score: num(a.score), episodes: a.episodes, broadcast: a.broadcast?.string, url: a.url }))),
  T('animeschedule', 'Anime Schedule', 'fun', 'Airing schedule. day = monday ... sunday (default today).', ['day'], async q => {
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const day = String(q.day || days[new Date().getUTCDay()]).toLowerCase();
    if (!days.includes(day)) fail('day must be ' + days.join(', '));
    return { day, anime: (await jikan(`/schedules?filter=${day}&sfw=true&limit=15`)).map(a => ({ title: a.title, time: a.broadcast?.time, score: num(a.score), url: a.url })) };
  }),
  T('animecharacter', 'Anime Character', 'fun', 'Anime character info. text = character name.', ['text'], async q => {
    need(q, 'text');
    const d = await jikan('/characters?limit=1&q=' + encodeURIComponent(q.text));
    if (!d.length) fail('Character not found', 404);
    const c = d[0];
    return { name: c.name, kanji: c.name_kanji, nicknames: c.nicknames, favorites: c.favorites, about: cap(c.about, 700), image: c.images?.jpg?.image_url, url: c.url };
  })
];
