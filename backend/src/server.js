import { createApp } from './app.js';
import { readConfig, readTestAuthConfig } from './config.js';
import { readTelegramConfig } from './integrations/telegram.js';
import { createTestMessageAdapter } from './auth/messages.js';

let config;
let auth;
let telegram;
try {
  config = readConfig();
  telegram = readTelegramConfig(process.env);
  const testAuth = readTestAuthConfig(process.env, config.host);
  if (testAuth) auth = { ...testAuth, messageAdapter: createTestMessageAdapter() };
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const app = createApp({ databaseUrl: config.databaseUrl, logger: true, auth, syntheticMedia: Boolean(auth), telegram });

try {
  await app.listen({ host: config.host, port: config.port });
} catch {
  app.log.error('Backend could not start listening');
  await app.close();
  process.exit(1);
}

async function shutdown() {
  process.removeListener('SIGINT', shutdown);
  process.removeListener('SIGTERM', shutdown);
  try {
    await app.close();
  } catch {
    app.log.error('Backend could not shut down cleanly');
    process.exitCode = 1;
  }
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
