# Malayalam Subtitles — Stremio/Nuvio Addon (Team GOAT + Movie Mirror + Malayalam Sub)

A Stremio-protocol subtitle addon that pulls Malayalam subtitles from three community
subtitle sites — [malayalamsubtitles.in](https://malayalamsubtitles.in) (Team GOAT),
[moviemirrorsubtitles.com](https://moviemirrorsubtitles.com) (Movie Mirror) and
[malayalamsub.com](https://malayalamsub.com) (Malayalam Sub) — for movies and
series, and serves them to any Stremio-compatible app, including Stremio itself and Nuvio.

## How it works

1. Stremio/Nuvio asks the addon for subtitles for an IMDb id (e.g. `tt6723592`).
2. The addon resolves that id to a title/year via [Cinemeta](https://v3-cinemeta.strem.io)
   (the same public metadata service Stremio uses).
3. It searches all three sites in parallel for a matching release.
4. Whichever site has a match gets downloaded and, if zipped, unzipped in memory to pull out
   the actual `.srt`/`.vtt` file (players can't open `.zip` links directly). For a season
   bundled as one zip with a file per episode, it picks out the specific episode being played.
5. It briefly caches those extracted files and serves them from its own `/sub/<key>.srt`
   URL — so several Malayalam subtitle options can show up in the player's subtitle list,
   each one clearly labeled with which site it came from ("Malayalam (Team GOAT)",
   "Malayalam (Movie Mirror)", "Malayalam (Malayalam Sub)"), so you can tell them apart and try another if one doesn't
   sync well.

Nothing is permanently stored or redistributed — files are only held in memory briefly per
request, same as a browser cache.

## Malayalam Sub (v5.4)

[malayalamsub.com](https://malayalamsub.com) is the third source (`lib/malayalamsub.js`). It is a
generated static site, so nothing is crawled page by page:

- **Everything it has** is in one file, `/assets/catalog.js` (`window.MS_CATALOG`): slug, title,
  Malayalam title, original title, aliases, year, source language, movie/series, date added,
  genres and poster. Entries of kind `person` (its film database) and upcoming titles
  (`u: "In theatres"`, no files) are skipped. It is re-read hourly, and once more on a miss.
- **IMDb ids** come from each title's `/title/<slug>` page (the `/sub/` page has no IMDb link),
  read for all ~30 titles at boot (6 at a time, cached 24h). Subtitle requests are matched by
  exact IMDb id; a title with no IMDb link is matched by title/original title/alias (both
  directions, year ±1 for movies), never one whose page links a different id.
- **Files** are read from `/sub/<slug>`: every `data-dl` download button under
  `/files/<slug>/`. A movie with several versions (e.g. Inception's "BluRay" and "PAL / 25 fps
  release") shows each as its own entry, "Malayalam (Malayalam Sub · BluRay)", so the one that
  syncs with the video can be picked. A series episode uses its own `SxxEyy` .srt, or is pulled
  out of the season `.zip` when only that exists.
- These lookups skip the B2 cache (the files are small static files on a CDN, and that cache
  holds one file per source and title).
- The site publishes its subtitles under **CC BY-SA 4.0**: every subtitle is labelled with the
  site's name and every catalog row names the site, the licence and the release page.

### Malayalam Sub's film database (v5.5)

The site also runs a film database (about 7,000 titles in 18 languages, 4,800 of them Malayalam)
with Malayalam synopses. It has no subtitles of its own, but it is browsable, so it gets rows too.
Each entry is read from the site's static pages (cached 6h) and resolved to an IMDb id the same
way as the other rows (the title page's IMDb link, checked against Cinemeta, else a Cinemeta
title+year search). Most entries have no poster on the site, so a resolved one gets Stremio's own
poster for that IMDb id. Opening one shows the normal details page, with this addon's subtitles
wherever any of the three sites has one.

| Row | Site page | Filter (genre dropdown) |
|---|---|---|
| **Malayalam Sub · New Releases** | `/new` | In theatres now, New on OTT, Coming to theatres, Malayalam films of the year |
| **Malayalam Sub · Malayalam Films** | `/movies/malayalam` and its decade lists | Newest, Coming up, Most notable, or a decade (2020s … 1930s); search across all decades. With no filter: every Malayalam film, newest first |
| **Malayalam Sub · Most Notable** | the "Most notable" shelf of `/movies/<language>` | Language (Malayalam by default) |
| **Malayalam Sub · Films by Language** | `/movies/<language>/<decade>` | The 17 other languages (English by default), newest first |
| **Malayalam Sub · Coming Soon** | `/soon` | — (subtitles the site is waiting to make) |

Decade lists are read only as far as a page needs (a decade can hold 700+ films), so the first
pages of a row stay quick; a Malayalam Films search reads all ten decade pages once, then serves
from cache. The dropdowns (languages, decades, `/new`'s sections) are read from the site at startup.

## Catalog rows (v5.3, Malayalam Sub rows v5.4–5.5)

Besides subtitles, the addon now adds browsable rows to Stremio's Board / Discover page, so
you can see what each site has translated without leaving Stremio. Every row is labelled with
the site it comes from:

| Row | What it shows | Filters |
|---|---|---|
| **Team GOAT · Latest Releases** | Everything on malayalamsubtitles.in, newest first (movies and series mixed) | — |
| **Team GOAT · Movies** | The site's `/movies` listing | Genre (Action, Thriller, K-Drama, …), search |
| **Team GOAT · Series** | The site's `/series` listing | Genre, search |
| **Team GOAT · Festivals** | The site's `/festivals` collections (Jackie Chan fest, Short film fest, …) | Festival (genre dropdown) |
| **Movie Mirror · Latest Releases** | Everything on moviemirrorsubtitles.com, newest first | — |
| **Movie Mirror · Movies** | The site's "Movies" category | Genre (the site's own categories: Thriller, GEM, Indian, IFFK, Oscar, …), search |
| **Movie Mirror · Series** | The site's "Series" category | Genre, search |
| **Malayalam Sub · Latest Subtitles** | Everything on malayalamsub.com with a subtitle, newest first | — |
| **Malayalam Sub · Movies** | Its movies | Genre (read from the site at startup), search (title, original title, aliases) |
| **Malayalam Sub · Series** | Its series | Genre, search |
| **Malayalam Sub · Subtitles by Language** | Everything with a subtitle, by the film's language (English, Korean, Hindi…) | Language (genre dropdown) |
| *(five film-database rows)* | See "Malayalam Sub's film database" above | |

How it works:

- **Team GOAT** has no API, so the addon crawls `/movies/N/` and `/series/N/` (~50 small pages,
  12 posters each) once an hour in the background, and reads genres/languages from the
  all-in-one `/search-and-download` listing it already uses for subtitle lookups. The site
  serves its *home* listing (not a 404) for page numbers past the end, so the crawler stops at
  the last page that still has a "Next" link into that section.
- **Movie Mirror** is queried through its public WordPress REST API
  (`/wp-json/wp/v2/posts?categories[terms][]=78&categories[terms][]=30&categories[operator]=AND`),
  which also does the pagination, genre filtering and search. Posters come from
  `/wp-json/wp/v2/media?include=…` in one request per page. The genre list is the site's
  category ids (`/wp-json/wp/v2/categories`) hard-coded in `lib/catalogs.js` (`MM_GENRES`) —
  add a line there if the site adds a category you want.
- Each item is resolved to its **IMDb id** by reading the IMDb link on the site's release page
  (cached 24h, max 6 pages fetched at a time), so clicking a poster opens the normal Stremio
  details page — with streams from your other addons and this addon's subtitles. The first
  open of a row page is therefore a few seconds slower than later ones. The linked id is
  checked against Cinemeta first, because the links are pasted by hand and are occasionally
  wrong (Movie Mirror's "The Cycle (2026)" page linked the Tamil film "Vellai Pookal"); an id
  whose title *and* year both disagree with the release is dropped. If a release page has no
  IMDb link, or its link was dropped, the addon tries a Cinemeta title+year search (the year
  comes from the results' `releaseInfo`, which is where Cinemeta's search puts it); if that
  fails too, the item is kept in the row under an `mlsub:` id that opens a page showing the
  poster and a link to the site, so nothing silently disappears from a row.
- Each row item's description is the site's own **Malayalam synopsis** (Team GOAT: the plot
  paragraphs under the download button, read from the same page fetch that finds the IMDb
  link; Movie Mirror: the post `excerpt` the REST listing already returns, so no extra
  request), with the "Malayalam subtitles from …" source line under it. `lib/synopsis.js`
  picks the longest run of mostly-Malayalam paragraphs that don't mention the team/site, so
  the sites' taglines and disclaimers are skipped. Check one page with
  `node debug-synopsis.js <release page URL>` (or `--mm-list` for Movie Mirror's latest).
  Note: this is the *catalog* description (shown in Stremio's Discover/Board side panel and
  wherever a client shows row-item text). A title's full details page is rendered from the
  client's own metadata source (Cinemeta in Stremio, TMDB in Nuvio), which this addon doesn't
  replace — except for `mlsub:` items, whose details page also uses this synopsis.
- Catalog responses are cached for 15 minutes (`cacheMaxAge`), searches for 1 minute.

To test after deploying: open `https://<your-app>/manifest.json` and check `catalogs` is
non-empty, then open `https://<your-app>/catalog/movie/mm-latest.json` and
`https://<your-app>/catalog/movie/goat-movies/genre=Action.json` — each should return a
`metas` array with `tt…` ids and posters.

### A note on Movie Mirror specifically

Movie Mirror is a WordPress site, so the addon asks its public WordPress REST API
(`/wp-json/wp/v2/posts?search=…`) first — one request, and it sees a post the moment it is
published, so brand-new titles work immediately. It also reads page 1 of the movie/series
category listings as a freshness check, and keeps a full crawled index of both listings
(rebuilt in the background every 12 hours, with the previous index kept in use while the
rebuild runs) as a safety net for titles the site's own search can't find — for example a
listing with a typo in its title, which the addon's fuzzy title matcher still catches.

Download links are read from each release page. The site used to route them through a
`?custom_download=` parameter; it now links straight to the file under `/wp-content/uploads/`
(`.srt` or a per-season `.zip`). Both forms are supported. If Movie Mirror stops returning
results for *new* titles while already-fetched titles keep working, that's the symptom of the
page markup having changed again — run `node debug-moviemirror.js "<title>" <year> <ttid>` to
see which stage breaks.

## 1. Run it locally (fastest way to test)

```bash
npm install
npm start
```

This starts the addon at `http://127.0.0.1:7000/manifest.json`. You can install that URL
straight into the **desktop** Stremio app for a quick test. It will *not* work over the network
from your phone/TV unless port 7000 is reachable from those devices — for that, deploy it (step 2).

## 2. Deploy it so your phone/TV/Nuvio can reach it

Any Node.js host works. Two free/cheap options:

### Render.com
1. Push this folder to a GitHub repo.
2. In Render, create a new **Web Service** from that repo.
3. Build command: `npm install`  ·  Start command: `npm start`
4. Once deployed, your manifest URL is `https://<your-app>.onrender.com/manifest.json`

### Railway.app
1. Push this folder to a GitHub repo (or use `railway up` from this folder).
2. Railway auto-detects Node and runs `npm start`.
3. Add a public domain in the Railway dashboard.
4. **Add an environment variable `PUBLIC_URL`** set to that domain, e.g.
   `https://<your-app>.up.railway.app` (no trailing slash). The addon needs to know its
   own public address so it can hand back working subtitle-file links — Render sets this
   automatically, Railway doesn't, so this one manual step is needed there.
5. Your manifest URL is `https://<your-app>.up.railway.app/manifest.json`

Any host that gives you a public HTTPS URL and runs Node.js works the same way (Fly.io,
Cyclic, a VPS with a reverse proxy, etc.). Stremio requires **HTTPS** for remotely-hosted
addons, so make sure your host provides a TLS certificate (all three above do this for you).

## 3. Install into Stremio

- Open Stremio → the puzzle-piece **Addons** icon → paste your manifest URL
  (`https://<your-app>/manifest.json`) into the search bar at the top → **Install**.

## 4. Install into Nuvio

- Open Nuvio → **Addons** screen → **Install via Manifest URL** (or the "+" / add-addon
  option) → paste the same `https://<your-app>/manifest.json` URL → confirm.

Nuvio speaks the same addon protocol as Stremio, so no changes are needed between the two.
No account, sign-up, or API key is needed anywhere in this — just the one manifest URL.

## Strongly recommended: keep the server from sleeping

Render's free tier puts your server to sleep after 15 minutes of no traffic, and each
wake-up is a brand new process with an empty memory. Movie Mirror (100+ pages) builds its
catalog as a background crawl the first time it's needed — Team GOAT only needs one quick
page fetch, so it always finishes before you notice, but Movie Mirror's multi-page crawl can
easily still be mid-crawl when the server goes back to sleep, meaning it silently never
finishes and looks broken even though nothing is actually wrong.

Fix: use a free uptime monitor to ping your manifest URL every few minutes so Render never
puts the server to sleep in the first place. [UptimeRobot](https://uptimerobot.com)'s free
plan (no card required) works well for this:
1. Sign up free → **Add New Monitor** → type **HTTP(s)**
2. URL: `https://<your-app>/manifest.json`
3. Interval: 5 minutes (the free plan's fixed interval — plenty fast enough here)
4. Save

Once that's running, Movie Mirror's index only ever has to build once and then stays warm,
refreshing quietly in the background every 12 hours.

## Notes

- Team GOAT and Movie Mirror both group TV series subtitles by *season* rather than
  per-episode, so the addon searches for `"<Show Name> Season <N>"` and, if a zip with one
  file per episode comes back, picks out the specific episode being played.
- Only Malayalam subtitles are returned, since that's the whole point of these sites.
- This is an unofficial, personal-use integration with three free community subtitle sites —
  it doesn't scrape or redistribute anything they don't already serve publicly for free.
