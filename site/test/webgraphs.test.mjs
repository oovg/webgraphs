// npm test: protocol rules, safe fetching, the crawler and the functions, against fake sites on local ports.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { homeOf, keyOf, fileOf, parseList, analyse, splitTags } from '../public/assets/webgraph.js';
import { parseRobots, robotsAllow, resetRobots } from '../lib/net.js';
import { readSite, crawl, merge, carry } from '../lib/crawl.js';
import { vouched, hopsFrom } from '../public/assets/trust.js';
import { parsePreview } from '../lib/preview.js';

process.env.WEBGRAPHS_STORE = 'local';
process.env.WEBGRAPHS_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'webgraphs-'));

// ---- fake sites -------------------------------------------------------------
const servers = [];
const sites = {};          // name -> { port, files: { path: [status, type, body] } }
const url = name => `http://127.0.0.1:${sites[name].port}/`;
const list = (title, ...links) => `# ${title}\n> About ${title}.\n\n` + links.map(n => `- [${n}](${url(n)}): reason for ${n}\n`).join('');

async function site(name) {
  const entry = { files: {} };
  const server = http.createServer((req, res) => {
    const file = entry.files[req.url];
    if (!file) { res.writeHead(404, { 'content-type': 'text/plain' }).end('nope'); return; }
    const [status, type, body, delay = 0] = typeof file === 'function' ? file() : file;
    setTimeout(() => {
      res.writeHead(status, { 'content-type': type, ...(status >= 300 && status < 400 ? { location: body } : {}) });
      res.end(status >= 300 && status < 400 ? '' : body);
    }, delay);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  entry.port = server.address().port;
  sites[name] = entry;
  servers.push(server);
}
const serve = (name, filePath, status, type, body, delay) => { sites[name].files[filePath] = [status, type, body, delay]; };

before(async () => {
  for (const n of ['moss', 'fern', 'kiln', 'pond', 'soft', 'shy', 'slow', 'moved', 'empty', 'tape']) await site(n);
  process.env.ALLOW_PRIVATE_HOSTS = '1';
  serve('moss', '/webgraph.txt', 200, 'text/plain', list('Moss', 'fern', 'kiln', 'pond', 'soft', 'tape'));
  serve('fern', '/webgraph.txt', 200, 'text/plain', list('Fern', 'moss', 'kiln'));
  serve('kiln', '/webgraph.txt', 200, 'text/plain', list('Kiln', 'moss', 'fern'));
  // pond has no file at all (404)
  serve('soft', '/webgraph.txt', 200, 'text/html', '<html>every path is a page</html>');
  serve('shy', '/robots.txt', 200, 'text/plain', 'User-agent: *\nAllow: /\n\nUser-agent: WebgraphsExplorer\nDisallow: /webgraph.txt\n');
  serve('shy', '/webgraph.txt', 200, 'text/plain', list('Shy', 'moss'));
  serve('slow', '/webgraph.txt', 200, 'text/plain', list('Slow', 'moss'), 8000);
  serve('moved', '/webgraph.txt', 301, 'text/plain', url('fern') + 'webgraph.txt');
  serve('empty', '/webgraph.txt', 200, 'text/plain', '# Empty\n> Nothing yet.\n');
  serve('tape', '/webgraph.txt', 200, 'text/plain', list('Tape', 'fern'));
});
after(() => servers.forEach(s => s.close()));

// ---- protocol -----------------------------------------------------------------
test('addresses and keys', () => {
  assert.equal(homeOf('moss.example'), 'https://moss.example/');
  assert.equal(homeOf('http://host.example/~moss?x=1#y'), 'http://host.example/~moss/');
  assert.equal(keyOf('https://www.Moss.example/'), 'moss.example');
  assert.equal(keyOf('http://host.example/~moss'), 'host.example/~moss');
  assert.equal(fileOf('https://host.example/~moss'), 'https://host.example/~moss/webgraph.txt');
  assert.throws(() => homeOf('javascript:alert(1)'));
});

test('parsing a list', () => {
  const text = '# Moss\r\n> Slow essays.\r\nBuckets: 2\r\n\r\n- [Fern](https://fern.example/): soil\r\n* [Kiln](https://kiln.example) the reason\r\n'
    + '- [Fern again](https://www.fern.example/): dup\r\n- [Me](https://moss.example/): self\r\n- [Bad](javascript:alert(1))\r\nprose [inline](https://x.example/)\r\n';
  const parsed = parseList(text, 'https://moss.example/');
  assert.equal(parsed.name, 'Moss');
  assert.equal(parsed.about, 'Slow essays.');
  assert.equal(parsed.buckets, 2);
  assert.deepEqual(parsed.links.map(l => [l.key, l.why]), [['fern.example', 'soil'], ['kiln.example', 'the reason']]);
});

test('neighbourhoods come from mutual triangles', () => {
  const s = (key, ...links) => ({ key, links: links.map(k => ({ key: k })) });
  const a = analyse([s('a', 'b', 'c'), s('b', 'a', 'c'), s('c', 'a', 'b', 'd'), s('d', 'c', 'e'), s('e', 'd')]);
  assert.equal(a.hoods.length, 1);
  assert.deepEqual([...a.hoods[0]].sort(), ['a', 'b', 'c']);
  assert.ok(a.isMutual('c', 'd'));
  assert.equal(a.hood.has('d'), false, 'a lone mutual pair is a bridge, not a neighbourhood');
  assert.ok(a.weight('a', 'b') > a.weight('c', 'd'), 'shared neighbours add weight');
});

test('robots.txt', () => {
  const rules = parseRobots('User-agent: *\nDisallow: /private\n\nUser-agent: WebgraphsExplorer\nDisallow: /\nAllow: /webgraph.txt\n');
  assert.equal(robotsAllow(rules, '/webgraph.txt'), true, 'longest match wins');
  assert.equal(robotsAllow(rules, '/notes/'), false);
  assert.equal(robotsAllow(parseRobots('User-agent: *\nDisallow: /private\n'), '/webgraph.txt'), true);
  assert.equal(robotsAllow(parseRobots('User-agent: *\nDisallow:\n'), '/webgraph.txt'), true);
});

// ---- reading sites ----------------------------------------------------------------
test('reading sites', async () => {
  resetRobots();
  const r = async n => (await readSite(url(n))).status;
  assert.equal(await r('moss'), 'ok');
  assert.equal(await r('pond'), 'gone', 'no file');
  assert.equal(await r('soft'), 'gone', 'an HTML page is not a list');
  assert.equal(await r('shy'), 'blocked', 'robots.txt is respected');
  assert.equal(await r('empty'), 'empty');
  const moved = await readSite(url('moved'));
  assert.equal(moved.status, 'ok', 'redirects are followed');
  assert.equal(moved.record.key, keyOf(url('moved')), 'the site keeps its own address');
  const t = Date.now();
  assert.equal(await r('slow'), 'error');
  assert.ok(Date.now() - t < 7500, 'slow sites time out');
});

test('private addresses are refused', async () => {
  delete process.env.ALLOW_PRIVATE_HOSTS;
  try {
    for (const address of [url('moss'), 'http://localhost/', 'http://169.254.169.254/', 'http://[::1]/', 'http://10.0.0.5/']) {
      assert.equal((await readSite(address)).status, 'private', address);
    }
  } finally {
    process.env.ALLOW_PRIVATE_HOSTS = '1';
  }
});

// ---- crawling --------------------------------------------------------------------
test('crawl discovers, drops and keeps', async () => {
  resetRobots();
  const old = new Date(Date.now() - 3600_000).toISOString();
  const previous = { sites: [
    { key: keyOf(url('slow')), url: url('slow'), name: 'Slow', about: '', links: [], seen: old },
    { key: keyOf(url('pond')), url: url('pond'), name: 'Pond', about: '', links: [], seen: old }
  ] };
  const { graph, dropped, stats } = await crawl({ seeds: [url('moss')], previous, deadline: Date.now() + 30_000 });
  const keys = graph.sites.map(s => s.name).sort();
  assert.deepEqual(keys, ['Fern', 'Kiln', 'Moss', 'Slow', 'Tape'], 'fern, kiln and tape found through links; slow kept from last time');
  assert.ok(dropped.has(keyOf(url('pond'))), 'a removed file drops the site');
  assert.ok(dropped.has(keyOf(url('soft'))));
  assert.equal(stats.kept, 1);
});

// ---- the functions ------------------------------------------------------------------
const post = async (handler, body, ip = '1.2.3.4') => handler.fetch(new Request('http://x/api/add', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body)
}));

test('adding a site', async () => {
  resetRobots();
  const add = (await import('../api/add.js')).default;
  let res = await post(add, { url: url('fern') });
  let data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.isNew, true);
  assert.equal(data.mutual, 2, 'fern ⇄ moss and fern ⇄ kiln');
  assert.deepEqual(data.neighbours.map(n => n.name).sort(), ['Kiln', 'Moss']);

  res = await post(add, { url: url('fern') });
  assert.equal((await res.json()).isNew, false, 'adding again refreshes it');

  res = await post(add, { url: url('pond') });
  data = await res.json();
  assert.equal(res.status, 422);
  assert.match(data.error, /no webgraph\.txt/);

  res = await post(add, { url: 'not a url at all %%%' });
  assert.equal(res.status, 400);

  for (let i = 0; i < 6; i++) await post(add, { url: 'x' }, '9.9.9.9');
  assert.equal((await post(add, { url: 'x' }, '9.9.9.9')).status, 429, 'rate limited');

  const graph = await (await (await import('../api/graph.js')).default.fetch(new Request('http://x/api/graph'))).json();
  assert.deepEqual(graph.sites.map(s => s.name).sort(), ['Fern', 'Kiln', 'Moss']);
});

test('the daily crawl', async () => {
  const run = (await import('../api/crawl.js')).default;
  delete process.env.CRON_SECRET;
  assert.equal((await run.fetch(new Request('http://x/api/crawl'))).status, 500, 'off until CRON_SECRET is set');
  process.env.CRON_SECRET = 'test-secret';
  assert.equal((await run.fetch(new Request('http://x/api/crawl'))).status, 401);

  // fern removes its file: it should leave the graph and the seed list.
  serve('fern', '/webgraph.txt', 404, 'text/plain', 'gone');
  const res = await run.fetch(new Request('http://x/api/crawl', { headers: { authorization: 'Bearer test-secret' } }));
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  const { store } = await import('../lib/store.js');
  const graph = await store().getGraph();
  assert.equal(graph.sites.some(s => s.name === 'Fern'), false);
  assert.ok(graph.sites.some(s => s.name === 'Moss'));
  assert.deepEqual(await store().listSeeds(), []);
});

// ---- Vercel Blob storage, against a fake of the SDK --------------------------------------
// The fake's public URLs return a different version tag, as a CDN can: the store must take the
// tag from head(), not from reading the file.
test('Blob storage: repeated saves and clashing saves', async () => {
  const { blobStore } = await import('../lib/store.js');
  const files = new Map();
  let version = 0, clashes = 0;
  class BlobNotFoundError extends Error {}
  class BlobPreconditionFailedError extends Error {}
  const cdn = http.createServer((req, res) => {
    const file = files.get(decodeURIComponent(new URL(req.url, 'http://x').pathname.slice(1)));
    if (!file) { res.writeHead(404).end(); return; }
    res.writeHead(200, { etag: '"cdn-' + file.etag + '"', 'content-type': 'application/json' }).end(file.body);
  });
  await new Promise(r => cdn.listen(0, '127.0.0.1', r));
  servers.push(cdn);
  const base = `http://127.0.0.1:${cdn.address().port}/`;
  const fake = {
    BlobNotFoundError, BlobPreconditionFailedError,
    async head(pathname) { const f = files.get(pathname); if (!f) throw new BlobNotFoundError(); return { url: base + pathname, etag: f.etag }; },
    async get() { throw new Error('get() is only for private stores'); },
    async put(pathname, body, options) {
      const f = files.get(pathname);
      if (options.ifMatch && (clashes > 0 || !f || f.etag !== options.ifMatch)) { clashes = Math.max(0, clashes - 1); throw new BlobPreconditionFailedError(); }
      if (f && !options.ifMatch && !options.allowOverwrite) throw new Error('already exists');
      files.set(pathname, { body: String(body), etag: 'v' + ++version });
      return {};
    },
    async list({ prefix }) { return { blobs: [...files.keys()].filter(k => k.startsWith(prefix)).map(pathname => ({ pathname })), hasMore: false }; },
    async del(pathnames) { for (const p of [].concat(pathnames)) files.delete(p); }
  };
  const s = blobStore(async () => fake);
  const rec = name => ({ key: name + '.example', url: `https://${name}.example/`, name, about: '', links: [], seen: new Date().toISOString() });
  const names = async () => (await s.getGraph()).sites.map(x => x.name).sort();

  assert.deepEqual(await names(), [], 'an empty store reads as an empty graph');
  await s.update(g => merge(g, [rec('a')]));
  await s.update(g => merge(g, [rec('b')]));
  assert.deepEqual(await names(), ['a', 'b'], 'the second save works too');
  clashes = 10;
  await s.update(g => merge(g, [rec('c')]));
  assert.deepEqual(await names(), ['a', 'b', 'c'], 'a save that keeps clashing still lands');
  await s.addSeed('https://a.example/');
  await s.addSeed('https://a.example/');
  assert.deepEqual(await s.listSeeds(), ['https://a.example/']);
  await s.removeSeeds(new Set(['a.example']));
  assert.deepEqual(await s.listSeeds(), []);
});

// ---- link previews ---------------------------------------------------------------------------
test('reading a page for its preview', () => {
  const html = `<!doctype html><html><head>
    <!-- <meta property="og:title" content="Commented out"> -->
    <script>var s = '<meta property="og:title" content="In a script">';</script>
    <meta content='Moss &amp; Fern' property='og:title'>
    <meta name=description content="Slow essays,&#10;about soil &#x2014; and moss.">
    <meta property="og:image" content="//cdn.example/card.png?a=1&amp;b=2">
    <link rel="icon" href="/favicon-16.png" sizes="16x16"><link rel="icon" href="/icon-192.png" sizes="192x192">
    <title>Not used when og:title is set</title>
    </head><body><meta property="og:description" content="From the body"></body></html>`;
  const p = parsePreview(html, 'https://moss.example/notes/');
  assert.equal(p.title, 'Moss & Fern');
  assert.equal(p.description, 'Slow essays, about soil — and moss.', 'entities decoded, the head only');
  assert.equal(p.image, 'https://cdn.example/card.png?a=1&b=2');
  assert.equal(p.icon, 'https://moss.example/icon-192.png', 'the sharpest icon');

  const bare = parsePreview('<title>Just a title</title><meta property="og:image" content="javascript:alert(1)">', 'http://plain.example/');
  assert.equal(bare.title, 'Just a title');
  assert.equal(bare.image, null, 'only http(s) pictures');
  assert.equal(bare.icon, 'http://plain.example/favicon.ico');
  assert.ok(parsePreview(`<title>${'word '.repeat(100)}</title>`, 'https://x.example/').title.length <= 200);
});

test('the preview function reads only sites on the map', async () => {
  resetRobots();
  serve('moss', '/', 200, 'text/html; charset=utf-8', '<html><head><title>Moss &amp; co</title><meta name="description" content="Slow essays."><meta property="og:image" content="/card.png"></head></html>');
  serve('kiln', '/notes', 200, 'text/html', '<html><head><title>Kiln notes</title></head></html>');
  serve('tape', '/robots.txt', 200, 'text/plain', 'User-agent: WebgraphsExplorer\nDisallow: /\n');
  serve('tape', '/', 200, 'text/html', '<title>Tape</title>');
  const { store } = await import('../lib/store.js');
  const link = (name, address) => ({ key: keyOf(address), url: address, name, why: '' });
  await store().putGraph({ generated: new Date().toISOString(), sites: [
    { key: keyOf(url('moss')), url: url('moss'), name: 'Moss', about: '', seen: new Date().toISOString(),
      links: [link('Kiln notes', url('kiln') + 'notes'), link('Tape', url('tape'))] }
  ] });
  const preview = (await import('../api/preview.js')).default;
  const get = key => preview.fetch(new Request('http://x/api/preview?key=' + encodeURIComponent(key), { headers: { 'x-forwarded-for': '5.6.7.8' } }));

  let res = await get(keyOf(url('moss')));
  let data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.title, 'Moss & co');
  assert.equal(data.description, 'Slow essays.');
  assert.equal(data.image, url('moss') + 'card.png');
  assert.match(res.headers.get('cache-control'), /s-maxage=86400/, 'cached at the edge for a day');

  data = await (await get(keyOf(url('kiln') + 'notes'))).json();
  assert.equal(data.title, 'Kiln notes', 'a linked page without a webgraph.txt');

  data = await (await get(keyOf(url('tape')))).json();
  assert.deepEqual([data.ok, data.status], [false, 'blocked'], 'robots.txt is respected');

  res = await get('somewhere-else.example');
  assert.equal(res.status, 404, 'addresses that aren’t on the map are never fetched');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal((await preview.fetch(new Request('http://x/api/preview'))).status, 400);
});

// ---- tags, dates, trust ------------------------------------------------------------------------
test('tags on links, and suggested tags', () => {
  const text = '# Moss\nTags: #philosophy, writing #Essays\n\n- [Fern](https://fern.example/#top): soil notes, slowly #gardens #Writing\n- [Lamp](https://lamp.example/shop.html): best of 2024 #2 #lights\n- [Kiln](https://kiln.example/): my #1 pick\n';
  const list = parseList(text, 'https://moss.example/');
  assert.deepEqual(list.suggests, ['philosophy', 'writing', 'essays']);
  assert.deepEqual(list.links.map(l => [l.key, l.why, l.tags]), [
    ['fern.example', 'soil notes, slowly', ['gardens', 'writing']],
    ['lamp.example/shop.html', 'best of 2024 #2', ['lights']],
    ['kiln.example', 'my #1 pick', undefined]
  ], 'only tags at the end of a line count, and a tag starts with a letter');
  assert.equal(list.links[1].url, 'https://lamp.example/shop.html', 'link addresses stay as written');
  assert.equal(list.links[0].url, 'https://fern.example/', 'without the #fragment');
  assert.deepEqual(splitTags('#a #b'), { why: '', tags: ['a', 'b'] });
});

test('dates the explorer sees for itself', () => {
  const link = (key, why = '') => ({ key, why });
  const first = carry(null, { key: 'a', seen: '2026-01-01T00:00:00Z', links: [link('b')] });
  assert.equal(first.added, '2026-01-01T00:00:00Z');
  assert.equal(first.links[0].since, '2026-01-01T00:00:00Z');
  const same = carry(first, { key: 'a', seen: '2026-02-01T00:00:00Z', links: [link('b')] });
  assert.equal(same.added, '2026-01-01T00:00:00Z');
  assert.equal(same.changed, '2026-01-01T00:00:00Z', 'an unchanged list keeps its date');
  const grown = carry(same, { key: 'a', seen: '2026-03-01T00:00:00Z', links: [link('b'), link('c')] });
  assert.equal(grown.changed, '2026-03-01T00:00:00Z');
  assert.deepEqual(grown.links.map(l => l.since), ['2026-01-01T00:00:00Z', '2026-03-01T00:00:00Z'], 'each link keeps the date it first appeared');
  const merged = merge({ sites: [grown], down: { x: { count: 1 } } }, [{ key: 'a', seen: '2026-04-01T00:00:00Z', links: [link('c')] }]);
  assert.equal(merged.sites[0].links[0].since, '2026-03-01T00:00:00Z');
  assert.deepEqual(merged.down, { x: { count: 1 } }, 'merging keeps the rest of the graph');
});

test('a ring of fake sites stays hidden unless trusted sites link to it', () => {
  const site = (key, ...to) => ({ key, links: to.map(k => ({ key: k })) });
  const honest = [site('lens', 'a', 'b'), site('a', 'lens', 'b', 'c'), site('b', 'a', 'lens'), site('c', 'a', 'd'), site('d', 'c')];
  const ring = Array.from({ length: 300 }, (_, i) => site(`bad${i}`, ...[1, 2, 3, 4].map(d => `bad${(i + d) % 300}`)));
  const shown = sites => [...vouched(sites, 'lens').keep];
  assert.deepEqual(shown(honest).sort(), ['a', 'b', 'c', 'd', 'lens']);
  assert.equal(shown([...honest, ...ring]).filter(k => k.startsWith('bad')).length, 0, 'no way in, nothing shown');
  assert.equal(hopsFrom(honest, 'lens').get('d'), 3);
});

test('previews read the language and the feed', async () => {
  const { parsePreview } = await import('../lib/preview.js');
  const p = parsePreview('<html lang="fr-CA"><head><title>Moss</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head></html>', 'https://moss.example/');
  assert.equal(p.lang, 'fr');
  assert.equal(p.feed, 'https://moss.example/feed.xml');
});

test('links to sites that stop answering are marked', async () => {
  resetRobots();
  serve('kiln', '/webgraph.txt', 200, 'text/plain', list('Kiln', 'moss') + '- [Gone](http://nowhere.invalid/): it was lovely\n');
  const once = await crawl({ seeds: [url('kiln')], previous: { sites: [] }, deadline: Date.now() + 20_000 });
  assert.equal(once.graph.down['nowhere.invalid']?.count, 1);
  const twice = await crawl({ seeds: [url('kiln')], previous: once.graph, deadline: Date.now() + 20_000 });
  assert.equal(twice.graph.down['nowhere.invalid']?.count, 2, 'explorers hide it after two crawls in a row');
});

