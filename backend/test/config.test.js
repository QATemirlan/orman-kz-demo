import assert from 'node:assert/strict';
import test from 'node:test';
import { readConfig, readLocalDatabaseUrl } from '../src/config.js';

const databaseUrl = 'postgresql://dendro_app:synthetic@127.0.0.1/dendro_ci';

test('defaults to the loopback interface and a separate backend port', () => {
  assert.deepEqual(readConfig({ DATABASE_URL: databaseUrl }), {
    host: '127.0.0.1',
    port: 3001,
    databaseUrl,
  });
});

test('rejects missing or invalid PostgreSQL URLs without including their values', () => {
  assert.throws(() => readConfig({}), /DATABASE_URL must be a PostgreSQL/);
  assert.throws(() => readConfig({ DATABASE_URL: 'https://demo:synthetic@example.invalid/' }), error => {
    assert.match(error.message, /DATABASE_URL must specify/);
    assert.doesNotMatch(error.message, /synthetic|example\.invalid/);
    return true;
  });
});

test('rejects invalid ports and bind addresses', () => {
  for (const port of ['', 'abc', '0', '65536', '3001.5']) {
    assert.throws(() => readConfig({ DATABASE_URL: databaseUrl, PORT: port }), /PORT must be/);
  }
  assert.throws(() => readConfig({ DATABASE_URL: databaseUrl, HOST: '127.0.0.1 ' }), /HOST must specify/);
});

test('only permits synthetic data tools to use an allowed loopback database', () => {
  const localUrl = value => readLocalDatabaseUrl({ DATABASE_URL: value }, 'DATABASE_URL', ['dendro_ci']);
  assert.equal(localUrl(databaseUrl).href, databaseUrl);
  for (const value of [
    databaseUrl.replace('127.0.0.1', 'example.invalid'),
    databaseUrl.replace('dendro_ci', 'other_database'),
    `${databaseUrl}?host=example.invalid`,
    `${databaseUrl}?dbname=other_database`,
  ]) {
    assert.throws(() => localUrl(value), /allowed loopback database without URL options/);
  }
});
