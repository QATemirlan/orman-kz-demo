import { createHmac } from 'node:crypto';
import { createToken, tokenDigest, tokenPattern } from '../auth/crypto.js';
import { bodySchema, emailContact } from '../auth/http.js';
import { createAuthStore } from '../auth/store.js';
import { acceptInvitation, changeMember, issueInvitation, listMembers, revokeInvitation } from './access-store.js';

const roles = { type: 'string', enum: ['owner', 'manager', 'buyer', 'supplier'] };
const uuid = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' };
function routeParams(...keys) {
  return { type: 'object', required: keys, properties: Object.fromEntries(keys.map(key => [key, uuid])) };
}
const companyParams = routeParams('companyId');
const memberParams = routeParams('companyId', 'memberId');
const invitationParams = routeParams('companyId', 'invitationId');
const statusCodes = { not_found: 404, forbidden: 403, company_not_editable: 409, last_owner: 409, invalid_invitation: 400 };

function sendError(reply, error) {
  return reply.code(statusCodes[error]).send({ error });
}

export function registerCompanyAccess(app, { pool, messageAdapter, rateLimitSecret }) {
  const auth = createAuthStore(pool);
  app.get('/companies/:companyId/members', { schema: { params: companyParams } }, async (request, reply) => {
    const result = await listMembers(pool, request.params.companyId, request.accountId);
    return result.error ? sendError(reply, result.error) : result;
  });

  app.post('/companies/:companyId/invitations', {
    schema: { params: companyParams, ...bodySchema({ email: { type: 'string', minLength: 3, maxLength: 254 }, role: roles }) },
  }, async (request, reply) => {
    const contact = emailContact(request.body.email);
    if (!contact || !messageAdapter.acceptsEmail(contact.address)) return reply.code(400).send({ error: 'invalid_email' });
    const companyId = request.params.companyId.toLowerCase();
    const key = createHmac('sha256', rateLimitSecret)
      .update(JSON.stringify(['company_invite', companyId, request.accountId])).digest();
    if (!await auth.allowAttempt(key, 20, 3600)) {
      return reply.header('Retry-After', '3600').code(429).send({ error: 'rate_limited' });
    }
    const token = createToken();
    const result = await issueInvitation(pool, companyId, request.accountId, contact.address, request.body.role, tokenDigest(token));
    if (result.error) return sendError(reply, result.error);
    try {
      await messageAdapter.sendInvitation({ contact, token, purpose: 'company_invitation' });
    } catch {
      request.log.error('Invitation message adapter failed');
    }
    return reply.code(201).send(result);
  });

  app.delete('/companies/:companyId/invitations/:invitationId', { schema: { params: invitationParams } }, async (request, reply) => {
    const result = await revokeInvitation(pool, request.params.companyId, request.accountId, request.params.invitationId);
    return result.error ? sendError(reply, result.error) : reply.code(204).send();
  });

  app.post('/company-invitations/accept', {
    schema: bodySchema({ token: { type: 'string', pattern: tokenPattern } }),
  }, async (request, reply) => {
    const result = await acceptInvitation(pool, request.accountId, tokenDigest(request.body.token));
    return result.error ? sendError(reply, result.error) : result;
  });

  app.patch('/companies/:companyId/members/:memberId', {
    schema: { params: memberParams, ...bodySchema({ role: roles }) },
  }, async (request, reply) => {
    const { companyId, memberId } = request.params;
    const result = await changeMember(pool, companyId, request.accountId, memberId, request.body.role);
    return result.error ? sendError(reply, result.error) : result;
  });

  app.delete('/companies/:companyId/members/:memberId', { schema: { params: memberParams } }, async (request, reply) => {
    const { companyId, memberId } = request.params;
    const result = await changeMember(pool, companyId, request.accountId, memberId, null);
    return result.error ? sendError(reply, result.error) : reply.code(204).send();
  });
}
