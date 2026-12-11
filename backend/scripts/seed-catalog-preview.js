import pg from 'pg';
import { readLocalDatabaseUrl } from '../src/config.js';

const database = readLocalDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL', ['dendro_ci', 'dendro_dev', 'dendro_stage']);
const db = new pg.Client({ connectionString: database.href, connectionTimeoutMillis: 2000 });
try {
  await db.connect();
  await db.query(`
    BEGIN;
    INSERT INTO dendro.auth_users (id) VALUES ('00000000-0000-4000-8000-000000000110') ON CONFLICT DO NOTHING;
    INSERT INTO dendro.companies (id, bin, legal_name, region_code, buyer, supplier, status)
      VALUES ('00000000-0000-4000-8000-000000000111', '991240000102', 'Синтетический поставщик API', 'DEMO-ALA', false, true, 'verified')
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO dendro.company_members (company_id, user_id, role)
      VALUES ('00000000-0000-4000-8000-000000000111', '00000000-0000-4000-8000-000000000110', 'owner')
      ON CONFLICT DO NOTHING;
    INSERT INTO dendro.listings (id, company_id) VALUES
      ('00000000-0000-4000-8000-000000000112', '00000000-0000-4000-8000-000000000111'),
      ('00000000-0000-4000-8000-000000000113', '00000000-0000-4000-8000-000000000111')
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO dendro.listing_versions (listing_id, version, variant_id, unit_code, region_code, quantity, price_kzt, valid_until)
      SELECT l.id, 1, v.id, v.unit_code, 'DEMO-ALA', 5, 1350.50, now() + interval '90 days'
      FROM dendro.listings l CROSS JOIN dendro.public_plant_variants v
      WHERE l.id IN ('00000000-0000-4000-8000-000000000112', '00000000-0000-4000-8000-000000000113')
        AND v.plant_id = '00000000-0000-4000-8000-000000000101' AND v.cultivar = 'Тестовый компакт'
      ON CONFLICT DO NOTHING;
    INSERT INTO dendro.listing_reviews (listing_id, version, status, decided_by, decided_at, reason)
      VALUES ('00000000-0000-4000-8000-000000000112', 1, 'approved', '00000000-0000-4000-8000-000000000110',
        now(), 'Синтетическая фикстура браузерной проверки')
      ON CONFLICT DO NOTHING;
    COMMIT;
  `);
  process.stdout.write('Synthetic catalog preview ready\n');
} catch {
  process.stderr.write('Preview seed failed. Check the migrated and seeded loopback database.\n');
  process.exitCode = 1;
} finally {
  await db.end();
}
