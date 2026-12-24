// GET /api/graph: the whole graph as JSON. Cached at the edge for 30 minutes.
// Open to everyone (CORS *), so other explorers can use the same data.
import { store } from '../lib/store.js';

export default {
  async fetch() {
    const graph = await store().getGraph();
    return new Response(JSON.stringify(graph), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=60, s-maxage=1800, stale-while-revalidate=86400',
        'access-control-allow-origin': '*'
      }
    });
  }
};
