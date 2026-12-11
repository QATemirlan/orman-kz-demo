import assert from 'node:assert/strict';
import test from 'node:test';
import { readTestAuthConfig } from '../src/config.js';

const environment = {
  AUTH_MESSAGE_TRANSPORT: 'memory',
  AUTH_ORIGIN: 'https://dendro.test',
  AUTH_RATE_LIMIT_SECRET: 'synthetic-key-only-for-configuration',
  DATABASE_URL: 'postgresql://dendro_app:synthetic@127.0.0.1/dendro_ci',
};

test('the authentication test transport is opt-in', () => {
  assert.equal(readTestAuthConfig({}, '127.0.0.1'), null);
  assert.equal(readTestAuthConfig(environment, '127.0.0.1').origin, 'https://dendro.test');
});

test('test transport rejects production, external listening addresses and remote databases', () => {
  assert.throws(() => readTestAuthConfig({ ...environment, NODE_ENV: 'production' }, '127.0.0.1'), /loopback development/);
  assert.throws(() => readTestAuthConfig(environment, '0.0.0.0'), /loopback development/);
  assert.throws(() => readTestAuthConfig({ ...environment, DATABASE_URL: environment.DATABASE_URL.replace('127.0.0.1', 'database.test') }, '127.0.0.1'), /allowed loopback/);
});

test('test authentication requires a trusted HTTPS origin and a sufficiently long rate key', () => {
  assert.throws(() => readTestAuthConfig({ ...environment, AUTH_ORIGIN: 'http://dendro.test' }, '127.0.0.1'), /HTTPS origin/);
  assert.throws(() => readTestAuthConfig({ ...environment, AUTH_ORIGIN: 'https://alice@dendro.test' }, '127.0.0.1'), /HTTPS origin/);
  assert.throws(() => readTestAuthConfig({ ...environment, AUTH_RATE_LIMIT_SECRET: 'short' }, '127.0.0.1'), /at least 32 bytes/);
});
