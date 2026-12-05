// Extra info endpoints: tool key status, provider health, request log, and stats that survive restarts.
const fs = require('fs');
const path = require('path');
const DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'stats.json');

// "A|B" = either one is enough
const REQ = {
  gpt: ['GROQ_API_KEY'], 'llama-3.3-70b-versatile': ['GROQ_API_KEY'], blackboxai: ['GROQ_API_KEY'], summarize: ['GROQ_API_KEY'], grammar: ['GROQ_API_KEY'],
  gemini: ['GEMINI_API_KEY'], editfoto: ['GEMINI_API_KEY'], ocr: ['GEMINI_API_KEY'], aichat: ['GROQ_API_KEY|GEMINI_API_KEY'],
  igdl: ['COBALT_API_URL'], fbdl: ['COBALT_API_URL'], ytmp4v2: ['COBALT_API_URL'],
  emojimix: ['TENOR_API_KEY'], removebg: ['REMOVEBG_API_KEY'], spotifysearch: ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'],
  gistalk: ['GISTALK_API']
};
const FRAGILE = new Set(['ytdl', 'ytmp3', 'ytmp4', 'ytinfo', 'yttranscript']); // YouTube changes break these often

function statusDetail(tools) {
  const list = tools.map(t => {
    const miss = (REQ[t.name] || []).filter(g => !g.split('|').some(k => process.env[k]));
    return { name: t.name, category: t.cat, ready: miss.length === 0, needs: miss, fragile: FRAGILE.has(t.name) };
  });
  const missing = [...new Set(list.flatMap(x => x.needs))];
  return { total: list.length, ready: list.filter(x => x.ready).length, needKey: list.filter(x => !x.ready).length, missing, tools: list };
}

const HOSTS = [
  ['TikTok (tikwm)', 'https://www.tikwm.com/api/'], ['Anime (jikan)', 'https://api.jikan.moe/v4/anime/1'], ['Lyrics (lrclib)', 'https://lrclib.net/api/search?q=a'],
  ['Weather (open-meteo)', 'https://api.open-meteo.com/v1/forecast?latitude=1&longitude=1'], ['Twitter (fxtwitter)', 'https://api.fxtwitter.com/'],
  ['Quran', 'https://api.alquran.cloud/v1/surah/1'], ['Hadith (jsdelivr)', 'https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions.min.json'], ['Prayer times', 'https://api.aladhan.com/v1/status'], ['Crypto (coingecko)', 'https://api.coingecko.com/api/v3/ping'],
  ['Currency', 'https://open.er-api.com/v6/latest/USD'], ['Image gen (pollinations)', 'https://image.pollinations.ai/'], ['Screenshots (thum.io)', 'https://image.thum.io/'],
  ['Catbox upload', 'https://catbox.moe/'], ['Short links (is.gd)', 'https://is.gd/'], ['YouTube', 'https://www.youtube.com/'],
  ['Groq AI', 'https://api.groq.com/openai/v1/models'], ['Gemini AI', 'https://generativelanguage.googleapis.com/']
];
let hc = { t: 0, v: null };
async function health(force) {
  if (hc.v && Date.now() - hc.t < (force ? 60e3 : 5 * 60e3)) return hc.v;
  const rows = await Promise.all(HOSTS.map(async ([name, url]) => {
    const t0 = Date.now();
    try { const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'Mozilla/5.0' } }); return { name, ok: r.status < 500, code: r.status, ms: Date.now() - t0 }; }
    catch (e) { return { name, ok: false, code: 0, ms: Date.now() - t0, error: e.name === 'TimeoutError' ? 'timeout' : 'unreachable' }; }
  }));
  hc = { t: Date.now(), v: { checkedAt: new Date().toISOString(), up: rows.filter(r => r.ok).length, total: rows.length, hosts: rows } };
  return hc.v;
}

const log = [];
const logReq = (tool, status, ms) => { log.push({ t: Date.now(), tool: String(tool).slice(0, 40), status, ms }); if (log.length > 50) log.shift(); };
const recent = () => log.slice().reverse();

function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { stats: {}, total: 0 }; } }
function autosave(get) {
  let last = '';
  const save = () => { try { const s = JSON.stringify(get()); if (s === last) return; fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(FILE + '.tmp', s); fs.renameSync(FILE + '.tmp', FILE); last = s; } catch {} };
  setInterval(save, 30000).unref();
  process.on('SIGTERM', () => { save(); process.exit(0); });
  process.on('beforeExit', save);
}
module.exports = { statusDetail, health, logReq, recent, load, autosave };
