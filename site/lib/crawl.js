// Reading sites and crawling the graph.
import { homeOf, keyOf, fileOf, parseList } from '../public/assets/webgraph.js';
import { safeFetch, robotsAllows, FetchError } from './net.js';
import { readPreview } from './preview.js';

const WEEK = 7 * 24 * 3600 * 1000;

// Read one site's webgraph.txt. Status is one of:
// ok, empty (no links), gone (no file), blocked (robots.txt), private, invalid, error (try again later).
export async function readSite(address) {
  let home;
  try { home = homeOf(address); } catch { return { status: 'invalid' }; }
  const file = fileOf(home);
  try {
    if (!(await robotsAllows(file))) return { status: 'blocked', home };
    const response = await safeFetch(file);
    if (response.status === 404 || response.status === 410) return { status: 'gone', home };
    if (response.status >= 400) return { status: 'error', home, detail: 'HTTP ' + response.status };
    if (/html/i.test(response.type)) return { status: 'gone', home };
    const list = parseList(response.body, home);
    if (!list.links.length) return { status: 'empty', home };
    // The home page's language and feed, for filters and the follow button. Optional: errors are ignored.
    const page = await readPreview(home).catch(() => null);
    return {
      status: 'ok',
      home,
      record: {
        key: keyOf(home), url: home, name: list.name, about: list.about, links: list.links, seen: new Date().toISOString(),
        ...(list.suggests.length ? { suggests: list.suggests } : {}),
        ...(page?.status === 'ok' && page.lang ? { lang: page.lang } : {}),
        ...(page?.status === 'ok' && page.feed ? { feed: page.feed } : {})
      }
    };
  } catch (error) {
    if (error instanceof FetchError && error.code === 'private') return { status: 'private', home };
    return { status: 'error', home, detail: error?.code || error?.name || 'error' };
  }
}

// Dates the explorer sees for itself, since nobody can say when a site was made: when a site
// joined the graph, when its list last changed, and when each of its links first appeared.
export function carry(previous, record) {
  const now = record.seen || new Date().toISOString();
  if (!previous) return { ...record, added: record.added || now, changed: record.changed || now, links: record.links.map(l => ({ ...l, since: l.since || now })) };
  const was = previous.added || previous.seen || now;
  const before = new Map(previous.links.map(l => [l.key, l]));
  const same = previous.links.length === record.links.length && record.links.every(l => {
    const p = before.get(l.key);
    return p && p.why === l.why && String(p.tags || '') === String(l.tags || '');
  });
  return {
    ...record,
    added: was,
    changed: same ? (previous.changed || was) : now,
    links: record.links.map(l => ({ ...l, since: l.since || before.get(l.key)?.since || (before.has(l.key) ? was : now) }))
  };
}

// Run fn over items, a few at a time.
export async function pool(items, size, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}

// Crawl outward from the seeds and every site already known, level by level.
// Sites whose file is gone are dropped. Sites that fail for a moment keep their last record for a week.
export async function crawl({ seeds, previous, deadline, maxSites = 5000, concurrency = 12 }) {
  const before = new Map((previous?.sites || []).map(site => [site.key, site]));
  const sites = new Map();
  const queued = new Set();
  const dropped = new Set();
  const stats = { read: 0, ok: 0, gone: 0, blocked: 0, errors: 0, kept: 0 };
  // Link targets whose domain doesn't resolve or whose server won't answer, and since when.
  // Explorers hide links to them once they've failed on two crawls in a row.
  const down = { ...(previous?.down || {}) };
  const now = new Date().toISOString();
  let level = [];
  const enqueue = (address, into) => {
    let home;
    try { home = homeOf(address); } catch { return; }
    const key = keyOf(home);
    if (!key || queued.has(key)) return;
    queued.add(key);
    into.push(home);
  };
  seeds.forEach(address => enqueue(address, level));
  before.forEach(site => enqueue(site.url, level));

  while (level.length && Date.now() < deadline && sites.size < maxSites) {
    const nextLevel = [];
    await pool(level, concurrency, async home => {
      if (Date.now() >= deadline || sites.size >= maxSites) return;
      const key = keyOf(home);
      const result = await readSite(home);
      stats.read++;
      if (result.status === 'error' && (result.detail === 'dns' || result.detail === 'network')) down[key] = { since: down[key]?.since || now, count: (down[key]?.count || 0) + 1 };
      else if (result.status !== 'error' && result.status !== 'private') delete down[key];
      if (result.status === 'ok') {
        sites.set(key, carry(before.get(key), result.record));
        stats.ok++;
        for (const link of result.record.links) enqueue(link.url, nextLevel);
      } else if (result.status === 'error') {
        const last = before.get(key);
        if (last && Date.now() - Date.parse(last.seen) < WEEK) { sites.set(key, last); stats.kept++; }
        else stats.errors++;
      } else {
        dropped.add(key);
        stats[result.status === 'blocked' ? 'blocked' : 'gone']++;
      }
    });
    level = nextLevel;
  }

  // Known sites the crawl didn't reach in time keep their last record for a week.
  for (const [key, last] of before) {
    if (!sites.has(key) && !dropped.has(key) && Date.now() - Date.parse(last.seen) < WEEK) { sites.set(key, last); stats.kept++; }
  }
  return { graph: { generated: new Date().toISOString(), sites: [...sites.values()], down }, dropped, stats };
}

// Put fresh records into a graph, replacing older ones with the same key.
export function merge(graph, records) {
  const byKey = new Map((graph?.sites || []).map(site => [site.key, site]));
  for (const record of records) byKey.set(record.key, carry(byKey.get(record.key), record));
  return { ...(graph || {}), generated: graph?.generated || new Date().toISOString(), sites: [...byKey.values()] };
}
