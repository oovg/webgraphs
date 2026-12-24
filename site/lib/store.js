// Where the explorer keeps its data.
// On Vercel: a connected Blob store (graph.json plus one tiny file per added site under seeds/).
// Connecting a store sets BLOB_STORE_ID (signed in with Vercel's OIDC token) or BLOB_READ_WRITE_TOKEN.
// Locally, or with WEBGRAPHS_STORE=local: files in .data/.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { keyOf } from '../public/assets/webgraph.js';

const empty = () => ({ generated: null, sites: [] });
const seedPath = home => 'seeds/' + Buffer.from(home).toString('base64url') + '.txt';
const seedHome = pathname => {
  const m = pathname.match(/^seeds\/([A-Za-z0-9_-]+)\.txt$/);
  return m ? Buffer.from(m[1], 'base64url').toString() : null;
};

export function store() {
  const hasBlob = Boolean(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);
  if (process.env.WEBGRAPHS_STORE === 'local') return localStore();
  if (hasBlob) return blobStore();
  if (process.env.VERCEL) throw new Error('No Blob store is connected. In Vercel, open Storage, create a Blob store and connect it to this project, then redeploy.');
  return localStore();
}

// load lets the tests swap in a fake of @vercel/blob.
export function blobStore(load = () => import('@vercel/blob')) {
  const access = process.env.BLOB_ACCESS || 'public';
  const sdk = load;
  // The version tag comes from head(), the storage service's own record, because a public
  // blob's URL is served through Vercel's CDN, whose copy and tag can lag behind.
  // A unique query on the URL skips the CDN's cached copy.
  const read = async () => {
    const { head, get, BlobNotFoundError } = await sdk();
    let meta;
    try {
      meta = await head('graph.json');
    } catch (error) {
      if (error instanceof BlobNotFoundError) return { graph: empty(), etag: null };
      throw error;
    }
    let text;
    if (access === 'private') {
      const result = await get('graph.json', { access, useCache: false });
      if (!result || result.statusCode !== 200) return { graph: empty(), etag: null };
      text = await new Response(result.stream).text();
    } else {
      const url = new URL(meta.url);
      url.searchParams.set('v', Date.now().toString(36));
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Reading graph.json failed: HTTP ${response.status}`);
      text = await response.text();
    }
    return { graph: JSON.parse(text), etag: meta.etag };
  };
  const write = async (graph, etag) => {
    const { put } = await sdk();
    await put('graph.json', JSON.stringify(graph), {
      access,
      contentType: 'application/json',
      addRandomSuffix: false,
      cacheControlMaxAge: 60,
      ...(etag ? { ifMatch: etag } : { allowOverwrite: true })
    });
  };
  // Reading for display doesn't need the version tag, so after the first time it skips head()
  // and reads the public file directly, which keeps reads cheap and lets them happen often.
  let publicUrl = null;
  const quick = async () => {
    if (access === 'private') return (await read()).graph;
    if (!publicUrl) {
      const { head, BlobNotFoundError } = await sdk();
      try { publicUrl = (await head('graph.json')).url; }
      catch (error) { if (error instanceof BlobNotFoundError) return empty(); throw error; }
    }
    const url = new URL(publicUrl);
    url.searchParams.set('v', Date.now().toString(36));
    const response = await fetch(url, { cache: 'no-store' });
    if (response.status === 404) { publicUrl = null; return empty(); }
    if (!response.ok) throw new Error(`Reading graph.json failed: HTTP ${response.status}`);
    return JSON.parse(await response.text());
  };
  return {
    getGraph: quick,
    async putGraph(graph) { await write(graph, null); },
    // Read, change and write the graph, retrying if someone else wrote it in between.
    // If writes keep clashing, write anyway: every record carries its own time and seed,
    // so the next crawl puts back anything lost.
    async update(change) {
      const { BlobPreconditionFailedError } = await sdk();
      for (let attempt = 0; attempt < 4; attempt++) {
        const { graph, etag } = await read();
        const next = change(graph);
        try {
          await write(next, etag);
          return { before: graph, after: next };
        } catch (error) {
          if (!(error instanceof BlobPreconditionFailedError)) throw error;
        }
      }
      const { graph } = await read();
      const next = change(graph);
      await write(next, null);
      return { before: graph, after: next };
    },
    async addSeed(home) {
      const { put } = await sdk();
      await put(seedPath(home), home, { access, contentType: 'text/plain', addRandomSuffix: false, allowOverwrite: true });
    },
    async listSeeds() {
      const { list } = await sdk();
      const homes = [];
      let cursor;
      do {
        const page = await list({ prefix: 'seeds/', cursor, limit: 1000 });
        homes.push(...page.blobs.map(b => seedHome(b.pathname)).filter(Boolean));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return homes;
    },
    async removeSeeds(keys) {
      const doomed = (await this.listSeeds()).filter(home => keys.has(keyOf(home)));
      if (!doomed.length) return;
      const { del } = await sdk();
      await del(doomed.map(seedPath));
    }
  };
}

function localStore() {
  const dir = path.resolve(process.env.WEBGRAPHS_DATA_DIR || '.data');
  const load = async (name, fallback) => {
    try { return JSON.parse(await readFile(path.join(dir, name), 'utf8')); } catch { return fallback; }
  };
  const save = async (name, value) => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, name), JSON.stringify(value, null, 1));
  };
  return {
    getGraph: () => load('graph.json', empty()),
    putGraph: graph => save('graph.json', graph),
    async update(change) {
      const before = await load('graph.json', empty());
      const after = change(before);
      await save('graph.json', after);
      return { before, after };
    },
    async addSeed(home) {
      const seeds = await load('seeds.json', []);
      if (!seeds.includes(home)) seeds.push(home);
      await save('seeds.json', seeds);
    },
    listSeeds: () => load('seeds.json', []),
    async removeSeeds(keys) {
      const seeds = await load('seeds.json', []);
      await save('seeds.json', seeds.filter(home => !keys.has(keyOf(home))));
    }
  };
}
