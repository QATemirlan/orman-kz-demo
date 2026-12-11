const http = require('node:http');
const https = require('node:https');
const { readFile, readFileSync } = require('node:fs');
const { extname, join } = require('node:path');

// The public page and its local theme assets.
const page = readFileSync(join(__dirname, 'index.html'));
const demoPage = readFileSync(join(__dirname, 'demo', 'index.html'));
function previewPort(value, name) {
  if (value === undefined) return undefined;
  if (!/^\d{1,5}$/.test(String(value)) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error(name + ' must be a valid loopback port');
  }
  return Number(value);
}

const authRoutes = new Map([
  ['/api/v1/me', 'GET'],
  ['/api/v1/auth/register', 'POST'],
  ['/api/v1/auth/verify', 'POST'],
  ['/api/v1/auth/login', 'POST'],
  ['/api/v1/auth/logout', 'POST'],
  ['/api/v1/auth/logout-all', 'POST'],
  ['/api/v1/auth/recover', 'POST'],
  ['/api/v1/auth/reset', 'POST'],
]);
const companyId = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const companyRoutes = [
  [/^\/api\/v1\/companies$/, ['GET', 'POST']],
  [/^\/api\/v1\/reference\/regions$/, ['GET']],
  [/^\/api\/v1\/plants$/, ['GET']],
  [/^\/api\/v1\/admin\/(company|listing|request|telegram)-reviews$/, ['GET']],
  [new RegExp('^/api/v1/admin/(company|listing|request|telegram)-reviews/' + companyId + '/decision$','i'), ['POST']],
  [/^\/api\/v1\/reference\/units$/, ['GET']],
  [/^\/api\/v1\/requests$/, ['GET']],
  [new RegExp('^/api/v1/companies/' + companyId + '/conversations$','i'), ['GET', 'POST']],
  [new RegExp('^/api/v1/conversations/' + companyId + '/messages$','i'), ['GET']],
  [new RegExp('^/api/v1/requests/' + companyId + '$','i'), ['GET']],
  [new RegExp('^/api/v1/requests/' + companyId + '/(submit|close)$','i'), ['POST']],
  [new RegExp('^/api/v1/companies/' + companyId + '/(requests|quotes)$','i'), ['GET', 'POST']],
  [new RegExp('^/api/v1/companies/' + companyId + '/requests/' + companyId + '/quotes$','i'), ['GET']],
  [new RegExp('^/api/v1/companies/' + companyId + '/quotes/' + companyId + '/withdraw$','i'), ['POST']],
  [new RegExp('^/api/v1/plants/' + companyId + '$','i'), ['GET']],
  [new RegExp('^/api/v1/companies/' + companyId + '/listings$','i'), ['GET', 'POST']],
  [new RegExp('^/api/v1/listings/' + companyId + '$','i'), ['PATCH']],
  [new RegExp('^/api/v1/listings/' + companyId + '/(submit|archive)$','i'), ['POST']],
  [/^\/api\/v1\/company-invitations\/accept$/, ['POST']],
  [new RegExp('^/api/v1/companies/' + companyId + '$','i'), ['GET', 'PATCH']],
  [new RegExp('^/api/v1/companies/' + companyId + '/members$','i'), ['GET']],
  [new RegExp('^/api/v1/companies/' + companyId + '/members/' + companyId + '$','i'), ['PATCH', 'DELETE']],
  [new RegExp('^/api/v1/companies/' + companyId + '/invitations$','i'), ['POST']],
  [new RegExp('^/api/v1/companies/' + companyId + '/invitations/' + companyId + '
];
const moduleAssets = new Set(['/assets/dendro/catalog-api.js', '/assets/dendro/account-api.js', '/assets/dendro/company-api.js', '/assets/dendro/listing-api.js', '/assets/dendro/trading-api.js', '/assets/dendro/chat-api.js', '/assets/dendro/moderation-api.js']);
const assetTypes = {
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};
function forwardPreview(req, res, port, authRoute = false) {
  if (req.url.length > 2048) {
    res.writeHead(414).end();
    return;
  }
  const headers = { Accept: 'application/json' };
  if (authRoute) {
    for (const name of ['cookie', 'origin', 'content-type', 'content-length']) {
      if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    }
  }
  const upstream = http.request({
    hostname: '127.0.0.1',
    port,
    path: req.url,
    method: req.method,
    headers,
  }, response => {
    res.writeHead(response.statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(authRoute && response.headers['set-cookie'] && { 'Set-Cookie': response.headers['set-cookie'] }),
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
  if (authRoute && !['GET', 'HEAD'].includes(req.method)) {
    req.once('error', () => upstream.destroy());
    req.pipe(upstream);
  } else {
    upstream.end();
  }
}

const previewSocketPath = new RegExp('^/api/v1/conversations/' + companyId + '/socket$', 'i');

function forwardSocket(req, socket, head, port) {
  if (req.method !== 'GET' || req.url.length > 512 || !previewSocketPath.test(req.url.split('?')[0])) {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const headers = { Connection: 'Upgrade', Upgrade: 'websocket' };
  for (const name of ['cookie', 'origin', 'sec-websocket-key', 'sec-websocket-version']) {
    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  }
  const upstream = http.request({ hostname: '127.0.0.1', port, path: req.url, method: 'GET', headers });
  socket.on('error', () => upstream.destroy());
  socket.once('close', () => upstream.destroy());
  upstream.setTimeout(4000, () => upstream.destroy());
  upstream.on('error', () => socket.destroy());
  upstream.on('response', response => {
    socket.end(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    response.resume();
  });
  upstream.on('upgrade', (response, upstreamSocket, upstreamHead) => {
    upstreamSocket.setTimeout(0);
    socket.once('close', () => upstreamSocket.destroy());
    upstreamSocket.on('error', () => socket.destroy());
    const handshake = ['HTTP/1.1 101 Switching Protocols'];
    for (let i = 0; i < response.rawHeaders.length; i += 2) {
      handshake.push(response.rawHeaders[i] + ': ' + response.rawHeaders[i + 1]);
    }
    socket.write(handshake.join('\r\n') + '\r\n\r\n');
    if (upstreamHead.length) socket.write(upstreamHead);
    if (head.length) upstreamSocket.write(head);
    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);
  });
  upstream.end();
}

function createStorefrontServer({ catalogApiPort, authApiPort, tls } = {}) {
  const catalog = previewPort(catalogApiPort, 'DENDRO_CATALOG_API_PORT');
  const auth = previewPort(authApiPort, 'DENDRO_ACCOUNT_API_PORT');
  if (auth && !tls) throw new Error('Account preview requires TLS');
  const handle = (req, res) => {
    const path = req.url.split('?')[0];
    const accountMethod = auth && authRoutes.get(path);
    const previewMethods = accountMethod ? [accountMethod] : auth && companyRoutes.find(([pattern]) => pattern.test(path))?.[1];
    if (previewMethods) {
      if (!previewMethods.includes(req.method)) {
        res.writeHead(405, { Allow: previewMethods.join(', ') }).end();
      } else {
        forwardPreview(req, res, auth, true);
      }
      return;
    }
    serveStatic(req, res, path, catalog);
  };
  const server = tls ? https.createServer({ ...tls, requestTimeout: 15000 }, handle) : http.createServer(handle);
  if (auth) server.on('upgrade', (req, socket, head) => forwardSocket(req, socket, head, auth));
  return server;
}

function serveStatic(req, res, path, catalogApiPort) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  if (catalogApiPort && path === '/api/v1/market/catalog') {
    forwardPreview(req, res, catalogApiPort);
    return;
  }
  const previewScript = moduleAssets.has(path);
  const assetType = previewScript ? 'text/javascript; charset=utf-8' : assetTypes[extname(path)];
  if (assetType && (previewScript || /^\/assets\/dendro\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:css|svg|webp|png|woff2)$/.test(path))) {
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
}

module.exports = { createStorefrontServer };

if (require.main === module) {
  const port = process.env.PORT || '3000';
  const catalogApiPort = process.env.DENDRO_CATALOG_API_PORT;
  const authApiPort = process.env.DENDRO_ACCOUNT_API_PORT;
  const certPath = process.env.DENDRO_PREVIEW_TLS_CERT;
  const keyPath = process.env.DENDRO_PREVIEW_TLS_KEY;
  if ((certPath || keyPath) && !(certPath && keyPath)) throw new Error('Preview TLS needs a certificate and key');
  const tls = certPath ? { cert: readFileSync(certPath), key: readFileSync(keyPath) } : undefined;
  const server = createStorefrontServer({ catalogApiPort, authApiPort, tls });
  const endpoint = /^\d+$/.test(port)
    ? { port: Number(port), host: authApiPort ? '127.0.0.1' : '0.0.0.0' }
    : { path: port };
  server.listen(endpoint, () => {
    const address = server.address();
    console.log('Dendro demo listening:', typeof address === 'string' ? address : address.port);
  });
}
,'i'), ['DELETE']],
  [new RegExp('^/api/v1/companies/' + companyId + '/review
];
const moduleAssets = new Set(['/assets/dendro/catalog-api.js', '/assets/dendro/account-api.js', '/assets/dendro/company-api.js', '/assets/dendro/listing-api.js', '/assets/dendro/trading-api.js', '/assets/dendro/chat-api.js', '/assets/dendro/moderation-api.js']);
const assetTypes = {
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};
function forwardPreview(req, res, port, authRoute = false) {
  if (req.url.length > 2048) {
    res.writeHead(414).end();
    return;
  }
  const headers = { Accept: 'application/json' };
  if (authRoute) {
    for (const name of ['cookie', 'origin', 'content-type', 'content-length']) {
      if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    }
  }
  const upstream = http.request({
    hostname: '127.0.0.1',
    port,
    path: req.url,
    method: req.method,
    headers,
  }, response => {
    res.writeHead(response.statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(authRoute && response.headers['set-cookie'] && { 'Set-Cookie': response.headers['set-cookie'] }),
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
  if (authRoute && !['GET', 'HEAD'].includes(req.method)) {
    req.once('error', () => upstream.destroy());
    req.pipe(upstream);
  } else {
    upstream.end();
  }
}

const previewSocketPath = new RegExp('^/api/v1/conversations/' + companyId + '/socket$', 'i');

function forwardSocket(req, socket, head, port) {
  if (req.method !== 'GET' || req.url.length > 512 || !previewSocketPath.test(req.url.split('?')[0])) {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const headers = { Connection: 'Upgrade', Upgrade: 'websocket' };
  for (const name of ['cookie', 'origin', 'sec-websocket-key', 'sec-websocket-version']) {
    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  }
  const upstream = http.request({ hostname: '127.0.0.1', port, path: req.url, method: 'GET', headers });
  socket.on('error', () => upstream.destroy());
  socket.once('close', () => upstream.destroy());
  upstream.setTimeout(4000, () => upstream.destroy());
  upstream.on('error', () => socket.destroy());
  upstream.on('response', response => {
    socket.end(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    response.resume();
  });
  upstream.on('upgrade', (response, upstreamSocket, upstreamHead) => {
    upstreamSocket.setTimeout(0);
    socket.once('close', () => upstreamSocket.destroy());
    upstreamSocket.on('error', () => socket.destroy());
    const handshake = ['HTTP/1.1 101 Switching Protocols'];
    for (let i = 0; i < response.rawHeaders.length; i += 2) {
      handshake.push(response.rawHeaders[i] + ': ' + response.rawHeaders[i + 1]);
    }
    socket.write(handshake.join('\r\n') + '\r\n\r\n');
    if (upstreamHead.length) socket.write(upstreamHead);
    if (head.length) upstreamSocket.write(head);
    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);
  });
  upstream.end();
}

function createStorefrontServer({ catalogApiPort, authApiPort, tls } = {}) {
  const catalog = previewPort(catalogApiPort, 'DENDRO_CATALOG_API_PORT');
  const auth = previewPort(authApiPort, 'DENDRO_ACCOUNT_API_PORT');
  if (auth && !tls) throw new Error('Account preview requires TLS');
  const handle = (req, res) => {
    const path = req.url.split('?')[0];
    const accountMethod = auth && authRoutes.get(path);
    const previewMethods = accountMethod ? [accountMethod] : auth && companyRoutes.find(([pattern]) => pattern.test(path))?.[1];
    if (previewMethods) {
      if (!previewMethods.includes(req.method)) {
        res.writeHead(405, { Allow: previewMethods.join(', ') }).end();
      } else {
        forwardPreview(req, res, auth, true);
      }
      return;
    }
    serveStatic(req, res, path, catalog);
  };
  const server = tls ? https.createServer({ ...tls, requestTimeout: 15000 }, handle) : http.createServer(handle);
  if (auth) server.on('upgrade', (req, socket, head) => forwardSocket(req, socket, head, auth));
  return server;
}

function serveStatic(req, res, path, catalogApiPort) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  if (catalogApiPort && path === '/api/v1/market/catalog') {
    forwardPreview(req, res, catalogApiPort);
    return;
  }
  const previewScript = moduleAssets.has(path);
  const assetType = previewScript ? 'text/javascript; charset=utf-8' : assetTypes[extname(path)];
  if (assetType && (previewScript || /^\/assets\/dendro\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:css|svg|webp|png|woff2)$/.test(path))) {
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
}

module.exports = { createStorefrontServer };

if (require.main === module) {
  const port = process.env.PORT || '3000';
  const catalogApiPort = process.env.DENDRO_CATALOG_API_PORT;
  const authApiPort = process.env.DENDRO_ACCOUNT_API_PORT;
  const certPath = process.env.DENDRO_PREVIEW_TLS_CERT;
  const keyPath = process.env.DENDRO_PREVIEW_TLS_KEY;
  if ((certPath || keyPath) && !(certPath && keyPath)) throw new Error('Preview TLS needs a certificate and key');
  const tls = certPath ? { cert: readFileSync(certPath), key: readFileSync(keyPath) } : undefined;
  const server = createStorefrontServer({ catalogApiPort, authApiPort, tls });
  const endpoint = /^\d+$/.test(port)
    ? { port: Number(port), host: authApiPort ? '127.0.0.1' : '0.0.0.0' }
    : { path: port };
  server.listen(endpoint, () => {
    const address = server.address();
    console.log('Dendro demo listening:', typeof address === 'string' ? address : address.port);
  });
}
,'i'), ['GET', 'POST']],
];
const moduleAssets = new Set(['/assets/dendro/catalog-api.js', '/assets/dendro/account-api.js', '/assets/dendro/company-api.js', '/assets/dendro/listing-api.js', '/assets/dendro/trading-api.js', '/assets/dendro/chat-api.js', '/assets/dendro/moderation-api.js']);
const assetTypes = {
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};
function forwardPreview(req, res, port, authRoute = false) {
  if (req.url.length > 2048) {
    res.writeHead(414).end();
    return;
  }
  const headers = { Accept: 'application/json' };
  if (authRoute) {
    for (const name of ['cookie', 'origin', 'content-type', 'content-length']) {
      if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    }
  }
  const upstream = http.request({
    hostname: '127.0.0.1',
    port,
    path: req.url,
    method: req.method,
    headers,
  }, response => {
    res.writeHead(response.statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(authRoute && response.headers['set-cookie'] && { 'Set-Cookie': response.headers['set-cookie'] }),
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
  if (authRoute && !['GET', 'HEAD'].includes(req.method)) {
    req.once('error', () => upstream.destroy());
    req.pipe(upstream);
  } else {
    upstream.end();
  }
}

const previewSocketPath = new RegExp('^/api/v1/conversations/' + companyId + '/socket$', 'i');

function forwardSocket(req, socket, head, port) {
  if (req.method !== 'GET' || req.url.length > 512 || !previewSocketPath.test(req.url.split('?')[0])) {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const headers = { Connection: 'Upgrade', Upgrade: 'websocket' };
  for (const name of ['cookie', 'origin', 'sec-websocket-key', 'sec-websocket-version']) {
    if (req.headers[name] !== undefined) headers[name] = req.headers[name];
  }
  const upstream = http.request({ hostname: '127.0.0.1', port, path: req.url, method: 'GET', headers });
  socket.on('error', () => upstream.destroy());
  socket.once('close', () => upstream.destroy());
  upstream.setTimeout(4000, () => upstream.destroy());
  upstream.on('error', () => socket.destroy());
  upstream.on('response', response => {
    socket.end(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    response.resume();
  });
  upstream.on('upgrade', (response, upstreamSocket, upstreamHead) => {
    upstreamSocket.setTimeout(0);
    socket.once('close', () => upstreamSocket.destroy());
    upstreamSocket.on('error', () => socket.destroy());
    const handshake = ['HTTP/1.1 101 Switching Protocols'];
    for (let i = 0; i < response.rawHeaders.length; i += 2) {
      handshake.push(response.rawHeaders[i] + ': ' + response.rawHeaders[i + 1]);
    }
    socket.write(handshake.join('\r\n') + '\r\n\r\n');
    if (upstreamHead.length) socket.write(upstreamHead);
    if (head.length) upstreamSocket.write(head);
    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);
  });
  upstream.end();
}

function createStorefrontServer({ catalogApiPort, authApiPort, tls } = {}) {
  const catalog = previewPort(catalogApiPort, 'DENDRO_CATALOG_API_PORT');
  const auth = previewPort(authApiPort, 'DENDRO_ACCOUNT_API_PORT');
  if (auth && !tls) throw new Error('Account preview requires TLS');
  const handle = (req, res) => {
    const path = req.url.split('?')[0];
    const accountMethod = auth && authRoutes.get(path);
    const previewMethods = accountMethod ? [accountMethod] : auth && companyRoutes.find(([pattern]) => pattern.test(path))?.[1];
    if (previewMethods) {
      if (!previewMethods.includes(req.method)) {
        res.writeHead(405, { Allow: previewMethods.join(', ') }).end();
      } else {
        forwardPreview(req, res, auth, true);
      }
      return;
    }
    serveStatic(req, res, path, catalog);
  };
  const server = tls ? https.createServer({ ...tls, requestTimeout: 15000 }, handle) : http.createServer(handle);
  if (auth) server.on('upgrade', (req, socket, head) => forwardSocket(req, socket, head, auth));
  return server;
}

function serveStatic(req, res, path, catalogApiPort) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  if (catalogApiPort && path === '/api/v1/market/catalog') {
    forwardPreview(req, res, catalogApiPort);
    return;
  }
  const previewScript = moduleAssets.has(path);
  const assetType = previewScript ? 'text/javascript; charset=utf-8' : assetTypes[extname(path)];
  if (assetType && (previewScript || /^\/assets\/dendro\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:css|svg|webp|png|woff2)$/.test(path))) {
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
}

module.exports = { createStorefrontServer };

if (require.main === module) {
  const port = process.env.PORT || '3000';
  const catalogApiPort = process.env.DENDRO_CATALOG_API_PORT;
  const authApiPort = process.env.DENDRO_ACCOUNT_API_PORT;
  const certPath = process.env.DENDRO_PREVIEW_TLS_CERT;
  const keyPath = process.env.DENDRO_PREVIEW_TLS_KEY;
  if ((certPath || keyPath) && !(certPath && keyPath)) throw new Error('Preview TLS needs a certificate and key');
  const tls = certPath ? { cert: readFileSync(certPath), key: readFileSync(keyPath) } : undefined;
  const server = createStorefrontServer({ catalogApiPort, authApiPort, tls });
  const endpoint = /^\d+$/.test(port)
    ? { port: Number(port), host: authApiPort ? '127.0.0.1' : '0.0.0.0' }
    : { path: port };
  server.listen(endpoint, () => {
    const address = server.address();
    console.log('Dendro demo listening:', typeof address === 'string' ? address : address.port);
  });
}
