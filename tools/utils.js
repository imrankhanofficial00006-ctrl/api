const net = require('net');
const cheerio = require('cheerio');
const { axios, get, need, fail, cap, clean, provider, T, UA, safeUrl, safeOpts } = require('../lib/h');

// ---- Strict domain validator + IANA RDAP bootstrap cache for `whois` ----
const BLOCKED_TLDS = new Set(['local', 'internal', 'localhost', 'localdomain', 'lan', 'home', 'arpa', 'invalid']);
let rdapBootstrap = { at: 0, map: null };

function validateDomain(raw) {
  const d = String(raw || '').trim().toLowerCase().replace(/\.$/, '');
  if (!d) fail("Parameter 'domain' is required");
  if (d.length > 253) fail('Invalid domain: exceeds maximum length (253)');
  if (/[:/?#@\s\\]/.test(d)) fail('Invalid domain: provide a bare domain name only (e.g. example.com)');
  if (net.isIP(d)) fail('Invalid domain: IP addresses are not allowed (use /api/iplookup instead)');
  if (d.includes('..')) fail('Invalid domain format');
  const labels = d.split('.');
  if (labels.length < 2 || labels.length > 10) fail('Invalid domain format (e.g. example.com)');
  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      fail('Invalid domain label: only letters, digits and internal hyphens are allowed');
    }
  }
  const tld = labels[labels.length - 1];
  if (BLOCKED_TLDS.has(tld)) fail('Reserved or internal domain is not allowed');
  if (!/^(?:[a-z]{2,24}|xn--[a-z0-9]{2,59})$/.test(tld)) fail('Invalid top-level domain');
  return { domain: d, tld };
}

async function getRdapBase(tld) {
  try {
    if (!rdapBootstrap.map || Date.now() - rdapBootstrap.at > 24 * 3600e3) {
      const data = await get('https://data.iana.org/rdap/dns.json', { timeout: 10000 });
      const map = new Map();
      for (const [tlds, urls] of data.services || []) {
        const base = (urls || []).find(u => /^https:\/\//i.test(u)) || (urls || [])[0];
        if (!base) continue;
        for (const t of tlds || []) map.set(String(t).toLowerCase(), base.replace(/\/+$/, '') + '/');
      }
      rdapBootstrap = { at: Date.now(), map };
    }
    const hit = rdapBootstrap.map.get(tld);
    if (hit) return hit;
  } catch {}
  return 'https://rdap.org/';
}

function extractRegistrar(entities) {
  for (const ent of entities || []) {
    const roles = (ent.roles || []).map(r => String(r).toLowerCase());
    if (!roles.includes('registrar')) continue;
    const vcard = Array.isArray(ent.vcardArray) && Array.isArray(ent.vcardArray[1]) ? ent.vcardArray[1] : [];
    const fnEntry = vcard.find(row => Array.isArray(row) && row[0] === 'fn');
    if (fnEntry && fnEntry[3]) return String(fnEntry[3]).trim();
    if (ent.handle) return String(ent.handle).trim();
  }
  return null;
}

function extractEventDate(events, action) {
  const hit = (events || []).find(e => String(e.eventAction || '').toLowerCase() === action);
  return hit?.eventDate || null;
}

function resolveSafeHref(raw, base) {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s, base);
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

module.exports = [
  T('randommeme', 'Random Meme', 'tools', 'Random meme image.', [], async () => { const d = await get('https://meme-api.com/gimme'); return { title: d.title, subreddit: d.subreddit, image: d.url, link: d.postLink }; }),
  T('githubstalk', 'GitHub Profile Lookup', 'tools', 'GitHub user info.', ['username'], async q => {
    need(q, 'username');
    const d = await get(`https://api.github.com/users/${encodeURIComponent(q.username)}`);
    return { username: d.login, name: d.name, bio: d.bio, avatar: d.avatar_url, repos: d.public_repos, followers: d.followers, following: d.following, url: d.html_url, created: d.created_at };
  }),
  T('gistalk', 'Instagram Profile Lookup', 'tools', 'Instagram profile (needs provider).', ['username'], provider('GISTALK_API')),
  T('cuaca', 'Weather Lookup', 'tools', 'Weather by city name.', ['city'], async q => {
    need(q, 'city');
    const g = (await get('https://geocoding-api.open-meteo.com/v1/search', { params: { name: q.city, count: 1 } })).results?.[0];
    if (!g) fail('City not found', 404);
    const w = (await get('https://api.open-meteo.com/v1/forecast', { params: { latitude: g.latitude, longitude: g.longitude, current: 'temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code' } })).current;
    return { city: g.name, country: g.country, temperature_c: w.temperature_2m, humidity: w.relative_humidity_2m, wind_kmh: w.wind_speed_10m, weather_code: w.weather_code };
  }),
  T('getpastebin', 'Pastebin Raw Fetch', 'tools', 'Raw text of a Pastebin paste (URL or ID).', ['url'], async q => {
    need(q, 'url');
    const id = q.url.split('?')[0].split('/').filter(Boolean).pop();
    if (!/^\w{4,12}$/.test(id)) fail('Invalid Pastebin ID');
    return { id, text: await get(`https://pastebin.com/raw/${id}`, { responseType: 'text' }) };
  }),
  T('whois', 'Domain WHOIS / RDAP', 'tools', 'RDAP domain registration details. domain = example.com.', ['domain'], async q => {
    const { domain, tld } = validateDomain(q.domain);
    const base = await getRdapBase(tld);
    const target = safeUrl(`${base}domain/${encodeURIComponent(domain)}`);
    try {
      const r = await axios.get(target, {
        ...safeOpts,
        headers: { 'User-Agent': UA, Accept: 'application/rdap+json, application/json' },
        timeout: 15000,
        maxContentLength: 2e6
      });
      const d = r.data || {};
      const selfLink = (d.links || []).find(l => l.rel === 'self')?.href || target;
      return {
        domain: d.ldhName || domain,
        handle: d.handle || null,
        registrar: extractRegistrar(d.entities),
        status: Array.isArray(d.status) ? d.status : [],
        created: extractEventDate(d.events, 'registration'),
        updated: extractEventDate(d.events, 'last changed'),
        expires: extractEventDate(d.events, 'expiration'),
        nameservers: (d.nameservers || []).map(n => n.ldhName).filter(Boolean),
        dnssec: !!d.secureDNS?.delegationSigned,
        rdap_url: selfLink
      };
    } catch (e) {
      if (e.status) throw e;
      const code = e.response?.status;
      if (code === 404) fail(`Domain '${domain}' not found in RDAP`, 404);
      if (code === 400) fail(`RDAP rejected domain '${domain}'`, 400);
      fail(`RDAP lookup failed (${e.message})`, 502);
    }
  }),
  T('metaextract', 'URL Metadata Extractor', 'tools', 'Extract OpenGraph, Twitter Card and HTML metadata from a URL.', ['url'], async q => {
    need(q, 'url');
    const target = safeUrl(q.url);
    const r = await axios.get(target, {
      ...safeOpts,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
      timeout: 15000,
      maxContentLength: 5e6,
      responseType: 'text'
    });
    const ct = String(r.headers['content-type'] || '').toLowerCase();
    const htmlStr = typeof r.data === 'string' ? r.data : String(r.data || '');
    if (ct && !/(text\/html|application\/xhtml|text\/xml|application\/xml)/.test(ct) && !/<(html|head|meta|title)\b/i.test(htmlStr.slice(0, 2000))) {
      fail('URL did not return an HTML page', 400);
    }
    const finalUrl = r.request?.res?.responseUrl || target;
    const $ = cheerio.load(htmlStr);

    const metaVal = (attr, key) => {
      const v = $(`meta[${attr}="${key}"]`).attr('content');
      return v ? cap(clean(v), 500) : null;
    };

    const htmlTitle = cap(clean($('title').first().text()), 300) || null;
    const htmlDesc = metaVal('name', 'description');
    const canonical = resolveSafeHref($('link[rel="canonical"]').attr('href'), finalUrl);
    const icon = resolveSafeHref(
      $('link[rel="icon"]').attr('href')
      || $('link[rel="shortcut icon"]').attr('href')
      || $('link[rel="apple-touch-icon"]').attr('href'),
      finalUrl
    );

    const opengraph = {
      title: metaVal('property', 'og:title'),
      description: metaVal('property', 'og:description'),
      image: resolveSafeHref(metaVal('property', 'og:image') || metaVal('property', 'og:image:secure_url'), finalUrl),
      url: resolveSafeHref(metaVal('property', 'og:url'), finalUrl),
      type: metaVal('property', 'og:type'),
      site_name: metaVal('property', 'og:site_name'),
      locale: metaVal('property', 'og:locale'),
      video: resolveSafeHref(metaVal('property', 'og:video') || metaVal('property', 'og:video:url'), finalUrl)
    };

    const twitter = {
      card: metaVal('name', 'twitter:card') || metaVal('property', 'twitter:card'),
      title: metaVal('name', 'twitter:title') || metaVal('property', 'twitter:title'),
      description: metaVal('name', 'twitter:description') || metaVal('property', 'twitter:description'),
      image: resolveSafeHref(metaVal('name', 'twitter:image') || metaVal('property', 'twitter:image'), finalUrl),
      site: metaVal('name', 'twitter:site') || metaVal('property', 'twitter:site'),
      creator: metaVal('name', 'twitter:creator') || metaVal('property', 'twitter:creator')
    };

    const html = {
      title: htmlTitle,
      description: htmlDesc,
      keywords: metaVal('name', 'keywords'),
      author: metaVal('name', 'author'),
      lang: cap(clean($('html').attr('lang') || ''), 32) || null,
      robots: metaVal('name', 'robots'),
      theme_color: metaVal('name', 'theme-color'),
      canonical,
      icon
    };

    return {
      url: finalUrl,
      title: opengraph.title || twitter.title || html.title,
      description: opengraph.description || twitter.description || html.description,
      image: opengraph.image || twitter.image || null,
      site_name: opengraph.site_name || null,
      canonical,
      icon,
      opengraph,
      twitter,
      html
    };
  }),
  T('webtext', 'Web Article Text Extractor', 'tools', 'Extract cleaned article text (title, author, published date, text capped at 20,000 chars) from a URL.', ['url'], async q => {
    need(q, 'url');
    const target = safeUrl(q.url);
    const MAX_HTML = 5 * 1024 * 1024;
    let r;
    try {
      r = await axios.get(target, {
        ...safeOpts,
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
        timeout: 15000,
        maxContentLength: MAX_HTML,
        maxBodyLength: MAX_HTML,
        responseType: 'text'
      });
    } catch (e) {
      if (e.status) throw e;
      if (/maxContentLength|maxBodyLength/i.test(String(e.message || ''))) fail('Web page exceeds maximum size of 5 MB', 413);
      fail(`Could not fetch URL (${e.message})`, 502);
    }
    const ct = String(r.headers['content-type'] || '').toLowerCase();
    const htmlStr = typeof r.data === 'string' ? r.data : String(r.data || '');
    if (ct && !/(text\/html|application\/xhtml|text\/xml|application\/xml|text\/plain)/.test(ct) && !/<(html|head|body|article|p)\b/i.test(htmlStr.slice(0, 2000))) {
      fail('URL did not return an HTML or text page', 400);
    }
    const finalUrl = r.request?.res?.responseUrl || target;
    const $ = cheerio.load(htmlStr);

    const metaVal = (attr, key) => {
      const v = $(`meta[${attr}="${key}"]`).attr('content');
      return v ? cap(clean(v), 400) : null;
    };

    // Parse JSON-LD article metadata if present
    let ldAuthor = null, ldDate = null, ldTitle = null;
    $('script[type="application/ld+json"]').each((_, el) => {
      if (ldAuthor && ldDate && ldTitle) return;
      try {
        const raw = $(el).text();
        if (!raw || raw.length > 200000) return;
        const parsed = JSON.parse(raw);
        const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [parsed]);
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          if (!ldTitle && typeof item.headline === 'string') ldTitle = cap(clean(item.headline), 300);
          if (!ldDate && typeof item.datePublished === 'string') ldDate = cap(clean(item.datePublished), 64);
          if (!ldAuthor && item.author) {
            const a = Array.isArray(item.author) ? item.author[0] : item.author;
            const name = typeof a === 'string' ? a : a?.name;
            if (name) ldAuthor = cap(clean(name), 120);
          }
        }
      } catch {}
    });

    const title = metaVal('property', 'og:title')
      || metaVal('name', 'twitter:title')
      || ldTitle
      || cap(clean($('h1').first().text()), 300)
      || cap(clean($('title').first().text()), 300)
      || null;

    const author = metaVal('name', 'author')
      || metaVal('property', 'article:author')
      || metaVal('name', 'parsely-author')
      || ldAuthor
      || cap(clean($('[rel="author"], .author-name, .byline').first().text()), 120)
      || null;

    const published_date = metaVal('property', 'article:published_time')
      || metaVal('name', 'pubdate')
      || metaVal('name', 'publish-date')
      || metaVal('name', 'date')
      || ldDate
      || cap(clean($('time[datetime]').first().attr('datetime') || ''), 64)
      || null;

    // Strip non-content elements
    $('script, style, noscript, iframe, svg, canvas, nav, footer, header, aside, form, button, input, select, textarea, template, [aria-hidden="true"], .sidebar, .comments, .advertisement, .ads').remove();

    const selectors = ['article', 'main', '[role="main"]', '.article-content', '.post-content', '.entry-content', '.article-body', '.story-body', '#content', 'body'];
    let root = null;
    for (const sel of selectors) {
      const cand = $(sel).first();
      if (cand.length && clean(cand.text()).length >= 120) {
        root = cand;
        break;
      }
    }
    if (!root) root = $('body').length ? $('body') : $.root();

    const blocks = [];
    root.find('h1, h2, h3, h4, p, li, blockquote, pre').each((_, el) => {
      const txt = clean($(el).text());
      if (txt.length >= 2) blocks.push(txt);
    });
    let fullText = blocks.length ? blocks.join('\n\n') : clean(root.text());
    fullText = fullText.replace(/\n{3,}/g, '\n\n').trim();
    if (!fullText) fail('Could not extract readable text from this page', 422);

    const MAX_CHARS = 20000;
    const truncated = fullText.length > MAX_CHARS;
    const text = truncated ? fullText.slice(0, MAX_CHARS) : fullText;
    return { url: finalUrl, title, author, published_date, char_count: text.length, truncated, text };
  })
];
