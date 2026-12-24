// The map: every site on the webgraph as a square, the links between them, and a walk through them.
import { analyse, pickWeighted } from './webgraph.js';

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

let graph = { generated: null, sites: [] };
let A = analyse([]);
let nodes = [], edges = [], byKey = new Map(), guests = new Map();
let selected = null, hovered = null, dragging = null, trail = [];
const seen = new Set();
let mode = 'live', panelMode = null;
let transform = d3.zoomIdentity;
let W = 0, H = 0, dpr = 1;
let selectedAt = 0, pulse = null;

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

function build() {
  A = analyse(graph.sites);
  const old = new Map(nodes.map(n => [n.key, n]));

  // Every link is shown. Sites without a webgraph.txt of their own are known only
  // from the lists that name them: they're drawn as outlines and can't link back.
  guests = new Map();
  for (const site of graph.sites) for (const link of site.links) {
    if (A.byKey.has(link.key)) continue;
    if (!guests.has(link.key)) guests.set(link.key, { key: link.key, url: link.url, name: link.name, guest: true, links: [], by: [] });
    guests.get(link.key).by.push({ key: site.key, why: link.why });
  }

  const made = new Map();
  const place = (site, s, nearKeys) => {
    const n = old.get(site.key) || { key: site.key };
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
  for (const site of graph.sites) place(site, 9 + Math.sqrt(A.mutual.get(site.key).size + A.incoming.get(site.key).size) * 3.4, [...A.out.get(site.key)]);
  for (const g of guests.values()) place(g, 6 + Math.sqrt(g.by.length) * 2.2, g.by.map(b => b.key));
  nodes = [...made.values()];
  byKey = made;
  if (selected) selected = byKey.get(selected.key) || null;

  edges = [];
  for (const site of graph.sites) for (const link of site.links) {
    const mutual = A.isMutual(site.key, link.key);
    if (mutual && site.key > link.key) continue;
    edges.push({ source: site.key, target: link.key, mutual, guest: guests.has(link.key) });
  }
  sim.nodes(nodes);
  sim.force('link').links(edges);
  if (reduce) { sim.stop(); for (let i = 0; i < 300; i++) sim.tick(); requestDraw(); }
  else sim.alpha(old.size ? 0.5 : 1).restart();

  $('sites').replaceChildren(...nodes.map(n => h('option', { value: nameOf(n.site) }, n.key)));
  const pairs = edges.filter(e => e.mutual).length;
  const stat = (n, word, many) => h('span', {}, plural(n, word, many));
  $('stats').replaceChildren(...[
    mode === 'demo' ? h('span', { class: 'mute' }, 'example data') : null,
    stat(graph.sites.length, 'site'),
    guests.size ? stat(guests.size, 'linked site') : null,
    stat(pairs, 'mutual link'),
    stat(A.hoods.length, 'neighbourhood')].filter(Boolean));
  const ago = graph.generated ? Math.max(0, Math.round((Date.now() - Date.parse(graph.generated)) / 3600000)) : null;
  $('crawled').textContent = mode === 'live' && ago != null ? `crawled ${ago < 1 ? 'within the hour' : ago + ' h ago'}` : '';
  if (mode === 'live' && nodes.length) $('note').hidden = true;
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
    ctx.globalAlpha = lead ? (lit ? 0.95 : 0.06) : e.mutual ? 0.5 : 0.26;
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
    const base = focus && !focus.has(n.key) ? 0.2 : 1;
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
    if (!focus && !all && r < 3 && n.s < big) continue;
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
      .then(d => (d && d.ok ? d : null))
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
function select(n, { push = false, from = null } = {}) {
  if (push && selected && selected !== n) trail.push(selected.key);
  if (trail.length > 60) trail.shift();
  if (from && n && from !== n && (outOf(from.key).has(n.key) || outOf(n.key).has(from.key)) && !reduce) pulse = { a: from, b: n, at: performance.now(), ms: 750 };
  selected = n;
  selectedAt = performance.now();
  history.replaceState(null, '', n ? '?site=' + encodeURIComponent(n.key) : location.pathname);
  if (n) {
    seen.add(n.key);
    // The key opens on a first visit and folds itself away once you start exploring.
    if (!keyPref) { keyPref = 'closed'; setKey(false); }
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
  // Prefer somewhere new, then anywhere but where you just were.
  const unseen = options.filter(k => !seen.has(k));
  const notBack = options.filter(k => k !== last);
  const pool = unseen.length ? unseen : notBack.length ? notBack : options;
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
function randomStart() {
  const sites = nodes.filter(n => !n.guest);
  const fresh = sites.filter(n => !seen.has(n.key));
  const pool = fresh.length ? fresh : sites;
  if (pool.length) select(pool[Math.floor(Math.random() * pool.length)], { push: true });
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
$('panel-x').addEventListener('click', () => {
  if (panelMode === 'add' && selected) { renderSite(); panelMode = 'site'; }
  else if (panelMode === 'add') closePanel();
  else reset();
});

const dot = n => h('span', { class: 'dot', style: n.guest ? `border:1px solid ${C.guest}` : `background:${colourOf(n)}` });
const goTo = (key, label) => h('button', {
  class: 'lk' + (seen.has(key) ? ' seen' : ''), type: 'button', title: byKey.get(key)?.site.url,
  onclick: () => select(byKey.get(key), { push: true, from: selected })
}, label || nameOf(byKey.get(key).site));
// One line of a webgraph.txt: [Name](address): why
const line = (glyph, cls, key, why, tag) => h('div', { class: 'ln ' + cls },
  h('span', { class: 'g' }, glyph),
  h('span', {}, h('span', { class: 'g' }, '['), goTo(key), h('span', { class: 'g' }, `](${hostOf(byKey.get(key).site.url)})`),
    why ? h('span', { class: 'why' }, ': ' + why) : null, tag ? h('span', { class: 'tag' }, '  ' + tag) : null));
const walkButton = (label, keyName, fn) => h('button', { class: 'btn', type: 'button', onclick: fn, 'aria-keyshortcuts': keyName }, label, h('kbd', {}, keyName));

function renderSite() {
  const n = selected, site = n.site, key = n.key;
  const host = hostOf(site.url);
  const parts = [
    h('div', { class: 'pv none', id: 'pv' }),
    h('p', { class: 'host', id: 'p-host' }, dot(n), h('span', {}, host)),
    h('h2', { class: 'title wide', id: 'p-title' }, nameOf(site)),
    h('p', { class: 'desc', id: 'p-desc' }, site.about || ''),
    mode === 'live' ? h('p', { class: 'wait', id: 'p-wait' }, 'Reading the preview…') : null,
    h('div', { class: 'acts' },
      h('a', { class: 'btn go', href: site.url, target: '_blank', rel: 'noopener nofollow', 'aria-label': `Visit ${host} (opens in a new tab)` }, 'visit site'))
  ];

  if (n.guest) {
    parts.push(
      h('div', { class: 'walk' }, walkButton('back', 'b', back), walkButton('random', 'r', randomStart)),
      h('p', { class: 'facts' }, h('span', {}, 'no webgraph.txt yet'), h('span', {}, `listed by ${site.by.length}`)),
      h('div', { class: 'file' },
        h('div', { class: 'path' }, h('span', {}, `${host}/webgraph.txt`), h('span', {}, 'not found')),
        h('div', { class: 'lines' }, site.by.map(b => line('<-', '', b.key, b.why)))));
  } else {
    const mutual = A.mutual.get(key).size;
    const oneWay = site.links.length - [...outOf(key)].filter(k => A.isMutual(key, k)).length;
    const listedBy = [...A.incoming.get(key)].filter(k => !A.isMutual(key, k));
    const hood = n.hood != null ? A.hoods[n.hood] : null;
    parts.push(
      h('div', { class: 'walk' }, walkButton('nearby', 'n', () => walk('nearby')), walkButton('further', 'f', () => walk('further')), walkButton('back', 'b', back)),
      h('p', { class: 'facts' },
        h('span', {}, hood ? h('span', { class: 'sw', style: `background:${colourOf(n)}` }) : null, hood ? `neighbourhood of ${hood.length}` : 'no neighbourhood yet'),
        h('span', {}, `${mutual} mutual`), h('span', {}, `${oneWay} one-way`), h('span', {}, `listed by ${A.incoming.get(key).size}`)),
      h('div', { class: 'file' },
        h('div', { class: 'path' }, h('span', {}, `${host}/webgraph.txt`), h('span', {}, plural(site.links.length, 'link'))),
        h('div', { class: 'lines' },
          h('div', { class: 'ln' }, h('span', { class: 'g' }, '#'), h('span', {}, nameOf(site))),
          site.about ? h('div', { class: 'ln' }, h('span', { class: 'g' }, '>'), h('span', { class: 'why' }, site.about)) : null,
          site.links.filter(l => byKey.has(l.key)).map(l => {
            const m = A.isMutual(key, l.key);
            return line(m ? '<>' : '->', m ? 'm' : '', l.key, l.why, guests.has(l.key) ? 'no webgraph.txt yet' : '');
          }))),
      listedBy.length ? h('p', { class: 'sub' }, 'Also listed by') : null,
      listedBy.length ? h('div', { class: 'file' }, h('div', { class: 'lines' }, listedBy.map(k => line('<-', '', k)))) : null);
  }
  $('panel-body').replaceChildren(...parts.filter(Boolean));
  panel.scrollTop = 0;
  previewOf(key, true).then(p => { if (selected === n && panelMode === 'site') fillPreview(n, p); });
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
}

// ---- adding a site ------------------------------------------------------------------------------
$('add-open').addEventListener('click', () => {
  $('panel-body').replaceChildren($('add-template').content.cloneNode(true));
  panel.scrollTop = 0;
  openPanel('add');
  $('add').addEventListener('submit', addSite);
  $('url').addEventListener('input', () => { if ($('add-msg').classList.contains('bad')) { $('add-msg').textContent = ''; $('add-msg').className = 'msg'; } });
  setTimeout(() => $('url')?.focus({ preventScroll: true }), 350);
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
    graph = { ...graph, sites: [...graph.sites.filter(s => !fresh.has(s.key)), ...fresh.values()] };
    if (mode !== 'live') { mode = 'live'; $('note').hidden = true; }
    build();
    const n = data.site.links.length;
    toast(`${data.isNew ? 'Added' : 'Refreshed'} ${data.site.key}: ${plural(n, 'link')}, ${data.mutual} mutual.`);
    // The shared copy of the graph is cached for a few minutes, so whoever just added a site reads a fresh one for a while.
    try { localStorage.setItem('webgraphs-fresh-until', String(Date.now() + 15 * 60 * 1000)); } catch {}
    setTimeout(() => select(byKey.get(data.site.key), { push: true }), reduce ? 0 : 500);
  } catch (error) {
    msg.className = 'msg bad';
    msg.textContent = error.message.includes('fetch') ? 'Couldn’t reach the explorer’s server.' : error.message;
    go.disabled = false;
  }
}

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
  return Boolean(n);
}
$('find').addEventListener('change', e => { if (find(e.target.value)) { e.target.value = ''; e.target.blur(); } });

document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const typing = e.target.closest?.('input, textarea');
  if (e.key === 'Escape') {
    if (typing) { e.target.blur(); return; }
    if (panelMode === 'add') { $('panel-x').click(); return; }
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

async function load() {
  const note = $('note');
  let res = null, fresh = false;
  try { fresh = Date.now() < Number(localStorage.getItem('webgraphs-fresh-until') || 0); } catch {}
  try { res = await fetch(fresh ? '/api/graph?fresh=' + Date.now() : '/api/graph'); } catch {}
  if (res && res.ok) {
    graph = await res.json();
    if (!graph.sites.length) {
      note.textContent = 'The map is empty so far. Add the first site with “+ add your site”.';
      note.hidden = false;
    }
  } else if (!res || res.status === 404) {
    // No server here (a local file or a static preview): show made-up example sites instead.
    graph = await (await fetch('/assets/demo-graph.json')).json();
    mode = 'demo';
  } else {
    note.textContent = 'The explorer’s server isn’t answering properly yet. If you run this site, check its function logs on Vercel.';
    note.hidden = false;
  }
  build();
  const wanted = new URLSearchParams(location.search).get('site');
  if (wanted && byKey.has(wanted)) setTimeout(() => select(byKey.get(wanted)), reduce ? 0 : 900);
  else setTimeout(fit, reduce ? 0 : 1400);
}
load();
