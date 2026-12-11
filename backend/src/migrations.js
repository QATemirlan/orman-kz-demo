import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

const migrationsDirectory = fileURLToPath(new URL('../migrations/', import.meta.url));

export function migrate(databaseUrl) {
  return runner({
    databaseUrl,
    dir: migrationsDirectory,
    direction: 'up',
    schema: 'dendro',
    migrationsSchema: 'dendro_migrations',
    migrationsTable: 'migrations',
    checkOrder: true,
    singleTransaction: true,
    advisoryLockMode: 'wait',
    log: () => {},
  });
}
