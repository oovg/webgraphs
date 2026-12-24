// GET /api/crawl: the daily crawl, run by Vercel's scheduler (see vercel.json).
// Vercel sends "Authorization: Bearer $CRON_SECRET"; anything else is refused.
import { crawl } from '../lib/crawl.js';
import { store } from '../lib/store.js';
import { resetRobots } from '../lib/net.js';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export default {
  async fetch(request) {
    const secret = process.env.CRON_SECRET;
    if (!secret) return json({ error: 'Set the CRON_SECRET environment variable to turn the crawl on.' }, 500);
    if (request.headers.get('authorization') !== `Bearer ${secret}`) return json({ error: 'Not allowed.' }, 401);

    try {
      return await run();
    } catch (error) {
      console.error('crawl: failed', error);
      return json({ error: 'The crawl failed: ' + (error?.message || error) }, 500);
    }
  }
};

async function run() {
  const started = Date.now();
  const data = store();
  const [seeds, previous] = await Promise.all([data.listSeeds(), data.getGraph()]);
  resetRobots();
  const { graph, dropped, stats } = await crawl({ seeds, previous, deadline: started + 240_000 });

  // Keep anything added through the form while the crawl was running.
  await data.update(current => {
    const fresh = new Map(graph.sites.map(site => [site.key, site]));
    for (const site of current.sites) {
      if (!fresh.has(site.key) && !dropped.has(site.key) && Date.parse(site.seen) >= started) fresh.set(site.key, site);
    }
    return { generated: new Date().toISOString(), sites: [...fresh.values()], down: graph.down };
  });
  await data.removeSeeds(dropped);

  return json({ ok: true, sites: graph.sites.length, seeds: seeds.length, dropped: dropped.size, ...stats, ms: Date.now() - started });
}
