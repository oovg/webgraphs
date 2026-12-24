// The map: every site on the webgraph as a square, the links between them, and a walk through them,
// seen from one site's point of view, filtered, and played back through time.
import { analyse, pickWeighted, homeOf, keyOf } from './webgraph.js';
import { vouched, hopsFrom, REACH } from './trust.js';
import { copyButton, copyText, fillCode } from './ui.js';

const d3 = window.d3;
const HOODS = ['#4d5bff', '#ff6a2b', '#21d07a', '#ff4fc3', '#ffd23f', '#26c6ff', '#a77bff', '#ff5d73', '#c3ef3c', '#3de0cf'];
// The rest of the map's colours come from the page's theme (see site.css), read again when it changes.
const C = {};
function readTheme() {
  const css = getComputedStyle(document.documentElement);
  for (const name of ['void', 'signal', 'visited', 'ink', 'mute', 'dots', 'lone', 'guest']) C[name] = css.getPropertyValue('--' + name).trim();
}
readTheme();
window.addEventListener('themechange', () => { readTheme(); requestDraw(); });
const FONT = '"Martian Mono", ui-monospace, Menlo, monospace';
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrow = matchMedia('(max-width: 720px)');
const $ = id => document.getElementById(id);

let full = { generated: null, sites: [], down: {} };   // the graph as read from the server
let view = { sites: [] };                               // what's on the map right now
let A = analyse([]);
let nodes = [], edges = [], byKey = new Map(), guests = new Map();
let selected = null, hovered = null, dragging = null, trail = [];
const seen = new Set();
let mode = 'live', panelMode = null;
let transform = d3.zoomIdentity;
let W = 0, H = 0, dpr = 1;
let selectedAt = 0, pulse = null;

// Whose point of view the map is seen from, and how far trust reaches from there.
const DEFAULT_LENS = document.querySelector('meta[name="webgraphs-lens"]')?.content || '';
let lensKey = new URLSearchParams(location.search).get('from') ?? DEFAULT_LENS;
let reach = 'wide';
let trust = new Map(), hops = new Map(), hiddenCount = 0, lensMissing = false;
// Filters. Hops and one-way change what's on the map; the rest light up the sites that match.
const F = { hops: 0, oneway: false, gems: false, bridges: false, feed: false, lang: '', why: '', tag: '' };
let match = null;
let peerTags = new Map(), reasonsInto = new Map(), bridges = new Set(), hoodTopic = [];
const known = new Map();      // previews that have arrived, for feeds of sites without a webgraph.txt
let timeAt = null;            // a moment in the past, or null for now

const canvas = $('map');
const ctx = canvas.getContext('2d');
const NONE = new Set();
const outOf = key => A.out.get(key) || NONE;
const intoOf = key => A.incoming.get(key) || new Set((guests.get(key)?.by || []).map(b => b.key));
const nameOf = site => site.name || site.key;
const hostOf = url => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
const colourOf = n => (n.hood != null ? HOODS[n.hood % HOODS.length] : C.lone);
const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// Small DOM helper. Text from other people's files only ever goes in as text.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

// ---- the simulation -------------------------------------------------------------------
// Mutual links are short and strong, so neighbourhoods hold together; one-way links are long
// and loose, so they stretch between neighbourhoods as bridges. Sites without a file of their
// own sit close to the sites that list them.
function clusters(strength) {
  let list = [];
  const force = alpha => {
    const middle = new Map();
    for (const n of list) {
      if (n.hood == null) continue;
      const m = middle.get(n.hood) || { x: 0, y: 0, k: 0 };
      m.x += n.x; m.y += n.y; m.k++;
      middle.set(n.hood, m);
    }
    for (const n of list) {
      const m = n.hood == null ? null : middle.get(n.hood);
      if (!m || m.k < 2 || n.fx != null) continue;
      n.vx += (m.x / m.k - n.x) * strength * alpha;
      n.vy += (m.y / m.k - n.y) * strength * alpha;
    }
  };
  force.initialize = nodes => { list = nodes; };
  return force;
}

const sim = d3.forceSimulation()
  .velocityDecay(0.35)
  .force('link', d3.forceLink().id(d => d.key)
    .distance(l => (l.mutual ? 46 : l.guest ? 32 : 180))
    .strength(l => (l.mutual ? 0.7 : l.guest ? 0.5 : 0.02)))
  .force('charge', d3.forceManyBody().strength(d => (d.guest ? -40 : -240)).distanceMax(800))
  .force('collide', d3.forceCollide(d => d.s * 0.75 + 6).strength(0.9))
  .force('hoods', clusters(0.12))
  .force('x', d3.forceX(0).strength(0.04))
  .force('y', d3.forceY(0).strength(0.04))
  .on('tick', requestDraw)
  .on('end', () => scanPictures());

// ---- what's on the map ------------------------------------------------------------------
// The graph at a moment in time, without links to sites that have stopped answering.
const timeOfSite = site => Date.parse(site.added || site.seen || 0) || 0;
const timeOfLink = (site, link) => Date.parse(link.since || site.added || site.seen || 0) || 0;
function snapshot() {
  const dead = new Set(Object.entries(full.down || {}).filter(([, d]) => d.count >= 2).map(([key]) => key));
  const sites = [];
  for (const site of full.sites) {
    if (timeAt != null && timeOfSite(site) > timeAt) continue;
    const links = site.links.filter(l => !dead.has(l.key) && (timeAt == null || timeOfLink(site, l) <= timeAt));
    sites.push(links.length === site.links.length ? site : { ...site, links });
  }
  return sites;
}

// Seen from one site: only what its trust reaches, within so many links, with or without one-way links.
function rebuildView() {
  let sites = snapshot();
  const everything = new Set(sites.flatMap(s => [s.key, ...s.links.map(l => l.key)]));
  const lensHere = Boolean(lensKey) && sites.some(s => s.key === lensKey);
  lensMissing = Boolean(lensKey) && !lensHere && mode === 'live';
  trust = new Map(); hops = new Map();
  let keep = null;
  if (lensHere) {
    hops = hopsFrom(sites, lensKey);
    if (reach !== 'all') ({ keep, trust } = vouched(sites, lensKey, REACH[reach]));
    if (F.hops) {
      const near = [...hops].filter(([, d]) => d <= F.hops).map(([k]) => k);
      keep = new Set(keep ? near.filter(k => keep.has(k)) : near);
    }
  }
  if (keep) sites = sites.filter(s => keep.has(s.key)).map(s => ({ ...s, links: s.links.filter(l => keep.has(l.key)) }));
  if (F.oneway) {
    const lists = new Map(sites.map(s => [s.key, new Set(s.links.map(l => l.key))]));
    sites = sites.map(s => ({ ...s, links: s.links.filter(l => lists.get(l.key)?.has(s.key)) }))
      .filter(s => s.links.length || s.key === lensKey);
  }
  hiddenCount = everything.size - new Set(sites.flatMap(s => [s.key, ...s.links.map(l => l.key)])).size;
  view = { sites };
  build();
  computeMatch();
  describeView();
}

// Every site keeps its place on the map, even while history or a filter takes it off for a while.
const memory = new Map();
function build() {
  A = analyse(view.sites);
  const old = memory;
  const fresh = nodes.length === 0;

  // Every link is shown. Sites without a webgraph.txt of their own are known only
  // from the lists that name them: they're drawn as outlines and can't link back.
  guests = new Map();
  peerTags = new Map();
  reasonsInto = new Map();
  for (const site of view.sites) for (const link of site.links) {
    if (!A.byKey.has(link.key)) {
      if (!guests.has(link.key)) guests.set(link.key, { key: link.key, url: link.url, name: link.name, guest: true, links: [], by: [] });
      guests.get(link.key).by.push({ key: site.key, why: link.why, tags: link.tags });
    }
    // Topics come from the people who list a site, never from the site itself.
    for (const tag of link.tags || []) {
      const counts = peerTags.get(link.key) || new Map();
      counts.set(tag, (counts.get(tag) || 0) + 1);
      peerTags.set(link.key, counts);
    }
    if (link.why) reasonsInto.set(link.key, [...(reasonsInto.get(link.key) || []), link.why.toLowerCase()]);
  }

  const made = new Map();
  const place = (site, s, nearKeys) => {
    const n = old.get(site.key) || { key: site.key };
    memory.set(site.key, n);
    n.site = site;
    n.guest = Boolean(site.guest);
    n.hood = A.hood.has(site.key) ? A.hood.get(site.key) : null;
    n.s = s;
    if (n.x == null) {
      const near = nearKeys.map(k => made.get(k) || old.get(k)).find(m => m && m.x != null);
      if (near) { n.x = near.x + (Math.random() - 0.5) * 40; n.y = near.y + (Math.random() - 0.5) * 40; }
    }
    made.set(site.key, n);
    return n;
  };
  for (const site of view.sites) place(site, 9 + Math.sqrt(A.mutual.get(site.key).size + A.incoming.get(site.key).size) * 3.4, [...A.out.get(site.key)]);
  for (const g of guests.values()) place(g, 6 + Math.sqrt(g.by.length) * 2.2, g.by.map(b => b.key));
  nodes = [...made.values()];
  byKey = made;
  if (selected && !byKey.has(selected.key)) { selected = null; closePanel(); }
  else if (selected) selected = byKey.get(selected.key);

  // Bridges touch more than one neighbourhood; each neighbourhood is named by its commonest tag.
  bridges = new Set();
  for (const n of nodes) {
    const around = new Set([...outOf(n.key), ...intoOf(n.key)].map(k => byKey.get(k)?.hood).filter(x => x != null));
    if (n.hood != null) around.add(n.hood);
    if (around.size >= 2) bridges.add(n.key);
  }
  hoodTopic = A.hoods.map(members => {
    const counts = new Map();
    for (const key of members) for (const [tag, c] of peerTags.get(key) || []) counts.set(tag, (counts.get(tag) || 0) + c);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  });

  edges = [];
  for (const site of view.sites) for (const link of site.links) {
    const mutual = A.isMutual(site.key, link.key);
    if (mutual && site.key > link.key) continue;
    edges.push({ source: site.key, target: link.key, mutual, guest: guests.has(link.key) });
  }
  sim.nodes(nodes);
  sim.force('link').links(edges);
  if (reduce) { sim.stop(); for (let i = 0; i < 300; i++) sim.tick(); requestDraw(); }
  else sim.alpha(fresh ? 1 : 0.45).restart();

  $('sites').replaceChildren(...[...(full.sites || [])].map(s => h('option', { value: s.key }, nameOf(s))));
  const ago = full.generated ? Math.max(0, Math.round((Date.now() - Date.parse(full.generated)) / 3600000)) : null;
  $('crawled').textContent = mode === 'live' && ago != null ? `crawled ${ago < 1 ? 'within the hour' : ago + ' h ago'}` : '';
  if (mode === 'live' && nodes.length) $('note').hidden = true;
  if (selected && panelMode === 'site') renderSite();
}

// The line at the top of the view box, and the notes under the lens.
function describeView() {
  const pairs = edges.filter(e => e.mutual).length;
  const stat = (n, word, many) => h('span', {}, plural(n, word, many));
  const lens = lensKey && !lensMissing ? byKey.get(lensKey) : null;
  const filters = ['gems', 'bridges', 'feed', 'lang', 'why', 'tag'].filter(k => F[k]).length + (F.hops ? 1 : 0) + (F.oneway ? 1 : 0);
  $('stats').replaceChildren(...[
    mode === 'demo' ? h('span', { class: 'mute' }, 'example data') : null,
    h('span', {}, lens ? `from ${nameOf(lens.site)}` : 'everything'),
    stat(view.sites.length, 'site'),
    guests.size ? stat(guests.size, 'linked site') : null,
    stat(pairs, 'mutual link'),
    stat(A.hoods.length, 'neighbourhood'),
    filters ? h('span', { class: 'on' }, plural(filters, 'filter') + ' on') : null].filter(Boolean));
  const note = $('lens-note');
  note.replaceChildren();
  if (lensMissing) note.append(`${lensKey} isn’t on the map yet, so you’re seeing everything.`);
  else if (hiddenCount && reach !== 'all') note.append(`${plural(hiddenCount, 'site')} hidden: nothing seen from here vouches for ${hiddenCount === 1 ? 'it' : 'them'}. `, h('button', { class: 'lk', type: 'button', onclick: () => setReach('all') }, 'show all'));
  else if (hiddenCount) note.append(`${plural(hiddenCount, 'site')} more than ${plural(F.hops, 'link')} away.`);
  $('shown').textContent = match ? `${plural(match.size, 'site')} match` : '';
  if (document.activeElement !== $('lens')) $('lens').value = lensKey || '';
  describeTopics();
  describeLanguages();
}

// ---- drawing --------------------------------------------------------------------------
let drawQueued = false;
function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}

function resize() {
  const nextDpr = Math.min(2, window.devicePixelRatio || 1);
  const first = !W;
  dpr = nextDpr;
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  if (first) d3.select(canvas).call(zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2).scale(narrow.matches ? 0.7 : 1));
  requestDraw();
}

// A faint grid of dots, about 36 px apart at any zoom, so panning and zooming feel like moving through space.
function dots(k) {
  let g = 8;
  while (g * k < 30) g *= 2;
  while (g * k > 60 && g > 1) g /= 2;
  const step = g * k;
  const x0 = ((transform.x % step) + step) % step, y0 = ((transform.y % step) + step) % step;
  ctx.fillStyle = C.dots;
  for (let x = x0; x < W; x += step) for (let y = y0; y < H; y += step) ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
}

// Where a line from a's middle to b's middle leaves each square.
function clip(a, b, gapA, gapB) {
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
  const m = Math.max(Math.abs(ux), Math.abs(uy)) || 1;
  const ta = (a.s / 2 + gapA) / m, tb = (b.s / 2 + gapB) / m;
  return [a.x + ux * ta, a.y + uy * ta, b.x - ux * tb, b.y - uy * tb, ux, uy];
}

// Crop a picture to a square from its middle, like object-fit: cover.
function cover(img, x, y, size) {
  const w = img.naturalWidth, hh = img.naturalHeight, side = Math.min(w, hh);
  ctx.drawImage(img, (w - side) / 2, (hh - side) / 2, side, side, x, y, size, size);
}

// Pictures fade in as you zoom past 1.3× and are fully shown from 2.1×.
const pictureShare = k => clamp((k - 1.3) / 0.8, 0, 1);

function draw() {
  if (!W) return;
  const now = performance.now();
  const k = transform.k, px = 1 / k;
  let again = false;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = C.void;
  ctx.fillRect(0, 0, W, H);
  dots(k);
  ctx.translate(transform.x, transform.y);
  ctx.scale(k, k);

  // Whatever the pointer is over lights up, otherwise the selected site: its links and neighbours.
  const lead = hovered || selected;
  const focus = lead ? new Set([lead.key, ...outOf(lead.key), ...intoOf(lead.key)]) : null;

  // The path walked so far.
  const path = [...trail, selected?.key].map(key => byKey.get(key)).filter(n => n && n.x != null);
  if (path.length > 1) {
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = C.visited;
    ctx.lineWidth = 1.5 * px;
    ctx.setLineDash([1.5 * px, 4 * px]);
    ctx.beginPath();
    path.forEach((n, i) => (i ? ctx.lineTo(n.x, n.y) : ctx.moveTo(n.x, n.y)));
    ctx.stroke();
    ctx.setLineDash([]);
  }

  for (const e of edges) {
    const a = e.source, b = e.target;
    if (a.x == null || b.x == null) continue;
    const lit = lead && (a === lead || b === lead);
    const quiet = match && !(match.has(a.key) && match.has(b.key));
    ctx.globalAlpha = lead ? (lit ? 0.95 : 0.06) : quiet ? 0.05 : e.mutual ? 0.5 : 0.26;
    ctx.strokeStyle = C.signal;
    ctx.lineWidth = (e.mutual ? (lit ? 2 : 1.2) : 1) * px;
    ctx.setLineDash(e.mutual ? [] : [4 * px, 4 * px]);
    const [x1, y1, x2, y2, ux, uy] = clip(a, b, 1 * px, e.mutual ? 1 * px : 3 * px);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    if (!e.mutual) {
      const s = 5 * px;
      ctx.setLineDash([]);
      ctx.fillStyle = C.signal;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - ux * s - uy * s * 0.55, y2 - uy * s + ux * s * 0.55);
      ctx.lineTo(x2 - ux * s + uy * s * 0.55, y2 - uy * s - ux * s * 0.55);
      ctx.fill();
    }
  }
  ctx.setLineDash([]);

  // A walk sends a spark along the link it follows.
  if (pulse) {
    const p = clamp((now - pulse.at) / pulse.ms, 0, 1), t = ease(p);
    const { a, b } = pulse;
    if (a.x != null && b.x != null) {
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      ctx.globalAlpha = 1 - p * 0.4;
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 2 * px;
      ctx.beginPath();
      ctx.moveTo(a.x + (b.x - a.x) * Math.max(0, t - 0.25), a.y + (b.y - a.y) * Math.max(0, t - 0.25));
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.fillStyle = C.ink;
      ctx.fillRect(x - 3 * px, y - 3 * px, 6 * px, 6 * px);
    }
    if (p < 1) again = true; else pulse = null;
  }

  const share = pictureShare(k);
  for (const n of nodes) {
    if (n.x == null) continue;
    // Hover or selection lights a site's neighbours; otherwise filters light the sites that match.
    const base = focus ? (focus.has(n.key) ? 1 : 0.2) : match ? (match.has(n.key) ? 1 : 0.14) : 1;
    const half = n.s / 2, x = n.x - half, y = n.y - half;
    const img = share > 0 ? pictureOf(n) : null;
    ctx.globalAlpha = base;
    if (n.guest) {
      ctx.fillStyle = C.void;
      ctx.fillRect(x, y, n.s, n.s);
      if (img) { ctx.globalAlpha = base * share; cover(img, x, y, n.s); ctx.globalAlpha = base; }
      ctx.strokeStyle = seen.has(n.key) ? C.visited : C.guest;
      ctx.lineWidth = 1.2 * px;
      ctx.strokeRect(x + 0.6 * px, y + 0.6 * px, n.s - 1.2 * px, n.s - 1.2 * px);
    } else {
      ctx.fillStyle = colourOf(n);
      ctx.fillRect(x, y, n.s, n.s);
      if (img) {
        const inset = Math.max(1.5 * px, n.s * 0.07);
        ctx.globalAlpha = base * share;
        cover(img, x + inset, y + inset, n.s - inset * 2);
        ctx.globalAlpha = base;
      }
      if (seen.has(n.key) && n !== selected) {
        ctx.strokeStyle = C.visited;
        ctx.lineWidth = 1 * px;
        ctx.strokeRect(x - 2.5 * px, y - 2.5 * px, n.s + 5 * px, n.s + 5 * px);
      }
    }
  }

  ctx.globalAlpha = 1;
  if (hovered && hovered !== selected) {
    const o = hovered.s / 2 + 4 * px;
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1 * px;
    ctx.strokeRect(hovered.x - o, hovered.y - o, o * 2, o * 2);
  }
  // The selected site gets viewfinder corners that close in on it.
  if (selected && selected.x != null) {
    const p = reduce ? 1 : clamp((now - selectedAt) / 380, 0, 1);
    if (p < 1) again = true;
    const o = selected.s / 2 + (5 + 16 * (1 - ease(p))) * px, c = Math.min(o, 7 * px);
    const { x, y } = selected;
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 2 * px;
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.moveTo(x + sx * o, y + sy * o - sy * c);
      ctx.lineTo(x + sx * o, y + sy * o);
      ctx.lineTo(x + sx * o - sx * c, y + sy * o);
    }
    ctx.stroke();
  }

  labels(k, px, focus);
  if (again) requestDraw();
}

// Names under the squares: the selected site and its neighbours first, then the biggest,
// then everything once you zoom in, skipping any that would overlap.
function labels(k, px, focus) {
  const size = 10.5 * px;
  ctx.font = `400 ${size}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3 * px;
  ctx.strokeStyle = C.void;
  const all = k >= 1.3;
  const big = nodes.length > 14 ? [...nodes].sort((a, b) => b.s - a.s)[Math.floor(nodes.length * 0.18)]?.s || 0 : 0;
  const order = nodes.filter(n => n.x != null).sort((a, b) => rank(b, focus) - rank(a, focus) || b.s - a.s);
  const placed = [];
  for (const n of order) {
    const r = rank(n, focus);
    if (focus && !focus.has(n.key) && n !== hovered) continue;
    if (!focus && match) { if (!match.has(n.key) && n !== hovered) continue; }
    else if (!focus && !all && r < 3 && n.s < big) continue;
    const label = nameOf(n.site);
    const w = ctx.measureText(label).width;
    const top = n.y + n.s / 2 + (n === selected ? 11 : 4) * px;
    const box = [n.x - w / 2 - 2 * px, top, n.x + w / 2 + 2 * px, top + size * 1.5];
    if (placed.some(p => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue;
    placed.push(box);
    ctx.globalAlpha = 1;
    ctx.fillStyle = n === selected ? C.ink : seen.has(n.key) ? C.visited : n.guest ? C.mute : C.ink;
    ctx.strokeText(label, n.x, top);
    ctx.fillText(label, n.x, top);
  }
}
const rank = (n, focus) => (n === selected ? 5 : n === hovered ? 4 : focus && focus.has(n.key) ? 3 : n.guest ? 0 : 1);

// ---- previews and pictures ---------------------------------------------------------------
// The explorer's server reads each page's preview (only for sites on the map). Pictures load
// straight from the site, without telling it which page the visitor came from.
const previews = new Map();
const pictures = new Map();
let active = 0;
const waiting = [];
function limited(job) {
  return new Promise(resolve => {
    const run = () => {
      active++;
      job().then(resolve, () => resolve(null)).finally(() => { active--; waiting.shift()?.(); });
    };
    active < 4 ? run() : waiting.push(run);
  });
}
function previewOf(key, urgent = false) {
  if (mode !== 'live') return Promise.resolve(null);
  if (!previews.has(key)) {
    const forget = () => { previews.delete(key); return null; };
    const job = () => fetch('/api/preview?key=' + encodeURIComponent(key))
      .then(r => (r.status === 429 || r.status >= 500 ? forget() : r.json().catch(forget)))
      .then(d => { if (d && d.ok) { known.set(key, d); return d; } return null; })
      .catch(forget);
    previews.set(key, urgent ? job() : limited(job));
  }
  return previews.get(key);
}
function pictureOf(n) {
  const img = pictures.get(n.key);
  return img && img.complete && img.naturalWidth ? img : null;
}
function wantPicture(n, urgent = false) {
  if (pictures.has(n.key)) return;
  pictures.set(n.key, null);
  previewOf(n.key, urgent).then(p => {
    if (!p?.image) return;
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.onload = () => { pictures.set(n.key, img); requestDraw(); };
    img.src = p.image;
  });
}
// When zoomed in, ask for the pictures of the squares on screen, nearest the middle first.
let scanTimer = 0;
function scanPictures() {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    if (mode !== 'live' || transform.k < 1.1) return;
    const visible = nodes.filter(n => {
      if (n.x == null || pictures.has(n.key)) return false;
      const [sx, sy] = transform.apply([n.x, n.y]);
      return sx > -40 && sx < W + 40 && sy > -40 && sy < H + 40;
    });
    visible.sort((a, b) => {
      const [ax, ay] = transform.apply([a.x, a.y]), [bx, by] = transform.apply([b.x, b.y]);
      return Math.hypot(ax - W / 2, ay - H / 2) - Math.hypot(bx - W / 2, by - H / 2);
    });
    visible.slice(0, 24).forEach(n => wantPicture(n));
  }, 250);
}

// ---- pan, zoom, drag, pick ---------------------------------------------------------------
// Dragging a site moves it, and the graph reacts and settles when it's let go.
// Dragging open space pans the map. A click without a drag selects, or starts over on open space.
const zoom = d3.zoom().scaleExtent([0.15, 8]).on('zoom', e => { transform = e.transform; requestDraw(); scanPictures(); });

function nodeAtPoint(px, py) {
  const [x, y] = transform.invert([px, py]);
  const pad = 6 / transform.k;
  let best = null, bestD = Infinity;
  for (const n of nodes) {
    if (n.x == null) continue;
    const dx = Math.abs(n.x - x), dy = Math.abs(n.y - y), half = n.s / 2 + pad;
    if (dx < half && dy < half && dx + dy < bestD) { best = n; bestD = dx + dy; }
  }
  return best;
}
const nodeAt = event => nodeAtPoint(event.clientX, event.clientY);

const drag = d3.drag()
  .container(canvas)
  .subject(event => {
    const n = nodeAtPoint(event.x, event.y);
    if (!n) return null;
    const [x, y] = transform.apply([n.x, n.y]);
    return { n, x, y };
  })
  .on('start', event => {
    const n = event.subject.n;
    dragging = hovered = n;
    canvas.classList.add('dragging');
    n.fx = n.x; n.fy = n.y;
    if (!reduce) sim.alphaTarget(0.25).restart();
  })
  .on('drag', event => {
    const n = event.subject.n;
    [n.fx, n.fy] = transform.invert([event.x, event.y]);
    if (reduce) { n.x = n.fx; n.y = n.fy; requestDraw(); }
  })
  .on('end', event => {
    const n = event.subject.n;
    n.fx = n.fy = null;
    dragging = null;
    canvas.classList.remove('dragging');
    if (!reduce) sim.alphaTarget(0);
    requestDraw();
  });
// The drag goes on first, so grabbing a site doesn't also pan the map.
d3.select(canvas).call(drag).call(zoom).on('dblclick.zoom', null);

canvas.addEventListener('click', e => { const n = nodeAt(e); if (n) select(n, { push: true, from: selected }); else reset(); });
canvas.addEventListener('pointermove', e => {
  if (dragging || e.pointerType === 'touch') return;
  const n = nodeAt(e);
  if (n !== hovered) { hovered = n; canvas.classList.toggle('point', Boolean(n)); requestDraw(); }
});
canvas.addEventListener('pointerleave', () => {
  if (dragging || !hovered) return;
  hovered = null;
  canvas.classList.remove('point');
  requestDraw();
});

const glide = fn => (reduce ? fn(d3.select(canvas)) : fn(d3.select(canvas).transition().duration(750).ease(d3.easeCubicInOut)));
$('zoom-in').addEventListener('click', () => glide(s => s.call(zoom.scaleBy, 1.6)));
$('zoom-out').addEventListener('click', () => glide(s => s.call(zoom.scaleBy, 1 / 1.6)));
$('zoom-fit').addEventListener('click', fit);

// The middle of the space the panel leaves free.
function freeMiddle() {
  const panel = $('panel');
  const open = panel.classList.contains('open');
  if (open && narrow.matches) return [W / 2, 44 + (H - panel.offsetHeight - 44) / 2];
  if (open) return [(W - panel.offsetWidth - 32) / 2, H / 2];
  return [W / 2, H / 2];
}
function fit() {
  const placed = nodes.filter(n => n.x != null);
  if (!placed.length) return;
  const xs = placed.map(n => n.x), ys = placed.map(n => n.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const room = $('panel').classList.contains('open') && !narrow.matches ? W - $('panel').offsetWidth - 32 : W;
  const k = Math.min(2.4, 0.86 / Math.max((x1 - x0 + 80) / room, (y1 - y0 + 160) / H));
  const [cx, cy] = freeMiddle();
  glide(s => s.call(zoom.transform, d3.zoomIdentity.translate(cx, cy).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2)));
}
// Fly to a site, close enough that pictures show.
function flyTo(n) {
  const [cx, cy] = freeMiddle();
  const k = clamp(Math.max(transform.k, 1.9), 0.15, 8);
  glide(s => s.call(zoom.transform, d3.zoomIdentity.translate(cx, cy).scale(k).translate(-n.x, -n.y)));
}

// ---- choosing and walking -------------------------------------------------------------------
function select(n, { push = false, from = null, auto = false } = {}) {
  if (push && selected && selected !== n) trail.push(selected.key);
  if (trail.length > 60) trail.shift();
  if (from && n && from !== n && (outOf(from.key).has(n.key) || outOf(n.key).has(from.key)) && !reduce) pulse = { a: from, b: n, at: performance.now(), ms: 750 };
  selected = n;
  selectedAt = performance.now();
  syncUrl();
  if (n) {
    seen.add(n.key);
    // The key opens on a first visit and folds itself away once you start exploring.
    if (!keyPref && !auto) { keyPref = 'closed'; setKey(false); }
    wantPicture(n, true);
    renderSite();
    openPanel('site');
    requestAnimationFrame(() => flyTo(n));
  } else {
    closePanel();
  }
  requestDraw();
}

function walk(kind) {
  if (!selected || selected.guest) { if (kind !== 'back') randomStart(); return; }
  const here = selected.key, last = trail[trail.length - 1];
  const options = [...outOf(here)].filter(k => byKey.has(k) && (kind === 'nearby' ? A.isMutual(here, k) : !A.isMutual(here, k)));
  if (!options.length) {
    toast(kind === 'nearby' ? 'No mutual links from here yet. Try further.' : 'Every link from here is mutual. Try nearby.');
    return;
  }
  // Prefer sites that match the filters, then somewhere new, then anywhere but where you just were.
  const matching = match ? options.filter(k => match.has(k)) : [];
  const unseen = (matching.length ? matching : options).filter(k => !seen.has(k));
  const notBack = options.filter(k => k !== last);
  const pool = unseen.length ? unseen : matching.length ? matching : notBack.length ? notBack : options;
  const to = pickWeighted(pool, k => A.weight(here, k));
  const why = selected.site.links.find(l => l.key === to)?.why;
  const from = selected;
  select(byKey.get(to), { push: true, from });
  toast(h('span', {}, h('span', {}, nameOf(from.site)), ' to ', h('span', { class: 'to' }, nameOf(selected.site)), why ? h('span', { class: 'why' }, `: “${why}”`) : null));
}

function back() {
  const k = trail.pop();
  if (k && byKey.has(k)) select(byKey.get(k), { from: selected });
  else toast('This is where you started.');
}
function randomStart(auto = false) {
  const sites = nodes.filter(n => !n.guest && (!match || match.has(n.key)));
  const fresh = sites.filter(n => !seen.has(n.key));
  const pool = fresh.length ? fresh : sites;
  if (pool.length) select(pool[Math.floor(Math.random() * pool.length)], { push: true, auto: auto === true });
}
// The address keeps the selected site and, if it isn't the default, the point of view, so a view can be shared.
function syncUrl() {
  const q = new URLSearchParams();
  if (lensKey !== DEFAULT_LENS) q.set('from', lensKey || '');
  if (selected) q.set('site', selected.key);
  const query = q.toString();
  history.replaceState(null, '', query ? '?' + query : location.pathname);
}

// Clicking open space clears everything clicked so far, and leaves the view where it is.
function reset() {
  trail = [];
  seen.clear();
  pulse = null;
  toast('');
  select(null);
}

let toastTimer = 0;
function toast(content) {
  const el = $('toast');
  clearTimeout(toastTimer);
  if (!content) { el.classList.remove('on'); return; }
  el.replaceChildren(content);
  el.classList.add('on');
  toastTimer = setTimeout(() => el.classList.remove('on'), 4200);
}


// ---- the panel ---------------------------------------------------------------------------------
const panel = $('panel');
function openPanel(kind) {
  panelMode = kind;
  panel.hidden = false;
  panel.inert = false;
  requestAnimationFrame(() => { panel.classList.add('open'); document.body.classList.add('panel-open'); });
}
function closePanel() {
  panelMode = null;
  panel.classList.remove('open');
  document.body.classList.remove('panel-open');
  panel.inert = true;
}
// Closing the add form or the list goes back to the open site, if there is one.
function closeSidePanel() {
  if (panelMode !== 'site' && selected) { renderSite(); openPanel('site'); }
  else if (panelMode !== 'site') closePanel();
  else reset();
}
$('panel-x').addEventListener('click', closeSidePanel);

const dot = n => h('span', { class: 'dot', style: n.guest ? `border:1px solid ${C.guest}` : `background:${colourOf(n)}` });
const goTo = (key, label) => h('button', {
  class: 'lk' + (seen.has(key) ? ' seen' : ''), type: 'button', title: byKey.get(key)?.site.url,
  onclick: () => select(byKey.get(key), { push: true, from: selected })
}, label || nameOf(byKey.get(key).site));
const tagButtons = tags => tags.map(tag => h('button', {
  class: 'tag-b', type: 'button', 'aria-pressed': String(F.tag === tag), onclick: () => setTag(F.tag === tag ? '' : tag)
}, '#' + tag));
// One line of a webgraph.txt: [Name](address): why #tags
const line = (glyph, cls, key, why, tags, note) => h('div', { class: 'ln ' + cls },
  h('span', { class: 'g' }, glyph),
  h('span', {}, h('span', { class: 'g' }, '['), goTo(key), h('span', { class: 'g' }, `](${hostOf(byKey.get(key).site.url)})`),
    why ? h('span', { class: 'why' }, ': ' + why) : null,
    tags?.length ? h('span', { class: 'tags-in' }, ' ', tags.map(t => '#' + t).join(' ')) : null,
    note ? h('span', { class: 'tag' }, '  ' + note) : null));
const walkButton = (label, keyName, fn) => h('button', { class: 'btn', type: 'button', onclick: fn, 'aria-keyshortcuts': keyName }, label, h('kbd', {}, keyName));
const when = t => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const feedOf = n => n.site.feed || known.get(n.key)?.feed || null;

function renderSite() {
  const n = selected, site = n.site, key = n.key;
  const host = hostOf(site.url);
  const tags = [...(peerTags.get(key) || [])].sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 8);
  const lens = lensKey && !lensMissing ? byKey.get(lensKey) : null;
  const away = lens && hops.has(key) && key !== lensKey ? `${plural(hops.get(key), 'link')} from ${nameOf(lens.site)}` : null;
  const listed = inList(key);
  const feed = feedOf(n);
  const parts = [
    h('div', { class: 'pv none', id: 'pv' }),
    h('p', { class: 'host', id: 'p-host' }, dot(n), h('span', {}, host)),
    h('h2', { class: 'title wide', id: 'p-title' }, nameOf(site)),
    h('p', { class: 'desc', id: 'p-desc' }, site.about || ''),
    mode === 'live' && !known.has(key) ? h('p', { class: 'wait', id: 'p-wait' }, 'Reading the preview…') : null,
    h('div', { class: 'acts' },
      h('a', { class: 'btn go', href: site.url, target: '_blank', rel: 'noopener nofollow', 'aria-label': `Visit ${host} (opens in a new tab)` }, 'visit site'),
      h('button', { class: 'btn', type: 'button', 'aria-pressed': String(listed), onclick: () => { toggleList(n); renderSite(); } }, listed ? 'in your list' : '+ list'),
      h('span', { id: 'p-feed' }, feed ? followButton(feed) : null),
      !n.guest && key !== lensKey ? h('button', { class: 'btn', type: 'button', onclick: () => setLens(key) }, 'see from here') : null),
    tags.length ? h('p', { class: 'tagline' }, h('span', { class: 'mute' }, 'tagged '), tagButtons(tags)) : null
  ];

  if (n.guest) {
    parts.push(
      h('div', { class: 'walk' }, walkButton('back', 'b', back), walkButton('random', 'r', randomStart)),
      h('p', { class: 'facts' }, h('span', {}, 'no webgraph.txt yet'), h('span', {}, `listed by ${site.by.length}`), away ? h('span', {}, away) : null),
      h('div', { class: 'file' },
        h('div', { class: 'path' }, h('span', {}, `${host}/webgraph.txt`), h('span', {}, 'not found')),
        h('div', { class: 'lines' }, site.by.filter(b => byKey.has(b.key)).map(b => line('<-', '', b.key, b.why, b.tags)))));
  } else {
    const mutual = A.mutual.get(key).size;
    const oneWay = site.links.length - [...outOf(key)].filter(k => A.isMutual(key, k)).length;
    const listedBy = [...A.incoming.get(key)].filter(k => !A.isMutual(key, k));
    const hood = n.hood != null ? A.hoods[n.hood] : null;
    const topic = n.hood != null && hoodTopic[n.hood] ? ` (${hoodTopic[n.hood]})` : '';
    parts.push(
      h('div', { class: 'walk' }, walkButton('nearby', 'n', () => walk('nearby')), walkButton('further', 'f', () => walk('further')), walkButton('back', 'b', back)),
      h('p', { class: 'facts' },
        h('span', {}, hood ? h('span', { class: 'sw', style: `background:${colourOf(n)}` }) : null, hood ? `neighbourhood of ${hood.length}${topic}` : 'no neighbourhood yet'),
        h('span', {}, `${mutual} mutual`), h('span', {}, `${oneWay} one-way`), h('span', {}, `listed by ${A.incoming.get(key).size}`),
        away ? h('span', {}, away) : null,
        site.added ? h('span', {}, `on the map since ${when(site.added)}`) : null),
      h('div', { class: 'file' },
        h('div', { class: 'path' }, h('span', {}, `${host}/webgraph.txt`), h('span', {}, plural(site.links.length, 'link'))),
        h('div', { class: 'lines' },
          h('div', { class: 'ln' }, h('span', { class: 'g' }, '#'), h('span', {}, nameOf(site))),
          site.about ? h('div', { class: 'ln' }, h('span', { class: 'g' }, '>'), h('span', { class: 'why' }, site.about)) : null,
          site.links.filter(l => byKey.has(l.key)).map(l => {
            const m = A.isMutual(key, l.key);
            return line(m ? '<>' : '->', m ? 'm' : '', l.key, l.why, l.tags, guests.has(l.key) ? 'no webgraph.txt yet' : '');
          }))),
      listedBy.length ? h('p', { class: 'sub' }, 'Also listed by') : null,
      listedBy.length ? h('div', { class: 'file' }, h('div', { class: 'lines' }, listedBy.map(k => line('<-', '', k)))) : null);
  }
  $('panel-body').replaceChildren(...parts.filter(Boolean));
  if (known.has(key)) fillPreview(n, known.get(key));
  else previewOf(key, true).then(p => { if (selected === n && panelMode === 'site') fillPreview(n, p); });
}

function fillPreview(n, p) {
  $('p-wait')?.remove();
  if (!p) return;
  if (p.title) $('p-title').textContent = p.title;
  if (p.description) $('p-desc').textContent = p.description;
  if (p.image) {
    const box = $('pv');
    box.replaceChildren(h('img', {
      referrerpolicy: 'no-referrer', decoding: 'async', alt: p.imageAlt || '',
      onload: () => box.classList.replace('none', 'in'),
      onerror: e => e.target.remove(),
      src: p.image
    }));
  }
  if (p.icon) {
    const icon = h('img', { referrerpolicy: 'no-referrer', alt: '', width: 14, height: 14, onerror: e => e.target.replaceWith(dot(n)), src: p.icon });
    $('p-host').firstChild.replaceWith(icon);
  }
  if (p.feed && !$('p-feed').childNodes.length) $('p-feed').append(followButton(p.feed));
}

// Following a site means putting its feed in a feed reader, so the button copies the feed's address.
function followButton(feed) {
  return h('button', {
    class: 'btn', type: 'button', title: feed,
    onclick: async () => toast((await copyText(feed)) ? 'Feed address copied. Paste it into your feed reader.' : feed)
  }, 'follow');
}

// ---- adding a site ------------------------------------------------------------------------------
$('add-open').addEventListener('click', () => {
  $('panel-body').replaceChildren($('add-template').content.cloneNode(true));
  fillCode($('panel-body'));
  panel.scrollTop = 0;
  openPanel('add');
  $('add').addEventListener('submit', addSite);
  $('url').addEventListener('input', () => { if ($('add-msg').classList.contains('bad')) { $('add-msg').textContent = ''; $('add-msg').className = 'msg'; } });
});

async function addSite(e) {
  e.preventDefault();
  const input = $('url'), msg = $('add-msg'), go = $('add-go');
  const url = input.value.trim();
  msg.className = 'msg';
  if (!url) { msg.className = 'msg bad'; msg.textContent = 'Enter your site’s address first.'; input.focus(); return; }
  go.disabled = true;
  msg.textContent = 'Reading your webgraph.txt…';
  try {
    const res = await fetch('/api/add', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'The explorer’s server didn’t answer. Try again in a moment.');
    const fresh = new Map([data.site, ...data.neighbours].map(s => [s.key, s]));
    full = { ...full, sites: [...full.sites.filter(s => !fresh.has(s.key)), ...fresh.values()] };
    if (mode !== 'live') { mode = 'live'; $('note').hidden = true; }
    rebuildView();
    const n = data.site.links.length;
    const shown = byKey.has(data.site.key);
    toast(`${data.isNew ? 'Added' : 'Refreshed'} ${data.site.key}: ${plural(n, 'link')}, ${data.mutual} mutual.${shown ? '' : ' It’s hidden from this point of view until a site here lists it.'}`);
    try { localStorage.setItem('webgraphs-fresh-until', String(Date.now() + 2 * 60 * 1000)); } catch {}
    if (shown) setTimeout(() => select(byKey.get(data.site.key), { push: true }), reduce ? 0 : 500);
    else go.disabled = false;
  } catch (error) {
    msg.className = 'msg bad';
    msg.textContent = error.message.includes('fetch') ? 'Couldn’t reach the explorer’s server.' : error.message;
    go.disabled = false;
  }
}

// ---- your own list -----------------------------------------------------------------------------------
// Collect sites while exploring, give each a reason and tags, and copy the result as a webgraph.txt.
let list = { name: '', about: '', items: [] };
try { list = { ...list, ...JSON.parse(localStorage.getItem('webgraphs-list') || '{}') }; } catch {}
const saveList = () => {
  try { localStorage.setItem('webgraphs-list', JSON.stringify(list)); } catch {}
  $('list-count').textContent = list.items.length ? `\u00a0${list.items.length}` : '';
};
saveList();
const inList = key => list.items.some(i => i.key === key);
const oneLine = text => String(text || '').replace(/[\r\n]+/g, ' ').trim();
const cleanTags = text => [...new Set([...String(text || '').matchAll(/#?(\p{L}[\p{L}\p{N}_-]{0,31})/gu)].map(m => m[1].toLowerCase()))].slice(0, 8);

// Suggested tags: what the site suggests for itself, then what others have tagged it.
function suggestedTags(key) {
  const own = full.sites.find(s => s.key === key)?.suggests || [];
  const others = [...(peerTags.get(key) || [])].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  return [...new Set([...own, ...others])].slice(0, 6);
}
function toggleList(n) {
  if (inList(n.key)) list.items = list.items.filter(i => i.key !== n.key);
  else list.items.push({ key: n.key, name: nameOf(n.site), url: n.site.url, why: '', tags: [] });
  saveList();
  toast(inList(n.key) ? `Added ${nameOf(n.site)} to your list.` : `Removed ${nameOf(n.site)} from your list.`);
}
function listText() {
  const head = [`# ${oneLine(list.name) || 'Your site'}`, `> ${oneLine(list.about) || 'One line about what your site is.'}`];
  const lines = list.items.map(i => {
    const name = oneLine(i.name).replace(/[[\]]/g, '');
    const rest = [oneLine(i.why), ...i.tags.map(t => '#' + t)].filter(Boolean).join(' ');
    return `- [${name}](${i.url})${rest ? ': ' + rest : ''}`;
  });
  return [...head, '', ...lines, '', `Part of a webgraph: ${location.origin}/`].join('\n');
}

$('list-open').addEventListener('click', () => { renderList(); panel.scrollTop = 0; openPanel('list'); });
function renderList() {
  const pre = h('pre', { class: 'lines' }, listText());
  const refresh = () => { pre.textContent = listText(); saveList(); };
  const field = (label, value, set, placeholder) => {
    const id = 'l-' + label.replace(/\W+/g, '-');
    return h('div', { class: 'field' }, h('label', { for: id }, label),
      h('input', { id, type: 'text', value, placeholder, spellcheck: 'false', oninput: e => { set(e.target.value); refresh(); } }));
  };
  const items = list.items.map(item => {
    const tagsInput = h('input', { type: 'text', value: item.tags.map(t => '#' + t).join(' '), placeholder: '#tags', 'aria-label': `Tags for ${item.name}`, spellcheck: 'false',
      oninput: e => { item.tags = cleanTags(e.target.value); refresh(); } });
    const suggestions = suggestedTags(item.key).filter(t => !item.tags.includes(t));
    return h('li', { class: 'item' },
      h('div', { class: 'item-head' },
        byKey.has(item.key) ? goTo(item.key, item.name) : h('span', {}, item.name),
        h('span', { class: 'g' }, hostOf(item.url)),
        h('button', { class: 'lk rm', type: 'button', 'aria-label': `Remove ${item.name}`, onclick: () => { list.items = list.items.filter(i => i !== item); saveList(); renderList(); } }, 'remove')),
      h('input', { type: 'text', value: item.why, placeholder: 'why you’d send people there', 'aria-label': `Reason for ${item.name}`,
        oninput: e => { item.why = e.target.value; refresh(); } }),
      tagsInput,
      suggestions.length ? h('p', { class: 'suggest' }, h('span', { class: 'mute' }, 'suggested '), suggestions.map(t => h('button', {
        class: 'tag-b', type: 'button', onclick: () => { item.tags = [...item.tags, t].slice(0, 8); refresh(); renderList(); }
      }, '#' + t))) : null);
  });
  const extra = h('input', { type: 'text', inputmode: 'url', placeholder: 'https://any-site.example/', 'aria-label': 'Add any site by its address' });
  $('panel-body').replaceChildren(h('div', { class: 'add mylist' },
    h('h2', { class: 'wide' }, 'Your list'),
    h('p', { class: 'fine' }, 'Collect sites as you explore with “+ list”, say why each is worth a visit, and tag them. Then copy the file and publish it on your site as webgraph.txt. It’s kept in this browser.'),
    field('your site’s name', list.name, v => { list.name = v; }, 'Your site'),
    field('one line about it', list.about, v => { list.about = v; }, 'One line about what your site is.'),
    list.items.length ? h('ol', { class: 'items' }, items) : h('p', { class: 'fine' }, 'Your list is empty. Open a site on the map and press “+ list”.'),
    h('form', { class: 'row', onsubmit: e => {
      e.preventDefault();
      try {
        const url = homeOf(extra.value);
        const key = keyOf(url);
        if (!inList(key)) list.items.push({ key, name: byKey.get(key) ? nameOf(byKey.get(key).site) : hostOf(url), url, why: '', tags: [] });
        saveList(); renderList();
      } catch { extra.value = ''; extra.placeholder = 'that doesn’t look like a web address'; }
    } }, extra, h('button', { class: 'btn', type: 'submit' }, 'add')),
    h('div', { class: 'file code' }, h('div', { class: 'path' }, h('span', {}, 'webgraph.txt'), copyButton(() => pre.textContent)), pre),
    list.items.length ? h('p', { class: 'fine' }, h('button', { class: 'lk', type: 'button', onclick: () => { list = { ...list, items: [] }; saveList(); renderList(); } }, 'clear the list')) : null));
}

// ---- the view: point of view, reach and filters ----------------------------------------------------------
function setLens(key) {
  lensKey = key;
  rebuildView();
  syncUrl();
  if (selected) renderSite();
  toast(key ? `Seeing the web from ${nameOf(byKey.get(key)?.site || { key })}.` : 'Seeing everything.');
}
function setReach(value) {
  reach = value;
  document.querySelector(`input[name=reach][value=${value}]`).checked = true;
  rebuildView();
}
function setTag(tag) {
  F.tag = tag;
  computeMatch();
  describeView();
  if (selected && panelMode === 'site') renderSite();
}

function computeMatch() {
  const tests = [];
  if (F.gems) tests.push(n => intoOf(n.key).size === 1);
  if (F.bridges) tests.push(n => bridges.has(n.key));
  if (F.feed) tests.push(n => Boolean(feedOf(n)));
  if (F.lang) tests.push(n => n.site.lang === F.lang);
  if (F.tag) tests.push(n => peerTags.get(n.key)?.has(F.tag));
  if (F.why) { const q = F.why.toLowerCase(); tests.push(n => (reasonsInto.get(n.key) || []).some(w => w.includes(q))); }
  match = tests.length ? new Set(nodes.filter(n => tests.every(t => t(n))).map(n => n.key)) : null;
  $('shown').textContent = match ? `${plural(match.size, 'site')} match` : '';
  requestDraw();
}

// Topics: the tags people give the sites on the map, most used first.
function describeTopics() {
  const counts = new Map();
  for (const tags of peerTags.values()) for (const tag of tags.keys()) counts.set(tag, (counts.get(tag) || 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([t]) => t);
  if (F.tag && !top.includes(F.tag)) top.unshift(F.tag);
  $('f-tags-wrap').hidden = !top.length;
  $('f-tags').replaceChildren(...tagButtons(top));
}
const langName = code => { try { return new Intl.DisplayNames(undefined, { type: 'language' }).of(code) || code; } catch { return code; } };
function describeLanguages() {
  const counts = new Map();
  for (const site of view.sites) if (site.lang) counts.set(site.lang, (counts.get(site.lang) || 0) + 1);
  const select = $('f-lang');
  select.replaceChildren(h('option', { value: '' }, 'any'), ...[...counts].sort((a, b) => b[1] - a[1]).map(([code, n]) => h('option', { value: code }, `${langName(code)} (${n})`)));
  if (F.lang && !counts.has(F.lang)) select.append(h('option', { value: F.lang }, langName(F.lang)));
  select.value = F.lang;
}

$('view').addEventListener('submit', e => e.preventDefault());
$('lens').addEventListener('change', e => {
  const q = e.target.value.trim().toLowerCase();
  if (!q) { setLens(null); return; }
  const site = full.sites.find(s => s.key === q) || full.sites.find(s => nameOf(s).toLowerCase() === q) || full.sites.find(s => s.key.includes(q));
  if (site) setLens(site.key);
  else { e.target.value = lensKey || ''; toast(`No site with a webgraph.txt matches “${q}”.`); }
});
for (const radio of document.querySelectorAll('input[name=reach]')) radio.addEventListener('change', () => setReach(radio.value));
$('f-hops').addEventListener('change', e => { F.hops = Number(e.target.value); rebuildView(); });
$('f-oneway').addEventListener('change', e => { F.oneway = e.target.checked; rebuildView(); });
for (const [id, key] of [['f-gems', 'gems'], ['f-bridges', 'bridges'], ['f-feed', 'feed']]) $(id).addEventListener('change', e => { F[key] = e.target.checked; computeMatch(); describeView(); });
$('f-lang').addEventListener('change', e => { F.lang = e.target.value; computeMatch(); describeView(); });
$('f-why').addEventListener('input', e => { F.why = e.target.value.trim(); computeMatch(); });
$('f-why').addEventListener('change', describeView);
$('f-clear').addEventListener('click', () => {
  Object.assign(F, { hops: 0, oneway: false, gems: false, bridges: false, feed: false, lang: '', why: '', tag: '' });
  for (const id of ['f-oneway', 'f-gems', 'f-bridges', 'f-feed']) $(id).checked = false;
  $('f-hops').value = '0'; $('f-why').value = '';
  reach = 'wide'; document.querySelector('input[name=reach][value=wide]').checked = true;
  rebuildView();
});

// ---- history: the graph as it grew ---------------------------------------------------------------------
// Uses the dates the explorer saw for itself: when each site joined, and when each link appeared.
let playing = 0, historyFrom = 0, historyTo = 0;
const historyBox = $('history'), range = $('h-range');
function historySpan() {
  const times = full.sites.map(timeOfSite).filter(Boolean);
  historyFrom = times.length ? Math.min(...times) : Date.now();
  historyTo = Math.max(Date.now(), historyFrom + 1);
}
function showMoment() {
  const v = Number(range.value);
  timeAt = v >= 1000 ? null : historyFrom + (historyTo - historyFrom) * v / 1000;
  const t = timeAt ?? historyTo;
  const close = historyTo - historyFrom < 3 * 86400000;
  $('h-date').textContent = timeAt == null ? 'now' : new Date(t).toLocaleString(undefined, close ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } : { year: 'numeric', month: 'short', day: 'numeric' });
  rebuildView();
}
let momentQueued = false;
range.addEventListener('input', () => {
  stopPlaying();
  if (momentQueued) return;
  momentQueued = true;
  requestAnimationFrame(() => { momentQueued = false; showMoment(); });
});
function stopPlaying() { cancelAnimationFrame(playing); playing = 0; $('h-play').textContent = 'play'; }
$('h-play').addEventListener('click', () => {
  if (playing) { stopPlaying(); return; }
  if (Number(range.value) >= 1000) range.value = '0';
  $('h-play').textContent = 'pause';
  const startValue = Number(range.value), started = performance.now(), ms = 12000 * (1 - startValue / 1000);
  let last = 0;
  const step = now => {
    const v = Math.min(1000, startValue + (now - started) / ms * (1000 - startValue));
    if (now - last > 110 || v >= 1000) { range.value = String(Math.round(v)); showMoment(); last = now; }
    if (v < 1000) playing = requestAnimationFrame(step); else stopPlaying();
  };
  playing = requestAnimationFrame(step);
});
$('h-open').addEventListener('click', () => {
  const open = historyBox.hidden;
  if (!open) { $('h-close').click(); return; }
  historySpan();
  historyBox.hidden = false;
  document.body.classList.add('history-open');
  $('h-open').setAttribute('aria-pressed', 'true');
  range.value = '1000';
  showMoment();
  if (selected) reset();
  fit();
  $('h-play').focus();
});
$('h-close').addEventListener('click', () => {
  stopPlaying();
  historyBox.hidden = true;
  document.body.classList.remove('history-open');
  $('h-open').setAttribute('aria-pressed', 'false');
  range.value = '1000';
  timeAt = null;
  rebuildView();
});

// ---- the key, search and keys -----------------------------------------------------------------------
const keyToggle = $('key-toggle');
const setKey = open => {
  keyToggle.setAttribute('aria-expanded', String(open));
  try { localStorage.setItem('webgraphs-key', open ? 'open' : 'closed'); } catch {}
};
let keyPref = null;
try { keyPref = localStorage.getItem('webgraphs-key'); } catch {}
keyToggle.setAttribute('aria-expanded', String(keyPref ? keyPref === 'open' : !narrow.matches));
keyToggle.addEventListener('click', () => setKey(keyToggle.getAttribute('aria-expanded') !== 'true'));

function find(q) {
  q = q.trim().toLowerCase();
  if (!q) return false;
  const n = byKey.get(q) || nodes.find(x => nameOf(x.site).toLowerCase() === q) || nodes.find(x => x.key.includes(q) || nameOf(x.site).toLowerCase().includes(q));
  if (n) select(n, { push: true });
  else if (full.sites.some(s => s.key === q || s.key.includes(q))) toast('That site is hidden from this point of view. Set trust to “all” to see it.');
  return Boolean(n);
}
$('find').addEventListener('change', e => { if (find(e.target.value)) { e.target.value = ''; e.target.blur(); } });

document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = e.target.closest?.('input, textarea, select');
  if (e.key === 'Escape') {
    if (typing) { e.target.blur(); return; }
    if (panelMode && panelMode !== 'site') { closeSidePanel(); return; }
    if (selected) reset();
    return;
  }
  if (typing) return;
  const act = { n: () => walk('nearby'), f: () => walk('further'), b: back, r: randomStart, '/': () => $('find').focus(), '+': () => $('zoom-in').click(), '=': () => $('zoom-in').click(), '-': () => $('zoom-out').click(), '0': fit }[e.key.toLowerCase()];
  if (act) { e.preventDefault(); act(); }
});

// ---- start ----------------------------------------------------------------------------------
window.addEventListener('resize', resize);
resize();
document.fonts?.ready.then(requestDraw);

async function fetchGraph() {
  let fresh = false;
  try { fresh = Date.now() < Number(localStorage.getItem('webgraphs-fresh-until') || 0); } catch {}
  return fetch(fresh ? '/api/graph?fresh=' + Date.now() : '/api/graph');
}

async function load() {
  const note = $('note');
  let res = null;
  try { res = await fetchGraph(); } catch {}
  if (res && res.ok) {
    full = await res.json();
    if (!full.sites.length) {
      note.textContent = 'The map is empty so far. Add the first site with “+ add your site”.';
      note.hidden = false;
    }
  } else if (!res || res.status === 404) {
    // No server here (a local file or a static preview): show made-up example sites instead.
    full = await (await fetch('/assets/demo-graph.json')).json();
    mode = 'demo';
  } else {
    note.textContent = 'The explorer’s server isn’t answering properly yet. If you run this site, check its function logs on Vercel.';
    note.hidden = false;
  }
  full.down ||= {};
  rebuildView();
  // Open the site in the address, or start somewhere random.
  const wanted = new URLSearchParams(location.search).get('site');
  setTimeout(() => {
    if (wanted && byKey.has(wanted)) select(byKey.get(wanted), { auto: true });
    else { fit(); setTimeout(() => randomStart(true), reduce ? 0 : 900); }
  }, reduce ? 0 : 900);
}
load();

// Sites other people add show up without a reload: the graph is read again every minute and a half.
let lastRead = Date.now();
async function refresh() {
  if (mode !== 'live' || timeAt != null || document.visibilityState !== 'visible' || Date.now() - lastRead < 60000) return;
  lastRead = Date.now();
  try {
    const res = await fetchGraph();
    if (!res.ok) return;
    const next = await res.json();
    const before = new Set(full.sites.map(s => s.key));
    const added = next.sites.filter(s => !before.has(s.key));
    if (next.generated === full.generated && next.sites.length === full.sites.length && !added.length && JSON.stringify(next.sites) === JSON.stringify(full.sites)) return;
    full = { ...next, down: next.down || {} };
    rebuildView();
    if (added.length) toast(added.length === 1 ? `New on the map: ${nameOf(added[0])}.` : `${added.length} new sites on the map.`);
  } catch {}
}
setInterval(refresh, 90000);
document.addEventListener('visibilitychange', refresh);
