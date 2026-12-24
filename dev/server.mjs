// Local preview: serves public/ like Vercel does and runs the api/ functions.
// Uses files in .data/ instead of Vercel Blob.  Run with: npm run dev
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

process.env.WEBGRAPHS_STORE ??= 'local';
const root = path.resolve('public');
const port = Number(process.env.PORT || 3000);
const config = JSON.parse(await readFile('vercel.json', 'utf8'));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    const redirect = config.redirects?.find(r => r.source === url.pathname);
    if (redirect) { res.writeHead(302, { location: redirect.destination }).end(); return; }

    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5).replace(/[^a-z]/g, '');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = new Request(url, {
        method: req.method,
        headers: { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress || '' },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks)
      });
      const handler = (await import(`../api/${name}.js`)).default;
      const response = await handler.fetch(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }

    let file = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    if (!path.extname(file)) file += '.html';
    const full = path.join(root, file);
    if (!full.startsWith(root)) throw new Error('outside');
    const data = await readFile(full);
    res.writeHead(200, { 'content-type': types[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  } catch (error) {
    const missing = error?.code === 'ENOENT' || error?.code === 'ERR_MODULE_NOT_FOUND' || error?.message === 'outside';
    res.writeHead(missing ? 404 : 500, { 'content-type': 'text/plain' });
    res.end(missing ? 'Not found' : String(error?.stack || error));
  }
}).listen(port, () => console.log(`Webgraphs preview: http://localhost:${port}`));
