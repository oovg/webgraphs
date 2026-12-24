// Fetching other people's sites safely: private-network refusal, redirect checks,
// size and time limits, and robots.txt.
import { lookup } from 'node:dns/promises';
import net from 'node:net';

export const AGENT = 'WebgraphsExplorer';

export function siteUrl() {
  const base = process.env.SITE_URL
    || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL : 'http://localhost:3000');
  return base.replace(/\/+$/, '');
}
export const userAgent = () => `${AGENT}/0.1 (+${siteUrl()}/explorer)`;

export class FetchError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function privateV4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19));
}
function privateIp(ip) {
  if (net.isIPv4(ip)) return privateV4(ip);
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateV4(mapped[1]);
  return /^(fc|fd|fe[89ab]|ff)/.test(v);
}

// Refuse hosts that resolve to private, loopback or link-local addresses.
export async function checkHost(hostname) {
  if (process.env.ALLOW_PRIVATE_HOSTS === '1') return;
  const host = hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$|\.(localhost|local|internal)$/i.test(host)) throw new FetchError('private');
  let addresses;
  try {
    addresses = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  } catch {
    throw new FetchError('dns');
  }
  if (!addresses.length || addresses.some(a => privateIp(a.address))) throw new FetchError('private');
}

// Read at most maxBytes. Past that, either stop there (truncate) or refuse the file.
async function readCapped(response, maxBytes, truncate) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > maxBytes) {
      await reader.cancel();
      if (!truncate) throw new FetchError('too-big');
      chunks.push(value.subarray(0, maxBytes - size));
      break;
    }
    size += value.length;
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const TEXT = 'text/plain, text/markdown;q=0.9, */*;q=0.5';

// GET a URL, following up to 3 redirects and checking every hop.
export async function safeFetch(url, { timeout = 6000, maxBytes = 1_000_000, truncate = false, accept = TEXT } = {}) {
  let current = new URL(url);
  const signal = AbortSignal.timeout(timeout);
  for (let hop = 0; hop < 4; hop++) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') throw new FetchError('scheme');
    await checkHost(current.hostname);
    let response;
    try {
      response = await fetch(current, {
        redirect: 'manual',
        signal,
        headers: { 'user-agent': userAgent(), accept }
      });
    } catch (error) {
      throw new FetchError(error?.name === 'TimeoutError' ? 'timeout' : 'network');
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new FetchError('redirect');
      current = new URL(location, current);
      continue;
    }
    const body = await readCapped(response, maxBytes, truncate);
    return { status: response.status, type: response.headers.get('content-type') || '', body, url: current.href };
  }
  throw new FetchError('redirects');
}

// robots.txt, cached per origin for an hour (and cleared at the start of each crawl).
const robotsCache = new Map();
const ROBOTS_TTL = 3600_000;
export const resetRobots = () => robotsCache.clear();

export function parseRobots(text, agent = AGENT.toLowerCase()) {
  const groups = [];
  let group = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const match = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!match) continue;
    const field = match[1].toLowerCase();
    const value = match[2].trim();
    if (field === 'user-agent') {
      if (!group || !lastWasAgent) { group = { agents: [], rules: [] }; groups.push(group); }
      group.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (group && (field === 'allow' || field === 'disallow')) group.rules.push({ allow: field === 'allow', path: value });
    }
  }
  const mine = groups.filter(g => g.agents.includes(agent));
  return (mine.length ? mine : groups.filter(g => g.agents.includes('*'))).flatMap(g => g.rules);
}

export function robotsAllow(rules, path) {
  let best = null;
  for (const rule of rules) {
    if (!rule.path) continue;
    const pattern = rule.path.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    if (new RegExp('^' + pattern).test(path)) {
      if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
    }
  }
  return !best || best.allow;
}

export async function robotsAllows(url) {
  const target = new URL(url);
  const cached = robotsCache.get(target.origin);
  if (!cached || Date.now() - cached.at > ROBOTS_TTL) {
    if (robotsCache.size > 5000) robotsCache.clear();
    robotsCache.set(target.origin, { at: Date.now(), rules: (async () => {
      try {
        const r = await safeFetch(target.origin + '/robots.txt', { timeout: 4000, maxBytes: 500_000 });
        if (r.status >= 400 || /html/i.test(r.type)) return [];
        return parseRobots(r.body);
      } catch {
        return [];
      }
    })() });
  }
  return robotsAllow(await robotsCache.get(target.origin).rules, target.pathname);
}
