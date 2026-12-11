import Fastify from 'fastify';
import { createPool } from './database.js';

const readinessQuery = `
  SELECT
    (SELECT code FROM dendro.regions LIMIT 1),
    (SELECT code FROM dendro.units LIMIT 1),
    (SELECT code FROM dendro.plant_categories LIMIT 1)
`;

export function createApp({ databaseUrl, logger = false }) {
  const app = Fastify({ logger });
  const pool = createPool(databaseUrl);

  pool.on('error', () => app.log.warn('Idle PostgreSQL connection failed'));
  app.addHook('onClose', () => pool.end());

  app.get('/api/v1/health/live', async () => ({ status: 'ok' }));

  app.get('/api/v1/health/ready', async (request, reply) => {
    try {
      await pool.query(readinessQuery);
      return { status: 'ok' };
    } catch {
      request.log.warn('PostgreSQL readiness check failed');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  return app;
}
