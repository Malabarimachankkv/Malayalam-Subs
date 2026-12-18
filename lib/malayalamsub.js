// Third subtitle source: malayalamsub.com ("Malayalam Sub").
//
// Unlike Team GOAT and Movie Mirror, this site is a generated static site,
// so nothing needs crawling page by page:
//
//   /assets/catalog.js     window.MS_CATALOG = [...]  every title with a
//                          Malayalam subtitle (k: "movie" | "series"), plus
//                          the people in the site's film database (k:
//                          "person", ignored here). Fields used: s slug,
//                          t title, m Malayalam title, o original title,
//                          x aliases, y year, l language, k kind, a date
//                          added (newest first), g genres, p poster path,
//                          n file count (0 and u set for an upcoming title).
//                          window.MS_LANGS = { korean: ["Korean", ...] }.
//   /sub/<slug>            the release page: one or more versions for a
//                          movie (BluRay / 25 fps / WEB-DL ...), one .srt
//                          per episode plus a per-season .zip for a series.
//   /title/<slug>          the film-database page for the same title, which
//                          carries the IMDb link (the /sub/ page does not)
//                          and the same Malayalam synopsis.
//   /files/<slug>/<name>   the subtitle files themselves (UTF-8 .srt, CORS *).
//
// The markup is machine-generated and regular, so it is read with small
// regular expressions rather than a DOM parser. The site's subtitles are
// published under CC BY-SA 4.0, so every subtitle and catalog row this
// addon shows names the site and links back to it.

const axios = require('axios');
const NodeCache = require('node-cache');
const { scoreCandidate } = require('./matching');
const { fetchSubtitleFile: fetchFile } = require('./fetchFile');

const BASE_URL = 'https://malayalamsub.com';
const SITE_NAME = 'Malayalam Sub';

const catalogCache = new NodeCache({ stdTTL: 60 * 60, useClones: false }); // 1h
const pageInfoCache = new NodeCache({ stdTTL: 24 * 60 * 60, useClones: false }); // slug -> { imdbId, synopsis }
const filesCache = new NodeCache({ stdTTL: 60 * 60, useClones: false }); // slug -> [file]

const client = axios.create({
  timeout: 15000,
  headers: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  },
  validateStatus: (s) => s < 500,
  // catalog.js is JavaScript; keep it a string rather than letting axios
  // try to JSON-parse it.
  transformResponse: [(data) => data],
});

function decodeEntities(s) {
  return (s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&amp;/g, '&');
}

function stripTags(s) {
  return decodeEntities((s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** The JSON value assigned to window.<name> in catalog.js, or null. */
function readAssigned(js, name) {
  const start = js.indexOf(`window.${name}=`);
  if (start < 0) return null;
  const from = start + `window.${name}=`.length;
  // Each assignment ends with ";\n" (or the end of the file). The values are
  // plain JSON, so parse the text up to the next top-level "window." or the
  // end; JSON.parse rejects anything that isn't data.
  const next = js.indexOf('\nwindow.', from);
  const text = js.slice(from, next < 0 ? js.length : next).trim().replace(/;$/, '');
  return JSON.parse(text);
}

/**
 * Every title on the site that has a Malayalam subtitle, newest first:
 * [{ slug, title, mlTitle, originalTitle, aliases, year, language, type,
 *    added, genres, poster, pageUrl }]
 */
async function getCatalog(forceFresh = false) {
  if (!forceFresh) {
    const cached = catalogCache.get('all');
    if (cached) return cached;
  }

  const res = await client.get(`${BASE_URL}/assets/catalog.js`, { headers: { Accept: '*/*' } });
  if (res.status !== 200 || typeof res.data !== 'string') {
    throw new Error(`malayalamsub catalog.js returned ${res.status}`);
  }
  const langs = readAssigned(res.data, 'MS_LANGS') || {};
  const raw = readAssigned(res.data, 'MS_CATALOG') || [];

  const items = raw
    // Upcoming titles ("In theatres", u set, n: 0 files) are listed for the
    // site's "coming soon" shelf and have no subtitle page yet.
    .filter((i) => i && i.s && (i.k === 'movie' || i.k === 'series') && !i.u && i.n > 0)
    .map((i) => ({
      slug: i.s,
      title: i.t,
      mlTitle: i.m || null,
      originalTitle: i.o || null,
      aliases: Array.isArray(i.x) ? i.x : [],
      year: Number.isFinite(i.y) ? i.y : null,
      language: (langs[i.l] && langs[i.l][0]) || (i.l ? i.l[0].toUpperCase() + i.l.slice(1) : null),
      type: i.k,
      added: i.a || '',
      genres: Array.isArray(i.g) ? i.g : [],
      poster: i.p ? `${BASE_URL}/assets/${i.p}` : null,
      pageUrl: `${BASE_URL}/sub/${i.s}`,
    }))
    // The site already lists newest first; sort anyway so "Latest" stays
    // right if that ever changes. Stable sort keeps same-day order.
    .sort((a, b) => (b.added > a.added ? 1 : b.added < a.added ? -1 : 0));

  catalogCache.set('all', items);
  return items;
}

function slugOf(pageUrlOrSlug) {
  const m = String(pageUrlOrSlug || '').match(/(?:\/(?:sub|title)\/)?([^/?#]+)\/?(?:[?#].*)?$/);
  return m ? m[1] : null;
}

// The poster of the page's own title (the big one in .d-poster), not the
// posters of related titles further down the page.
function ownPosterFrom(html) {
  const m = html.match(/<div class="d-poster">[\s\S]{0,300}?--art:url\(([^)]+)\)/);
  return m ? absolute(m[1]) : null;
}

function absolute(href) {
  if (!href) return null;
  if (/^https?:/i.test(href)) return href;
  return `${BASE_URL}/${href.replace(/^(\.\.\/|\.\/|\/)+/, '')}`;
}

function synopsisFrom(html) {
  const m = html.match(/<p class="d-about"[^>]*>([\s\S]*?)<\/p>/);
  return m ? stripTags(m[1]) || null : null;
}

/**
 * { imdbId, synopsis } for a title, from its /title/ page (which carries the
 * IMDb link). Falls back to the /sub/ page for the synopsis if the database
 * page can't be read. Misses are remembered for 10 minutes only.
 */
async function getPageInfo(pageUrlOrSlug) {
  const slug = slugOf(pageUrlOrSlug);
  if (!slug) return { imdbId: null, synopsis: null, poster: null };
  const cached = pageInfoCache.get(slug);
  if (cached) return cached;

  let imdbId = null;
  let synopsis = null;
  let poster = null;
  // The /title/ page has the IMDb link; the /sub/ page is the fallback.
  const pages = ['title', 'sub'];
  for (const kind of pages) {
    try {
      const res = await client.get(`${BASE_URL}/${kind}/${slug}`);
      if (res.status !== 200) continue;
      const m = res.data.match(/imdb\.com\/title\/(tt\d+)/i);
      imdbId = imdbId || (m ? m[1] : null);
      synopsis = synopsis || synopsisFrom(res.data);
      poster = poster || ownPosterFrom(res.data);
      if (imdbId && synopsis) break;
    } catch {
      // try the next page
    }
  }

  const info = { imdbId, synopsis, poster };
  pageInfoCache.set(slug, info, imdbId ? 24 * 60 * 60 : 10 * 60);
  return info;
}

async function getImdbId(pageUrlOrSlug) {
  return (await getPageInfo(pageUrlOrSlug)).imdbId;
}

/** Poster + synopsis for an item that has no IMDb id (the "mlsub:" meta page). */
async function getReleaseDetails(pageUrlOrSlug) {
  const slug = slugOf(pageUrlOrSlug);
  const [info, catalog] = await Promise.all([getPageInfo(slug), getCatalog().catch(() => [])]);
  const item = catalog.find((i) => i.slug === slug);
  return {
    imdbId: info.imdbId,
    poster: (item && item.poster) || info.poster,
    description: info.synopsis,
    genres: item ? item.genres : [],
  };
}

function seasonEpisodeOf(name) {
  const m = name.match(/\bS(\d{1,2})E(\d{1,3})\b/i);
  return m ? { season: parseInt(m[1], 10), episode: parseInt(m[2], 10) } : null;
}

function seasonOfZip(name) {
  const m = name.match(/\bS(\d{1,2})\b(?!E)/i);
  return m ? parseInt(m[1], 10) : null;
}

/**
 * Every downloadable file on a /sub/<slug> page:
 * [{ url, name, label, season, episode, isZip }]
 * label is the version heading ("BluRay · 148 min (23.976 fps)") for a
 * movie's versions; season/episode are read from the file name
 * ("Signal.2016.S01E05.BluRay.Malayalam.srt", "Signal.S02.Malayalam.zip").
 */
async function getFiles(slug) {
  const cached = filesCache.get(slug);
  if (cached) return cached;

  const res = await client.get(`${BASE_URL}/sub/${slug}`);
  if (res.status !== 200) throw new Error(`malayalamsub /sub/${slug} returned ${res.status}`);
  const html = res.data;

  const files = [];
  const seen = new Set();
  // Every download button: <a class="btn ... " href="../files/<slug>/<name>" download="<name>" data-dl ...>
  const re = /<a\b[^>]*href="(?:\.\.\/|\/)?files\/([^"]+)"[^>]*\bdata-dl\b[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const path = decodeEntities(m[1]);
    if (seen.has(path)) continue;
    seen.add(path);
    const name = decodeURIComponent(path.split('/').pop());
    // The version heading is the last <b> inside the same ".ver" block,
    // i.e. the last "<div class="ver" ...<b>...</b>" before this link.
    const before = html.slice(Math.max(0, m.index - 1500), m.index);
    const verStart = before.lastIndexOf('<div class="ver');
    const block = verStart >= 0 ? before.slice(verStart) : '';
    const b = block.match(/<b>([\s\S]*?)<\/b>/);
    const se = seasonEpisodeOf(name);
    const isZip = /\.zip$/i.test(name);
    files.push({
      url: `${BASE_URL}/files/${path.split('/').map(encodeURIComponent).join('/')}`,
      name,
      label: b ? stripTags(b[1]) : null,
      season: se ? se.season : isZip ? seasonOfZip(name) : null,
      episode: se ? se.episode : null,
      isZip,
    });
  }

  filesCache.set(slug, files);
  return files;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch {
        out[i] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Reads the IMDb id of every title in the catalog (6 pages at a time,
 * cached 24h), so a subtitle request can be answered by exact IMDb id.
 * Started at boot by server.js and again whenever the catalog grows.
 */
let indexing = null;
function getIndexNonBlocking() {
  if (!indexing) {
    indexing = getCatalog()
      .then((items) => mapLimit(items, 6, (it) => getPageInfo(it.slug)))
      .catch((err) => console.error('malayalamsub index failed:', err.message))
      .finally(() => {
        indexing = null;
      });
  }
  return indexing;
}

function candidateNames(item) {
  return [item.title, item.originalTitle, ...item.aliases].filter(Boolean);
}

/**
 * The catalog item for a requested IMDb id: an exact IMDb match from the
 * title pages first; failing that, a title match (title, original title or
 * any alias, with the year for movies), never one whose page links a
 * different IMDb id.
 */
async function findItem(type, imdbId, title, year, fresh = false) {
  const catalog = await getCatalog(fresh);
  const items = catalog.filter((i) => i.type === type);

  const infos = await mapLimit(items, 6, (it) => getPageInfo(it.slug));
  const exact = items.find((it, i) => infos[i] && infos[i].imdbId === imdbId);
  if (exact) return exact;

  // Title match in both directions against the title, original title or any
  // alias, so "The Cycle" can't pick "The Cycle of Love".
  const byTitle = items.find((it, i) => {
    const named = candidateNames(it).some((n) => scoreCandidate(title, null, n) > 0 && scoreCandidate(n, null, title) > 0);
    if (!named) return false;
    if (type === 'movie' && year && it.year && Math.abs(it.year - year) > 1) return false;
    const linked = infos[i] && infos[i].imdbId;
    return !(imdbId && linked && linked !== imdbId);
  });
  if (byTitle) return byTitle;

  // Not in the cached catalog: maybe added within the last hour. One fresh
  // read of catalog.js is cheap.
  return fresh ? null : findItem(type, imdbId, title, year, true);
}

/** "BluRay · 148 min (23.976 fps)" -> "BluRay"; "PAL / 25 fps release · 142 min" -> "PAL / 25 fps release". */
function shortLabel(label) {
  return (label || '').split('·')[0].trim() || null;
}

/**
 * Subtitles for one movie or episode:
 * [{ url, label, episode, matchedTitle, pageUrl }]
 * A movie gives one entry per version the site offers (players list them
 * side by side, so the one matching the video's release can be picked). An
 * episode gives its own .srt, or the season zip when only that exists
 * (fetchSubtitleFile then pulls the episode out of it).
 */
async function findSubtitles({ type, imdbId, title, year, season, episode }) {
  const item = await findItem(type, imdbId, title, year);
  if (!item) return [];
  const files = await getFiles(item.slug);
  const base = { matchedTitle: item.title, pageUrl: item.pageUrl };

  if (type === 'series') {
    if (!season || !episode) return [];
    const own = files.filter((f) => !f.isZip && f.season === season && f.episode === episode);
    if (own.length) return own.map((f) => ({ ...base, url: f.url, label: null, episode }));
    const zip = files.find((f) => f.isZip && f.season === season);
    return zip ? [{ ...base, url: zip.url, label: null, episode }] : [];
  }

  const versions = files.filter((f) => !f.isZip && !f.episode);
  const labels = versions.map((f) => shortLabel(f.label));
  const distinct = new Set(labels).size === labels.length;
  return versions.map((f, i) => ({
    ...base,
    url: f.url,
    // Only name the version when there is more than one to choose from.
    label: versions.length > 1 ? (distinct && labels[i]) || f.name : null,
    episode: null,
  }));
}

// Shared download/unzip logic, with this site's own origin as Referer.
function fetchSubtitleFile(downloadUrl, episode) {
  return fetchFile(downloadUrl, episode, BASE_URL);
}

module.exports = {
  BASE_URL,
  SITE_NAME,
  getCatalog,
  getPageInfo,
  getImdbId,
  getReleaseDetails,
  getFiles,
  getIndexNonBlocking,
  findSubtitles,
  fetchSubtitleFile,
  // exported for tests
  readAssigned,
  shortLabel,
};
