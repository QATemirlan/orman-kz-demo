import https from 'node:https';
import { readFileSync } from 'node:fs';
import { socketPath } from './connection.mjs';

const request = https.get({
  socketPath,
  hostname: '127.0.0.1',
  path: '/api/v1/market/catalog',
  ca: readFileSync('/run/stage/cert.pem'),
}, response => {
  response.resume();
  response.once('end', () => { process.exitCode = response.statusCode === 200 ? 0 : 1; });
  response.once('error', () => { process.exitCode = 1; });
});
request.setTimeout(3000, () => request.destroy());
request.once('error', () => { process.exitCode = 1; });
