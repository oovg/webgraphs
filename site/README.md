# Webgraphs website

The website for the [Webgraphs protocol](../README.md): a map of every site that publishes a `webgraph.txt`, and a page about the protocol.

- **`/`** is the map, full screen. Each site is a square, coloured by neighbourhood, or an outline if it has no `webgraph.txt` yet. Zoom in and the squares show each site's preview picture. Click a site to see its preview and its list, walk with nearby, further and back (or the keys n, f and b), drag sites around, and click open space to start over. It opens on a random site.
  - **Seen from a site.** The map shows the web from one site's point of view: webgraphs.net by default (set in a `<meta name="webgraphs-lens">` tag in `index.html`), any site you pick, or everything. Sites that nothing in view vouches for are hidden, using the method in the spec's "Seeing from somewhere". The address keeps the point of view (`?from=`), so a view can be shared.
  - **Filters:** how far trust reaches, within so many links, hide one-way links, hidden gems (listed by one site), bridges between neighbourhoods, has a feed, language, words in the reasons, and topics from the tags people give each other.
  - **History** plays back how the graph grew, with a scrubber, from the dates the explorer saw for itself.
  - **Your list** collects sites as you explore, with a reason and tags for each, and writes a `webgraph.txt` to copy.
  - **Follow** copies a site's feed address for a feed reader.
- **`/about`** tells where webgraphs come from, has a playground where you build a small webgraph and watch your `webgraph.txt` being written, and explains how to join.
- **`/explorer`**, the map's old address, forwards to `/`.

It runs on Vercel's free (Hobby) plan: static pages, four small functions, and a Vercel Blob store.

## What's in here

| Path | What it is |
|---|---|
| `public/` | The pages, styles and scripts. Fonts and d3 are bundled, so visitors' browsers never contact a third party. |
| `public/assets/logo.svg`, `mark.svg` | The logomark: three sites that all list each other (a neighbourhood) and dashed one-way links to a site with no webgraph.txt yet. `logo.svg` is one colour, link blue; `mark.svg` is white on a link-blue tile and serves as the favicon. |
| `public/og.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `site.webmanifest` | The link-preview image (1200×630) and home-screen icons. |
| `public/template/webgraph.txt` | The template people download from the map and the about page. The spec links to it too. |
| `public/assets/explorer.js`, `map.css` | The map. |
| `public/assets/about.js`, `about.css` | The about page and its playground, which uses the same protocol rules as the map. |
| `public/assets/webgraph.js` | The protocol rules (addresses, parsing, mutual links, neighbourhoods, weights), shared by the pages and the server. |
| `public/assets/trust.js` | Seeing the graph from one site: personalized PageRank, the vouched-for sites, and hops. |
| `public/webgraph.txt` | webgraphs.net's own list. |
| `api/graph.js` | `GET /api/graph`: the whole graph as JSON, cached at the edge for 30 seconds and open to anyone (CORS `*`). |
| `api/add.js` | `POST /api/add` with `{"url": "..."}`: reads that site's `webgraph.txt` and its neighbours' files straight away, and adds them. |
| `api/preview.js` | `GET /api/preview?key=...`: a link preview for a site on the map (title, description, picture and icon from its page's `<head>`). It only reads addresses already in the graph, and each preview is cached at the edge for a day. |
| `api/crawl.js` | `GET /api/crawl`: the daily crawl. It refreshes every site, finds new ones through their links, and drops sites whose file is gone. |
| `lib/` | Safe fetching, `robots.txt`, the crawler, link previews and storage. |
| `dev/server.mjs` | A local preview that behaves like Vercel. |
| `test/` | Tests against fake sites on local ports. |

## Deploy on Vercel

1. **Import the repository** at vercel.com/new and set the project's **Root Directory** to `site`. Leave the framework preset as "Other" with no build command; `vercel.json` sets the rest.
2. **Create a Blob store.** In the project, open Storage and create a Blob store. Choose **Public** access (it can't be changed later) and a region near you, then connect it to the project. Connecting sets `BLOB_STORE_ID`, and Vercel signs the functions in automatically, so you don't need a read-write token.
3. **Turn on the crawl.** Under Settings, then Environment Variables, add `CRON_SECRET` for Production, set to a long random string of letters and numbers, for example from `openssl rand -hex 32`. Vercel sends it to the crawl, and the crawl refuses any request without it. Each deployment keeps the value it was built with, so redeploy after setting or changing it.
4. **Add your domain** under Settings, then Domains, and redeploy.
5. **Seed the graph.** Add a few sites with “+ add your site” on the map. They appear at once and the crawl follows their links from there. To run the crawl straight away:
   ```sh
   curl -H "Authorization: Bearer $CRON_SECRET" https://webgraphs.net/api/crawl
   ```

Optional settings:

- `SITE_URL`: your site's address, used in the crawler's User-Agent (`WebgraphsExplorer/0.1 (+https://webgraphs.net/about)`). It defaults to the project's production domain.
- `BLOB_ACCESS`: set to `private` if you created a private Blob store. `/api/graph` still serves the graph publicly.
- The crawl only runs on the production deployment, not on previews.

## Run it locally

```sh
cd site
npm install
npm run dev     # http://localhost:3000, with data kept in .data/ instead of Blob
npm test        # protocol rules, safe fetching, the crawler and the functions
```

To test against sites on your own machine, start the preview with `ALLOW_PRIVATE_HOSTS=1 npm run dev`. Never set that on Vercel.

## How it treats people's sites

- **Every link is shown.** A site listed in someone's file appears as a hollow dot, with the names and reasons its curators gave, even if it has no `webgraph.txt` of its own. Only sites with their own file can have mutual links or join a neighbourhood.
- **It stores the address and the list,** nothing about the person who submitted it.
- **Leaving is automatic.** When a site's file disappears, the next crawl drops the site and its links. A site that's briefly unreachable keeps its last list for up to a week.
- **The crawler is polite.** It names itself as `WebgraphsExplorer` and respects `robots.txt`. It waits at most 6 seconds for a file and reads at most 1 MB.
- **It won't be used against private networks.** Addresses that resolve to private, loopback or link-local ranges (including cloud metadata addresses) are refused, and every redirect is checked again.
- **Previews are read only for sites on the map,** with the same limits, `robots.txt` check and private-network refusal as the crawler. The explorer reads at most 600 KB of the page. The picture and icon load straight from the site into the visitor's browser, without a referrer.
- **The add form is rate-limited** to 6 tries a minute per address on each server instance. For heavier abuse, add a Vercel Firewall rate-limit rule on `/api/add`.

## Staying within the free plan

- **Reading the graph** fetches `graph.json` from Blob at most every 30 seconds per edge region, because the edge cache serves everyone else; after the first read it skips the storage lookup, so it counts as data transfer rather than an operation. Sites anyone adds show up for everyone within about a minute, and open maps check for new sites every minute and a half.
- **Adding a site** costs 2 Blob writes, and **the daily crawl** about 2. Hobby includes 2,000 writes a month, so on the order of 900 additions a month.
- **Previews** cost one Blob read at most every 10 minutes per server instance, to check that a site is on the map. Each preview is then cached at the edge for a day.
- **The crawl** runs once a day, which is the most often Hobby allows, and Vercel picks a time within the scheduled hour. It reads up to 5,000 sites in 4 minutes, plus each listed site's home page for its language and feed. Sites it doesn't reach in time keep their last list until the next run. It records when each site and link first appeared, and marks link targets that don't answer at all; the map hides links to them after two crawls in a row.
- Vercel's Hobby plan is for personal, non-commercial use.

## Known limits

- **Bucketed lists** (`Buckets:` in the spec) aren't read yet. A site that splits a very long list into buckets shows only the favourites in its main `webgraph.txt`.
- **Vercel is moving Cron Jobs to a newer feature, Vercel Schedules.** The `crons` entry in `vercel.json` still works, but may need moving later.
- **History starts when this version first crawls.** Sites already on the map before then all appear at once, on the date of that crawl.
- **Trust on a small graph.** On a tiny graph every site carries a lot of trust, so one site that lists a ring of fake sites can bring part of the ring into view. The effect shrinks as the graph grows: on a test web of 600 sites, a ring of 1,000 fakes behind one link showed one fake or none.
- **One shared graph file.** Two people adding sites at the same moment are handled with conditional writes and retries, which is fine at this scale. Past tens of thousands of sites, split the graph into several files.

## Credits

- [d3](https://d3js.org) 7.9.0 by Mike Bostock, ISC licence (`public/assets/d3.min.js`).
- The Martian Mono typeface by Evil Martians, SIL Open Font License 1.1 (`public/assets/fonts/OFL.txt`), cut down to the characters the site uses.
- Everything else in this repository is dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
