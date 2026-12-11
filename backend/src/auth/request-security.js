import { isIP } from 'node:net';

const loopback = new Set(['127.0.0.1', '::1', '::ffff:7f00:1']);

function normalizeIp(value) {
  if (typeof value !== 'string' || value.includes('%')) return null;
  const version = isIP(value);
  if (version === 4) return value;
  if (version === 6) return new URL(`http://[${value}]/`).hostname.slice(1, -1);
  return null;
}

export function clientIp(peerAddress, forwardedFor, trustLoopbackProxy) {
  const peer = normalizeIp(peerAddress);
  if (!trustLoopbackProxy || !loopback.has(peer)) return peer;
  return normalizeIp(forwardedFor);
}

export function createScryptLimiter(limit = 2) {
  let inFlight = 0;
  return async work => {
    if (inFlight >= limit) return undefined;
    inFlight++;
    try {
      return await work();
    } finally {
      inFlight--;
    }
  };
}
