import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { readLocalDatabaseUrl } from '../src/config.js';
import { migrate } from '../src/migrations.js';
import { authScenarios } from '../test-support/auth-scenarios.js';
import { recoveryScenarios } from '../test-support/recovery-scenarios.js';
import { companyScenarios } from '../test-support/company-scenarios.js';
import { quoteScenarios } from '../test-support/quote-scenarios.js';
import { requestScenarios } from '../test-support/request-scenarios.js';
import { listingScenarios } from '../test-support/listing-scenarios.js';
import { moderationScenarios } from '../test-support/moderation-scenarios.js';
import { mediaScenarios } from '../test-support/media-scenarios.js';
import { referenceTreeScenarios } from '../test-support/reference-tree-scenarios.js';
import { catalogScenarios } from '../test-support/catalog-scenarios.js';
import { companyAccessScenarios } from '../test-support/company-access-scenarios.js';

const runFile = promisify(execFile);
const migratorUrl = readLocalDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL', ['dendro_ci']);
const appUrl = readLocalDatabaseUrl(process.env, 'DATABASE_URL', ['dendro_ci']);

const livePath = '/api/v1/health/live';
const readyPath = '/api/v1/health/ready';

test('starts with an empty database and exercises migrations, readiness and database grants', async t => {
  const app = createApp({ databaseUrl: appUrl.href });
  const migrator = new pg.Client({ connectionString: migratorUrl.href, connectionTimeoutMillis: 2000 });
  const reader = new pg.Client({ connectionString: appUrl.href, connectionTimeoutMillis: 2000 });

  t.after(async () => {
    await Promise.all([app.close(), migrator.end(), reader.end()]);
  });

  await migrator.connect();
  await reader.connect();

  await t.test('is live but not ready before migrations', async () => {
    const live = await app.inject(livePath);
    assert.equal(live.statusCode, 200);
    assert.deepEqual(live.json(), { status: 'ok' });

    const ready = await app.inject(readyPath);
    assert.equal(ready.statusCode, 503);
    assert.deepEqual(ready.json(), { status: 'unavailable' });
  });

  await t.test('serializes concurrent migration runners and becomes ready', async () => {
    const results = await Promise.all([migrate(migratorUrl.href), migrate(migratorUrl.href)]);
    assert.deepEqual(results.map(list => list.length).sort(), [0, 14]);
    assert.equal((await migrate(migratorUrl.href)).length, 0);

    const applied = await migrator.query('SELECT name FROM dendro_migrations.migrations');
    assert.equal(applied.rowCount, 14);

    const ready = await app.inject(readyPath);
    assert.equal(ready.statusCode, 200);
    assert.deepEqual(ready.json(), { status: 'ok' });
  });

  await t.test('loads only synthetic localized entries and can repeat the seed', async () => {
    await runFile(process.execPath, ['scripts/seed-demo.js']);
    await runFile(process.execPath, ['scripts/seed-demo.js']);

    const regions = await reader.query('SELECT code, parent_code, name_ru, name_kk FROM dendro.regions ORDER BY code');
    assert.equal(regions.rowCount, 3);
    assert.deepEqual(regions.rows.find(row => row.code === 'DEMO-ALA'), {
      code: 'DEMO-ALA',
      parent_code: 'DEMO-KZ',
      name_ru: 'Тестовый Алматы',
      name_kk: 'Сынақ Алматы',
    });
    assert.equal((await reader.query('SELECT code FROM dendro.units')).rowCount, 2);
    const categories = await reader.query('SELECT code, parent_code FROM dendro.plant_categories ORDER BY code');
    assert.deepEqual(categories.rows, [
      { code: 'DEMO-CONIFERS', parent_code: 'DEMO-PLANTS' },
      { code: 'DEMO-PLANTS', parent_code: null },
    ]);
  });

  await t.test('accepts new codes and rejects invalid references, translations and precision', async () => {
    await migrator.query(
      'INSERT INTO dendro.regions (code, parent_code, name_ru, name_kk) VALUES ($1, $2, $3, $4)',
      ['DEMO-REGION', 'DEMO-KZ', 'Тестовый регион', 'Сынақ өңірі'],
    );
    await assert.rejects(
      migrator.query("INSERT INTO dendro.regions VALUES ('DEMO-REGION', NULL, 'Тест', 'Сынақ')"),
      { code: '23505' },
    );
    await assert.rejects(
      migrator.query("INSERT INTO dendro.regions VALUES ('DEMO-MISSING-PARENT', 'DEMO-UNKNOWN', 'Тест', 'Сынақ')"),
      { code: '23503' },
    );
    await assert.rejects(
      migrator.query("INSERT INTO dendro.units VALUES ('DEMO-BAD-PRECISION', 'Тест', 'Сынақ', 7)"),
      { code: '23514' },
    );
    await assert.rejects(
      migrator.query("INSERT INTO dendro.plant_categories VALUES ('DEMO-BLANK', NULL, 'Тест', ' ')"),
      { code: '23514' },
    );
  });

  await t.test('application role cannot write, use migration history or create tables', async () => {
    assert.equal((await reader.query('SELECT current_user AS role')).rows[0].role, 'dendro_app');
    await assert.rejects(reader.query("UPDATE dendro.units SET name_ru = 'Тест'"), { code: '42501' });
    await assert.rejects(reader.query('CREATE TABLE dendro.denied (id integer)'), { code: '42501' });
    await assert.rejects(reader.query('CREATE TEMP TABLE denied (id integer)'), { code: '42501' });
    await assert.rejects(reader.query('SELECT name FROM dendro_migrations.migrations'), { code: '42501' });
  });

  await t.test('readiness fails after a required database grant is removed and recovers when it is restored', async () => {
    await migrator.query('REVOKE SELECT ON dendro.units FROM dendro_app');
    try {
      const ready = await app.inject(readyPath);
      assert.equal(ready.statusCode, 503);
      assert.deepEqual(ready.json(), { status: 'unavailable' });
      assert.equal((await app.inject(livePath)).statusCode, 200);
    } finally {
      await migrator.query('GRANT SELECT ON dendro.units TO dendro_app');
    }
    assert.equal((await app.inject(readyPath)).statusCode, 200);
  });

  await t.test('authentication endpoints are absent unless an adapter is configured', async () => {
    assert.equal((await app.inject('/api/v1/me')).statusCode, 404);
  });

  await referenceTreeScenarios(t, migratorUrl.href, migrator, reader);
  await catalogScenarios(t, app, migrator, reader);
  await authScenarios(t, appUrl.href, migrator);
  await recoveryScenarios(t, appUrl.href, migrator, reader);
  await companyScenarios(t, appUrl.href, migrator, reader);
  await companyAccessScenarios(t, appUrl.href, migrator, reader);
  await mediaScenarios(t, appUrl.href, migrator, reader);
  await moderationScenarios(t, appUrl.href, migrator, reader);
  await listingScenarios(t, appUrl.href, migrator, reader);
  await requestScenarios(t, appUrl.href, migrator, reader);
  await quoteScenarios(t, appUrl.href, migrator, reader);
});

test('reports unavailability without database details when PostgreSQL cannot be reached', async t => {
  const unreachable = new URL(appUrl);
  unreachable.port = '1';
  const app = createApp({ databaseUrl: unreachable.href });
  t.after(() => app.close());

  const ready = await app.inject(readyPath);
  assert.equal(ready.statusCode, 503);
  assert.deepEqual(ready.json(), { status: 'unavailable' });
  assert.equal((await app.inject(livePath)).statusCode, 200);
});
