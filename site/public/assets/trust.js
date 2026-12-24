/* Seeing the webgraph from one site's point of view.

   Trust starts at the site you look from and flows along links: each site passes trust to the
   sites it lists, twice as much along mutual links as along one-way ones, and at every step a
   share flows back to the start (personalized PageRank, the method behind EigenTrust and SybilRank).
   Trust is conserved, so it can't be manufactured: a cluster of sites that only list each other
   gets nothing unless sites already trusted list them, and whatever trust crosses those few links
   is split across the whole cluster. Making more fake sites only divides it further.

   A site counts as vouched for when its trust is at least a small share of the starting site's own.
   How small is the "reach": near, wide or far. On a synthetic web of 600 sites in 40 neighbourhoods,
   wide shows about 87% of them from any one site, and a ring of 1,000 fake sites behind one link
   from a real site shows 1 fake (the one that was linked) or none. */

export const REACH = { near: 1e-2, wide: 1e-3, far: 1e-4 };
const RESTART = 0.15;
const ROUNDS = 40;

export function lensTrust(sites, lens) {
  const index = new Map();
  const keys = [];
  const at = key => {
    if (!index.has(key)) { index.set(key, keys.length); keys.push(key); }
    return index.get(key);
  };
  for (const site of sites) at(site.key);
  for (const site of sites) for (const link of site.links) at(link.key);
  if (!index.has(lens)) return new Map();

  const lists = new Map(sites.map(site => [site.key, new Set(site.links.map(link => link.key))]));
  const out = keys.map(() => []);
  for (const site of sites) {
    const weighted = site.links.map(link => [at(link.key), lists.get(link.key)?.has(site.key) ? 2 : 1]);
    const total = weighted.reduce((sum, [, w]) => sum + w, 0);
    out[index.get(site.key)] = weighted.map(([j, w]) => [j, w / total]);
  }

  const start = index.get(lens);
  let trust = new Float64Array(keys.length);
  trust[start] = 1;
  for (let round = 0; round < ROUNDS; round++) {
    const next = new Float64Array(keys.length);
    let back = 0;
    for (let i = 0; i < keys.length; i++) {
      const t = trust[i];
      if (!t) continue;
      if (!out[i].length) { back += t; continue; }   // a site with no list of its own sends its trust home
      back += RESTART * t;
      for (const [j, share] of out[i]) next[j] += (1 - RESTART) * t * share;
    }
    next[start] += back;
    trust = next;
  }
  return new Map(keys.map((key, i) => [key, trust[i]]));
}

// The sites vouched for when seen from lens: everything whose trust clears the floor.
export function vouched(sites, lens, floor = REACH.wide) {
  const trust = lensTrust(sites, lens);
  const base = trust.get(lens) || 0;
  const keep = new Set();
  for (const [key, t] of trust) if (t >= base * floor) keep.add(key);
  return { keep, trust };
}

// How many links you'd follow from lens to reach each site.
export function hopsFrom(sites, lens) {
  const lists = new Map(sites.map(site => [site.key, site.links.map(link => link.key)]));
  const hops = new Map([[lens, 0]]);
  let level = [lens];
  while (level.length) {
    const next = [];
    for (const key of level) for (const to of lists.get(key) || []) {
      if (!hops.has(to)) { hops.set(to, hops.get(key) + 1); next.push(to); }
    }
    level = next;
  }
  return hops;
}
