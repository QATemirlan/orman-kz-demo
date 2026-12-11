import { bodySchema, uuidField } from '../auth/http.js';
import { listConversations, openConversation, readMessages } from './store.js';

export const conversationId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const companyParams = { params: { type: 'object', required: ['companyId'], properties: { companyId: uuidField } } };
const historyQuery = { type: 'object', required: ['companyId'], additionalProperties: false, properties: {
  companyId: uuidField, after: { type: 'string', pattern: '^[0-9]{1,10}$' },
} };

export function registerChatRoutes(app, { pool }) {
  app.post('/companies/:companyId/conversations', { schema: { ...companyParams, ...bodySchema({ quoteId: uuidField }) } },
    async (request, reply) => {
      const thread = await openConversation(pool, request.body.quoteId, request.params.companyId, request.accountId);
      return thread ? { conversation: thread } : reply.code(404).send({ error: 'not_found' });
    });

  app.get('/companies/:companyId/conversations', { schema: { ...companyParams,
    querystring: { type: 'object', properties: { cursor: uuidField }, additionalProperties: false } } },
  async (request, reply) => {
    const threads = await listConversations(pool, request.params.companyId, request.accountId, request.query.cursor);
    return threads ?? reply.code(404).send({ error: 'not_found' });
  });

  app.get('/conversations/:id/messages', { schema: {
    params: { type: 'object', required: ['id'], properties: { id: uuidField } }, querystring: historyQuery,
  } }, async (request, reply) => {
    const after = Number(request.query.after ?? 0);
    if (after > 2147483647) return reply.code(400).send({ error: 'invalid_request' });
    const result = await readMessages(pool, request.params.id, request.query.companyId, request.accountId, after);
    return result ?? reply.code(404).send({ error: 'not_found' });
  });
}
