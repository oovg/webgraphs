// Link previews: the title, description, picture and icon a page gives for itself in its <head>,
// read from the same tags chat apps use to unfurl links (Open Graph, Twitter cards, <title>).
import { safeFetch, robotsAllows, FetchError } from './net.js';

const HTML = 'text/html, application/xhtml+xml;q=0.9, */*;q=0.3';
const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™', laquo: '«', raquo: '»'
};

const fromCode = (n, raw) => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : raw);
export const decode = text => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (raw, e) => {
  const v = e.toLowerCase();
  if (v.startsWith('#x')) return fromCode(parseInt(v.slice(2), 16), raw);
  if (v.startsWith('#')) return fromCode(parseInt(v.slice(1), 10), raw);
  return NAMED[v] ?? raw;
});

// Plain text, one line, at most max characters.
function clean(text, max) {
  const s = decode(text || '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : s;
}

// An absolute http(s) address, or null.
function absolute(value, base) {
  if (!value) return null;
  try {
    const u = new URL(decode(value).trim(), base);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.href.length <= 2000 ? u.href : null;
  } catch {
    return null;
  }
}

function attributes(tag) {
  const out = {};
  const body = tag.replace(/^<\s*[a-z]+/i, '').replace(/\/?>$/, '');
  for (const m of body.matchAll(/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

// The sharpest icon a page declares: an SVG, the largest size, then an apple-touch-icon.
function bestIcon(icons) {
  const score = i => {
    if (/svg/i.test(i.type) || /\.svg(\?|$)/i.test(i.href) || /any/i.test(i.sizes)) return 1000;
    const sizes = [...i.sizes.matchAll(/(\d+)x\d+/gi)].map(m => Number(m[1]));
    if (sizes.length) return Math.max(...sizes);
    return i.apple ? 180 : 16;
  };
  return icons.sort((a, b) => score(b) - score(a))[0]?.href;
}

const FEED = /^application\/(rss\+xml|atom\+xml|feed\+json)$/i;

export function parsePreview(html, base) {
  const lang = (attributes((String(html).match(/<html\b[^>]*>/i) || [''])[0]).lang || '').toLowerCase().match(/^[a-z]{2,3}/)?.[0] || '';
  let head = String(html).slice(0, 600_000)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, '');
  const end = head.search(/<\/head\s*>/i);
  if (end > 0) head = head.slice(0, end);

  const meta = {};
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributes(tag);
    const name = (a.property || a.name || a.itemprop || '').toLowerCase();
    if (name && a.content && !(name in meta)) meta[name] = a.content;
  }
  const icons = [];
  let feed = null;
  for (const [tag] of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attributes(tag);
    const rel = (a.rel || '').toLowerCase().split(/\s+/);
    if (!feed && a.href && rel.includes('alternate') && FEED.test((a.type || '').trim())) feed = absolute(a.href, base);
    if (a.href && (rel.includes('icon') || rel.includes('apple-touch-icon'))) {
      icons.push({ href: a.href, apple: rel.includes('apple-touch-icon'), sizes: a.sizes || '', type: a.type || '' });
    }
  }
  const pick = (...names) => names.map(n => meta[n]).find(v => v && v.trim());
  const titleTag = head.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1];

  return {
    title: clean(pick('og:title', 'twitter:title') || titleTag, 200),
    description: clean(pick('og:description', 'twitter:description', 'description'), 400),
    siteName: clean(pick('og:site_name', 'application-name'), 100),
    image: absolute(pick('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'), base),
    imageAlt: clean(pick('og:image:alt', 'twitter:image:alt'), 200),
    icon: absolute(bestIcon(icons), base) || absolute('/favicon.ico', base),
    lang,
    feed
  };
}

// Read one page's preview. Status is ok, none (not an HTML page), blocked (robots.txt), private or error.
export async function readPreview(url) {
  try {
    if (!(await robotsAllows(url))) return { status: 'blocked' };
    const response = await safeFetch(url, { accept: HTML, maxBytes: 600_000, truncate: true });
    if (response.status >= 400) return { status: 'error', detail: 'HTTP ' + response.status };
    if (!/html|xml/i.test(response.type)) return { status: 'none' };
    return { status: 'ok', url: response.url, ...parsePreview(response.body, response.url) };
  } catch (error) {
    if (error instanceof FetchError && error.code === 'private') return { status: 'private' };
    return { status: 'error', detail: error?.code || error?.name || 'error' };
  }
}
