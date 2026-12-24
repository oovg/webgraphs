// The home page toy: link example sites to each other and watch neighbourhoods form.
import { analyse } from './webgraph.js';

const SITES = {
  moss: ['Slow essays about gardens and software.', 0.17, 0.3],
  fern: ['Soil notes and compost logs.', 0.08, 0.74],
  kiln: ["A pottery studio's notebook.", 0.37, 0.6],
  atlas: ['Hand-drawn maps of small places.', 0.42, 0.13],
  tape: ['Cassette culture and four-track recording.', 0.66, 0.32],
  echo: ['Field recordings from quiet places.', 0.91, 0.18],
  reel: ['Reel-to-reel repair logs.', 0.8, 0.8]
};
const WHY = {
  moss: 'the gentlest blog on the web', fern: "writes about soil like it's a codebase", kiln: 'the reason I took up pottery',
  atlas: 'maps I would frame', tape: 'taught me to record birdsong', echo: 'makes silence sound like weather', reel: 'fixes the machines nobody else will'
};
const START = ['moss>fern', 'fern>moss', 'moss>kiln', 'kiln>moss', 'fern>kiln', 'kiln>fern', 'kiln>tape', 'tape>echo', 'echo>tape', 'echo>reel', 'atlas>moss'];
const HOOD = [['#ffd9bf', '#ff6a1a', '#b23c00'], ['#e9ffc2', '#86d100', '#3f7000'], ['#ffd1ec', '#ff3fb4', '#a1005f']];
const PLAIN = ['#ffffff', '#c9cee0', '#6f7894'];
const NAMES = Object.keys(SITES);
const cap = k => k[0].toUpperCase() + k.slice(1);
const and = list => list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];

const svg = document.getElementById('toy');
const stage = svg.parentElement;
const status = document.getElementById('toy-status');
let links = new Set(START);
let selected = null;
let shown = 'kiln';

const state = () => analyse(NAMES.map(k => ({ key: k, links: NAMES.filter(b => links.has(k + '>' + b)).map(b => ({ key: b })) })));
const hoodNames = a => a.hoods.map(h => [...h].sort().join('|'));

function file(k, a) {
  const row = (g, t, m = '') => `<div class="ln${m}"><span class="g">${g}</span><span>${t}</span></div>`;
  let html = row('', '# ' + cap(k)) + row('', '&gt; ' + SITES[k][0]) + row('', '&nbsp;');
  const mine = NAMES.filter(b => links.has(k + '>' + b));
  for (const b of mine) html += row(a.isMutual(k, b) ? '⇄' : '→', `- [${cap(b)}](https://${b}.example/): ${WHY[b]}`, a.isMutual(k, b) ? ' m' : '');
  if (!mine.length) html += row('', '(no links yet)');
  document.getElementById('toy-file').textContent = k + '.example/webgraph.txt';
  document.getElementById('toy-body').innerHTML = html;
}

function draw() {
  const W = stage.clientWidth, H = stage.clientHeight;
  if (!W || !H) return;
  const a = state();
  const r = Math.max(15, Math.min(24, W / 30));
  const pad = { x: r + 34, top: r + 16, bottom: r + 34 };
  const at = k => [pad.x + SITES[k][1] * (W - 2 * pad.x), pad.top + SITES[k][2] * (H - pad.top - pad.bottom)];
  const colourOf = k => (a.hood.has(k) ? HOOD[a.hood.get(k) % HOOD.length] : PLAIN);
  const grad = (id, [l, m, d]) => `<radialGradient id="${id}" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff"/><stop offset=".28" stop-color="${l}"/><stop offset=".7" stop-color="${m}"/><stop offset="1" stop-color="${d}"/></radialGradient>`;
  let defs = '<defs><marker id="tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z" fill="#ffffffcc"/></marker>'
    + grad('o-plain', PLAIN) + HOOD.map((c, i) => grad('o-' + i, c)).join('') + '</defs>';
  let lines = '';
  for (const x of NAMES) for (const y of NAMES) {
    if (!links.has(x + '>' + y)) continue;
    const mutual = links.has(y + '>' + x);
    if (mutual && x > y) continue;
    const [x1, y1] = at(x), [x2, y2] = at(y);
    const d = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / d, uy = (y2 - y1) / d;
    const end = r + (mutual ? 2 : 6);
    const p = `x1="${(x1 + ux * (r + 2)).toFixed(1)}" y1="${(y1 + uy * (r + 2)).toFixed(1)}" x2="${(x2 - ux * end).toFixed(1)}" y2="${(y2 - uy * end).toFixed(1)}"`;
    const hot = selected && (x === selected || (mutual && y === selected));
    if (mutual) {
      const same = a.hood.has(x) && a.hood.get(x) === a.hood.get(y);
      lines += `<line ${p} stroke="${same ? colourOf(x)[1] : '#ffffff'}" stroke-width="${hot ? 7 : 5}" stroke-linecap="round"/>`;
    } else {
      lines += `<line ${p} stroke="#ffffff" stroke-opacity="${hot ? 1 : .75}" stroke-width="${hot ? 3 : 2}" stroke-dasharray="7 6" marker-end="url(#tip)"/>`;
    }
  }
  let orbs = '';
  for (const k of NAMES) {
    const [x, y] = at(k);
    const id = a.hood.has(k) ? 'o-' + (a.hood.get(k) % HOOD.length) : 'o-plain';
    const on = k === selected;
    orbs += `<g class="orb" data-k="${k}" tabindex="0" role="button" aria-pressed="${on}" aria-label="${k}${on ? ', selected' : ''}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})">`
      + `<circle r="${r + 14}" fill="transparent"/>`
      + `<circle class="ring" r="${r + 7}" fill="none" stroke="var(--orange)" stroke-width="4" opacity="${on ? 1 : 0}"/>`
      + `<circle r="${r}" fill="url(#${id})"/>`
      + `<text y="${r + 22}">${k}</text></g>`;
  }
  const focused = document.activeElement?.closest?.('.orb')?.dataset.k;
  svg.innerHTML = defs + lines + orbs;
  if (focused) svg.querySelector(`[data-k="${focused}"]`)?.focus({ preventScroll: true });
  file(shown, a);
}

function toggle(x, y) {
  const before = new Set(hoodNames(state()));
  const id = x + '>' + y;
  const back = links.has(y + '>' + x);
  let msg;
  if (links.has(id)) {
    links.delete(id);
    msg = `${cap(x)} no longer lists ${y}.` + (back ? ` ${cap(y)} still lists ${x}, so that link is one-way now.` : '');
  } else {
    links.add(id);
    msg = back ? `${cap(x)} and ${y} list each other now: a mutual link.` : `${cap(x)} now lists ${y}. Until ${y} lists ${x} back, it's one-way.`;
  }
  const after = hoodNames(state());
  const born = after.find(h => !before.has(h));
  const lost = [...before].find(h => !after.includes(h));
  if (born) msg += ` ${cap(and(born.split('|')))} all list each other: ${after.length > 1 ? 'a new neighbourhood' : 'a neighbourhood'}.`;
  else if (lost) msg += ' That neighbourhood just changed shape.';
  if (born && ['echo', 'reel', 'tape'].every(k => born.includes(k))) msg += ' You made the second one.';
  status.textContent = msg;
}

function tap(k) {
  if (!selected) {
    selected = shown = k;
    status.textContent = `${cap(k)} is selected. Pick another site to add it to ${k}'s list, or pick it again to take it off.`;
  } else if (selected === k) {
    selected = null;
    status.textContent = 'Pick a site to start.';
  } else {
    toggle(selected, k);
  }
  draw();
}

svg.addEventListener('click', e => {
  const orb = e.target.closest('.orb');
  if (orb) tap(orb.dataset.k);
  else if (selected) { selected = null; status.textContent = 'Pick a site to start.'; draw(); }
});
svg.addEventListener('keydown', e => {
  const orb = e.target.closest?.('.orb');
  if (orb && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); tap(orb.dataset.k); }
});
document.getElementById('toy-reset').addEventListener('click', () => {
  links = new Set(START);
  selected = null;
  shown = 'kiln';
  status.textContent = 'Moss, fern and kiln all list each other, so they\'re a neighbourhood. Pick a site to start.';
  draw();
});
const resized = new ResizeObserver(draw);
resized.observe(stage);
draw();

// The live size of the graph, if this site's explorer is running.
fetch('/api/graph').then(r => (r.ok ? r.json() : null)).then(graph => {
  const n = graph?.sites?.length;
  if (!n) return;
  const hoods = analyse(graph.sites).hoods.length;
  document.getElementById('live').textContent += ` Right now it holds ${n} site${n === 1 ? '' : 's'} in ${hoods} neighbourhood${hoods === 1 ? '' : 's'}.`;
}).catch(() => {});
