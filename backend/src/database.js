import pg from 'pg';

export function createPool(connectionString) {
  return new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 1000,
    statement_timeout: 1000,
    query_timeout: 1500,
  });
}
