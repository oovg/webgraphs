// The explorer: a pannable map of the whole graph, a panel for one site, a walk, and the add form.
import { analyse, pickWeighted } from './webgraph.js';

const d3 = window.d3;
const HOODS = ['#ff6a1a', '#86d100', '#ff3fb4', '#19c8ff', '#ffc400', '#a46bff', '#2fe3a0', '#ff8080', '#7aa2ff', '#d4e600'];
const PLAIN = '#c9cee0';
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = id => document.getElementById(id);

let graph = { generated: null, sites: [] };
let A = analyse([]);
let nodes = [], edges = [], byKey = new Map();
let selected = null, hovered = null, dragging = null, trail = [];
let guests = new Map();
let mode = 'live';
let transform = d3.zoomIdentity;
let W = 0, H = 0, dpr = 1;

const canvas = $('map');
const ctx = canvas.getContext('2d');
const colourOf = key => (A.hood.has(key) ? HOODS[A.hood.get(key) % HOODS.length] : PLAIN);
const nameOf = site => site.name || site.key;
const NONE = new Set();
const outOf = key => A.out.get(key) || NONE;
const intoOf = key => A.incoming.get(key) || new Set((guests.get(key)?.by || []).map(b => b.key));
const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;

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

// ---- glossy orbs, drawn once per colour and size --------------------------------
const sprites = new Map();
const mix = (a, b, t) => {
  const p = x => [1, 3, 5].map(i => parseInt(x.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
};
function sprite(colour, r) {
  const id = colour + Math.round(r * 2);
  if (sprites.has(id)) return sprites.get(id);
  const scale = dpr * 2, size = Math.ceil(r * 2 + 2);
  const c = document.createElement('canvas');
  c.width = c.height = Math.ceil(size * scale);
  const g = c.getContext('2d');
  g.scale(scale, scale);
  const m = size / 2;
  const grad = g.createRadialGradient(m - r * 0.35, m - r * 0.4, r * 0.08, m, m, r);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.3, mix(colour, '#ffffff', 0.5));
  grad.addColorStop(0.72, colour);
  grad.addColorStop(1, mix(colour, '#000000', 0.38));
  g.fillStyle = grad;
  g.beginPath();
  g.arc(m, m, r, 0, Math.PI * 2);
  g.fill();
  const s = { c, size };
  sprites.set(id, s);
  return s;
}

// ---- the simulation -------------------------------------------------------------------
// Mutual links are short and strong, so neighbourhoods hold together; one-way links are long
// and loose, so they stretch between neighbourhoods as bridges. Sites without a file of their
// own sit close to the sites that list them.

// Pulls each site gently toward the middle of its neighbourhood.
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
    .distance(l => (l.mutual ? 40 : l.guest ? 30 : 170))
    .strength(l => (l.mutual ? 0.7 : l.guest ? 0.5 : 0.02)))
  .force('charge', d3.forceManyBody().strength(d => (d.guest ? -35 : -220)).distanceMax(800))
  .force('collide', d3.forceCollide(d => d.r + 6).strength(0.9))
  .force('hoods', clusters(0.12))
  .force('x', d3.forceX(0).strength(0.04))
  .force('y', d3.forceY(0).strength(0.04))
  .on('tick', draw);

function build() {
  A = analyse(graph.sites);
  const old = new Map(nodes.map(n => [n.key, n]));

  // Every link is shown. Sites without a webgraph.txt of their own are known only
  // from the lists that name them: they're drawn as hollow dots and can't link back.
  guests = new Map();
  for (const site of graph.sites) for (const link of site.links) {
    if (A.byKey.has(link.key)) continue;
    if (!guests.has(link.key)) guests.set(link.key, { key: link.key, url: link.url, name: link.name, guest: true, links: [], by: [] });
    guests.get(link.key).by.push({ key: site.key, why: link.why });
  }

  const made = new Map();
  const place = (site, r, nearKeys) => {
    const n = old.get(site.key) || { key: site.key };
    n.site = site;
    n.guest = Boolean(site.guest);
    n.hood = A.hood.has(site.key) ? A.hood.get(site.key) : null;
    n.r = r;
    if (n.x == null) {
      const near = nearKeys.map(k => made.get(k) || old.get(k)).find(m => m && m.x != null);
      if (near) { n.x = near.x + (Math.random() - 0.5) * 40; n.y = near.y + (Math.random() - 0.5) * 40; }
    }
    made.set(site.key, n);
    return n;
  };
  for (const site of graph.sites) place(site, 6 + Math.sqrt(A.mutual.get(site.key).size + A.incoming.get(site.key).size) * 2.4, [...A.out.get(site.key)]);
  for (const g of guests.values()) place(g, 3.5 + Math.sqrt(g.by.length) * 1.6, g.by.map(b => b.key));
  nodes = [...made.values()];
  byKey = made;

  edges = [];
  for (const site of graph.sites) for (const link of site.links) {
    const mutual = A.isMutual(site.key, link.key);
    if (mutual && site.key > link.key) continue;
    edges.push({ source: site.key, target: link.key, mutual, guest: guests.has(link.key) });
  }
  sim.nodes(nodes);
  sim.force('link').links(edges);
  if (reduce) { sim.stop(); for (let i = 0; i < 300; i++) sim.tick(); draw(); }
  else sim.alpha(old.size ? 0.5 : 1).restart();

  $('sites').replaceChildren(...nodes.map(n => h('option', { value: n.key }, nameOf(n.site))));
  const ago = graph.generated ? Math.max(0, Math.round((Date.now() - Date.parse(graph.generated)) / 3600000)) : null;
  const pairs = edges.filter(e => e.mutual).length;
  if (mode === 'live' && nodes.length) $('note').hidden = true;
  $('stats').textContent = (mode === 'demo' ? 'Example data · ' : '')
    + [plural(graph.sites.length, 'site') + ' on the webgraph', guests.size ? `${guests.size} more they link to` : null,
      plural(pairs, 'mutual link'), plural(A.hoods.length, 'neighbourhood')].filter(Boolean).join(' · ')
    + (mode === 'live' && ago != null ? ` · crawled ${ago < 1 ? 'within the hour' : ago + ' h ago'}` : '');
}

// ---- drawing --------------------------------------------------------------------------
function resize() {
  const rect = canvas.getBoundingClientRect();
  const nextDpr = Math.min(2, window.devicePixelRatio || 1);
  if (nextDpr !== dpr) sprites.clear();
  dpr = nextDpr;
  const first = !W;
  W = rect.width; H = rect.height;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  if (first) d3.select(canvas).call(zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2));
  draw();
}

function draw() {
  if (!W) return;
  const k = transform.k;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.translate(transform.x, transform.y);
  ctx.scale(k, k);
  // Whatever the pointer is over lights up, otherwise the selected site: its links and neighbours.
  const lead = hovered || selected;
  const focus = lead ? new Set([lead.key, ...outOf(lead.key), ...intoOf(lead.key)]) : null;

  for (const e of edges) {
    const a = e.source, b = e.target;
    if (a.x == null || b.x == null) continue;
    const lit = lead && (a === lead || b === lead);
    ctx.globalAlpha = lead ? (lit ? 1 : 0.1) : e.mutual ? 0.55 : 0.32;
    ctx.strokeStyle = lit && e.mutual ? '#ff8a45' : '#ffffff';
    ctx.lineWidth = (e.mutual ? (lit ? 3.5 : 2) : lit ? 1.8 : 1.1) / Math.sqrt(k);
    ctx.setLineDash(e.mutual ? [] : [5 / k, 4 / k]);
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
    const x2 = b.x - ux * (b.r + 3), y2 = b.y - uy * (b.r + 3);
    ctx.beginPath();
    ctx.moveTo(a.x + ux * a.r, a.y + uy * a.r);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    if (!e.mutual) {
      const s = 6 / Math.sqrt(k);
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - ux * s - uy * s * 0.6, y2 - uy * s + ux * s * 0.6);
      ctx.lineTo(x2 - ux * s + uy * s * 0.6, y2 - uy * s - ux * s * 0.6);
      ctx.fill();
    }
  }
  ctx.setLineDash([]);

  for (const n of nodes) {
    if (n.x == null) continue;
    ctx.globalAlpha = focus && !focus.has(n.key) ? 0.25 : 1;
    if (n.guest) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5 / Math.sqrt(k);
      ctx.stroke();
      continue;
    }
    const s = sprite(colourOf(n.key), n.r);
    ctx.drawImage(s.c, n.x - s.size / 2, n.y - s.size / 2, s.size, s.size);
  }
  if (hovered && hovered !== selected) {
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 / k;
    ctx.beginPath();
    ctx.arc(hovered.x, hovered.y, hovered.r + 5 / k, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (selected) {
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#ff5c0a';
    ctx.lineWidth = 3.5 / k;
    ctx.beginPath();
    ctx.arc(selected.x, selected.y, selected.r + 6 / k, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.globalAlpha = 1;
  ctx.font = `${13 / k}px "Trebuchet MS", "Lucida Grande", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 4 / k;
  ctx.strokeStyle = '#1a25d6';
  ctx.fillStyle = '#ffffff';
  // Labels: the selected site and its neighbours first, then the biggest sites, skipping any that would overlap.
  const order = nodes.filter(n => n.x != null).sort((a, b) => rank(b, focus) - rank(a, focus) || b.r - a.r);
  const placed = [];
  for (const n of order) {
    if (focus && !focus.has(n.key) && n !== hovered) continue;
    if (!focus && n.guest && k < 2 && n !== hovered) continue;
    const label = nameOf(n.site);
    const w = ctx.measureText(label).width, lh = 16 / k;
    const box = [n.x - w / 2 - 2 / k, n.y + n.r + 3 / k, n.x + w / 2 + 2 / k, n.y + n.r + 3 / k + lh];
    if (placed.some(p => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue;
    placed.push(box);
    ctx.strokeText(label, n.x, n.y + n.r + 4 / k);
    ctx.fillText(label, n.x, n.y + n.r + 4 / k);
  }
}
const rank = (n, focus) => (n === selected ? 4 : n === hovered ? 3 : focus && focus.has(n.key) ? 2 : n.guest ? 0 : 1);

// ---- pan, zoom, drag, pick ---------------------------------------------------------------
// Dragging a site moves it, and the graph reacts and settles when it's let go.
// Dragging open space pans the map. A click without a drag selects, or resets on open space.
const zoom = d3.zoom().scaleExtent([0.15, 6]).on('zoom', e => { transform = e.transform; draw(); });

function nodeAtPoint(px, py) {
  const [x, y] = transform.invert([px, py]);
  let best = null, bestD = Infinity;
  for (const n of nodes) {
    if (n.x == null) continue;
    const d = Math.hypot(n.x - x, n.y - y);
    if (d < n.r + 8 / transform.k && d < bestD) { best = n; bestD = d; }
  }
  return best;
}
function nodeAt(event) {
  const rect = canvas.getBoundingClientRect();
  return nodeAtPoint(event.clientX - rect.left, event.clientY - rect.top);
}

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
    if (reduce) { n.x = n.fx; n.y = n.fy; draw(); }
  })
  .on('end', event => {
    const n = event.subject.n;
    n.fx = n.fy = null;
    dragging = null;
    canvas.classList.remove('dragging');
    if (!reduce) sim.alphaTarget(0);
    draw();
  });
// The drag goes on first, so grabbing a site doesn't also pan the map.
d3.select(canvas).call(drag).call(zoom).on('dblclick.zoom', null);

canvas.addEventListener('click', e => { const n = nodeAt(e); if (n) select(n, { push: true }); else reset(); });
canvas.addEventListener('pointermove', e => {
  if (dragging) return;
  const n = nodeAt(e);
  if (n !== hovered) { hovered = n; canvas.classList.toggle('point', Boolean(n)); draw(); }
});
canvas.addEventListener('pointerleave', () => {
  if (dragging || !hovered) return;
  hovered = null;
  canvas.classList.remove('point');
  draw();
});

const glide = (sel, fn) => (reduce ? fn(sel) : fn(sel.transition().duration(650)));
$('zoom-in').addEventListener('click', () => glide(d3.select(canvas), s => s.call(zoom.scaleBy, 1.5)));
$('zoom-out').addEventListener('click', () => glide(d3.select(canvas), s => s.call(zoom.scaleBy, 1 / 1.5)));
$('zoom-fit').addEventListener('click', fit);

function fit() {
  if (!nodes.length) return;
  const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.min(3, 0.85 / Math.max((x1 - x0 + 80) / W, (y1 - y0 + 120) / H));
  const t = d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  glide(d3.select(canvas), s => s.call(zoom.transform, t));
}
// The open preview card, in map coordinates, and the middle of the space it leaves free.
function cardBox() {
  const card = $('card');
  if (card.hidden) return null;
  const c = card.getBoundingClientRect(), m = canvas.getBoundingClientRect();
  return { left: c.left - m.left, top: c.top - m.top, right: c.right - m.left, bottom: c.bottom - m.top, wide: c.width > W * 0.7 };
}
function freeCentre(box) {
  let cx = W / 2, cy = H / 2;
  if (box && box.wide && cy > box.top - 30) {
    // On phones the card runs along the bottom: aim between the search bar and the card.
    const hud = document.querySelector('.hud').getBoundingClientRect().bottom - canvas.getBoundingClientRect().top;
    cy = box.top - hud > 80 ? (hud + box.top) / 2 : Math.max(40, box.top / 2);
  } else if (box && !box.wide && cx > box.left - 30) cx = Math.max(40, box.left / 2);
  return [cx, cy];
}
function centreOn(n) {
  const [sx, sy] = transform.apply([n.x, n.y]);
  const box = cardBox();
  const underCard = box && sx > box.left - 16 && sx < box.right + 16 && sy > box.top - 16 && sy < box.bottom + 16;
  const offScreen = W > 0 && (sx < 40 || sx > W - 40 || sy < 70 || sy > H - 70);
  const [cx, cy] = freeCentre(box);
  if (offScreen || underCard || transform.k < 0.8) glide(d3.select(canvas), s => s.call(zoom.transform, d3.zoomIdentity.translate(cx, cy).scale(Math.max(transform.k, 1.2)).translate(-n.x, -n.y)));
}

// ---- one site ---------------------------------------------------------------------------
function select(n, { push = false, said = '' } = {}) {
  if (push && selected && selected !== n) trail.push(selected.key);
  if (trail.length > 50) trail.shift();
  selected = n;
  history.replaceState(null, '', n ? '?site=' + encodeURIComponent(n.key) : location.pathname);
  renderSite(said);
  if (n) { showCard(n); centreOn(n); } else hideCard();
  draw();
}

function walk(kind) {
  if (!selected) return;
  const here = selected.key, last = trail[trail.length - 1];
  const options = [...outOf(here)].filter(k => byKey.has(k) && (kind === 'nearby' ? A.isMutual(here, k) : !A.isMutual(here, k)));
  if (!options.length) {
    $('said').textContent = kind === 'nearby' ? 'No mutual links from here yet. Try Further.' : 'Every link from here is mutual. Try Nearby.';
    return;
  }
  const fresh = options.filter(k => k !== last);
  const to = pickWeighted(fresh.length ? fresh : options, k => A.weight(here, k));
  const why = selected.site.links.find(l => l.key === to)?.why;
  const from = nameOf(selected.site);
  select(byKey.get(to), { push: true, said: why ? `${from} says: “${why}”` : `${kind === 'nearby' ? 'Nearby' : 'Further'} from ${from}.` });
}

function renderSite(said) {
  const box = $('site');
  const fill = (...parts) => box.replaceChildren(...parts.flat().filter(x => x != null && x !== false));
  if (!selected) {
    fill(
      h('h2', {}, 'Explore the webgraph'),
      h('p', { class: 'about' }, 'Each orb is a site that publishes a webgraph.txt, and each hollow dot is a site they link to that doesn’t have one yet. Solid lines are mutual links and dashed lines are one-way. Colours are neighbourhoods: groups of sites that list each other. Click any of them for a preview.'),
      mode === 'demo' ? h('p', { class: 'fine' }, 'These are made-up example sites. The live graph shows here once the site is deployed.') : null,
      h('div', { class: 'walk' }, nodes.length ? h('button', { class: 'btn', type: 'button', onclick: randomStart }, 'Start somewhere random') : null)
    );
    return;
  }
  const site = selected.site, key = site.key;
  const goTo = k => h('button', { class: 'lk', type: 'button', onclick: () => select(byKey.get(k), { push: true }) }, nameOf(byKey.get(k).site));
  const address = h('a', { class: 'url', href: site.url, target: '_blank', rel: 'noopener nofollow' }, site.url.replace(/^https?:\/\//, '').replace(/\/$/, '') + ' ↗');

  if (selected.guest) {
    fill(
      h('h2', {}, nameOf(site)),
      address,
      h('p', { class: 'about' }, 'This site doesn’t publish a webgraph.txt, so all the webgraph knows is who lists it and why. It can’t link back yet, so the walk stops here.'),
      h('p', { class: 'facts' }, `Listed by ${site.by.length}`),
      h('div', { class: 'walk' }, h('button', { class: 'btn', type: 'button', onclick: back }, 'Back')),
      h('p', { class: 'said', id: 'said' }, said),
      h('h3', {}, 'Listed by'),
      h('ul', { class: 'links' }, site.by.map(b => h('li', {}, h('span', { class: 'g' }, '←'), goTo(b.key), b.why ? h('span', { class: 'why' }, b.why) : null)))
    );
    return;
  }

  const mutual = [...A.mutual.get(key)];
  const oneWay = site.links.filter(l => !A.isMutual(key, l.key));
  const listedBy = [...A.incoming.get(key)].filter(k => !A.isMutual(key, k));
  const hood = A.hood.has(key) ? A.hoods[A.hood.get(key)] : null;

  fill(
    h('h2', {}, nameOf(site)),
    address,
    site.about ? h('p', { class: 'about' }, site.about) : null,
    h('p', { class: 'facts' },
      hood ? h('span', { class: 'swatch', style: `background:${colourOf(key)}` }) : null,
      [hood ? `In a neighbourhood of ${hood.length}` : 'Not in a neighbourhood yet',
        `${mutual.length} mutual`, `${oneWay.length} one-way`, `listed by ${A.incoming.get(key).size}`].join(' · ')),
    h('div', { class: 'walk' },
      h('button', { class: 'btn go', type: 'button', onclick: () => walk('nearby') }, 'Nearby'),
      h('button', { class: 'btn', type: 'button', onclick: () => walk('further') }, 'Further'),
      h('button', { class: 'btn', type: 'button', onclick: back }, 'Back')),
    h('p', { class: 'said', id: 'said' }, said),
    h('h3', {}, 'Its list'),
    h('ul', { class: 'links' }, site.links.map(l => {
      const m = A.isMutual(key, l.key), g = guests.has(l.key);
      return h('li', { class: m ? 'm' : '' },
        h('span', { class: 'g', title: m ? 'Mutual' : 'One-way' }, m ? '⇄' : '→'),
        h('span', {}, goTo(l.key), g ? h('span', { class: 'tag' }, ' no webgraph.txt yet') : null),
        l.why ? h('span', { class: 'why' }, l.why) : null);
    })),
    listedBy.length ? h('h3', {}, 'Also listed by') : null,
    listedBy.length ? h('ul', { class: 'links' }, listedBy.map(k => h('li', {}, h('span', { class: 'g' }, '←'), goTo(k)))) : null
  );
}

// ---- the preview card ------------------------------------------------------------------------
// Clicking a site shows what its own page says about itself: title, description, picture and icon.
// The explorer's server reads the page (only for sites on the map); the picture loads straight
// from the site, without telling it which page the visitor came from.
const previews = new Map();
let carded = null;
const hostOf = url => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

function previewOf(key) {
  if (mode !== 'live') return Promise.resolve(null);
  if (!previews.has(key)) {
    const forget = () => { previews.delete(key); return null; };
    previews.set(key, fetch('/api/preview?key=' + encodeURIComponent(key))
      .then(r => (r.status === 429 || r.status >= 500 ? forget() : r.json().catch(forget)))
      .then(d => (d && d.ok ? d : null))
      .catch(forget));
  }
  return previews.get(key);
}

function showCard(n) {
  carded = n;
  renderCard(n, undefined);
  previewOf(n.key).then(p => {
    if (carded !== n) return;
    renderCard(n, p);
    if (n === selected) centreOn(n);   // the card may have grown over the site
  });
}
function hideCard() {
  carded = null;
  $('card').hidden = true;
}
const dot = n => h('span', { class: n.guest ? 'card-dot hollow' : 'card-dot', style: n.guest ? null : `background:${colourOf(n.key)}` });

function renderCard(n, p) {
  const site = n.site, loading = p === undefined && mode === 'live';
  const title = p?.title || nameOf(site);
  const text = p?.description || site.about || '';
  const host = hostOf(site.url);
  const picture = p?.image
    ? h('div', { class: 'card-pic' }, h('img', {
      referrerpolicy: 'no-referrer', decoding: 'async', alt: p.imageAlt || '',
      onload: e => e.target.parentNode?.classList.add('in'),
      onerror: e => e.target.parentNode?.remove(),
      src: p.image
    }))
    : null;
  const icon = p?.icon
    ? h('img', { class: 'card-icon', referrerpolicy: 'no-referrer', alt: '', width: 16, height: 16, onerror: e => e.target.replaceWith(dot(n)), src: p.icon })
    : dot(n);
  $('card').replaceChildren(...[
    h('button', { class: 'card-x', type: 'button', 'aria-label': 'Close preview', onclick: hideCard }, '×'),
    picture,
    h('div', { class: 'card-body' },
      h('p', { class: 'card-host' }, icon, h('span', {}, p?.siteName && p.siteName !== title ? `${p.siteName} · ${host}` : host)),
      h('h2', {}, title),
      text ? h('p', { class: 'card-text' }, text) : null,
      loading ? h('p', { class: 'card-wait' }, 'Loading the preview…') : null,
      h('div', { class: 'card-do' },
        h('a', { class: 'btn go', href: site.url, target: '_blank', rel: 'noopener nofollow' }, 'Visit site ↗'),
        h('button', { class: 'btn card-more', type: 'button', onclick: () => $('site').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }) }, 'Details ↓')))
  ].filter(Boolean));
  $('card').hidden = false;
}
// Escape closes the card first, then clears the selection.
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.target.closest?.('input')) return;
  if (!$('card').hidden) hideCard();
  else if (selected) reset();
});

// Clicking open space clears everything clicked so far, and leaves the view where it is.
function reset() {
  trail = [];
  select(null);
}

function back() {
  const k = trail.pop();
  if (k && byKey.has(k)) select(byKey.get(k), { said: 'Back again.' });
  else $('said').textContent = 'This is where you started.';
}
function randomStart() {
  const sites = nodes.filter(n => !n.guest);
  if (sites.length) select(sites[Math.floor(Math.random() * sites.length)], { push: true });
}

$('find').addEventListener('change', e => {
  const q = e.target.value.trim().toLowerCase();
  const n = byKey.get(q) || nodes.find(x => nameOf(x.site).toLowerCase() === q) || nodes.find(x => x.key.includes(q));
  if (n) { select(n, { push: true }); e.target.value = ''; }
});
$('random').addEventListener('click', randomStart);

// ---- adding a site ------------------------------------------------------------------------
$('add').addEventListener('submit', async e => {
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
    msg.className = 'msg good';
    msg.textContent = `${data.isNew ? 'Added' : 'Refreshed'} ${data.site.key}: ${n} link${n === 1 ? '' : 's'}, ${data.mutual} mutual.`;
    input.value = '';
    // The shared copy of the graph is cached for a few minutes, so whoever just added a site reads a fresh one for a while.
    try { localStorage.setItem('webgraphs-fresh-until', String(Date.now() + 15 * 60 * 1000)); } catch {}
    setTimeout(() => select(byKey.get(data.site.key), { push: true }), reduce ? 0 : 400);
  } catch (error) {
    msg.className = 'msg bad';
    msg.textContent = error.message.includes('fetch') ? 'Couldn’t reach the explorer’s server.' : error.message;
  } finally {
    go.disabled = false;
  }
});
$('url').addEventListener('input', () => { if ($('add-msg').classList.contains('bad')) { $('add-msg').textContent = ''; $('add-msg').className = 'msg'; } });

// ---- start ----------------------------------------------------------------------------------
new ResizeObserver(resize).observe(canvas);

async function load() {
  const note = $('note');
  let res = null, fresh = false;
  try { fresh = Date.now() < Number(localStorage.getItem('webgraphs-fresh-until') || 0); } catch {}
  try { res = await fetch(fresh ? '/api/graph?fresh=' + Date.now() : '/api/graph'); } catch {}
  if (res && res.ok) {
    graph = await res.json();
    if (!graph.sites.length) {
      note.className = 'note';
      note.textContent = 'The map is empty so far. Add the first site with the form.';
      note.hidden = false;
    }
  } else if (!res || res.status === 404) {
    // No server here (a local file or a static preview): show made-up example sites instead.
    graph = await (await fetch('/assets/demo-graph.json')).json();
    mode = 'demo';
  } else {
    note.className = 'note';
    note.textContent = 'The explorer’s server isn’t answering properly yet. If you run this site, check its function logs on Vercel.';
    note.hidden = false;
  }
  build();
  renderSite('');
  const wanted = new URLSearchParams(location.search).get('site');
  if (wanted && byKey.has(wanted)) setTimeout(() => select(byKey.get(wanted)), reduce ? 0 : 900);
  else setTimeout(fit, reduce ? 0 : 1400);
}
load();
