// Makes this API usable by Abdul MD: provider-style paths, param names and key names are all accepted.
const TEXTY = ['q', 'text', 'query', 'prompt', 'message', 'msg', 'content', 'input', 'teks', 'search', 'keyword', 'question', 's'];
const URLY = ['url', 'link', 'u', 'src', 'image', 'imageurl', 'img', 'video', 'audio', 'media', 'target', 'input'];

const HUMAN = 'Rewrite the text so it reads like natural human writing. Keep the meaning and language. Return only the rewritten text.';
const MATH = 'You are a math tutor. Solve the problem step by step, then give the final answer clearly. Reply in the language of the question.';
const SUMM = 'Summarize the text in a few clear sentences. Reply in the same language as the text.';
const CODE = 'You are a helpful expert coding assistant.';

// Known provider namespace prefixes allowed before the final endpoint segment
const ALLOWED_PREFIXES = new Set([
  'faa', 'api', 'v1', 'v2', 'ai', 'downloader', 'download', 'search', 'searching',
  'tools', 'image', 'maker', 'fun', 'anime', 'stalker', 'stalk', 'islamic',
  'canvas', 'random', 'information', 'info'
]);

// alias (last path segment, lowercase) -> [tool, preset query values]
const A = {};
const add = (tool, names, preset = {}) => names.forEach(n => { A[n] = [tool, preset]; });
add('aichat', ['gpt4o', 'gpt-4o', 'gpt4', 'chatgpt', 'openai', 'claude-ai', 'claude', 'jeeves-ai', 'ai-hyper', 'gpt-promt', 'gpt-prompt', 'glm4', 'kimi', 'simi', 'simi2', 'copilot', 'deepseek', 'llama', 'ai', 'chat', 'gemini-ai']);
add('aichat', ['blackbox', 'codegpt'], { system: CODE });
add('aichat', ['humanizer', 'humanize'], { system: HUMAN });
add('aichat', ['matematika', 'math', 'mathsolver'], { system: MATH });
add('aichat', ['ytsummarize', 'summarizer'], { system: SUMM });
for (const [alias, style] of Object.entries({ hijab: 'hijab', tohijab: 'hijab', ghibli: 'ghibli', toghibli: 'ghibli', figure: 'figure', tofigura: 'figure', tofigure: 'figure', japanese: 'japanese', tojapanese: 'japanese', toanime: 'japanese', blonde: 'blonde', toblonde: 'blonde', tomekah: 'mekah', hd: 'hd', tohd: 'hd', enhance: 'hd', remini: 'hd', hdr: 'hd', upscale: 'hd', cartoon: 'cartoon', tocartoon: 'cartoon', sketch: 'sketch', tosketch: 'sketch' }))
  add('editfoto', [alias], { style });
add('editfoto', ['editfoto', 'edit-foto', 'editimage', 'nano-banana', 'nanobanana', 'nano-banana-pro', 'aiedit', 'imgedit']);
add('txt2img', ['text2img', 'ai-createimg', 'createimg', 'gpt2image', 'flux', 'imagine', 'generateimage']);
add('tts', ['tts-legkap', 'ttsanime', 'ttselon', 'ttseminem', 'ttsgoku', 'ttsmickey', 'ttsnahida', 'texttospeech', 'say', 'voice']);
add('qrcodegenerator', ['qr-create', 'qrcustom', 'qr', 'qrcode', 'qrgen']);
add('ssweb', ['ssweb-3hasil', 'screenshot', 'ss', 'sswebpc']);
add('ttdl', ['tiktok', 'douyin-down', 'douyin', 'tiktokdl', 'tiktok-dl', 'tt']);
add('igdl', ['instagram', 'instagramdl', 'ig']);
add('fbdl', ['facebook', 'facebookdl', 'fb']);
add('twitterdl', ['twitter', 'x', 'twitterdownload']);
add('aio', ['aio', 'alldl', 'allinone', 'download', 'downloader', 'aiodl']);
add('ttstalk', ['tiktokstalk', 'stalktt', 'ttstalk', 'ttstalk2']);
add('robloxstalk', ['robloxplayer', 'roblox', 'robloxstalk', 'stalkroblox']);
add('lyrics', ['lirik', 'lyric', 'songlyrics']);
add('lifefact', ['fact', 'facts', 'randomfact', 'barandom']);
add('usernamegen', ['usernamegenerator', 'namegen']);
add('phishcheck', ['cekphising', 'phishing', 'urlcheck', 'checkphishing']);
add('animeinfo', ['anime-info', 'animesearch', 'anime-search', 'animedetail']);
add('topanime', ['top-anime', 'animetop']);
add('animeseason', ['anime-season', 'seasonanime', 'animenow']);
add('animeschedule', ['anischedule', 'anime-schedule', 'animedate']);
add('animecharacter', ['character', 'anime-character', 'charainfo']);
add('shorturl', ['bitly', 'tinyurl', 'shortlink', 'short']);
add('holidays', ['harilibur', 'libur']);
add('recipe', ['resep', 'recipes']);
add('randommeme', ['meme', 'memes']);
add('cuaca', ['weather', 'cuaca']);
add('removebg', ['rembg', 'removebackground', 'nobg']);
add('ytinfo', ['yt-info', 'youtubeinfo', 'ytmeta']);
add('whois', ['rdap', 'domaininfo']);
add('metaextract', ['metatags', 'ogmeta', 'linkmeta', 'linkpreview']);
add('ocr', ['img2text', 'imagetotext', 'readtext', 'extracttext']);
add('sticker', ['tosticker', 'makewebp', 'webpsticker']);
add('webtext', ['article', 'readability', 'extractarticle', 'scrapearticle']);
add('yttranscript', ['transcript', 'ytcaptions', 'ytsubtitles', 'ytcc']);
add('hadith', ['hadees', 'hadis']);

// Provider routes whose response format was checked against the Abdul MD plugins that call them.
// The bot connector only redirects these (everything else keeps going to the original provider).
const BRIDGE = ['editfoto', 'nano-banana', 'tohijab', 'toghibli', 'tofigura', 'tofigure', 'tojapanese', 'toblonde', 'tomekah', 'qr-create', 'gpt-promt', 'claude-ai', 'ai-hyper', 'jeeves-ai'];

const norm = s => String(s || '').toLowerCase().replace(/\.(json|php|js|html)$/, '').replace(/[^a-z0-9_-]/g, '');
const flat = s => norm(s).replace(/[-_]/g, '');

// Strictly resolves the final segment only (e.g. "faa/editfoto" or "v1/ai/gpt4o").
// Unknown endpoints NEVER fall back to parent segments or another tool.
function resolve(path, tools) {
  const rawSegs = String(path || '').split('/').filter(Boolean);
  if (!rawSegs.length || rawSegs.length > 3) return null;
  const segs = rawSegs.map(norm);
  if (segs.some(s => !s)) return null;
  // Validate optional provider namespace prefixes
  for (let i = 0; i < segs.length - 1; i++) {
    if (!ALLOWED_PREFIXES.has(segs[i])) return null;
  }
  const s = segs[segs.length - 1];
  const t = tools.find(x => x.name === s) || tools.find(x => flat(x.name) === flat(s));
  if (t) return { tool: t, preset: {} };
  const a = A[s] || A[flat(s)];
  if (a) {
    const tt = tools.find(x => x.name === a[0]);
    if (tt) return { tool: tt, preset: a[1] };
  }
  return null;
}

// Fills this tool's parameters from whichever common name the bot used (q / text / prompt / link ...).
function mapQuery(tool, query) {
  const out = {};
  for (const [k, v] of Object.entries(query || {})) { out[k] = v; const l = k.toLowerCase(); if (!(l in out)) out[l] = v; }
  const pick = grp => { for (const k of grp) if (out[k] !== undefined && out[k] !== '') return out[k]; };
  for (const p of tool.params) {
    if (out[p] !== undefined && out[p] !== '') continue;
    const g = TEXTY.includes(p) ? TEXTY : URLY.includes(p) ? URLY : null;
    if (!g) continue;
    const v = pick(g); if (v !== undefined) out[p] = v;
  }
  // Plain "?q=" always fills the tool's first parameter (this is how bot custom-API commands call us)
  const first = tool.params[0];
  if (first && (out[first] === undefined || out[first] === '') && out.q) out[first] = out.q;
  return out;
}

function table(tools) {
  const a = {}; tools.forEach(t => { a[t.name] = t.name; });
  Object.entries(A).forEach(([k, [t]]) => { if (tools.some(x => x.name === t)) a[k] = t; });
  return a;
}
module.exports = { resolve, mapQuery, table, BRIDGE, ALIASES: A };
