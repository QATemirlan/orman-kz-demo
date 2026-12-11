import { bodySchema, protectSessionRoutes, readSession, uuidField } from '../auth/http.js';
import { createAuthStore } from '../auth/store.js';
import { isValidBin } from './bin.js';
import { companyView, createCompany, findCompanies, findCompany, updateCompany } from './store.js';
import { registerChatRoutes } from '../chat/routes.js';
import { registerQuotes } from '../quotes/routes.js';
import { registerBuyerRequests } from '../requests/routes.js';
import { registerSupplierListings } from '../listings/routes.js';
import { registerCompanyReview } from '../moderation/routes.js';
import { registerCompanyAccess } from './access-routes.js';

const fields = {
  legalName: { type: 'string', minLength: 2, maxLength: 160 },
  regionCode: { type: 'string', pattern: '^[A-Z][A-Z0-9-]{1,31}$' },
  buyer: { type: 'boolean' },
  supplier: { type: 'boolean' },
};
const companyParams = { type: 'object', required: ['companyId'], properties: { companyId: uuidField } };

export async function organizationRoutes(app, { pool, origin, messageAdapter, rateLimitSecret }) {
  protectSessionRoutes(app, origin);
  const auth = createAuthStore(pool);
  app.decorateRequest('accountId', null);

  app.addHook('preHandler', async (request, reply) => {
    const digest = readSession(request.headers.cookie);
    const account = digest && await auth.findSession(digest);
    if (!account) return reply.code(401).send({ error: 'unauthenticated' });
    request.accountId = account.id;
  });

  app.setErrorHandler((error, request, reply) => {
    if (error.code === '23505' && error.constraint === 'companies_bin_key') {
      return reply.code(409).send({ error: 'company_conflict' });
    }
    if (error.code === '23503' && error.constraint === 'companies_region_code_fkey') {
      return reply.code(400).send({ error: 'invalid_region' });
    }
    if (error.code === '23514' && error.constraint === 'company_has_owner') {
      return reply.code(409).send({ error: 'last_owner' });
    }
    if (error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'invalid_request' });
    }
    request.log.error('Organization request failed');
    return reply.code(500).send({ error: 'internal_error' });
  });

  app.post('/companies', { schema: bodySchema({ bin: { type: 'string', pattern: '^[0-9]{12}$' }, ...fields }) },
    async (request, reply) => {
      const input = { ...request.body, legalName: request.body.legalName.trim() };
      if (!isValidBin(input.bin)) return reply.code(400).send({ error: 'invalid_bin' });
      if (input.legalName.length < 2) return reply.code(400).send({ error: 'invalid_name' });
      if (!input.buyer && !input.supplier) return reply.code(400).send({ error: 'invalid_capabilities' });
      return reply.code(201).send({ company: companyView(await createCompany(pool, request.accountId, input)) });
    });

  app.get('/companies', async request => ({ companies: (await findCompanies(pool, request.accountId)).map(companyView) }));

  app.get('/companies/:companyId', { schema: { params: companyParams } }, async (request, reply) => {
    const company = await findCompany(pool, request.params.companyId, request.accountId);
    if (!company) return reply.code(404).send({ error: 'not_found' });
    return { company: companyView(company) };
  });

  app.patch('/companies/:companyId', {
    schema: { params: companyParams, body: { type: 'object', properties: fields, minProperties: 1, additionalProperties: false } },
  }, async (request, reply) => {
    const input = { ...request.body };
    if (input.legalName !== undefined) {
      input.legalName = input.legalName.trim();
      if (input.legalName.length < 2) return reply.code(400).send({ error: 'invalid_name' });
    }
    const result = await updateCompany(pool, request.params.companyId, request.accountId, input);
    if (result.error) {
      const status = { not_found: 404, forbidden: 403, company_not_editable: 409, invalid_capabilities: 400 }[result.error];
      return reply.code(status).send({ error: result.error });
    }
    return { company: companyView(result.company) };
  });
  registerChatRoutes(app, { pool });
  registerQuotes(app, { pool });
  registerBuyerRequests(app, { pool });
  registerSupplierListings(app, { pool });
  registerCompanyReview(app, { pool });
  registerCompanyAccess(app, { pool, messageAdapter, rateLimitSecret });
}
