import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../backend/src/app.js';
import { readLocalDatabaseUrl } from '../backend/src/config.js';
import storefront from '../server.js';

const state = process.env.DENDRO_STAGE_STATE;
const lookup = name => join(state, name);
const storePath = lookup('synthetic-inbox.json');
const origin = 'https://127.0.0.1:4443';
const url = readLocalDatabaseUrl(process.env, 'DATABASE_URL', ['dendro_stage']);
const inbox = [];
function saveInbox() {
  writeFileSync(storePath + '.tmp', JSON.stringify(inbox), { mode: 0o600 });
  renameSync(storePath + '.tmp', storePath);
}
function acceptEmail(email) {
  return email.split('@')[1]?.endsWith('.test');
}
async function receive(purpose, message) {
  if (!acceptEmail(message.contact.address)) return;
  if (inbox.length === 50) inbox.shift();
  inbox.push({ purpose, address: message.contact.address, token: message.token });
  saveInbox();
}

saveInbox();
const app = createApp({
  databaseUrl: url.href,
  auth: { origin, rateLimitSecret: randomBytes(32), messageAdapter: {
    acceptsEmail: acceptEmail,
    sendVerification: message => receive('verify', message),
    sendPasswordReset: message => receive('reset', message),
    sendInvitation: message => receive('invitation', message),
  } },
  syntheticMedia: true,
});
let server;
let closing;
async function close() {
  if (closing) return closing;
  closing = app.close();
  await closing;
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
try {
  await app.listen({ host: '127.0.0.1', port: 0 });
  const port = app.server.address().port;
  server = storefront.createStorefrontServer({
    catalogApiPort: port, authApiPort: port,
    tls: { cert: readFileSync(lookup('cert.pem')), key: readFileSync(lookup('key.pem')) },
  });
  server.listen(4443, '127.0.0.1');
  await once(server, 'listening');
  process.stdout.write('Synthetic Dendro stage listening on loopback HTTPS\n');
} catch {
  await close();
  process.stderr.write('Could not start the synthetic staging preview.\n');
  process.exitCode = 1;
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    close().catch(() => { process.exitCode = 1; });
  });
}
