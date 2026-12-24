// The playground: a small webgraph with your site in the middle. Your list is a real
// webgraph.txt, read with the same rules the map uses (parseList and analyse from webgraph.js).
import { parseList, analyse } from './webgraph.js';
import { fillCode } from './ui.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const LONE = 'var(--lone)';   // other colours come from about.css, so they follow the theme
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = id => document.getElementById(id);
const url = id => `https://${id}.example/`;
const keyOf = id => `${id}.example`;
const idOf = key => key.replace(/\.example$/, '');

// The sites, where they sit, and what each one says about the others.
const SITES = [
  { id: 'you', name: 'You', x: 300, y: 214, s: 40 },
  { id: 'moss', name: 'Moss', x: 170, y: 100, s: 30, why: 'slow essays I reread', back: 'a new neighbour worth knowing' },
  { id: 'fern', name: 'Fern', x: 432, y: 92, s: 30, why: 'soil notes, slowly', back: 'a kindred garden' },
  { id: 'kiln', name: 'Kiln', x: 520, y: 232, s: 26, why: 'pottery diaries', back: 'good company' },
  { id: 'lantern', name: 'Lantern', x: 468, y: 352, s: 22, guest: true, why: 'a lamp maker’s shop' },
  { id: 'tape', name: 'Tape', x: 96, y: 232, s: 26, why: 'field recordings', back: 'listens closely' },
  { id: 'echo', name: 'Echo', x: 206, y: 346, s: 26, why: 'quiet places, recorded', back: 'a good ear' },
  { id: 'reel', name: 'Reel', x: 72, y: 352, s: 22, why: 'film photography', back: 'worth a detour' }
];
const byId = new Map(SITES.map(s => [s.id, s]));
const LISTS = {
  moss: [['fern', 'the best notes on soil']],
  fern: [['moss', 'essays about slowness'], ['kiln', 'pottery diaries']],
  kiln: [['moss', 'taught me patience']],
  tape: [['echo', 'quiet places, recorded'], ['reel', 'grainy and lovely']],
  echo: [['tape', 'field recordings'], ['reel', 'film photography']],
  reel: [['tape', 'field recordings'], ['echo', 'a good ear']]
};

let mine = [];              // the sites in your list, in order
const backs = new Set();    // the sites that list you back
let at = 'you', walks = 0, fresh = null, A = analyse([]);

const fileText = () => ['# You', '> Your site, with a hand-picked list.', '', ...mine.map(id => `- [${byId.get(id).name}](${url(id)}): ${byId.get(id).why}`)].join('\n');

function records() {
  const you = parseList(fileText(), url('you'));
  const list = [{ key: keyOf('you'), links: you.links }];
  for (const [id, links] of Object.entries(LISTS)) {
    const own = links.map(([to, why]) => ({ key: keyOf(to), why }));
    if (backs.has(id)) own.push({ key: keyOf('you'), why: byId.get(id).back });
    list.push({ key: keyOf(id), links: own });
  }
  return list;
}

// Neighbourhood colours stay put as the graph changes: yours is orange, the other one green.
function colourOf(id) {
  const key = keyOf(id);
  if (!A.hood.has(key)) return LONE;
  const members = A.hoods[A.hood.get(key)];
  if (members.includes(keyOf('you'))) return '#ff6a2b';
  if (members.includes(keyOf('tape'))) return '#21d07a';
  return '#4d5bff';
}

// ---- drawing ------------------------------------------------------------------------------
function el(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v != null) node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}
function clip(a, b, gap) {
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
  const m = Math.max(Math.abs(ux), Math.abs(uy));
  const ta = (a.s / 2 + 3) / m, tb = (b.s / 2 + gap) / m;
  return [a.x + ux * ta, a.y + uy * ta, b.x - ux * tb, b.y - uy * tb];
}

const svg = $('pg');
svg.append(el('defs', {}, el('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto' }, el('path', { d: 'M0 0L10 5L0 10z', class: 'arrow' }))));
const gEdges = el('g'), gSites = el('g'), walker = el('path', { fill: 'none', 'stroke-width': 2, class: 'walker' }), spark = el('rect', { width: 7, height: 7, class: 'spark', opacity: 0 });
svg.append(gEdges, gSites, walker, spark);

const squares = new Map();
for (const site of SITES) {
  const half = site.s / 2;
  const sq = el('rect', { class: 'sq', x: site.x - half, y: site.y - half, width: site.s, height: site.s, fill: site.guest ? 'transparent' : null, style: site.guest ? null : `fill:${LONE}`, 'stroke-width': site.guest ? 1.5 : null });
  const ring = el('rect', { class: 'ring', x: site.x - half - 5, y: site.y - half - 5, width: site.s + 10, height: site.s + 10, fill: 'none', stroke: 'transparent', 'stroke-width': 1 });
  const g = el('g', {
    class: 'site' + (site.guest ? ' guest' : ''), role: 'button', tabindex: '0',
    onclick: () => toggle(site.id),
    onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(site.id); } }
  }, ring, sq, el('text', { x: site.x, y: site.y + half + 21, 'text-anchor': 'middle' }, site.name));
  squares.set(site.id, { g, sq });
  gSites.append(g);
}

function drawGraph() {
  A = analyse(records());
  gEdges.replaceChildren();
  for (const rec of records()) for (const link of rec.links) {
    const a = byId.get(idOf(rec.key)), b = byId.get(idOf(link.key));
    if (!a || !b) continue;
    const mutual = A.isMutual(rec.key, link.key);
    if (mutual && rec.key > link.key) continue;
    const [x1, y1, x2, y2] = clip(a, b, mutual ? 3 : 6);
    gEdges.append(el('line', {
      x1, y1, x2, y2, class: 'edge', 'stroke-width': mutual ? 1.8 : 1.1, opacity: mutual ? 0.95 : 0.6,
      'stroke-dasharray': mutual ? null : '4 4', 'marker-end': mutual ? null : 'url(#arrow)'
    }));
  }
  for (const site of SITES) {
    const { g, sq } = squares.get(site.id);
    if (!site.guest) sq.style.fill = colourOf(site.id);
    if (site.id === 'you') { g.setAttribute('aria-label', 'Your site'); continue; }
    const listed = mine.includes(site.id);
    g.setAttribute('aria-pressed', String(listed));
    g.setAttribute('aria-label', `${site.name}, ${listed ? 'in your list. Press to remove it' : 'not in your list. Press to add it'}`);
  }
  placeWalker();
}

function placeWalker() {
  const s = byId.get(at), o = s.s / 2 + 6, c = 7;
  walker.setAttribute('d', [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
    `M${s.x + sx * o} ${s.y + sy * o - sy * c}L${s.x + sx * o} ${s.y + sy * o}L${s.x + sx * o - sx * c} ${s.y + sy * o}`).join(''));
}

// ---- your webgraph.txt ---------------------------------------------------------------------
const span = (cls, text) => { const s = document.createElement('span'); if (cls) s.className = cls; s.textContent = text; return s; };
function lineEl(glyph, cls, ...parts) {
  const row = document.createElement('div');
  row.className = 'ln ' + cls;
  const body = document.createElement('span');
  body.append(...parts);
  row.append(span('g', glyph), body);
  return row;
}
let typing = 0;
function drawFile() {
  cancelAnimationFrame(typing);
  const box = $('pg-file');
  const rows = [lineEl('#', '', 'You'), lineEl('>', '', span('why', 'Your site, with a hand-picked list.'))];
  for (const id of mine) {
    const site = byId.get(id), mutual = A.isMutual(keyOf('you'), keyOf(id));
    const full = () => [span('g', '['), span('', site.name), span('g', `](${keyOf(id)})`), span('why', ': ' + site.why),
      site.guest ? span('note', 'no webgraph.txt, so it can’t list you back')
        : backs.has(id) ? span('note', 'lists you back')
          : askButton(site)];
    const row = lineEl(mutual ? '<>' : '->', mutual ? 'm' : '', ...full());
    if (id === fresh) {
      row.classList.add('new');
      if (!reduce) typeInto(row, `[${site.name}](${keyOf(id)}): ${site.why}`, full);
    }
    rows.push(row);
  }
  if (!mine.length) rows.push(lineEl('', '', span('caret', '')));
  box.replaceChildren(...rows);
  $('pg-count').textContent = `${mine.length} link${mine.length === 1 ? '' : 's'}`;
  fresh = null;
}
function typeInto(row, text, full) {
  const body = row.lastChild;
  const started = performance.now();
  const step = now => {
    const n = Math.min(text.length, Math.floor((now - started) / 16));
    body.replaceChildren(span('', text.slice(0, n)), span('caret', ''));
    if (n < text.length) typing = requestAnimationFrame(step);
    else body.replaceChildren(...full());
  };
  typing = requestAnimationFrame(step);
}
function askButton(site) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ask';
  b.textContent = '[ask back]';
  b.setAttribute('aria-label', `Ask ${site.name} to list you back`);
  b.addEventListener('click', () => {
    backs.add(site.id);
    say(`${site.name} listed you back: “${site.back}”`);
    update();
  });
  return b;
}

// ---- actions ----------------------------------------------------------------------------------
function toggle(id) {
  if (id === 'you') { say('That’s your site. Click the others to add them to your list.'); return; }
  const site = byId.get(id);
  if (mine.includes(id)) {
    mine = mine.filter(x => x !== id);
    backs.delete(id);
    if (at === id) at = 'you';
    say(`Removed ${site.name} from your list.`);
  } else {
    mine.push(id);
    fresh = id;
    say(site.guest ? `Listed ${site.name}. It has no webgraph.txt, but it still shows up as an outline.` : `Listed ${site.name}. Now ask it to list you back.`);
  }
  update();
}

function walk(kind) {
  const here = keyOf(at);
  const options = [...(A.out.get(here) || [])].filter(k => byId.has(idOf(k)) && !byId.get(idOf(k)).guest && (kind === 'nearby' ? A.isMutual(here, k) : !A.isMutual(here, k)));
  if (!options.length) {
    say(kind === 'nearby'
      ? (at === 'you' && !backs.size ? 'Nearby follows mutual links, and you don’t have any yet. Ask a site you listed to list you back.' : `No mutual links from ${byId.get(at).name}. Try further.`)
      : (at === 'you' && !mine.length ? 'Further follows one-way links. Add a site to your list first.' : `Every link from ${byId.get(at).name} is mutual. Try nearby.`));
    return;
  }
  const to = idOf(options[Math.floor(Math.random() * options.length)]);
  const why = records().find(r => r.key === here).links.find(l => l.key === keyOf(to))?.why;
  const from = byId.get(at);
  at = to;
  walks++;
  fly(from, byId.get(to));
  const said = $('pg-said');
  said.replaceChildren(span('', `${from.name} to `), span('to', byId.get(to).name), why ? span('', `: “${why}”`) : '');
  update();
}

// A spark runs along the link the walk follows.
function fly(a, b) {
  if (reduce) return;
  const started = performance.now();
  const step = now => {
    const p = Math.min(1, (now - started) / 600), t = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    spark.setAttribute('x', a.x + (b.x - a.x) * t - 3.5);
    spark.setAttribute('y', a.y + (b.y - a.y) * t - 3.5);
    spark.setAttribute('opacity', p < 1 ? 1 : 0);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function say(text) { $('pg-said').textContent = text; }

const done = new Set();
function update() {
  drawGraph();
  drawFile();
  const reached = {
    list: mine.length >= 2,
    back: mine.some(id => A.isMutual(keyOf('you'), keyOf(id))),
    hood: A.hood.has(keyOf('you')),
    walk: walks >= 2
  };
  for (const li of $('pg-goals').children) {
    const goal = li.dataset.goal;
    li.classList.toggle('done', reached[goal]);
    if (reached[goal] && !done.has(goal)) {
      done.add(goal);
      if (goal === 'hood') say('You, Moss and Fern all list each other: that’s a neighbourhood. Now take a walk.');
    }
  }
}

$('pg-nearby').addEventListener('click', () => walk('nearby'));
$('pg-further').addEventListener('click', () => walk('further'));
$('pg-reset').addEventListener('click', () => {
  mine = []; backs.clear(); at = 'you'; walks = 0; done.clear();
  say('Back to an empty list.');
  update();
});

update();
fillCode();
