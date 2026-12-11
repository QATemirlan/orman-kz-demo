import pg from 'pg';
import { readLocalDatabaseUrl } from '../src/config.js';

try {
  const url = readLocalDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL', ['dendro_dev', 'dendro_ci', 'dendro_stage']);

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
      INSERT INTO dendro.plants (id, category_code, name_ru, name_kk, botanical_name, status) VALUES
        ('00000000-0000-4000-8000-000000000101', 'DEMO-CONIFERS', 'Тестовая сосна', 'Сынақ қарағайы', 'Pinus testiana', 'published'),
        ('00000000-0000-4000-8000-000000000102', 'DEMO-PLANTS', 'Тестовая яблоня', 'Сынақ алмасы', 'Malus testiana', 'published'),
        ('00000000-0000-4000-8000-000000000103', 'DEMO-PLANTS', 'Тестовый черновик', 'Сынақ нобайы', NULL, 'draft')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO dendro.plant_aliases (plant_id, language, name) VALUES
        ('00000000-0000-4000-8000-000000000101', 'ru', 'Сосна пример'),
        ('00000000-0000-4000-8000-000000000103', 'ru', 'Закрытый синоним')
      ON CONFLICT DO NOTHING;
      INSERT INTO dendro.plant_variants (plant_id, cultivar, min_height_cm, max_height_cm, root_type, unit_code, archived) VALUES
        ('00000000-0000-4000-8000-000000000101', 'Тестовый компакт', 25, 50, 'container', 'DEMO-PIECE', false),
        ('00000000-0000-4000-8000-000000000101', 'Архивный сорт', NULL, NULL, NULL, 'DEMO-PIECE', true)
      ON CONFLICT DO NOTHING;
      COMMIT;
    `);
  } finally {
    await client.end();
  }
  process.stdout.write('Synthetic reference data and catalog ready\n');
} catch {
  process.stderr.write('Seed failed. Check the migrated loopback development or CI database.\n');
  process.exitCode = 1;
}
