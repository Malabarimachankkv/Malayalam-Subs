// Stremio catalog rows for the three subtitle sites, so the addon shows up on
// the Board / Discover page as browsable rows ("Team GOAT · Latest
// Releases", "Movie Mirror · Thriller", ...) and not just as a subtitle
// provider.
//
// Each row item is resolved to an IMDb id (read from the site's own release
// page, which both sites link), so clicking it opens the normal Stremio
// details page with posters/streams from the user's other addons — and this
// addon's own subtitles. Items whose page has no IMDb link fall back to a
// Cinemeta title search, and failing that get an "mlsub:" id served by the
// meta handler below so nothing silently disappears from a row.

const NodeCache = require('node-cache');
const goat = require('./goat');
const moviemirror = require('./moviemirror');
const malayalamsub = require('./malayalamsub');
const { searchTitles, getMeta } = require('./cinemeta');
const { scoreCandidate } = require('./matching');

const PAGE = 24; // items per catalog page (Stremio pages with `skip`)
const SOURCE_NAMES = { goat: 'Team GOAT', moviemirror: 'Movie Mirror', malayalamsub: 'Malayalam Sub' };
const SOURCE_SITES = { goat: goat.BASE_URL, moviemirror: moviemirror.BASE_URL, malayalamsub: malayalamsub.BASE_URL };
const SOURCE_MODULES = { goat, moviemirror, malayalamsub };

// Genres as the sites label them. Team GOAT lists "Genre: Action, Crime"
// on every card of /search-and-download; this is the set with 3+ titles as
// of Oct 2026. Filtering is done in memory, so an unlisted genre just
// returns nothing rather than breaking anything.
const GOAT_GENRES = [
  'Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Coming of Age', 'Crime',
  'Dark Comedy', 'Documentary', 'Drama', 'Erotic', 'Family', 'Fantasy', 'Heist', 'History',
  'Horror', 'K-Drama', 'Martial Arts', 'Musical', 'Mystery', 'Psychological Thriller',
  'Romance', 'Sci-Fi', 'Short', 'Slasher', 'Sport', 'Spy', 'Superhero', 'Survival',
  'Thriller', 'War',
];

// Movie Mirror's WordPress category ids (GET /wp-json/wp/v2/categories).
// Only the ones with a meaningful number of posts; "Movies" (78) and
// "Series" (53) are the type categories and are combined with these.
const MM_GENRES = [
  { id: 20, name: 'Action' }, { id: 38, name: 'Adventure' }, { id: 28, name: 'Animation' },
  { id: 49, name: 'Anime' }, { id: 51, name: 'Biography' }, { id: 24, name: 'Comedy' },
  { id: 42, name: 'Crime' }, { id: 61, name: 'Dark Comedy' }, { id: 91, name: 'Documentary' },
  { id: 25, name: 'Drama' }, { id: 77, name: 'Erotic' }, { id: 34, name: 'Family' },
  { id: 43, name: 'Fantasy' }, { id: 177, name: 'Gangster' }, { id: 175, name: 'GEM' },
  { id: 44, name: 'History' }, { id: 40, name: 'Horror' }, { id: 95, name: 'IFFK' },
  { id: 185, name: 'Indian' }, { id: 75, name: 'K-Drama' }, { id: 55, name: 'Mini Series' },
  { id: 37, name: 'Mystery' }, { id: 131, name: 'Oscar' }, { id: 48, name: 'Psychological' },
  { id: 35, name: 'Romance' }, { id: 50, name: 'Sci-Fi' }, { id: 41, name: 'Short' },
  { id: 26, name: 'Sports' }, { id: 56, name: 'Survival' }, { id: 30, name: 'Thriller' },
  { id: 27, name: 'War' }, { id: 127, name: 'Western' },
];

// Used for the Festivals row if /festivals can't be read at startup.
const FALLBACK_FESTIVALS = [
  { slug: 'investigation-comedy-fest', name: 'ഇൻവെസ്റ്റിഗേഷൻ കോമഡി ഫെസ്റ്റ്' },
  { slug: 'jackie-chan-fest', name: 'ജാക്കി ചാൻ ഫെസ്റ്റ്' },
  { slug: 'members-choice', name: 'മെമ്പേഴ്‌സ് ചോയ്സ് ഫെസ്റ്റ്' },
  { slug: 'short-film-fest', name: 'ഷോർട് ഫിലിം ഫെസ്റ്റ്' },
];

let festivals = FALLBACK_FESTIVALS;

// malayalamsub.com's genres and source languages, read from its catalog at
// startup (same 3s budget as the festivals); these are the fallback.
let msubGenres = ['Action', 'Comedy', 'Crime', 'Drama', 'Mystery', 'Romance', 'Sci-Fi', 'Thriller'];
let msubLanguages = ['English', 'Korean', 'Hindi', 'Chinese', 'Arabic'];
// Its film database: languages, Malayalam decades and /new's sections.
const MSUB_ML_SECTIONS = ['Newest', 'Coming up', 'Most notable'];
let msubDbLanguages = malayalamsub.FALLBACK_DB_LANGUAGES;
let msubMlDecades = ['2020s', '2010s', '2000s', '1990s', '1980s', '1970s', '1960s', '1950s', '1940s', '1930s'];
let msubNewSections = ['In theatres now', 'New on OTT', 'Coming to theatres'];

const responseCache = new NodeCache({ stdTTL: 15 * 60, useClones: false });
// Items that couldn't be tied to an IMDb id, keyed by their "mlsub:" id so
// the meta handler can describe them. 24h is enough for a browsing session.
const customItems = new NodeCache({ stdTTL: 24 * 60 * 60, useClones: false });
const cinemetaCache = new NodeCache({ stdTTL: 6 * 60 * 60 }); // imdbId, or false for a miss
// Verdicts of verifyImdbId(): true (id fits the release title) / false.
const verifyCache = new NodeCache({ stdTTL: 24 * 60 * 60 });

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

/**
 * Reads the live festival list (3s budget) so the Festivals row's genre
 * dropdown reflects the site; falls back to the hard-coded list.
 */
async function init() {
  try {
    const live = await Promise.race([
      goat.getFestivals(),
      new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    if (live && live.length) festivals = live;
  } catch (err) {
    console.warn('catalogs: could not read Team GOAT festivals, using built-in list:', err.message);
  }
  try {
    const items = await Promise.race([
      malayalamsub.getCatalog(),
      new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    if (items && items.length) {
      const count = (list) => {
        const n = new Map();
        for (const v of list) if (v) n.set(v, (n.get(v) || 0) + 1);
        return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
      };
      msubGenres = count(items.flatMap((i) => i.genres)).sort();
      msubLanguages = count(items.map((i) => i.language)); // most titles first
    }
  } catch (err) {
    console.warn('catalogs: could not read the Malayalam Sub catalog, using built-in lists:', err.message);
  }
  // The database rows' dropdowns, read live in the same 3s budget.
  const within3s = (p) => Promise.race([p.catch(() => null), new Promise((resolve) => setTimeout(() => resolve(null), 3000))]);
  const [langs, mlPage, news] = await Promise.all([
    within3s(malayalamsub.getDbLanguages()),
    within3s(malayalamsub.getLanguagePage('Malayalam')),
    within3s(malayalamsub.getNewReleases()),
  ]);
  if (langs && langs.length) msubDbLanguages = langs;
  if (mlPage && mlPage.decades.length) msubMlDecades = mlPage.decades;
  if (news && news.length) msubNewSections = news.map((x) => x.heading).filter(Boolean);
}

function buildCatalogs() {
  const skip = { name: 'skip' };
  const search = { name: 'search' };
  const genre = (options) => ({ name: 'genre', options, isRequired: false });
  return [
    // Team GOAT — malayalamsubtitles.in
    { id: 'goat-latest', type: 'movie', name: 'Team GOAT · Latest Releases', extra: [skip] },
    { id: 'goat-movies', type: 'movie', name: 'Team GOAT · Movies', extra: [genre(GOAT_GENRES), search, skip] },
    { id: 'goat-series', type: 'series', name: 'Team GOAT · Series', extra: [genre(GOAT_GENRES), search, skip] },
    { id: 'goat-festivals', type: 'movie', name: 'Team GOAT · Festivals', extra: [genre(festivals.map((f) => f.name)), skip] },
    // Movie Mirror — moviemirrorsubtitles.com
    { id: 'mm-latest', type: 'movie', name: 'Movie Mirror · Latest Releases', extra: [skip] },
    { id: 'mm-movies', type: 'movie', name: 'Movie Mirror · Movies', extra: [genre(MM_GENRES.map((g) => g.name)), search, skip] },
    { id: 'mm-series', type: 'series', name: 'Movie Mirror · Series', extra: [genre(MM_GENRES.map((g) => g.name)), search, skip] },
    // Malayalam Sub — malayalamsub.com
    { id: 'msub-latest', type: 'movie', name: 'Malayalam Sub · Latest Subtitles', extra: [skip] },
    { id: 'msub-movies', type: 'movie', name: 'Malayalam Sub · Movies', extra: [genre(msubGenres), search, skip] },
    { id: 'msub-series', type: 'series', name: 'Malayalam Sub · Series', extra: [genre(msubGenres), search, skip] },
    { id: 'msub-languages', type: 'movie', name: 'Malayalam Sub · Subtitles by Language', extra: [genre(msubLanguages), skip] },
    // Malayalam Sub's film database (no subtitles of its own: these open the
    // normal details page, with this addon's subtitles where any site has one)
    { id: 'msub-new', type: 'movie', name: 'Malayalam Sub · New Releases', extra: [genre(msubNewSections), skip] },
    { id: 'msub-ml-films', type: 'movie', name: 'Malayalam Sub · Malayalam Films', extra: [genre([...MSUB_ML_SECTIONS, ...msubMlDecades]), search, skip] },
    { id: 'msub-notable', type: 'movie', name: 'Malayalam Sub · Most Notable', extra: [genre(msubDbLanguages), skip] },
    { id: 'msub-db-language', type: 'movie', name: 'Malayalam Sub · Films by Language', extra: [genre(msubDbLanguages.filter((l) => l !== 'Malayalam')), skip] },
    { id: 'msub-soon', type: 'movie', name: 'Malayalam Sub · Coming Soon', extra: [skip] },
  ];
}

// ---------------------------------------------------------------------------
// Title parsing
// ---------------------------------------------------------------------------

const MALAYALAM = /[ഀ-ൿ]/g;
const INVISIBLE = /[­​-‏‪-‮⁠﻿]/g;

function titleCase(s) {
  return s
    .toLowerCase()
    .replace(/(^|[\s(:\-/"])([a-z])/g, (m, pre, ch) => pre + ch.toUpperCase())
    // Roman numerals and common all-caps tokens
    .replace(/\b(ii|iii|iv|vi|vii|viii|ix|xi|xii|tv|uk|usa|fbi|cia|nyc|la)\b/gi, (m) => m.toUpperCase());
}

/**
 * "RAGING FIRE – റേജിംഗ് ഫയർ (2021)"            -> { name: "Raging Fire", year: 2021 }
 * "ഹാർഡ് ബോയിൽഡ് | Hard Boiled (1992)"          -> { name: "Hard Boiled", year: 1992 }
 * "ഹൗ ടു ... ( How To Train Your Dragon ) 2025" -> { name: "How To Train Your Dragon", year: 2025 }
 */
function parseTitle(raw) {
  let s = (raw || '').normalize('NFKC').replace(INVISIBLE, '').replace(MALAYALAM, '').replace(/\s+/g, ' ').trim();

  const years = [...s.matchAll(/\b(19|20)\d{2}\b/g)].map((m) => m[0]);
  const year = years.length ? parseInt(years[years.length - 1], 10) : null;

  // Movie Mirror often puts the English title in parentheses after the
  // Malayalam one: "ഹൗ ടു ... (How To Train Your Dragon) 2025". Use the
  // longest parenthesised Latin segment — but only when there's no real
  // Latin title OUTSIDE the parentheses, otherwise Team GOAT's
  // "BUSINESS PROPOSAL (K-DRAMA)" would turn into "K-Drama".
  const groups = [...s.matchAll(/\(([^()]*)\)/g)]
    .map((m) => m[1].trim())
    .filter((g) => /[a-z]{2,}/i.test(g) && !/^(season|s)\s*\d+$/i.test(g));
  const outside = s
    .replace(/\([^()]*\)/g, ' ')
    .replace(/\b(season\s*\d+|s\d{1,2}|(19|20)\d{2})\b/gi, ' ');
  const latinOutside = (outside.match(/[a-z]/gi) || []).length;
  let name;
  if (groups.length && latinOutside < 3) {
    name = groups.sort((a, b) => b.length - a.length)[0];
    // Keep a season marker that sits outside the parentheses, e.g.
    // "(Dexter) Season 2 2021", so series titles stay distinguishable.
    const season = s.match(/\b(season\s*\d+|s\d{1,2})\b/i);
    if (season && !new RegExp(season[1], 'i').test(name)) name += ` ${season[1]}`;
  } else {
    // Team GOAT style: "ENGLISH – (year)". Pick the '|' / '–' separated
    // segment with the most Latin letters.
    const segs = s.split(/\s[|–—-]\s|\|/).map((x) => x.trim()).filter(Boolean);
    name = segs.sort((a, b) => (b.match(/[a-z]/gi) || []).length - (a.match(/[a-z]/gi) || []).length)[0] || s;
  }

  name = name
    .replace(/\(\s*(19|20)\d{2}\s*\)/g, ' ')
    .replace(/\b(19|20)\d{2}\b\s*$/, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s|:–—\-&,.]+|[\s|:–—\-&,.]+$/g, '')
    .trim();

  // Site titles are often ALL CAPS; present them normally.
  if (name && name === name.toUpperCase() && /[A-Z]/.test(name)) name = titleCase(name);
  name = name || raw;

  // Show-only name for metadata lookups: "Dexter Season 2" -> "Dexter",
  // "Business Proposal (K-Drama)" -> "Business Proposal".
  const baseName = name
    .replace(/\(\s*(season\s*\d+|s\d{1,2}|k-?drama|mini[\s-]?series|series)\s*\)/gi, ' ')
    .replace(/\b(season\s*\d+|s\d{1,2})\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s|:–—\-&,.]+|[\s|:–—\-&,.]+$/g, '')
    .trim() || name;

  return { name, baseName, year };
}

function looksLikeSeries(title) {
  return /\bseason\b|\bs\d{1,2}\b|\bseries\b|k-?drama|mini[\s-]?series|\bepisode/i.test(title || '');
}

function slugOf(pageUrl) {
  const m = (pageUrl || '').match(/\/([^/?#]+)\/?(?:[?#].*)?$/);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// Item -> Stremio meta
// ---------------------------------------------------------------------------

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (err) {
        out[i] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Cinemeta title search, used only when the release page has no IMDb link. */
async function cinemetaLookup(type, name, year) {
  const key = `${type}:${name.toLowerCase()}:${year || ''}`;
  const cached = cinemetaCache.get(key);
  if (cached !== undefined) return cached || null;
  try {
    const results = await searchTitles(type, name);
    // Rank: titles that match in both directions ("The Cycle" <-> "The
    // Cycle") ahead of one-way matches ("The Cycle" -> "The Cycle of
    // Love"); never pick a result whose title doesn't match at all, however
    // well its year fits.
    const forward = results.filter((r) => scoreCandidate(name, null, r.title) > 0);
    const both = forward.filter((r) => scoreCandidate(r.title, null, name) > 0);
    const tiers = both.length === forward.length ? [forward] : [both, forward];

    let pick = null;
    if (year) {
      for (const tier of tiers) {
        pick = tier.find((r) => r.year && Math.abs(r.year - year) <= 1);
        if (pick) break;
      }
      // No dated hit. If Cinemeta knows exact-title results only without a
      // year, the first can't contradict the site's year, so accept it
      // rather than give up — but not when dated same-title results exist
      // and all disagree; the undated one is then just as likely wrong.
      if (!pick && both.length && both.every((r) => !r.year)) pick = both[0];
    } else {
      pick = (both[0] || forward[0]) || null;
    }
    cinemetaCache.set(key, pick ? pick.imdbId : false);
    return pick ? pick.imdbId : null;
  } catch {
    return null;
  }
}

/**
 * The IMDb link on a release page is pasted by hand and is occasionally
 * just wrong — Movie Mirror's "The Cycle (2026)" page linked tt10055770,
 * which is the Tamil film "Vellai Pookal" (2019), so clicking The Cycle in
 * the catalog opened Vellai Pookal's details page. Before using a page's
 * IMDb id as the Stremio item id, check with Cinemeta that it actually
 * describes this release: accept when the titles match in either direction
 * (the site title may be a shorter or alternate form), or, failing that,
 * when the year agrees — an alternate English title with the right year is
 * still almost certainly the same film. Reject only when BOTH the title and
 * the year disagree. If Cinemeta can't be reached the id is kept, so a
 * metadata outage never degrades the catalog.
 */
async function verifyImdbId(type, imdbId, baseName, year) {
  const key = `${type}:${imdbId}:${baseName.toLowerCase()}:${year || ''}`;
  const cached = verifyCache.get(key);
  if (cached !== undefined) return cached;

  let ok = true;
  try {
    const meta = await getMeta(type, imdbId);
    if (meta && meta.title) {
      const titleMatch = scoreCandidate(baseName, null, meta.title) > 0 || scoreCandidate(meta.title, null, baseName) > 0;
      // Series pages carry a per-season year, so allow a wide window there.
      const tolerance = type === 'series' ? 10 : 1;
      const yearMatch = !year || !meta.year || Math.abs(meta.year - year) <= tolerance;
      ok = titleMatch || yearMatch;
      if (!ok) {
        console.warn(`catalogs: ignoring IMDb id ${imdbId} ("${meta.title}" ${meta.year || '?'}) linked from "${baseName}" ${year || '?'} — looks like a different title`);
      }
    }
  } catch (err) {
    // Cinemeta unreachable: trust the page.
  }
  verifyCache.set(key, ok);
  return ok;
}

/**
 * item: { source, title, pageUrl, poster, type, genres? }
 * Resolves the IMDb id and returns a Stremio meta preview. Never returns
 * null — an unresolved item gets an "mlsub:" id instead.
 */
async function toMeta(item) {
  const { name, baseName, year } = parseTitle(item.title);
  const mod = SOURCE_MODULES[item.source];

  // One page fetch gives both the IMDb link and the Malayalam synopsis
  // (Movie Mirror rows already carry the synopsis from the REST listing).
  const info = await mod.getPageInfo(item.pageUrl);
  let imdbId = info.imdbId;
  const synopsis = item.synopsis || info.synopsis || null;
  if (imdbId && !(await verifyImdbId(item.type, imdbId, baseName, year))) imdbId = null;
  // Series pages list a release year per season, which rarely equals the
  // show's first-air year Cinemeta knows — so only movies get year-checked.
  if (!imdbId) imdbId = await cinemetaLookup(item.type, baseName, item.type === 'movie' ? year : null);

  const id = imdbId || `mlsub:${item.source}:${slugOf(item.pageUrl) || encodeURIComponent(item.title)}`;
  if (!imdbId) customItems.set(id, { ...item, name, year, synopsis });

  const sourceName = SOURCE_NAMES[item.source];
  // The site's own Malayalam synopsis, when it has one, with the source
  // line under it; otherwise just the source line as before.
  // malayalamsub.com publishes its subtitles under CC BY-SA 4.0, which asks
  // for attribution and the licence; the row names both.
  const licence = item.source === 'malayalamsub' ? ' · CC BY-SA 4.0' : '';
  // Film-database rows (Malayalam Sub) are not subtitle listings, so they
  // say where the entry came from instead, with the credits or the note
  // ("On SonyLIV", "Theatres 24 Dec 2026") the site shows on the card.
  const sourceLine = item.sourceLine
    ? `${item.sourceLine}${item.language ? ` · ${item.language}` : ''}\n${item.pageUrl}`
    : `Malayalam subtitles from ${sourceName}${item.language ? ` · ${item.language}` : ''}${licence}\n${item.pageUrl}`;
  const lead = [synopsis, item.extraLine].filter(Boolean).join('\n\n');
  const meta = {
    id,
    type: item.type,
    name,
    // The site's own poster, else Stremio's usual poster for the IMDb id
    // (most database entries have none on the site).
    poster: item.poster || info.poster || (imdbId ? `https://images.metahub.space/poster/medium/${imdbId}/img` : undefined),
    posterShape: 'poster',
    description: lead ? `${lead}\n\n${sourceLine}` : sourceLine,
  };
  if (year) meta.releaseInfo = String(year);
  if (item.genres && item.genres.length) meta.genres = item.genres;
  return meta;
}

// ---------------------------------------------------------------------------
// Team GOAT rows
// ---------------------------------------------------------------------------

function matchesGenre(item, genre) {
  if (!genre) return true;
  const g = genre.toLowerCase();
  return (item.genres || []).some((x) => x.toLowerCase() === g);
}

function matchesSearch(item, search) {
  if (!search) return true;
  return scoreCandidate(search, null, item.title) > 0;
}

/**
 * Everything Team GOAT lists, newest first, with type + poster from the
 * /movies and /series crawls and genre/language from /search-and-download.
 */
async function goatIndex() {
  const [listing, sections] = await Promise.all([
    goat.getFullListing().catch((err) => {
      console.error('goat listing failed:', err.message);
      return [];
    }),
    goat.ensureSections(),
  ]);

  const byUrl = new Map();
  const add = (card, type) => {
    const key = card.pageUrl.replace(/\/$/, '');
    const cur = byUrl.get(key) || { source: 'goat', pageUrl: key, title: card.title, poster: null, type: null, genres: [] };
    if (card.poster && !cur.poster) cur.poster = card.poster;
    if (type && !cur.type) cur.type = type;
    if (card.genres && card.genres.length) cur.genres = card.genres;
    if (card.language) cur.language = card.language;
    if (card.releaseNo != null) cur.releaseNo = card.releaseNo;
    if (!cur.title) cur.title = card.title;
    byUrl.set(key, cur);
  };
  // Order: the full listing is newest-first across both kinds (release
  // number descending), so it defines the "Latest" order. Section crawls
  // add posters/types; anything only they know about goes at the end.
  for (const r of listing) add(r, null);
  for (const c of sections.movies || []) add(c, 'movie');
  for (const c of sections.series || []) add(c, 'series');

  const items = [...byUrl.values()];
  for (const it of items) if (!it.type) it.type = looksLikeSeries(it.title) ? 'series' : 'movie';
  return items;
}

async function goatCatalog(id, extra) {
  const skip = parseInt(extra.skip, 10) || 0;
  let items;

  if (id === 'goat-festivals') {
    const wanted = extra.genre ? festivals.filter((f) => f.name === extra.genre) : festivals;
    const lists = await Promise.all(wanted.map((f) => goat.getFestivalCards(f.slug).catch(() => [])));
    const seen = new Set();
    items = [];
    lists.forEach((cards, i) => {
      for (const c of cards) {
        if (seen.has(c.pageUrl)) continue;
        seen.add(c.pageUrl);
        items.push({
          source: 'goat',
          ...c,
          type: looksLikeSeries(c.title) ? 'series' : 'movie',
          genres: [wanted[i].name],
        });
      }
    });
    // Posters/genres from the main index when we have them.
    const index = await goatIndex().catch(() => []);
    const byUrl = new Map(index.map((it) => [it.pageUrl, it]));
    items = items.map((it) => {
      const known = byUrl.get(it.pageUrl.replace(/\/$/, ''));
      return known ? { ...known, genres: [...new Set([...(known.genres || []), ...it.genres])] } : it;
    });
  } else {
    let all = await goatIndex();
    if (id === 'goat-latest') {
      // Put whatever the homepage shows right now first, so a release
      // posted after the last crawl still leads the row. (Done for every
      // page, not just the first, so paging stays consistent.)
      try {
        const home = await goat.getHomepageCards();
        const seen = new Set(home.map((c) => c.pageUrl.replace(/\/$/, '')));
        const byUrl = new Map(all.map((it) => [it.pageUrl, it]));
        const fresh = home.map((c) => {
          const key = c.pageUrl.replace(/\/$/, '');
          return byUrl.get(key) || { source: 'goat', ...c, pageUrl: key, type: looksLikeSeries(c.title) ? 'series' : 'movie', genres: [] };
        });
        all = [...fresh, ...all.filter((it) => !seen.has(it.pageUrl))];
      } catch (err) {
        console.warn('goat homepage fetch failed:', err.message);
      }
    }
    const type = id === 'goat-movies' ? 'movie' : id === 'goat-series' ? 'series' : null;
    items = all.filter((it) => (!type || it.type === type) && matchesGenre(it, extra.genre) && matchesSearch(it, extra.search));
  }

  const page = items.slice(skip, skip + PAGE);
  return (await mapLimit(page, 6, toMeta)).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Movie Mirror rows
// ---------------------------------------------------------------------------

async function moviemirrorCatalog(id, extra) {
  const skip = parseInt(extra.skip, 10) || 0;
  const page = Math.floor(skip / PAGE) + 1;

  const categories = [];
  if (id === 'mm-movies') categories.push(moviemirror.CATEGORY_MOVIES);
  if (id === 'mm-series') categories.push(moviemirror.CATEGORY_SERIES);
  if (extra.genre) {
    const g = MM_GENRES.find((x) => x.name.toLowerCase() === extra.genre.toLowerCase());
    if (!g) return [];
    categories.push(g.id);
  }

  const { posts } = await moviemirror.listPosts({ categories, search: extra.search || '', page, perPage: PAGE });
  if (!posts.length) return [];

  const posters = await moviemirror.getMediaUrls(posts.map((p) => p.featuredMedia));
  const catNames = new Map(MM_GENRES.map((g) => [g.id, g.name]));
  const items = posts.map((p) => ({
    source: 'moviemirror',
    title: p.title,
    pageUrl: p.pageUrl,
    poster: posters[p.featuredMedia] || null,
    type: id === 'mm-movies' ? 'movie' : id === 'mm-series' ? 'series' : p.type,
    genres: p.categories.map((c) => catNames.get(c)).filter(Boolean),
  }));

  return (await mapLimit(items, 6, toMeta)).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Malayalam Sub rows
// ---------------------------------------------------------------------------

/**
 * malayalamsub.com lists everything in one catalog.js (newest first), so
 * all four rows are filters over that list. The /title/ page read per item
 * (6 at a time, cached 24h) gives its IMDb id and Malayalam synopsis.
 */
/** A film-database card/list entry -> a toMeta() item. */
function msubDbItem(f) {
  return {
    source: 'malayalamsub',
    title: f.year ? `${f.title} (${f.year})` : f.title,
    pageUrl: f.pageUrl,
    poster: f.poster,
    type: f.type || 'movie',
    language: f.language,
    extraLine: [f.note, f.credits].filter(Boolean).join(' · ') || null,
    sourceLine: f.kind === 'soon' ? 'Malayalam subtitle coming soon on Malayalam Sub' : 'From the Malayalam Sub film database',
  };
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((f) => !seen.has(f.slug) && seen.add(f.slug));
}

async function malayalamsubDbCatalog(id, extra) {
  const skip = parseInt(extra.skip, 10) || 0;
  const need = skip + PAGE;
  let films = [];

  if (id === 'msub-new') {
    const sections = await malayalamsub.getNewReleases();
    const wanted = extra.genre ? sections.filter((x) => x.heading === extra.genre) : sections;
    films = dedupe(wanted.flatMap((x) => x.cards));
  } else if (id === 'msub-soon') {
    films = await malayalamsub.getComingSoon();
  } else if (id === 'msub-notable') {
    const { sections } = await malayalamsub.getLanguagePage(extra.genre || 'Malayalam');
    films = (sections.find((x) => x.heading === 'Most notable') || { cards: [] }).cards;
  } else if (id === 'msub-db-language') {
    films = await malayalamsub.getLanguageFilms(extra.genre || 'English', need);
  } else if (id === 'msub-ml-films') {
    if (extra.search) {
      // All ten decade pages (cached 6h), searched by title in Latin or
      // Malayalam letters.
      const all = await malayalamsub.getLanguageFilms('Malayalam', Infinity);
      const q = extra.search.trim().toLowerCase();
      films = all.filter((f) => scoreCandidate(extra.search, null, f.title) > 0 || (f.mlTitle && f.mlTitle.includes(q)));
    } else if (MSUB_ML_SECTIONS.includes(extra.genre)) {
      const { sections } = await malayalamsub.getLanguagePage('Malayalam');
      films = (sections.find((x) => x.heading === extra.genre) || { cards: [] }).cards;
    } else {
      films = await malayalamsub.getLanguageFilms('Malayalam', need, extra.genre || null);
    }
  }

  const page = films.slice(skip, skip + PAGE).map(msubDbItem);
  return (await mapLimit(page, 6, toMeta)).filter(Boolean);
}

async function malayalamsubCatalog(id, extra) {
  if (['msub-new', 'msub-soon', 'msub-notable', 'msub-db-language', 'msub-ml-films'].includes(id)) {
    return malayalamsubDbCatalog(id, extra);
  }
  const skip = parseInt(extra.skip, 10) || 0;
  const all = await malayalamsub.getCatalog();

  let items;
  if (id === 'msub-languages') {
    items = extra.genre ? all.filter((it) => it.language === extra.genre) : all;
  } else {
    const type = id === 'msub-movies' ? 'movie' : id === 'msub-series' ? 'series' : null;
    items = all.filter(
      (it) =>
        (!type || it.type === type) &&
        matchesGenre(it, extra.genre) &&
        (!extra.search ||
          [it.title, it.originalTitle, ...it.aliases].filter(Boolean).some((n) => scoreCandidate(extra.search, null, n) > 0))
    );
  }

  const page = items.slice(skip, skip + PAGE).map((it) => ({
    source: 'malayalamsub',
    // parseTitle() reads the year from the title, as on the other sites.
    title: it.year ? `${it.title} (${it.year})` : it.title,
    pageUrl: it.pageUrl,
    poster: it.poster,
    type: it.type,
    genres: it.genres,
    language: it.language,
  }));
  return (await mapLimit(page, 6, toMeta)).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleCatalog({ id, extra }) {
  extra = extra || {};
  const key = `${id}|${extra.genre || ''}|${extra.search || ''}|${extra.skip || 0}`;
  const cached = responseCache.get(key);
  if (cached) return cached;

  let metas = [];
  try {
    if (id.startsWith('goat-')) metas = await goatCatalog(id, extra);
    else if (id.startsWith('msub-')) metas = await malayalamsubCatalog(id, extra);
    else metas = await moviemirrorCatalog(id, extra);
  } catch (err) {
    console.error(`catalog ${id} failed:`, err.message);
    return { metas: [] }; // don't cache failures
  }

  // Search responses are not cached by Stremio for long anyway; rows are.
  const response = { metas, cacheMaxAge: extra.search ? 60 : 15 * 60, staleRevalidate: 60 * 60, staleError: 24 * 60 * 60 };
  responseCache.set(key, response, extra.search ? 60 : 15 * 60);
  return response;
}

/** Full meta for an "mlsub:<source>:<slug>" item (no IMDb id available). */
async function handleMeta({ id }) {
  const item = customItems.get(id);
  if (!item) return { meta: null };
  const mod = SOURCE_MODULES[item.source];
  let details = null;
  try {
    details = await mod.getReleaseDetails(item.pageUrl);
  } catch (err) {
    console.warn('release details fetch failed:', err.message);
  }
  const sourceName = SOURCE_NAMES[item.source];
  const meta = {
    id,
    type: item.type,
    name: item.name,
    poster: (details && details.poster) || item.poster || undefined,
    background: (details && details.poster) || item.poster || undefined,
    posterShape: 'poster',
    description: [
      item.synopsis || (details && details.description),
      item.extraLine,
      item.sourceLine
        ? `${item.sourceLine}. No IMDb id could be found for it, so this entry can't be matched to streams automatically — open it on the site:`
        : `Malayalam subtitles from ${sourceName}. No IMDb link was found on the release page, so this entry can't be matched to streams automatically — open it on the site:`,
      item.pageUrl,
    ].filter(Boolean).join('\n\n'),
    genres: item.genres && item.genres.length ? item.genres : undefined,
    releaseInfo: item.year ? String(item.year) : undefined,
    links: [{ name: sourceName, category: 'website', url: item.pageUrl }],
    website: SOURCE_SITES[item.source],
  };
  return { meta, cacheMaxAge: 60 * 60 };
}

module.exports = { init, buildCatalogs, handleCatalog, handleMeta, parseTitle, PAGE, GOAT_GENRES, MM_GENRES };
