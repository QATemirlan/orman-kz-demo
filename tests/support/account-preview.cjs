const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createStorefrontServer } = require('../../server.js');

async function startAccountPreview(port = 4176, telegram) {
  const { createApp } = await import('../../backend/src/app.js');
  const { createTestMessageAdapter } = await import('../../backend/src/auth/messages.js');
  const { readLocalDatabaseUrl } = await import('../../backend/src/config.js');
  const origin = `https://127.0.0.1:${port}`;
  const adapter = createTestMessageAdapter();
  const db = readLocalDatabaseUrl(process.env, 'DATABASE_URL', ['dendro_ci']);
  const app = createApp({
    databaseUrl: db.href,
    telegram,
    auth: { origin, messageAdapter: adapter, rateLimitSecret: randomBytes(32) },
  });
  const directory = mkdtempSync(join(tmpdir(), 'dendro-https-'));
  let storefront;
  async function close() {
    try {
      if (storefront?.listening) {
        storefront.closeAllConnections();
        await new Promise(resolve => storefront.close(resolve));
      }
      await app.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  try {
    const certPath = join(directory, 'cert.pem');
    const keyPath = join(directory, 'key.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyPath, '-out', certPath],
    { stdio: 'ignore' });
    await app.listen({ host: '127.0.0.1', port: 0 });
    storefront = createStorefrontServer({ authApiPort: app.server.address().port, catalogApiPort: app.server.address().port,
      tls: { cert: readFileSync(certPath), key: readFileSync(keyPath) } });
    storefront.listen(port, '127.0.0.1');
    await once(storefront, 'listening');
    return { origin, apiOrigin: 'http://127.0.0.1:' + app.server.address().port, adapter, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { startAccountPreview };
