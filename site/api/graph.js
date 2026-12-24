// GET /api/graph: the whole graph as JSON. Cached at the edge for 10 minutes;
// the explorer asks for a fresh copy (?fresh=...) right after someone adds a site.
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
        'cache-control': 'public, max-age=60, s-maxage=600, stale-while-revalidate=86400',
        'access-control-allow-origin': '*'
      }
    });
  }
};
