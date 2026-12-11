import { readDatabaseUrl } from '../src/config.js';
import { migrate } from '../src/migrations.js';

try {
  const url = readDatabaseUrl(process.env, 'MIGRATION_DATABASE_URL');
  await migrate(url.href);
  process.stdout.write('Migrations applied\n');
} catch {
  process.stderr.write('Migration failed. Check MIGRATION_DATABASE_URL and migration permissions.\n');
  process.exitCode = 1;
}
