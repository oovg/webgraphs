// GET /api/graph: the whole graph as JSON. Cached at the edge for 30 seconds, so a site added
// by anyone shows up for everyone within about a minute.
// Open to everyone (CORS *), so other explorers can use the same data.
import { store } from '../lib/store.js';

export default {
  async fetch() {
    let graph;
    try {
      graph = await store().getGraph();
    } catch (error) {
      console.error('graph: could not read the graph', error);
      return Response.json({ error: "The explorer couldn't read its graph just now." }, { status: 503, headers: { 'cache-control': 'no-store' } });
    }
    return new Response(JSON.stringify(graph), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=0, s-maxage=30, stale-while-revalidate=30',
        'access-control-allow-origin': '*'
      }
    });
  }
};
