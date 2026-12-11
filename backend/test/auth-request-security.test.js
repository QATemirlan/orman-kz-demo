import assert from 'node:assert/strict';
import test from 'node:test';
import { clientIp, createScryptLimiter } from '../src/auth/request-security.js';

test('only an explicitly trusted loopback peer can supply a single validated address', () => {
  assert.equal(clientIp('127.0.0.1', '203.0.113.8', false), '127.0.0.1');
  assert.equal(clientIp('192.0.2.4', '203.0.113.8', true), '192.0.2.4');
  assert.equal(clientIp('::ffff:127.0.0.1', '2001:0db8::1', true), '2001:db8::1');
  assert.equal(clientIp('127.0.0.1', undefined, true), null);
  assert.equal(clientIp('127.0.0.1', '203.0.113.8, 203.0.113.9', true), null);
  assert.equal(clientIp('127.0.0.1', 'fe80::1%eth0', true), null);
});

test('scrypt admission has no waiting queue and releases capacity after errors', async () => {
  const run = createScryptLimiter();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const a = run(() => first.promise);
  const b = run(() => second.promise);
  assert.equal(await run(() => assert.fail('over capacity')), undefined);
  first.reject(new Error('synthetic failure'));
  await assert.rejects(a, /synthetic failure/);
  assert.equal(await run(async () => false), false);
  second.resolve('done');
  assert.equal(await b, 'done');
});
