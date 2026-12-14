#!/usr/bin/env node
/**
 * Serves site/dist on http://127.0.0.1:4322 (or $PORT) the way a static host
 * would: `/x` → `x.html`, `/` → `index.html`, with the security headers the
 * site expects. Local preview only.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const PORT = Number(process.env.PORT ?? 4322);
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };


/** The file for a URL path, or null; never outside dist. */
function fileFor(pathname) {
  let p = decodeURIComponent(pathname);
  if (p.endsWith('/') && p !== '/') p = p.slice(0, -1);
  const candidates = p === '/' ? ['index.html'] : [p.slice(1), `${p.slice(1)}.html`];
  for (const c of candidates) {
    const file = normalize(join(DIST, c));
    if (!file.startsWith(DIST + sep)) return null;
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
}

/** Starts the preview server; resolves with it once listening. */
export function startPreview(port = PORT) {
  if (!existsSync(DIST)) throw new Error('site/dist does not exist: run pnpm site:build first');
  const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const file = req.method === 'GET' || req.method === 'HEAD' ? fileFor(url.pathname) : null;
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (!file) {
    res.writeHead(404, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
  });
  return new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolveListen(server));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startPreview().then(
    () => console.log(`docs site: http://127.0.0.1:${PORT}/`),
    (e) => { console.error(e.message); process.exit(1); },
  );
}
