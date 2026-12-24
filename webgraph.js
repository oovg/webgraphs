/*! webgraph.js 0.1: a webring without the ring. Public domain. Spec: https://webgraphs.example/ */
(() => {
  const MAX_LINKS = 12;
  const TIMEOUT_MS = 4000;
  const script = document.currentScript;
  const home = script?.dataset.home || location.origin + '/';

  // A site's file is its address + "webgraph.txt".
  const fileOf = site => {
    const url = new URL(site);
    url.search = url.hash = '';
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return new URL('webgraph.txt', url).href;
  };

  // One key per site, however it's written:
  // "https://www.Moss.example/" and "http://moss.example" both become "moss.example".
  const keyOf = site => {
    try {
      const url = new URL(site);
      return (url.host.replace(/^www\./, '') + url.pathname).replace(/\/+$/, '').toLowerCase();
    } catch {
      return '';
    }
  };

  // Each line like "- [Name](https://address/): why" is a link. Only the first 12 count.
  const LINE = /^[ \t]*[-*][ \t]+\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)[ \t]*[:–—-]?[ \t]*(.*)$/gm;
  const parse = text => {
    const links = [];
    for (const [, name, url, why] of text.matchAll(LINE)) {
      const key = keyOf(url);
      if (key && !links.some(link => link.key === key)) links.push({ name, url, why: why.trim(), key });
      if (links.length === MAX_LINKS) break;
    }
    return links;
  };

  // Neighbors' lists are remembered for the rest of the visit, so each is fetched once.
  const recall = file => { try { return JSON.parse(sessionStorage.getItem('webgraph ' + file)); } catch {} };
  const keep = (file, links) => { try { sessionStorage.setItem('webgraph ' + file, JSON.stringify(links)); } catch {} };

  // Fetch a site's list. Anything that goes wrong (missing, blocked, too slow, an HTML page) is an empty list.
  const read = async (site, remember) => {
    const file = fileOf(site);
    const saved = remember && recall(file);
    if (saved) return saved;
    let links = [];
    try {
      const res = await fetch(file, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok && !/html/i.test(res.headers.get('content-type') || '')) links = parse(await res.text());
    } catch {}
    if (remember) keep(file, links);
    return links;
  };

  // Pick at random, heavier links more often.
  const pick = links => {
    let r = Math.random() * links.reduce((sum, link) => sum + link.weight, 0);
    return links.find(link => (r -= link.weight) < 0) || links[links.length - 1];
  };

  const el = (tag, props, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children); // strings become text, never HTML
    return node;
  };

  (async () => {
    const me = keyOf(home);
    const mine = (await read(home, false)).filter(link => link.key !== me);
    if (!mine.length) return;

    // Ask each neighbor: do you list me back, and how many sites do we both list?
    const listed = new Set(mine.map(link => link.key));
    await Promise.all(mine.map(async link => {
      const theirs = await read(link.url, true);
      link.mutual = theirs.some(t => t.key === me);
      link.weight = 1 + (link.mutual ? 1 : 0) + theirs.filter(t => t.key !== link.key && listed.has(t.key)).length;
    }));

    const nav = el('nav', { className: 'webgraph' },
      el('a', { href: fileOf(home), title: "All of this site's links" }, 'webgraph'));
    nav.setAttribute('aria-label', 'Webgraph');

    const groups = [['Nearby', mine.filter(link => link.mutual)], ['Further', mine.filter(link => !link.mutual)]];
    for (const [label, links] of groups) {
      if (!links.length) continue;
      const link = pick(links);
      nav.append(' · ', el('span', { className: 'webgraph-' + label.toLowerCase() },
        label + ': ', el('a', { href: link.url }, link.name),
        link.why ? el('span', { className: 'webgraph-why' }, ' — ' + link.why) : ''));
    }

    if (script && !script.closest('head')) script.after(nav);
    else document.body.append(nav);
  })();
})();
