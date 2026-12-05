const { axios, get, need, fail, provider, T } = require('../lib/h');
const cheerio = require('cheerio');

async function ddg(query) {
  const $ = cheerio.load(await get('https://html.duckduckgo.com/html/', { params: { q: query } }));
  return $('.result').toArray().slice(0, 10).map(e => {
    const a = $(e).find('.result__a'), h = a.attr('href') || '';
    return { title: a.text().trim(), link: decodeURIComponent((h.match(/uddg=([^&]+)/) || [])[1] || h), snippet: $(e).find('.result__snippet').text().trim() };
  }).filter(r => r.title);
}
async function spotifyToken() {
  const { SPOTIFY_CLIENT_ID: id, SPOTIFY_CLIENT_SECRET: sec } = process.env;
  if (!id || !sec) fail('Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Railway Variables.', 501);
  const r = await axios.post('https://accounts.spotify.com/api/token', 'grant_type=client_credentials',
    { headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + sec).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' } });
  return r.data.access_token;
}

module.exports = [
  T('googlesearch', 'Google Search', 'searching', 'Web search results.', ['q'], async q => {
    need(q, 'q');
    const { GOOGLE_API_KEY: key, GOOGLE_CX: cx } = process.env;
    if (!key || !cx) return ddg(q.q);
    const d = await get('https://www.googleapis.com/customsearch/v1', { params: { key, cx, q: q.q } });
    return (d.items || []).map(i => ({ title: i.title, link: i.link, snippet: i.snippet }));
  }),
  T('duckduckgo', 'DuckDuckGo Search', 'searching', 'DuckDuckGo web search.', ['q'], q => { need(q, 'q'); return ddg(q.q); }),
  T('ytsearch', 'YouTube Search', 'searching', 'Search YouTube videos.', ['q'], async q => {
    need(q, 'q');
    const r = await require('yt-search')(q.q);
    return r.videos.slice(0, 15).map(v => ({ title: v.title, url: v.url, channel: v.author.name, duration: v.timestamp, views: v.views, thumbnail: v.thumbnail }));
  }),
  T('ttsearch', 'TikTok Search', 'searching', 'Search TikTok videos.', ['q'], async q => {
    need(q, 'q');
    const d = (await get('https://www.tikwm.com/api/feed/search', { params: { keywords: q.q, count: 12 } })).data;
    return (d?.videos || []).map(v => ({ title: v.title, author: v.author?.nickname, video: v.play, cover: v.cover, plays: v.play_count }));
  }),
  T('npmsearch', 'NPM Package Search', 'searching', 'Search NPM packages.', ['q'], async q => {
    need(q, 'q');
    const d = await get('https://registry.npmjs.org/-/v1/search', { params: { text: q.q, size: 15 } });
    return d.objects.map(o => ({ name: o.package.name, version: o.package.version, description: o.package.description, link: o.package.links.npm }));
  }),
  T('spotifysearch', 'Spotify Search', 'searching', 'Search Spotify tracks.', ['q'], async q => {
    need(q, 'q');
    const d = await get('https://api.spotify.com/v1/search', { params: { q: q.q, type: 'track', limit: 10 }, headers: { Authorization: 'Bearer ' + await spotifyToken() } });
    return d.tracks.items.map(t => ({ title: t.name, artist: t.artists.map(a => a.name).join(', '), album: t.album.name, url: t.external_urls.spotify, cover: t.album.images[0]?.url }));
  }),
  T('aptoide', 'Aptoide App Search', 'searching', 'Search Android apps.', ['q'], async q => {
    need(q, 'q');
    const d = await get('https://ws75.aptoide.com/api/7/apps/search', { params: { query: q.q, limit: 10 } });
    return (d.datalist?.list || []).map(a => ({ name: a.name, package: a.package, version: a.file?.vername, size: a.size, downloads: a.stats?.downloads, icon: a.icon, apk: a.file?.path }));
  })
];
