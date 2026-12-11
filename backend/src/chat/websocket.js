import { createHmac } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { readSession } from '../auth/http.js';
import { createAuthStore } from '../auth/store.js';
import { conversationId } from './routes.js';
import { appendMessage, chatAccess } from './store.js';

const socketPath = /^\/api\/v1\/conversations\/([0-9a-f-]+)\/socket$/i;

function reject(socket, status) {
  const phrases = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 503: 'Service Unavailable' };
  socket.end(`HTTP/1.1 ${status} ${phrases[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function send(socket, message) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 65536) socket.terminate();
  else socket.send(JSON.stringify(message));
}

function parsePayload(data, binary) {
  if (binary) return null;
  try {
    const input = JSON.parse(data.toString());
    if (!input || input.type !== 'send' || typeof input.clientId !== 'string' ||
        !conversationId.test(input.clientId) || typeof input.text !== 'string' || input.text.includes('\0') ||
        Object.keys(input).length !== 3) return null;
    const text = input.text.trim();
    return text && text.length <= 2000 ? { clientId: input.clientId.toLowerCase(), text } : null;
  } catch {
    return null;
  }
}

export function installChatSockets(app, { pool, origin, rateLimitSecret }) {
  const server = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
  const auth = createAuthStore(pool);
  const connections = new Map();
  let pending = 0;

  async function stillAllowed(client) {
    const account = await auth.findSession(client.digest);
    return account?.id === client.actor && Boolean(await chatAccess(pool, client.id, client.company, client.actor));
  }

  async function publish(sender, message) {
    const peers = [...connections.entries()].filter(([socket, client]) =>
      socket !== sender && socket.readyState === WebSocket.OPEN && client.id === connections.get(sender)?.id);
    await Promise.allSettled(peers.map(async ([socket, client]) => {
      if (await stillAllowed(client)) send(socket, { type: 'message', message });
      else socket.close(1008, 'access_revoked');
    }));
  }

  function accept(socket, client) {
    connections.set(socket, client);
    socket.once('close', () => connections.delete(socket));
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => { client.alive = true; });
    socket.on('message', async (data, binary) => {
      if (client.writing) return send(socket, { type: 'error', error: 'busy' });
      const input = parsePayload(data, binary);
      if (!input) return send(socket, { type: 'error', error: 'invalid_message' });
      client.writing = true;
      try {
        if (!await stillAllowed(client)) { socket.close(1008, 'access_revoked'); return; }
        const key = createHmac('sha256', rateLimitSecret).update('chat:' + client.actor).digest();
        if (!await auth.allowAttempt(key, 30, 60)) return send(socket, { type: 'error', error: 'rate_limited' });
        const result = await appendMessage(pool, client.id, client.company, client.actor, input);
        if (result.error === 'not_found') { socket.close(1008, 'access_revoked'); return; }
        if (result.error) return send(socket, { type: 'error', error: result.error, clientId: input.clientId });
        if (!result.replay) await publish(socket, result.message);
        send(socket, { type: 'ack', message: result.message });
      } catch {
        send(socket, { type: 'error', error: 'unavailable', clientId: input.clientId });
      } finally {
        client.writing = false;
      }
    });
  }

  async function upgrade(request, socket, head) {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(4500, () => socket.destroy());
    if (request.headers.origin !== origin) { reject(socket, 403); return; }
    if (pending + connections.size >= 32) { reject(socket, 503); return; }
    pending++;
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const id = socketPath.exec(url.pathname)?.[1];
      const company = url.searchParams.get('companyId');
      if (!id || !conversationId.test(id) || !company || !conversationId.test(company) ||
          url.searchParams.size !== 1) { reject(socket, 400); return; }
      const digest = readSession(request.headers.cookie);
      const account = digest && await auth.findSession(digest);
      if (!account) { reject(socket, 401); return; }
      if (!await chatAccess(pool, id, company, account.id)) { reject(socket, 404); return; }
      if ([...connections.values()].filter(item => item.actor === account.id).length >= 4) { reject(socket, 503); return; }
      if (socket.destroyed) return;
      socket.setTimeout(0);
      server.handleUpgrade(request, socket, head, upgraded => accept(upgraded, {
        id: id.toLowerCase(), company: company.toLowerCase(), digest, actor: account.id, alive: true, writing: false,
      }));
    } catch {
      if (!socket.destroyed) reject(socket, 503);
    } finally {
      pending--;
    }
  }

  let checking = false;
  const heartbeat = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      await Promise.allSettled([...connections].map(async ([socket, client]) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (!client.alive) { socket.terminate(); return; }
        if (!await stillAllowed(client)) { socket.close(1008, 'access_revoked'); return; }
        client.alive = false;
        socket.ping();
      }));
    } finally {
      checking = false;
    }
  }, 15000);
  heartbeat.unref();
  app.server.on('upgrade', upgrade);
  app.addHook('preClose', async () => {
    clearInterval(heartbeat);
    app.server.removeListener('upgrade', upgrade);
    for (const socket of connections.keys()) socket.terminate();
    server.close();
  });
}
