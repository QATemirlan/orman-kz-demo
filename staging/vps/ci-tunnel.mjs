import { createConnection, createServer } from 'node:net';
import { once } from 'node:events';

const { DENDRO_LITE_ROOT, GITHUB_ACTIONS } = process.env;
if (GITHUB_ACTIONS !== 'true' || !DENDRO_LITE_ROOT) throw new Error('This listener is reserved for the GitHub runner');

const relay = createServer(client => {
  const upstream = createConnection(DENDRO_LITE_ROOT + '/live/runtime/stage.sock');
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.pipe(upstream);
  upstream.pipe(client);
});
relay.listen(4443, '127.0.0.1');
await once(relay, 'listening');
