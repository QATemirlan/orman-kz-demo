import pg from 'pg';
import { readDatabaseUrl } from '../src/config.js';

try {
  const url = readDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL');
  if (!['127.0.0.1', '[::1]'].includes(url.hostname) || !['/dendro_dev', '/dendro_ci'].includes(url.pathname)) {
    throw new Error('demo seeding is only enabled for a loopback development or CI database');
  }

  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 1000 });
  try {
    await client.connect();
    await client.query(`
      BEGIN;
      INSERT INTO dendro.regions (code, parent_code, name_ru, name_kk) VALUES
        ('DEMO-KZ', NULL, 'Тестовый Казахстан', 'Сынақ Қазақстан'),
        ('DEMO-ALA', 'DEMO-KZ', 'Тестовый Алматы', 'Сынақ Алматы'),
        ('DEMO-ALA-AREA', 'DEMO-ALA', 'Тестовый район', 'Сынақ ауданы')
      ON CONFLICT (code) DO NOTHING;
      INSERT INTO dendro.units (code, name_ru, name_kk, decimal_places) VALUES
        ('DEMO-PIECE', 'Тестовая штука', 'Сынақ дана', 0),
        ('DEMO-METER', 'Тестовый метр', 'Сынақ метр', 2)
      ON CONFLICT (code) DO NOTHING;
      INSERT INTO dendro.plant_categories (code, parent_code, name_ru, name_kk) VALUES
        ('DEMO-PLANTS', NULL, 'Тестовые растения', 'Сынақ өсімдіктері'),
        ('DEMO-CONIFERS', 'DEMO-PLANTS', 'Тестовые хвойные', 'Сынақ қылқанжапырақтылары')
      ON CONFLICT (code) DO NOTHING;
      COMMIT;
    `);
  } finally {
    await client.end();
  }
  process.stdout.write('Synthetic reference data ready\n');
} catch {
  process.stderr.write('Seed failed. Check the migrated loopback development or CI database.\n');
  process.exitCode = 1;
}
