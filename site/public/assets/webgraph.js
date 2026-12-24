/* Webgraphs protocol helpers, shared by the pages and the server functions.
   The rules are in the spec: https://github.com/oovg/webgraphs */

export const MAX_LINKS = 5000;

// A site's home address: http(s), no query or fragment, ending in "/".
export function homeOf(address) {
  let text = String(address || '').trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https addresses work.');
  url.search = '';
  url.hash = '';
  url.username = '';
  url.password = '';
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

// One key per site, however its address is written.
// "https://www.Moss.example/" and "http://moss.example" both become "moss.example".
export function keyOf(address) {
  try {
    const url = new URL(address);
    return (url.host.replace(/^www\./, '') + url.pathname).replace(/\/+$/, '').toLowerCase();
  } catch {
    return '';
  }
}

export const fileOf = address => new URL('webgraph.txt', homeOf(address)).href;

const LINE = /^[ \t]*[-*][ \t]+\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)[ \t]*[:\u2013\u2014-]?[ \t]*(.*)$/gm;
const TAG = /#(\p{L}[\p{L}\p{N}_-]{0,31})/gu;
const TAGS_AT_END = /(?:^|\s)((?:#\p{L}[\p{L}\p{N}_-]{0,31}\s*)+)$/u;
const MAX_TAGS = 8;

// Tags at the end of a link's line describe the linked site, in the curator's words:
// "- [Fern](https://fern.example/): soil notes #gardens #writing". A # anywhere else is just text.
export function splitTags(text) {
  const m = String(text || '').match(TAGS_AT_END);
  if (!m) return { why: String(text || '').trim(), tags: [] };
  const tags = [...new Set([...m[1].matchAll(TAG)].map(t => t[1].toLowerCase()))].slice(0, MAX_TAGS);
  return { why: text.slice(0, m.index).trim(), tags };
}

// A link's address as written, without a #fragment.
function cleanUrl(address) {
  const url = new URL(address);
  url.hash = '';
  return url.href;
}

// Read a webgraph.txt: its title, description, suggested tags and links.
export function parseList(text, home) {
  const self = home ? keyOf(home) : '';
  const name = ((text.match(/^#[ \t]+(.+)$/m) || [])[1] || '').trim();
  const about = ((text.match(/^>[ \t]?(.+)$/m) || [])[1] || '').trim();
  const buckets = Number((text.match(/^Buckets:[ \t]*([1-3])[ \t]*$/im) || [])[1] || 0);
  // "Tags:" suggests how others might tag this site. Explorers don't use it to label the site.
  const suggests = [...new Set([...((text.match(/^Tags:[ \t]*(.+)$/im) || [])[1] || '').matchAll(/#?(\p{L}[\p{L}\p{N}_-]{0,31})/gu)].map(t => t[1].toLowerCase()))].slice(0, 12);
  const links = [];
  const seen = new Set();
  for (const [, linkName, url, why] of text.matchAll(LINE)) {
    let linkHome;
    try { linkHome = homeOf(url); } catch { continue; }
    const key = keyOf(linkHome);
    if (!key || key === self || seen.has(key)) continue;
    seen.add(key);
    const said = splitTags(why);
    links.push({ name: linkName.trim().slice(0, 80), url: cleanUrl(url), key, why: said.why.slice(0, 280), ...(said.tags.length ? { tags: said.tags } : {}) });
    if (links.length >= MAX_LINKS) break;
  }
  return { name: name.slice(0, 80), about: about.slice(0, 280), links, buckets, suggests };
}

// Work out mutual links, incoming links and neighbourhoods for a set of sites.
// A neighbourhood is a chain of mutual triangles (three sites that all list each other).
export function analyse(sites) {
  const byKey = new Map(sites.map(site => [site.key, site]));
  const out = new Map(sites.map(site => [site.key, new Set(site.links.map(link => link.key))]));
  const incoming = new Map(sites.map(site => [site.key, new Set()]));
  for (const site of sites) {
    for (const link of site.links) if (incoming.has(link.key)) incoming.get(link.key).add(site.key);
  }
  const isMutual = (a, b) => Boolean(out.get(a)?.has(b) && out.get(b)?.has(a));
  const mutual = new Map(sites.map(site => [site.key, new Set([...out.get(site.key)].filter(b => isMutual(site.key, b)))]));

  const parent = new Map();
  const find = key => {
    while (parent.get(key) !== key) {
      parent.set(key, parent.get(parent.get(key)));
      key = parent.get(key);
    }
    return key;
  };
  const join = (a, b) => {
    for (const key of [a, b]) if (!parent.has(key)) parent.set(key, key);
    parent.set(find(a), find(b));
  };
  for (const [a, mine] of mutual) {
    for (const b of mine) {
      if (a >= b) continue;
      const theirs = mutual.get(b);
      const [small, big] = mine.size < theirs.size ? [mine, theirs] : [theirs, mine];
      for (const c of small) {
        if (c !== a && c !== b && big.has(c)) { join(a, b); join(a, c); break; }
      }
    }
  }
  const groups = new Map();
  for (const key of parent.keys()) {
    const root = find(key);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(key);
  }
  const hoods = [...groups.values()].sort((a, b) => b.length - a.length);
  const hood = new Map();
  hoods.forEach((keys, i) => keys.forEach(key => hood.set(key, i)));

  // Suggested weight: 1, +1 if mutual, + the share of B's links that A also lists.
  const weight = (a, b) => {
    const theirs = out.get(b);
    let shared = 0;
    if (theirs && theirs.size) for (const k of theirs) if (k !== a && out.get(a)?.has(k)) shared++;
    return 1 + (isMutual(a, b) ? 1 : 0) + (theirs && theirs.size ? shared / theirs.size : 0);
  };

  return { byKey, out, incoming, mutual, isMutual, hoods, hood, weight };
}

// Pick at random, heavier choices more often.
export function pickWeighted(items, weightOf) {
  const weights = items.map(weightOf);
  let r = Math.random() * weights.reduce((sum, w) => sum + w, 0);
  for (let i = 0; i < items.length; i++) if ((r -= weights[i]) < 0) return items[i];
  return items[items.length - 1];
}
