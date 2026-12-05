const nc = require('crypto');
const { axios, get, need, fail, safeUrl, safeOpts, UA, T } = require('../lib/h');

const mk = (U, L) => s => [...s].map(c => { const k = c.charCodeAt(0); return k >= 65 && k <= 90 ? String.fromCodePoint(U + k - 65) : k >= 97 && k <= 122 ? String.fromCodePoint(L + k - 97) : c; }).join('');
const styles = { bold: mk(0x1D5D4, 0x1D5EE), italic: mk(0x1D608, 0x1D622), bolditalic: mk(0x1D63C, 0x1D656), monospace: mk(0x1D670, 0x1D68A), circled: mk(0x24B6, 0x24D0), fullwidth: mk(0xFF21, 0xFF41) };
const MORSE = { a: '.-', b: '-...', c: '-.-.', d: '-..', e: '.', f: '..-.', g: '--.', h: '....', i: '..', j: '.---', k: '-.-', l: '.-..', m: '--', n: '-.', o: '---', p: '.--.', q: '--.-', r: '.-.', s: '...', t: '-', u: '..-', v: '...-', w: '.--', x: '-..-', y: '-.--', z: '--..', 0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.' };
const REV = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));
const num = (v, name, min, max) => { const n = Number(v); if (!Number.isFinite(n) || n < min || n > max) fail(`'${name}' must be a number between ${min} and ${max}`); return n; };
const memeEnc = s => !s ? '_' : encodeURIComponent(String(s).replace(/_/g, '__').replace(/ /g, '_').replace(/\?/g, '~q').replace(/\//g, '~s').replace(/#/g, '~h').replace(/%/g, '~p'));


// ---- Free no-key Hadith helper (fawazahmed0/hadith-api via jsDelivr CDN) ----
const HADITH_CDN = 'https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions';
const HADITH_BOOKS = {
  bukhari:  { id: 'bukhari',  name: 'Sahih al-Bukhari',    defaultGrade: 'Sahih' },
  muslim:   { id: 'muslim',   name: 'Sahih Muslim',        defaultGrade: 'Sahih' },
  abudawud: { id: 'abudawud', name: 'Sunan Abi Dawud',     defaultGrade: null },
  tirmidhi: { id: 'tirmidhi', name: 'Jami at-Tirmidhi',    defaultGrade: null },
  nasai:    { id: 'nasai',    name: "Sunan an-Nasa'i",     defaultGrade: null },
  ibnmajah: { id: 'ibnmajah', name: 'Sunan Ibn Majah',     defaultGrade: null },
  malik:    { id: 'malik',    name: 'Muwatta Malik',       defaultGrade: null },
  nawawi:   { id: 'nawawi',   name: 'Forty Hadith Nawawi', defaultGrade: null },
  qudsi:    { id: 'qudsi',    name: 'Forty Hadith Qudsi',  defaultGrade: null },
  dehlawi:  { id: 'dehlawi',  name: 'Forty Hadith Dehlawi',defaultGrade: null }
};
const HADITH_ALIASES = {
  'sahih-bukhari': 'bukhari', 'sahihbukhari': 'bukhari',
  'sahih-muslim': 'muslim', 'sahihmuslim': 'muslim',
  'abu-dawud': 'abudawud', 'abudawood': 'abudawud', 'dawud': 'abudawud',
  'al-tirmidhi': 'tirmidhi', 'jami-tirmidhi': 'tirmidhi',
  'an-nasai': 'nasai', 'sunan-nasai': 'nasai',
  'ibn-majah': 'ibnmajah', 'majah': 'ibnmajah',
  'muwatta': 'malik', 'muwatta-malik': 'malik',
  'nawawi40': 'nawawi', 'arbaeen': 'nawawi', 'qudsi40': 'qudsi'
};
const hadithBookCache = new Map();

function resolveHadithBook(raw) {
  const k = String(raw || '').trim().toLowerCase().replace(/\s+/g, '-');
  const canon = HADITH_ALIASES[k] || k;
  return HADITH_BOOKS[canon] || null;
}

async function fetchHadithJson(pathPart, maxBytes = 2 * 1024 * 1024) {
  const opts = { timeout: 15000, maxContentLength: maxBytes, maxBodyLength: maxBytes };
  try {
    return await get(`${HADITH_CDN}/${pathPart}.min.json`, opts);
  } catch (e) {
    if (e.response?.status === 404) {
      try { return await get(`${HADITH_CDN}/${pathPart}.json`, opts); }
      catch (e2) { if (e2.response?.status === 404) return null; throw e2; }
    }
    throw e;
  }
}

function formatGrade(grades, defaultGrade) {
  if (Array.isArray(grades) && grades.length) {
    const parts = grades.map(g => {
      const gr = String(g?.grade || '').trim();
      const by = String(g?.name || '').trim();
      if (!gr) return '';
      return by ? `${gr} (${by})` : gr;
    }).filter(Boolean);
    if (parts.length) return parts.join('; ');
  }
  return defaultGrade || 'Not graded';
}

function formatReference(bookInfo, item) {
  const num = item?.hadithnumber ?? null;
  const refObj = item?.reference || {};
  const parts = [bookInfo.name];
  if (num !== null && num !== undefined) parts.push(`Hadith ${num}`);
  if (refObj.book !== undefined && refObj.hadith !== undefined) {
    parts.push(`Book ${refObj.book}, Hadith ${refObj.hadith}`);
  }
  return parts.join(' — ');
}

async function loadFullHadithEdition(edition) {
  const cached = hadithBookCache.get(edition);
  if (cached && Date.now() - cached.at < 30 * 60e3) return cached.data;
  const data = await fetchHadithJson(edition, 25 * 1024 * 1024);
  if (!data || !Array.isArray(data.hadiths)) fail(`Could not load Hadith collection '${edition}'`, 502);
  if (hadithBookCache.size >= 4) hadithBookCache.delete(hadithBookCache.keys().next().value);
  hadithBookCache.set(edition, { at: Date.now(), data });
  return data;
}

module.exports = [
  T('shorturl', 'URL Shortener', 'tools', 'Shorten a link (is.gd).', ['url'], async q => {
    need(q, 'url');
    const d = await get('https://is.gd/create.php', { params: { format: 'json', url: safeUrl(q.url) } });
    if (d.errormessage) fail(d.errormessage);
    return { short: d.shorturl };
  }),
  T('urlexpand', 'URL Expander', 'tools', 'Follow redirects of a short link.', ['url'], async q => {
    need(q, 'url');
    let u = safeUrl(q.url); const chain = [u];
    for (let i = 0; i < 8; i++) {
      const r = await axios.get(u, { ...safeOpts, headers: { 'User-Agent': UA }, maxRedirects: 0, validateStatus: () => true, responseType: 'stream', timeout: 10000 });
      r.data.destroy();
      const loc = r.headers.location;
      if (r.status >= 300 && r.status < 400 && loc) { u = safeUrl(new URL(loc, u).href); chain.push(u); } else break;
    }
    return { final: u, hops: chain.length - 1, chain };
  }),
  T('currency', 'Currency Converter', 'tools', 'Convert money. Example: from=USD to=PKR amount=10.', ['from', 'to', 'amount'], async q => {
    need(q, 'from', 'to');
    const from = q.from.toUpperCase(), to = q.to.toUpperCase(), amount = q.amount ? num(q.amount, 'amount', 0, 1e12) : 1;
    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) fail('Use 3-letter currency codes');
    const d = await get(`https://open.er-api.com/v6/latest/${from}`);
    if (!d.rates?.[to]) fail('Unknown currency', 404);
    return { from, to, amount, rate: d.rates[to], result: +(amount * d.rates[to]).toFixed(4), updated: d.time_last_update_utc };
  }),
  T('crypto', 'Crypto Price', 'tools', 'Coin price. coin = coingecko id (bitcoin, ethereum).', ['coin', 'vs'], async q => {
    need(q, 'coin');
    const vs = (q.vs || 'usd').toLowerCase(), id = q.coin.toLowerCase();
    const d = await get('https://api.coingecko.com/api/v3/simple/price', { params: { ids: id, vs_currencies: vs, include_24hr_change: true, include_market_cap: true } });
    if (!d[id]) fail('Coin not found', 404);
    return { coin: id, vs, price: d[id][vs], change_24h_percent: d[id][vs + '_24h_change'], market_cap: d[id][vs + '_market_cap'] };
  }),
  T('iplookup', 'IP Lookup', 'tools', 'Location and ISP of a public IP.', ['ip'], async q => {
    need(q, 'ip');
    if (!/^[0-9a-f:.]{3,45}$/i.test(q.ip)) fail('Invalid IP');
    const d = await get(`https://ipwho.is/${q.ip}`);
    if (!d.success) fail(d.message || 'Lookup failed', 404);
    return { ip: d.ip, type: d.type, country: d.country, region: d.region, city: d.city, timezone: d.timezone?.id, isp: d.connection?.isp };
  }),
  T('dictionary', 'Dictionary', 'tools', 'English word meaning.', ['word'], async q => {
    need(q, 'word');
    const d = (await get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(q.word)}`))[0];
    return { word: d.word, phonetic: d.phonetic, meanings: d.meanings.map(m => ({ type: m.partOfSpeech, definitions: m.definitions.slice(0, 3).map(x => x.definition), synonyms: m.synonyms.slice(0, 5) })) };
  }),
  T('wikipedia', 'Wikipedia Summary', 'tools', 'Short summary of a topic. lang = en, ur, hi...', ['q', 'lang'], async q => {
    need(q, 'q');
    const lang = /^[a-z]{2,3}$/.test(q.lang || '') ? q.lang : 'en';
    const d = await get(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(q.q)}`);
    return { title: d.title, description: d.description, summary: d.extract, image: d.thumbnail?.source, url: d.content_urls?.desktop?.page };
  }),
  T('hadith', 'Hadith Lookup & Search', 'islamic', 'Look up a Hadith by book & number (e.g. book=bukhari&number=1) or search with q. Books: bukhari, muslim, abudawud, tirmidhi, nasai, ibnmajah, malik, nawawi, qudsi, dehlawi.', ['book', 'number', 'q'], async q => {
    const rawBook = String(q.book || '').trim();
    const rawNum = String(q.number || '').trim();
    const rawQ = String(q.q || '').trim();

    // Handle single-parameter calls from bot shortcuts like ?q=bukhari 1
    let bookStr = rawBook;
    let numStr = rawNum;
    let searchStr = rawQ;
    if (!bookStr && !numStr && searchStr) {
      const m = searchStr.match(/^([a-z][a-z0-9-]{2,20})\s+#?(\d{1,6})$/i);
      if (m && resolveHadithBook(m[1])) {
        bookStr = m[1];
        numStr = m[2];
        searchStr = '';
      }
    }

    if (!bookStr && !numStr && !searchStr) {
      fail("Provide 'book' and 'number' (e.g. book=bukhari&number=1) or 'q' to search. Supported books: " + Object.keys(HADITH_BOOKS).join(', '));
    }

    // Mode 1: Specific Hadith by book + number
    if (numStr) {
      if (!bookStr) fail("Parameter 'book' is required when 'number' is provided. Supported books: " + Object.keys(HADITH_BOOKS).join(', '));
      const bookInfo = resolveHadithBook(bookStr);
      if (!bookInfo) fail(`Unknown Hadith book '${bookStr}'. Supported books: ${Object.keys(HADITH_BOOKS).join(', ')}`);
      if (!/^\d{1,6}$/.test(numStr)) fail("Parameter 'number' must be a positive integer");
      const num = parseInt(numStr, 10);
      if (num < 1 || num > 100000) fail("Parameter 'number' must be between 1 and 100000");

      const [engData, araData] = await Promise.all([
        fetchHadithJson(`eng-${bookInfo.id}/${num}`),
        fetchHadithJson(`ara-${bookInfo.id}/${num}`).catch(() => null)
      ]);
      const engItem = engData?.hadiths?.[0];
      const araItem = araData?.hadiths?.[0];
      if (!engItem && !araItem) fail(`Hadith #${num} not found in ${bookInfo.name}`, 404);

      const refItem = engItem || araItem;
      return {
        book: bookInfo.id,
        book_name: bookInfo.name,
        number: num,
        arabic: araItem?.text ? String(araItem.text).trim() : null,
        english: engItem?.text ? String(engItem.text).trim() : null,
        reference: formatReference(bookInfo, refItem),
        grade: formatGrade(engItem?.grades || araItem?.grades, bookInfo.defaultGrade)
      };
    }

    // Mode 2: Keyword search by q (optional book, defaults to bukhari)
    if (!searchStr || searchStr.length < 2 || searchStr.length > 120) {
      fail("Search query 'q' must be 2 to 120 characters (or provide book + number)");
    }
    const bookInfo = bookStr ? resolveHadithBook(bookStr) : HADITH_BOOKS.bukhari;
    if (!bookInfo) fail(`Unknown Hadith book '${bookStr}'. Supported books: ${Object.keys(HADITH_BOOKS).join(', ')}`);

    const fullEng = await loadFullHadithEdition(`eng-${bookInfo.id}`);
    const needle = searchStr.toLowerCase();
    const matched = [];
    for (const h of fullEng.hadiths) {
      if (typeof h.text === 'string' && h.text.toLowerCase().includes(needle)) {
        matched.push(h);
        if (matched.length >= 5) break;
      }
    }
    if (!matched.length) fail(`No Hadith matching '${searchStr}' found in ${bookInfo.name}`, 404);

    const results = await Promise.all(matched.map(async h => {
      const n = Number(h.hadithnumber) || 0;
      let araText = null;
      if (n > 0) {
        try {
          const a = await fetchHadithJson(`ara-${bookInfo.id}/${n}`);
          araText = a?.hadiths?.[0]?.text ? String(a.hadiths[0].text).trim() : null;
        } catch {}
      }
      return {
        number: n,
        arabic: araText,
        english: String(h.text || '').trim(),
        reference: formatReference(bookInfo, h),
        grade: formatGrade(h.grades, bookInfo.defaultGrade)
      };
    }));

    const first = results[0];
    return {
      book: bookInfo.id,
      book_name: bookInfo.name,
      query: searchStr,
      arabic: first.arabic,
      english: first.english,
      reference: first.reference,
      grade: first.grade,
      results
    };
  }),
  T('quran', 'Quran Ayah', 'islamic', 'Arabic text and English meaning. Example: surah=1 ayah=1.', ['surah', 'ayah'], async q => {
    need(q, 'surah', 'ayah');
    const s = num(q.surah, 'surah', 1, 114), a = num(q.ayah, 'ayah', 1, 286);
    const d = (await get(`https://api.alquran.cloud/v1/ayah/${s}:${a}/editions/quran-uthmani,en.asad`)).data;
    return { surah: d[0].surah.englishName, surah_number: s, ayah: a, arabic: d[0].text, english: d[1].text };
  }),
  T('prayertimes', 'Prayer Times', 'islamic', 'Namaz times by city. Example: city=Karachi country=Pakistan.', ['city', 'country', 'method'], async q => {
    need(q, 'city', 'country');
    const d = (await get('https://api.aladhan.com/v1/timingsByCity', { params: { city: q.city, country: q.country, method: q.method || 1 } })).data;
    const { Fajr, Sunrise, Dhuhr, Asr, Maghrib, Isha } = d.timings;
    return { city: q.city, date: d.date.readable, hijri: d.date.hijri.date, timings: { Fajr, Sunrise, Dhuhr, Asr, Maghrib, Isha } };
  }),
  T('joke', 'Random Joke', 'fun', 'Random joke.', [], async () => { const d = await get('https://official-joke-api.appspot.com/random_joke'); return { setup: d.setup, punchline: d.punchline }; }),
  T('quote', 'Random Quote', 'fun', 'Random inspiring quote.', [], async () => { const d = (await get('https://zenquotes.io/api/random'))[0]; return { quote: d.q, author: d.a }; }),
  T('pokemon', 'Pokemon Info', 'fun', 'Pokemon stats by name.', ['name'], async q => {
    need(q, 'name');
    const d = await get(`https://pokeapi.co/api/v2/pokemon/${encodeURIComponent(q.name.toLowerCase())}`);
    return { id: d.id, name: d.name, height: d.height, weight: d.weight, types: d.types.map(t => t.type.name), abilities: d.abilities.map(a => a.ability.name), stats: Object.fromEntries(d.stats.map(s => [s.stat.name, s.base_stat])), image: d.sprites.other?.['official-artwork']?.front_default || d.sprites.front_default };
  }),
  T('recipe', 'Recipe Search', 'fun', 'Find a meal recipe.', ['q'], async q => {
    need(q, 'q');
    const d = await get('https://www.themealdb.com/api/json/v1/1/search.php', { params: { s: q.q } });
    return (d.meals || []).slice(0, 3).map(m => ({ name: m.strMeal, category: m.strCategory, area: m.strArea, instructions: (m.strInstructions || '').slice(0, 600), image: m.strMealThumb, youtube: m.strYoutube }));
  }),
  T('memegen', 'Meme Generator', 'fun', 'Make a meme. Example: template=drake top=Old bottom=New.', ['template', 'top', 'bottom'], q => {
    need(q, 'template');
    if (!/^[\w-]{1,40}$/.test(q.template)) fail('Invalid template name');
    return { __redirect: `https://api.memegen.link/images/${q.template}/${memeEnc(q.top)}/${memeEnc(q.bottom)}.png` };
  }),
  T('fancytext', 'Fancy Text', 'fun', 'Stylish unicode text.', ['text'], q => { need(q, 'text'); return Object.fromEntries(Object.entries(styles).map(([k, f]) => [k, f(q.text)])); }),
  T('morse', 'Morse Code', 'fun', 'Encode or decode. mode = encode or decode.', ['text', 'mode'], q => {
    need(q, 'text');
    if (q.mode === 'decode') return { text: q.text.trim().split(/\s{3,}|\s\/\s/).map(w => w.split(/\s+/).map(c => REV[c] || '?').join('')).join(' ') };
    const skipped = [...new Set([...q.text.toLowerCase()].filter(c => c !== ' ' && !MORSE[c]))];
    const morse = [...q.text.toLowerCase()].map(c => c === ' ' ? '/' : MORSE[c]).filter(Boolean).join(' ');
    return skipped.length ? { morse, skipped } : { morse };
  }),
  T('password', 'Password Generator', 'tools', 'Strong random password. length = 8 to 128.', ['length', 'symbols'], q => {
    const n = q.length ? num(q.length, 'length', 8, 128) : 16;
    const set = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789' + (q.symbols === '0' ? '' : '!@#$%^&*-_?');
    return { length: n, password: Array.from({ length: n }, () => set[nc.randomInt(set.length)]).join('') };
  }),
  T('hash', 'Hash Generator', 'tools', 'algo = md5, sha1, sha256, sha512.', ['text', 'algo'], q => {
    need(q, 'text');
    const algo = (q.algo || 'sha256').toLowerCase();
    if (!['md5', 'sha1', 'sha256', 'sha512'].includes(algo)) fail('algo must be md5, sha1, sha256 or sha512');
    return { algo, hash: nc.createHash(algo).update(q.text).digest('hex') };
  }),
  T('base64', 'Base64 Tool', 'tools', 'mode = encode or decode.', ['text', 'mode'], q => {
    need(q, 'text');
    if (q.mode === 'decode') {
      const b = q.text.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b) || b.length % 4 === 1) fail('Invalid base64 input');
      return { text: Buffer.from(b, 'base64').toString('utf8') };
    }
    return { base64: Buffer.from(q.text).toString('base64') };
  }),
  T('uuid', 'UUID Generator', 'tools', 'Random UUID v4.', [], () => ({ uuid: nc.randomUUID() })),
  T('country', 'Country Info', 'tools', 'Facts about a country.', ['name'], async q => {
    need(q, 'name');
    const d = (await get(`https://restcountries.com/v3.1/name/${encodeURIComponent(q.name)}`, { params: { fields: 'name,capital,region,population,flags,currencies,languages,cca2' } }))[0];
    return { name: d.name.common, official: d.name.official, code: d.cca2, capital: d.capital, region: d.region, population: d.population, currencies: Object.keys(d.currencies || {}), languages: Object.values(d.languages || {}), flag: d.flags?.png };
  }),
  T('holidays', 'Public Holidays', 'tools', 'Holidays by country code. Example: country=PK year=2026.', ['country', 'year'], async q => {
    need(q, 'country');
    if (!/^[A-Za-z]{2}$/.test(q.country)) fail('Use a 2-letter country code');
    const y = q.year ? num(q.year, 'year', 1900, 2100) : new Date().getFullYear();
    const d = await get(`https://date.nager.at/api/v3/PublicHolidays/${y}/${q.country.toUpperCase()}`);
    return d.map(h => ({ date: h.date, name: h.name, local: h.localName }));
  }),
  T('time', 'World Time', 'tools', 'Current time in a timezone. Example: tz=Asia/Karachi.', ['tz'], q => {
    const tz = q.tz || 'UTC';
    try { return { timezone: tz, now: new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'full', timeStyle: 'long' }).format(new Date()), unix: Math.floor(Date.now() / 1000) }; }
    catch { fail('Unknown timezone. Use names like Asia/Karachi'); }
  }),
  T('bmi', 'BMI Calculator', 'tools', 'weight in kg, height in cm.', ['weight', 'height'], q => {
    need(q, 'weight', 'height');
    const w = num(q.weight, 'weight', 1, 500), h = num(q.height, 'height', 30, 275) / 100, b = w / (h * h);
    return { bmi: +b.toFixed(1), category: b < 18.5 ? 'Underweight' : b < 25 ? 'Normal' : b < 30 ? 'Overweight' : 'Obese' };
  }),
  T('ytthumb', 'YouTube Thumbnail', 'downloader', 'Thumbnail links of a YouTube video.', ['url'], q => {
    need(q, 'url');
    const id = (q.url.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/) || q.url.match(/^([\w-]{11})$/) || [])[1];
    if (!id) fail('Invalid YouTube URL');
    const b = `https://img.youtube.com/vi/${id}/`;
    return { id, max: b + 'maxresdefault.jpg', high: b + 'hqdefault.jpg', medium: b + 'mqdefault.jpg', small: b + 'default.jpg' };
  })
];
