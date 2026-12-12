#!/usr/bin/env node
// Minimal static file server for the repo root with a single-page-app
// fallback (any unknown path serves index.html), which is what GitHub Pages
// plus 404.html does in production. No dependencies. Used by the e2e test:
//   node scripts/serve.mjs [port]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const ROOT = process.cwd();
const PORT = Number(process.argv[2] || process.env.PORT || 4173);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.jsx': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.md': 'text/markdown',
};

async function send(res, file) {
  const body = await readFile(file);
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(body);
}

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
    try {
      const st = await stat(file);
      if (st.isFile()) return await send(res, file);
    } catch { /* fall through to the SPA fallback */ }
    if (extname(path)) { res.writeHead(404); res.end('not found'); return; }
    await send(res, join(ROOT, 'index.html'));
  } catch (err) {
    res.writeHead(500); res.end(String(err));
  }
}).listen(PORT, () => console.log('serving ' + ROOT + ' on http://localhost:' + PORT));
