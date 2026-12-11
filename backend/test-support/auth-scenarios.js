import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createTestMessageAdapter } from '../src/auth/messages.js';
import { createToken, tokenDigest } from '../src/auth/crypto.js';

const origin = 'https://dendro.test';
const password = 'a synthetic passphrase for tests';
const idPattern = /^[0-9a-f-]{36}$/;
const sessionCookiePattern = /^__Host-dendro-session=([A-Za-z0-9_-]{43});/;

export async function authScenarios(t, databaseUrl, migrator) {
  const messages = createTestMessageAdapter();
  const app = createApp({
    databaseUrl,
    auth: { origin, messageAdapter: messages, rateLimitSecret: 'synthetic-rate-limit-key-only-for-suite' },
  });
  t.after(() => app.close());

  const send = (endpoint, { method = 'POST', payload, cookie, site = origin, ip = '192.0.2.1' } = {}) =>
    app.inject({
      method,
      url: '/api/v1' + endpoint,
      payload,
      remoteAddress: ip,
      headers: { origin: site, ...(cookie && { cookie }) },
    });
  const register = email => send('/auth/register', { payload: { email } });
  const verify = (token, value = password) => send('/auth/verify', { payload: { token, password: value } });
  const login = (email, value = password, options = {}) =>
    send('/auth/login', { payload: { email, password: value }, ...options });
  const me = cookie => send('/me', { method: 'GET', cookie });
  let cookie;
  let userId;

  await t.test('rejects invalid data, real addresses and cross-origin changes', async () => {
    assert.equal((await register('person@example.com')).statusCode, 400);
    assert.equal((await register('person..dot@dendro.test')).statusCode, 400);
    assert.equal((await send('/auth/register', { payload: { email: 1234 } })).statusCode, 400);
    assert.equal((await send('/auth/register', { payload: { email: 'owner@dendro.test', password } })).statusCode, 400);
    assert.equal((await send('/auth/register', { payload: { email: 'owner@dendro.test' }, site: 'https://other.test' })).statusCode, 403);
    assert.equal((await verify('bad-token')).statusCode, 400);
    assert.deepEqual(messages.takeMessages(), []);
  });

  await t.test('requires contact proof before creating credentials and only consumes a token once', async () => {
    const request = await register('  Owner@Dendro.Test ');
    assert.equal(request.statusCode, 202);
    assert.deepEqual(request.json(), { status: 'accepted' });
    const [delivery] = messages.takeMessages();
    assert.deepEqual(delivery.contact, { kind: 'email', address: 'owner@dendro.test' });
    assert.ok(!request.body.includes(delivery.token));

    assert.equal((await login('owner@dendro.test')).statusCode, 401);
    const weak = await verify(delivery.token, 'too-short');
    assert.equal(weak.statusCode, 400);
    assert.deepEqual(weak.json(), { error: 'invalid_password' });

    const proofs = await Promise.all([verify(delivery.token), verify(delivery.token)]);
    assert.deepEqual(proofs.map(proof => proof.statusCode).sort(), [204, 400]);
    const existing = await register('owner@dendro.test');
    assert.equal(existing.statusCode, request.statusCode);
    assert.deepEqual(existing.json(), request.json());
    assert.deepEqual(messages.takeMessages(), []);

    const { rows: [saved] } = await migrator.query(`
      SELECT p.password_hash, c.address
      FROM dendro.auth_passwords p JOIN dendro.auth_contacts c ON c.user_id = p.user_id
      WHERE c.address = 'owner@dendro.test'
    `);
    assert.match(saved.password_hash, /^scrypt-v1\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    assert.notEqual(saved.password_hash, password);
  });

  await t.test('rejects expired or unknown verification without creating an account', async () => {
    assert.equal((await register('expired@dendro.test')).statusCode, 202);
    const [{ token }] = messages.takeMessages();
    await migrator.query(`
      UPDATE dendro.auth_challenges
      SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
      WHERE token_hash = $1
    `, [tokenDigest(token)]);
    const expired = await verify(token);
    const unknown = await verify(createToken());
    assert.equal(expired.statusCode, 400);
    assert.equal(unknown.statusCode, 400);
    assert.deepEqual(expired.json(), unknown.json());
  });

  await t.test('does not reveal whether login failed for an unknown or existing contact', async () => {
    const wrong = await login('owner@dendro.test', 'wrong password');
    const unknown = await login('unknown@dendro.test', 'wrong password');
    assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.statusCode, 401);
    assert.deepEqual(wrong.json(), unknown.json());
    assert.equal(wrong.headers['set-cookie'], undefined);
    assert.equal(unknown.headers['set-cookie'], undefined);
  });

  await t.test('creates a secure cookie with a digest in the database and rotates the prior session', async () => {
    const original = await login('owner@dendro.test');
    assert.equal(original.statusCode, 200);
    userId = original.json().user.id;
    assert.match(userId, idPattern);
    const rawCookie = original.headers['set-cookie'];
    const [, token] = rawCookie.match(sessionCookiePattern);
    for (const attr of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Max-Age=28800']) {
      assert.ok(rawCookie.split('; ').includes(attr), attr);
    }
    assert.doesNotMatch(rawCookie, /Domain=/i);
    const { rows: [session] } = await migrator.query(
      'SELECT token_hash FROM dendro.auth_sessions WHERE user_id = $1', [userId],
    );
    assert.deepEqual(session.token_hash, tokenDigest(token));

    const originalCookie = rawCookie.split(';')[0];
    assert.deepEqual((await me(originalCookie)).json(), { user: { id: userId } });
    const replacement = await login('owner@dendro.test', password, { cookie: originalCookie });
    assert.equal(replacement.statusCode, 200);
    cookie = replacement.headers['set-cookie'].split(';')[0];
    assert.notEqual(cookie, originalCookie);
    assert.equal((await me(originalCookie)).statusCode, 401);
    assert.deepEqual((await me(cookie)).json(), { user: { id: userId } });
  });

  await t.test('blocks cross-origin logout, revokes the server session and rejects expired sessions', async () => {
    const forbidden = await send('/auth/logout', { cookie, site: 'https://other.test' });
    assert.equal(forbidden.statusCode, 403);
    assert.equal((await me(cookie)).statusCode, 200);

    const logout = await send('/auth/logout', { cookie });
    assert.equal(logout.statusCode, 204);
    assert.match(logout.headers['set-cookie'], /Max-Age=0/);
    assert.equal((await me(cookie)).statusCode, 401);
    assert.equal((await send('/auth/logout', { cookie })).statusCode, 204);

    const session = await login('owner@dendro.test');
    assert.equal(session.statusCode, 200);
    const expiredCookie = session.headers['set-cookie'].split(';')[0];
    await migrator.query(`
      UPDATE dendro.auth_sessions
      SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
      WHERE user_id = $1 AND revoked_at IS NULL
    `, [userId]);
    assert.equal((await me(expiredCookie)).statusCode, 401);
  });

  await t.test('enforces the same account throttle across IPs for missing accounts', async () => {
    const email = 'throttled@dendro.test';
    for (let index = 1; index <= 5; index++) {
      assert.equal((await login(email, 'wrong password', { ip: `198.51.100.${index}` })).statusCode, 401);
    }
    const limited = await login(email, 'wrong password', { ip: '198.51.100.6' });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.headers['retry-after'], '900');
    assert.deepEqual(limited.json(), { error: 'rate_limited' });
  });
}
