import { tokenDigest, tokenPattern } from './crypto.js';

const cookieName = '__Host-dendro-session';
const cookieOptions = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const validToken = new RegExp(tokenPattern);

export const uuidField = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' };

export function bodySchema(properties) {
  return { body: { type: 'object', required: Object.keys(properties), properties, additionalProperties: false } };
}

export function emailContact(value) {
  const address = value.trim().toLowerCase();
  const [local, domain, extra] = address.split('@');
  const atom = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/;
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (extra !== undefined || !local || local.length > 64 || !local.split('.').every(part => atom.test(part)) ||
      !domain?.includes('.') || !domain.split('.').every(part => label.test(part))) return null;
  return { kind: 'email', address };
}

export function readSession(cookie = '') {
  const values = cookie.split(';').map(value => value.trim()).filter(value => value.startsWith(`${cookieName}=`));
  if (values.length !== 1) return null;
  const token = values[0].slice(cookieName.length + 1);
  return validToken.test(token) ? tokenDigest(token) : null;
}

export function writeCookie(reply, token, seconds) {
  reply.header('Set-Cookie', `${cookieName}=${token}; ${cookieOptions}; Max-Age=${seconds}`);
}

export function protectSessionRoutes(app, origin) {
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.headers.origin !== origin) {
      return reply.code(403).send({ error: 'invalid_origin' });
    }
  });
}
