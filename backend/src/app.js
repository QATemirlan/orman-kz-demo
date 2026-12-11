import Fastify from 'fastify';
import { createPool } from './database.js';
import { authRoutes } from './auth/routes.js';
import { organizationRoutes } from './organizations/routes.js';
import { telegramWebhook } from './integrations/telegram.js';
import { installChatSockets } from './chat/websocket.js';
import { publicRequestRoutes } from './requests/routes.js';
import { publicListingRoutes } from './listings/routes.js';
import { catalogRoutes } from './catalog/routes.js';
import { moderationRoutes } from './moderation/routes.js';
import { mediaRoutes } from './media/routes.js';

const readinessQuery = `
  SELECT
    (SELECT code FROM dendro.regions LIMIT 1),
    (SELECT code FROM dendro.units LIMIT 1),
    (SELECT code FROM dendro.plant_categories LIMIT 1),
    (SELECT id FROM dendro.public_plants LIMIT 1),
    (SELECT id FROM dendro.public_plant_aliases LIMIT 1),
    (SELECT id FROM dendro.public_plant_variants LIMIT 1),
    (SELECT id FROM dendro.published_listings LIMIT 1),
    (SELECT id FROM dendro.published_purchase_requests LIMIT 1),
    (SELECT id FROM dendro.conversations LIMIT 1)
`;

export function createApp({ databaseUrl, logger = false, auth, syntheticMedia = false, telegram }) {
  const app = Fastify({
    logger,
    bodyLimit: 4096,
    disableRequestLogging: Boolean(auth || telegram),
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  const pool = createPool(databaseUrl);

  pool.on('error', () => app.log.warn('Idle PostgreSQL connection failed'));
  app.addHook('onClose', () => pool.end());
  if (auth) {
    installChatSockets(app, { ...auth, pool });
    app.register(authRoutes, { ...auth, pool, prefix: '/api/v1' });
    app.register(organizationRoutes, { ...auth, pool, prefix: '/api/v1' });
    app.register(moderationRoutes, { ...auth, pool, prefix: '/api/v1' });
    if (syntheticMedia) app.register(mediaRoutes, { ...auth, pool, prefix: '/api/v1' });
  }

  if (telegram) app.register(telegramWebhook, { ...telegram, pool, prefix: '/api/v1' });

  app.register(publicRequestRoutes, { pool, useSessions: Boolean(auth), prefix: '/api/v1' });
  app.register(publicListingRoutes, { pool, prefix: '/api/v1' });
  app.register(catalogRoutes, { pool, prefix: '/api/v1' });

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
