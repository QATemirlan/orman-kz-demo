const http = require('node:http');
const { readFile, readFileSync } = require('node:fs');
const { extname, join } = require('node:path');

// The public page and its local theme assets.
const page = readFileSync(join(__dirname, 'index.html'));
const demoPage = readFileSync(join(__dirname, 'demo', 'index.html'));
const assetTypes = {
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};
const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const path = req.url.split('?')[0];
  const assetType = assetTypes[extname(path)];
  if (assetType && /^\/assets\/dendro\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:css|svg|webp|png|woff2)$/.test(path)) {
    readFile(join(__dirname, path.slice(1)), (error, asset) => {
      if (error) {
        res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': assetType, 'Content-Length': asset.length });
      res.end(req.method === 'HEAD' ? undefined : asset);
    });
    return;
  }
  if (path === '/demo') {
    res.writeHead(308, { Location: '/demo/' }).end();
    return;
  }
  const content = path === '/' || path === '/index.html' ? page
    : path === '/demo/' || path === '/demo/index.html' ? demoPage
    : null;
  if (!content) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': content.length,
    'Cache-Control': 'no-cache'
  });
  res.end(req.method === 'HEAD' ? undefined : content);
});

// Hosts may assign a TCP port or, under IIS, a named pipe.
const port = process.env.PORT || '3000';
const endpoint = /^\d+$/.test(port) ? { port: Number(port), host: '0.0.0.0' } : { path: port };
server.listen(endpoint, () => {
  const address = server.address();
  console.log('Dendro demo listening:', typeof address === 'string' ? address : address.port);
});
