const http = require('node:http');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// The demo is self-contained: its styles, scripts and images are in index.html.
const page = readFileSync(join(__dirname, 'index.html'));
const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const path = req.url.split('?')[0];
  if (path !== '/' && path !== '/index.html') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': page.length,
    'Cache-Control': 'no-cache'
  });
  res.end(req.method === 'HEAD' ? undefined : page);
});

// Hosts may assign a TCP port or, under IIS, a named pipe.
const port = process.env.PORT || '3000';
const endpoint = /^\d+$/.test(port) ? { port: Number(port), host: '0.0.0.0' } : { path: port };
server.listen(endpoint, () => {
  const address = server.address();
  console.log('Dendro demo listening:', typeof address === 'string' ? address : address.port);
});
