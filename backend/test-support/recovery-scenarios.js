import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createTestMessageAdapter } from '../src/auth/messages.js';
import { tokenDigest } from '../src/auth/crypto.js';

const origin = 'https://dendro.test';
const previous = 'synthetic original password';
const updated = 'synthetic replacement password';

export async function recoveryScenarios(t, databaseUrl, migrator, reader) {
  const adapter = createTestMessageAdapter();
  const app = createApp({
    databaseUrl,
    auth: { origin, messageAdapter: adapter, rateLimitSecret: 'test-recovery-feature-entropy-only' },
  });
  t.after(() => app.close());
  const send = (path, payload, cookie, method = 'POST') => app.inject({
    method, url: '/api/v1' + path, payload, headers: { origin, ...(cookie && { cookie }) },
    remoteAddress: '198.51.100.45',
  });
  const login = (email, password) => send('/auth/login', { email, password });
  const me = cookie => send('/me', undefined, cookie, 'GET');
  const cookie = response => response.headers['set-cookie'].split(';')[0];

  async function account(email) {
    assert.equal((await send('/auth/register', { email })).statusCode, 202);
    const [{ token }] = adapter.takeMessages();
    assert.equal((await send('/auth/verify', { token, password: previous })).statusCode, 204);
  }

  await t.test('recovery is generic, expires, invalidates competing tokens and revokes old sessions', async () => {
    const email = 'recovery@dendro.test';
    await account(email);
    const first = await login(email, previous);
    const second = await login(email, previous);
    const userId = first.json().user.id;
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);

    const absent = await send('/auth/recover', { email: 'absent-recovery@dendro.test' });
    assert.deepEqual(adapter.takeMessages(), []);
    const present = await send('/auth/recover', { email });
    assert.equal(present.statusCode, 202);
    assert.equal(absent.statusCode, present.statusCode);
    assert.deepEqual(absent.json(), present.json());
    const [expired] = adapter.takeMessages();
    assert.equal(expired.purpose, 'reset_password');
    await migrator.query(`
      UPDATE dendro.auth_challenges SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
      WHERE token_hash = $1
    `, [tokenDigest(expired.token)]);
    assert.equal((await send('/auth/reset', { token: expired.token, password: updated })).statusCode, 400);

    await send('/auth/recover', { email });
    await send('/auth/recover', { email });
    const [valid, competing] = adapter.takeMessages();
    assert.equal((await send('/auth/verify', { token: valid.token, password: updated })).statusCode, 400);
    const results = await Promise.all([valid, competing].map(({ token }) =>
      send('/auth/reset', { token, password: updated })));
    assert.deepEqual(results.map(result => result.statusCode).sort(), [204, 400]);
    assert.equal((await send('/auth/reset', { token: valid.token, password: updated })).statusCode, 400);
    assert.equal((await login(email, previous)).statusCode, 401);
    assert.equal((await me(cookie(first))).statusCode, 401);
    assert.equal((await me(cookie(second))).statusCode, 401);

    const replacement = await login(email, updated);
    const another = await login(email, updated);
    assert.equal(replacement.statusCode, 200);
    assert.equal(another.statusCode, 200);
    assert.equal((await send('/auth/logout-all', undefined, cookie(replacement))).statusCode, 204);
    assert.equal((await me(cookie(another))).statusCode, 401);
    assert.equal((await send('/auth/logout-all', undefined, cookie(replacement))).statusCode, 401);

    const events = await migrator.query('SELECT action FROM dendro.auth_audit WHERE user_id = $1 ORDER BY occurred_at', [userId]);
    assert.deepEqual(events.rows.map(row => row.action), ['login', 'login', 'password_reset', 'login', 'login', 'logout_all']);
    await assert.rejects(reader.query('UPDATE dendro.auth_audit SET action = \'logout\''), { code: '42501' });
    await assert.rejects(reader.query('SELECT * FROM dendro.auth_audit'), { code: '42501' });
  });

  await t.test('a privileged account requiring MFA cannot use password-only sessions', async () => {
    const email = 'requires-mfa@dendro.test';
    await account(email);
    const previousSession = await login(email, previous);
    assert.equal(previousSession.statusCode, 200);
    const id = previousSession.json().user.id;
    await migrator.query('UPDATE dendro.auth_users SET mfa_required = true WHERE id = $1', [id]);
    assert.equal((await me(cookie(previousSession))).statusCode, 401);
    const blocked = await login(email, previous);
    assert.equal(blocked.statusCode, 401);
    assert.equal(blocked.headers['set-cookie'], undefined);
    await assert.rejects(reader.query(`
      INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at, assurance)
      VALUES ($1, $2, now() + interval '1 minute', 'mfa')
    `, [Buffer.alloc(32), id]), { code: '42501' });
  });
}
