// GET /api/preview?key=moss.example
// A link preview for a site on the map: its page's title, description, picture and icon.
// It only reads addresses that are already in the graph, so it can't be used to fetch anything else.
// Previews are cached at the edge for a day, so each site's page is read about once a day per region.
import { store } from '../lib/store.js';
import { readPreview } from '../lib/preview.js';

const recent = new Map();
let known = { at: 0, urls: new Map() };

// 30 previews a minute from one address on each instance. Cached previews don't reach here.
function tooMany(ip) {
  const now = Date.now();
  const times = (recent.get(ip) || []).filter(t => now - t < 60_000);
  times.push(now);
  recent.set(ip, times);
  if (recent.size > 5000) recent.clear();
  return times.length > 30;
}

// The address for a key: a site's home page, or the page a list links to.
// The graph is re-read every 10 minutes, or sooner for a key it doesn't know yet.
async function urlFor(key) {
  const age = Date.now() - known.at;
  if (age > 10 * 60_000 || (!known.urls.has(key) && age > 20_000)) {
    const graph = await store().getGraph();
    const urls = new Map();
    for (const site of graph.sites) for (const link of site.links) if (!urls.has(link.key)) urls.set(link.key, link.url);
    for (const site of graph.sites) urls.set(site.key, site.url);
    known = { at: Date.now(), urls };
  }
  return known.urls.get(key);
}

const send = (body, cache, status = 200) => Response.json(body, { status, headers: { 'cache-control': cache } });
const NO_STORE = 'no-store';
const DAY = 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800';
const HOUR = 'public, max-age=600, s-maxage=3600';

export default {
  async fetch(request) {
    const key = (new URL(request.url).searchParams.get('key') || '').trim().toLowerCase().slice(0, 300);
    if (!key) return send({ ok: false, error: 'Ask for ?key=, a site on the map.' }, NO_STORE, 400);
    const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
    if (tooMany(ip)) return send({ ok: false, error: 'Too many previews at once. Wait a minute.' }, NO_STORE, 429);

    let url;
    try {
      url = await urlFor(key);
    } catch (error) {
      console.error('preview: could not read the graph', error);
      return send({ ok: false, error: "The explorer couldn't read its graph just now." }, NO_STORE, 503);
    }
    if (!url) return send({ ok: false, error: 'That site isn’t on the map.' }, NO_STORE, 404);

    const result = await readPreview(url);
    if (result.status !== 'ok') return send({ ok: false, key, status: result.status }, HOUR);
    const { status, ...preview } = result;
    return send({ ok: true, key, ...preview }, DAY);
  }
};
