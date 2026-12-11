import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createTestMessageAdapter } from '../src/auth/messages.js';

export function organizationHarness(t, databaseUrl, remoteAddress, { syntheticMedia = false } = {}) {
  const adapter = createTestMessageAdapter();
  const origin = 'https://dendro.test';
  const app = createApp({
    databaseUrl,
    syntheticMedia,
    auth: { origin, messageAdapter: adapter, rateLimitSecret: 'isolated-organization-tests-only' },
  });
  t.after(() => app.close());
  const request = (method, path, { cookie, payload, site = origin, headers } = {}) => app.inject({
    method, url: '/api/v1' + path, payload, remoteAddress,
    headers: { ...(site !== null && { origin: site }), ...(cookie && { cookie }), ...headers },
  });

  async function login(email) {
    const payload = { email, password: 'synthetic organization password' };
    assert.equal((await request('POST', '/auth/register', { payload: { email } })).statusCode, 202);
    const [{ token }] = adapter.takeMessages();
    assert.equal((await request('POST', '/auth/verify', { payload: { token, password: payload.password } })).statusCode, 204);
    const result = await request('POST', '/auth/login', { payload });
    assert.equal(result.statusCode, 200);
    return { id: result.json().user.id, cookie: result.headers['set-cookie'].split(';')[0] };
  }

  return { request, login, adapter };
}
