const http = require('node:http');
const { readFile, readFileSync } = require('node:fs');
const { extname, join } = require('node:path');

// The public page and its local theme assets.
const page = readFileSync(join(__dirname, 'index.html'));
const demoPage = readFileSync(join(__dirname, 'demo', 'index.html'));
const catalogApiPort = process.env.DENDRO_CATALOG_API_PORT;
if (catalogApiPort !== undefined && (!/^\d{1,5}$/.test(catalogApiPort) || Number(catalogApiPort) < 1 || Number(catalogApiPort) > 65535)) {
  throw new Error('DENDRO_CATALOG_API_PORT must be a valid loopback port');
}
const assetTypes = {
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};
function forwardCatalog(req, res) {
  if (req.url.length > 2048) {
    res.writeHead(414).end();
    return;
  }
  const upstream = http.request({
    hostname: '127.0.0.1',
    port: Number(catalogApiPort),
    path: req.url,
    method: req.method,
    headers: { Accept: 'application/json' },
  }, response => {
    res.writeHead(response.statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.on('error', () => res.destroy());
    response.pipe(res);
  });
  upstream.setTimeout(4000, () => upstream.destroy());
  upstream.on('error', () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(503, { 'Cache-Control': 'no-store' }).end();
  });
  res.once('close', () => upstream.destroy());
  upstream.end();
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const path = req.url.split('?')[0];
  if (catalogApiPort && path === '/api/v1/market/catalog') {
    forwardCatalog(req, res);
    return;
  }
  const catalogScript = path === '/assets/dendro/catalog-api.js';
  const assetType = catalogScript ? 'text/javascript; charset=utf-8' : assetTypes[extname(path)];
  if (assetType && (catalogScript || /^\/assets\/dendro\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:css|svg|webp|png|woff2)$/.test(path))) {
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
