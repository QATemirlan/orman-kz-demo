import { createHmac } from 'node:crypto';
import { createToken, hashPassword, tokenDigest, tokenPattern, verifyPassword } from './crypto.js';
import { createAuthStore } from './store.js';
import { bodySchema, emailContact, protectSessionRoutes, readSession, writeCookie } from './http.js';
import { clientIp, createScryptLimiter } from './request-security.js';

const challengeLifetime = 30 * 60;
const recoveryLifetime = 15 * 60;
const sessionLifetime = 8 * 60 * 60;
const rateWindow = 15 * 60;
const accepted = { status: 'accepted' };
const invalidCredentials = { error: 'invalid_credentials' };
const emailField = { type: 'string', minLength: 3, maxLength: 254 };
const passwordField = { type: 'string', minLength: 1, maxLength: 128 };

export async function authRoutes(app, { pool, origin, messageAdapter, rateLimitSecret, trustLoopbackProxy = false }) {
  const auth = createAuthStore(pool);
  const runScrypt = createScryptLimiter();
  const rateKey = (...parts) => createHmac('sha256', rateLimitSecret).update(JSON.stringify(parts)).digest();

  protectSessionRoutes(app, origin);

  app.setErrorHandler((error, request, reply) => {
    if (error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'invalid_request' });
    }
    request.log.error('Authentication request failed');
    return reply.code(500).send({ error: 'internal_error' });
  });

  async function allowed(reply, request, action, ipLimit, contact, contactLimit) {
    const ip = clientIp(request.raw.socket.remoteAddress, request.headers['x-forwarded-for'], trustLoopbackProxy);
    if (!ip) {
      reply.code(400).send({ error: 'invalid_client_ip' });
      return false;
    }
    if (await auth.allowAttempt(rateKey(action, 'ip', ip), ipLimit, rateWindow) &&
        (!contact || await auth.allowAttempt(rateKey(action, 'contact', contact.kind, contact.address), contactLimit, rateWindow))) {
      return true;
    }
    reply.header('Retry-After', String(rateWindow)).code(429).send({ error: 'rate_limited' });
    return false;
  }

  function busy(reply) {
    return reply.header('Retry-After', '1').code(503).send({ error: 'auth_busy' });
  }

  app.post('/auth/register', { schema: bodySchema({ email: emailField }) }, async (request, reply) => {
    const contact = emailContact(request.body.email);
    if (!contact || !messageAdapter.acceptsEmail(contact.address)) return reply.code(400).send({ error: 'invalid_email' });
    if (!await allowed(reply, request, 'register', 12, contact, 3)) return reply;

    const token = createToken();
    if (await auth.issueRegistration(contact, tokenDigest(token), challengeLifetime)) {
      try {
        await messageAdapter.sendVerification({ contact, token });
      } catch {
        request.log.error('Verification message adapter failed');
      }
    }
    return reply.code(202).send(accepted);
  });

  app.post('/auth/verify', {
    schema: bodySchema({ token: { type: 'string', pattern: tokenPattern }, password: passwordField }),
  }, async (request, reply) => {
    const { token, password } = request.body;
    const length = [...password.normalize('NFC')].length;
    if (length < 15 || length > 128) return reply.code(400).send({ error: 'invalid_password' });
    if (!await allowed(reply, request, 'verify', 20)) return reply;

    const digest = tokenDigest(token);
    if (!await auth.hasPendingRegistration(digest)) return reply.code(400).send({ error: 'invalid_verification' });
    const passwordHash = await runScrypt(() => hashPassword(password));
    if (passwordHash === undefined) return busy(reply);
    if (!await auth.completeRegistration(digest, passwordHash)) {
      return reply.code(400).send({ error: 'invalid_verification' });
    }
    return reply.code(204).send();
  });

  app.post('/auth/login', { schema: bodySchema({ email: emailField, password: passwordField }) }, async (request, reply) => {
    const contact = emailContact(request.body.email);
    if (!contact || !messageAdapter.acceptsEmail(contact.address)) return reply.code(400).send({ error: 'invalid_email' });
    if (!await allowed(reply, request, 'login', 30, contact, 5)) return reply;

    const account = await auth.findCredentials(contact);
    const valid = await runScrypt(() => verifyPassword(request.body.password, account?.password_hash));
    if (valid === undefined) return busy(reply);
    if (!valid || !account || account.mfa_required) {
      return reply.code(401).send(invalidCredentials);
    }

    const token = createToken();
    if (!await auth.createSession(account.id, account.password_hash, tokenDigest(token), sessionLifetime, readSession(request.headers.cookie))) {
      return reply.code(401).send(invalidCredentials);
    }
    writeCookie(reply, token, sessionLifetime);
    return { user: { id: account.id } };
  });

  app.post('/auth/logout', async (request, reply) => {
    const digest = readSession(request.headers.cookie);
    if (digest) await auth.revokeSession(digest);
    writeCookie(reply, '', 0);
    return reply.code(204).send();
  });

  app.post('/auth/logout-all', async (request, reply) => {
    const digest = readSession(request.headers.cookie);
    const account = digest && await auth.findSession(digest);
    if (!account || !await auth.revokeAllSessions(account.id, digest)) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    writeCookie(reply, '', 0);
    return reply.code(204).send();
  });

  app.post('/auth/recover', { schema: bodySchema({ email: emailField }) }, async (request, reply) => {
    const contact = emailContact(request.body.email);
    if (!contact || !messageAdapter.acceptsEmail(contact.address)) return reply.code(400).send({ error: 'invalid_email' });
    if (!await allowed(reply, request, 'recover', 12, contact, 3)) return reply;

    const token = createToken();
    if (await auth.issuePasswordReset(contact, tokenDigest(token), recoveryLifetime)) {
      try {
        await messageAdapter.sendPasswordReset({ contact, token, purpose: 'reset_password' });
      } catch {
        request.log.error('Password reset message adapter failed');
      }
    }
    return reply.code(202).send(accepted);
  });

  app.post('/auth/reset', {
    schema: bodySchema({ token: { type: 'string', pattern: tokenPattern }, password: passwordField }),
  }, async (request, reply) => {
    const { token, password } = request.body;
    const length = [...password.normalize('NFC')].length;
    if (length < 15 || length > 128) return reply.code(400).send({ error: 'invalid_password' });
    if (!await allowed(reply, request, 'reset', 20)) return reply;

    const digest = tokenDigest(token);
    const challenge = await auth.findPasswordReset(digest);
    if (!challenge) return reply.code(400).send({ error: 'invalid_verification' });
    const passwordHash = await runScrypt(() => hashPassword(password));
    if (passwordHash === undefined) return busy(reply);
    if (!await auth.completePasswordReset(challenge.user_id, digest, passwordHash)) {
      return reply.code(400).send({ error: 'invalid_verification' });
    }
    writeCookie(reply, '', 0);
    return reply.code(204).send();
  });

  app.get('/me', async (request, reply) => {
    const digest = readSession(request.headers.cookie);
    const account = digest && await auth.findSession(digest);
    if (!account) return reply.code(401).send({ error: 'unauthenticated' });
    return { user: { id: account.id } };
  });
}
