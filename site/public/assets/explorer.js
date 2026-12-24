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
let selected = null, hovered = null, trail = [];
let mode = 'live';
let transform = d3.zoomIdentity;
let W = 0, H = 0, dpr = 1;

const canvas = $('map');
const ctx = canvas.getContext('2d');
const colourOf = key => (A.hood.has(key) ? HOODS[A.hood.get(key) % HOODS.length] : PLAIN);
const nameOf = site => site.name || site.key;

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
const sim = d3.forceSimulation()
  .force('link', d3.forceLink().id(d => d.key).distance(l => (l.mutual ? 46 : 130)).strength(l => (l.mutual ? 0.5 : 0.03)))
  .force('charge', d3.forceManyBody().strength(-150).distanceMax(700))
  .force('collide', d3.forceCollide(d => d.r + 7))
  .force('x', d3.forceX(0).strength(0.035))
  .force('y', d3.forceY(0).strength(0.035))
  .on('tick', draw);

function build() {
  A = analyse(graph.sites);
  const old = new Map(nodes.map(n => [n.key, n]));
  nodes = graph.sites.map(site => {
    const n = old.get(site.key) || { key: site.key };
    n.site = site;
    n.r = 6 + Math.sqrt(A.mutual.get(site.key).size + A.incoming.get(site.key).size) * 2.4;
    if (n.x == null) {
      const near = [...A.out.get(site.key)].map(k => old.get(k)).find(Boolean);
      if (near) { n.x = near.x + (Math.random() - 0.5) * 40; n.y = near.y + (Math.random() - 0.5) * 40; }
    }
    return n;
  });
  byKey = new Map(nodes.map(n => [n.key, n]));
  edges = [];
  for (const site of graph.sites) for (const link of site.links) {
    if (!byKey.has(link.key)) continue;
    const mutual = A.isMutual(site.key, link.key);
    if (mutual && site.key > link.key) continue;
    edges.push({ source: site.key, target: link.key, mutual });
  }
  sim.nodes(nodes);
  sim.force('link').links(edges);
  if (reduce) { sim.stop(); for (let i = 0; i < 300; i++) sim.tick(); draw(); }
  else sim.alpha(old.size ? 0.5 : 1).restart();

  $('sites').replaceChildren(...graph.sites.map(s => h('option', { value: s.key }, nameOf(s))));
  const ago = graph.generated ? Math.max(0, Math.round((Date.now() - Date.parse(graph.generated)) / 3600000)) : null;
  const pairs = edges.filter(e => e.mutual).length;
  if (mode === 'live' && nodes.length) $('note').hidden = true;
  $('stats').textContent = (mode === 'demo' ? 'Example data · ' : '') + `${nodes.length} site${nodes.length === 1 ? '' : 's'} · ${pairs} mutual link${pairs === 1 ? '' : 's'} · ${A.hoods.length} neighbourhood${A.hoods.length === 1 ? '' : 's'}`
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
  const focus = selected ? new Set([selected.key, ...A.out.get(selected.key), ...A.incoming.get(selected.key)]) : null;

  for (const e of edges) {
    const a = e.source, b = e.target;
    if (a.x == null || b.x == null) continue;
    const lit = selected && (a === selected || b === selected);
    ctx.globalAlpha = selected ? (lit ? 1 : 0.1) : e.mutual ? 0.55 : 0.32;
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
    const s = sprite(colourOf(n.key), n.r);
    ctx.drawImage(s.c, n.x - s.size / 2, n.y - s.size / 2, s.size, s.size);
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
    const label = nameOf(n.site);
    const w = ctx.measureText(label).width, lh = 16 / k;
    const box = [n.x - w / 2 - 2 / k, n.y + n.r + 3 / k, n.x + w / 2 + 2 / k, n.y + n.r + 3 / k + lh];
    if (placed.some(p => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue;
    placed.push(box);
    ctx.strokeText(label, n.x, n.y + n.r + 4 / k);
    ctx.fillText(label, n.x, n.y + n.r + 4 / k);
  }
}
const rank = (n, focus) => (n === selected ? 3 : n === hovered ? 2 : focus && focus.has(n.key) ? 1 : 0);

// ---- pan, zoom, pick ------------------------------------------------------------------
const zoom = d3.zoom().scaleExtent([0.15, 6]).on('zoom', e => { transform = e.transform; draw(); });
d3.select(canvas).call(zoom).on('dblclick.zoom', null);

function nodeAt(event) {
  const rect = canvas.getBoundingClientRect();
  const [x, y] = transform.invert([event.clientX - rect.left, event.clientY - rect.top]);
  let best = null, bestD = Infinity;
  for (const n of nodes) {
    const d = Math.hypot(n.x - x, n.y - y);
    if (d < n.r + 8 / transform.k && d < bestD) { best = n; bestD = d; }
  }
  return best;
}
canvas.addEventListener('click', e => { const n = nodeAt(e); if (n) select(n, { push: true }); });
canvas.addEventListener('pointermove', e => {
  const n = nodeAt(e);
  if (n !== hovered) { hovered = n; canvas.classList.toggle('point', Boolean(n)); draw(); }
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
function centreOn(n) {
  const [sx, sy] = transform.apply([n.x, n.y]);
  const panelCovers = W > 0 && (sx < 40 || sx > W - 40 || sy < 70 || sy > H - 70);
  if (panelCovers || transform.k < 0.8) glide(d3.select(canvas), s => s.call(zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2).scale(Math.max(transform.k, 1.2)).translate(-n.x, -n.y)));
}

// ---- one site ---------------------------------------------------------------------------
function select(n, { push = false, said = '' } = {}) {
  if (push && selected && selected !== n) trail.push(selected.key);
  if (trail.length > 50) trail.shift();
  selected = n;
  history.replaceState(null, '', n ? '?site=' + encodeURIComponent(n.key) : location.pathname);
  renderSite(said);
  if (n) centreOn(n);
  draw();
}

function walk(kind) {
  if (!selected) return;
  const here = selected.key, last = trail[trail.length - 1];
  const options = [...A.out.get(here)].filter(k => byKey.has(k) && (kind === 'nearby' ? A.isMutual(here, k) : !A.isMutual(here, k)));
  if (!options.length) {
    $('said').textContent = kind === 'nearby' ? 'No mutual links from here yet. Try Further.' : 'Every link from here is mutual, or leads off the map. Try Nearby.';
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
      h('p', { class: 'about' }, 'Each orb is a site that publishes a webgraph.txt. Solid lines are mutual links and dashed lines are one-way. Colours are neighbourhoods: groups of sites that list each other.'),
      mode === 'demo' ? h('p', { class: 'fine' }, 'These are made-up example sites. The live graph shows here once the site is deployed.') : null,
      h('div', { class: 'walk' }, nodes.length ? h('button', { class: 'btn', type: 'button', onclick: randomStart }, 'Start somewhere random') : null)
    );
    return;
  }
  const site = selected.site, key = site.key;
  const mutual = [...A.mutual.get(key)].filter(k => byKey.has(k));
  const oneWay = site.links.filter(l => byKey.has(l.key) && !A.isMutual(key, l.key));
  const offMap = site.links.filter(l => !byKey.has(l.key)).length;
  const listedBy = [...A.incoming.get(key)].filter(k => !A.isMutual(key, k));
  const hood = A.hood.has(key) ? A.hoods[A.hood.get(key)] : null;
  const goTo = k => h('button', { class: 'lk', type: 'button', onclick: () => select(byKey.get(k), { push: true }) }, nameOf(byKey.get(k).site));

  fill(
    h('h2', {}, nameOf(site)),
    h('a', { class: 'url', href: site.url, target: '_blank', rel: 'noopener nofollow' }, site.url.replace(/^https?:\/\//, '').replace(/\/$/, '') + ' ↗'),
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
    h('ul', { class: 'links' }, site.links.filter(l => byKey.has(l.key)).map(l => {
      const m = A.isMutual(key, l.key);
      return h('li', { class: m ? 'm' : '' }, h('span', { class: 'g', title: m ? 'Mutual' : 'One-way' }, m ? '⇄' : '→'), goTo(l.key), l.why ? h('span', { class: 'why' }, l.why) : null);
    })),
    offMap ? h('p', { class: 'fine' }, `Also links to ${offMap} site${offMap === 1 ? '' : 's'} that ${offMap === 1 ? "isn't" : "aren't"} in the webgraph yet.`) : null,
    listedBy.length ? h('h3', {}, 'Also listed by') : null,
    listedBy.length ? h('ul', { class: 'links' }, listedBy.map(k => h('li', {}, h('span', { class: 'g' }, '←'), goTo(k)))) : null
  );
}

function back() {
  const k = trail.pop();
  if (k && byKey.has(k)) select(byKey.get(k), { said: 'Back again.' });
  else $('said').textContent = 'This is where you started.';
}
function randomStart() {
  if (nodes.length) select(nodes[Math.floor(Math.random() * nodes.length)], { push: true });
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
  let res = null;
  try { res = await fetch('/api/graph'); } catch {}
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
