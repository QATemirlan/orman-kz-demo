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
      headers: { ...(site !== null && { origin: site }), ...(cookie && { cookie }) },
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
    for (const site of [null, 'null', `${origin}, https://other.test`]) {
      assert.equal((await send('/auth/register', { payload: { email: 'owner@dendro.test' }, site })).statusCode, 403);
    }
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
    assert.equal((await send('/auth/logout', { cookie, site: null })).statusCode, 403);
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

  await t.test('parallel registrations and different tokens never replace the first credential or leave an orphan', async () => {
    const email = 'parallel@dendro.test';
    const before = await migrator.query('SELECT count(*)::integer AS count FROM dendro.auth_users');
    const requests = await Promise.all([register(email), register(email)]);
    assert.deepEqual(requests.map(res => res.statusCode), [202, 202]);
    const deliveries = messages.takeMessages();
    assert.equal(deliveries.length, 2);
    const alternate = 'another synthetic passphrase';
    const checks = await Promise.all([verify(deliveries[0].token), verify(deliveries[1].token, alternate)]);
    assert.deepEqual(checks.map(res => res.statusCode).sort(), [204, 400]);
    const after = await migrator.query('SELECT count(*)::integer AS count FROM dendro.auth_users');
    assert.equal(after.rows[0].count, before.rows[0].count + 1);
    assert.equal((await register(email)).statusCode, 202);
    assert.deepEqual(messages.takeMessages(), []);
    assert.equal((await login(email, checks[0].statusCode === 204 ? password : alternate)).statusCode, 200);
    assert.equal((await login(email, checks[0].statusCode === 204 ? alternate : password)).statusCode, 401);
  });

  await t.test('disabled accounts cannot log in or use a previously issued session', async () => {
    const email = 'disabled@dendro.test';
    assert.equal((await register(email)).statusCode, 202);
    const [{ token }] = messages.takeMessages();
    assert.equal((await verify(token)).statusCode, 204);
    const loggedIn = await login(email);
    assert.equal(loggedIn.statusCode, 200);
    const before = loggedIn.headers['set-cookie'].split(';')[0];
    await migrator.query('UPDATE dendro.auth_users SET disabled_at = now() WHERE id = $1', [loggedIn.json().user.id]);
    assert.equal((await me(before)).statusCode, 401);
    const blocked = await login(email);
    assert.equal(blocked.statusCode, 401);
    assert.deepEqual(blocked.json(), { error: 'invalid_credentials' });
    assert.equal(blocked.headers['set-cookie'], undefined);
  });

  await t.test('only the trusted loopback proxy can supply one client IP', async t => {
    const proxied = createApp({
      databaseUrl,
      auth: {
        origin, messageAdapter: createTestMessageAdapter(), rateLimitSecret: 'isolated-test-key-for-proxy-suite',
        trustLoopbackProxy: true,
      },
    });
    t.after(() => proxied.close());
    const request = (peer, forwarded, index) => proxied.inject({
      method: 'POST', url: '/api/v1/auth/register', remoteAddress: peer,
      headers: { origin, ...(forwarded !== undefined && { 'x-forwarded-for': forwarded }) },
      payload: { email: `proxy-${index}@dendro.test` },
    });
    for (const bad of [undefined, '203.0.113.1, 203.0.113.2', 'unknown']) {
      const response = await request('127.0.0.1', bad, 0);
      assert.deepEqual(response.json(), { error: 'invalid_client_ip' });
      assert.equal(response.statusCode, 400);
    }
    for (let index = 1; index <= 12; index++) {
      assert.equal((await request('192.0.2.200', `203.0.113.${index}`, index)).statusCode, 202);
    }
    assert.equal((await request('192.0.2.200', '203.0.113.13', 13)).statusCode, 429);
    assert.equal((await request('127.0.0.1', '203.0.113.13', 13)).statusCode, 202);
  });
}
