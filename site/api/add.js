// POST /api/add {"url": "https://moss.example/"}
// Reads the site's webgraph.txt right away, reads its neighbours' files, and adds them to the graph.
// Stores the address and the list, nothing about the person submitting it.
import { homeOf } from '../public/assets/webgraph.js';
import { readSite, merge, pool } from '../lib/crawl.js';
import { store } from '../lib/store.js';
import { AGENT } from '../lib/net.js';

const NEIGHBOURS = 24;
const recent = new Map();

// A light per-instance limit: 6 tries a minute from one address.
function tooMany(ip) {
  const now = Date.now();
  const times = (recent.get(ip) || []).filter(t => now - t < 60_000);
  times.push(now);
  recent.set(ip, times);
  if (recent.size > 5000) recent.clear();
  return times.length > 6;
}

const problem = {
  invalid: () => "That doesn't look like a web address.",
  private: () => "That address points to a private network, so the explorer won't read it.",
  blocked: () => `That site's robots.txt asks ${AGENT} not to read its webgraph.txt.`,
  gone: home => `There's no webgraph.txt at ${home}webgraph.txt yet. If your site uses a builder like Next.js, the file goes in its public folder; see the spec for others.`,
  empty: () => 'That webgraph.txt has no links yet. Add at least one, then try again.',
  error: () => "Couldn't reach that site just now. Check the address and try again."
};

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export default {
  async fetch(request) {
    if (request.method !== 'POST') return json({ error: 'Send a POST with {"url": "..."}.' }, 405);
    const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
    if (tooMany(ip)) return json({ error: 'Too many tries. Wait a minute, then try again.' }, 429);

    let home;
    try {
      const body = await request.json();
      home = homeOf(String(body?.url || '').slice(0, 300));
    } catch {
      return json({ error: problem.invalid() }, 400);
    }

    const result = await readSite(home);
    if (result.status !== 'ok') return json({ error: problem[result.status](home), status: result.status }, 422);
    const site = result.record;

    const neighbours = (await pool(site.links.slice(0, NEIGHBOURS), 8, link => readSite(link.url)))
      .filter(r => r.status === 'ok')
      .map(r => r.record);

    let before;
    try {
      const data = store();
      ({ before } = await data.update(graph => merge(graph, [site, ...neighbours])));
      await data.addSeed(site.url);
    } catch (error) {
      console.error('add: could not save the graph', error);
      return json({ error: "The explorer read your file but couldn't save it just now. Try again in a minute." }, 500);
    }

    const mutual = site.links.filter(link => neighbours.some(n => n.key === link.key && n.links.some(l => l.key === site.key))).length;
    return json({
      ok: true,
      isNew: !before.sites.some(s => s.key === site.key),
      site,
      neighbours,
      mutual
    });
  }
};
