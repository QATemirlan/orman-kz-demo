import { bodySchema, protectSessionRoutes, readSession, uuidField } from '../auth/http.js';
import { registerTelegramModeration } from '../integrations/telegram.js';
import { registerRequestModeration } from '../requests/routes.js';
import { registerListingModeration } from '../listings/routes.js';
import { withTransaction } from '../database.js';

const companySchema = { params: { type: 'object', required: ['companyId'], properties: { companyId: uuidField } } };
const reviews = 'r.id, r.company_id AS "companyId", r.status, r.reason, r.created_at AS "createdAt"';
const codes = { forbidden: 403, not_found: 404, review_conflict: 409, invalid_request: 400 };

export function registerCompanyReview(app, { pool }) {
  app.post('/companies/:companyId/review', { schema: companySchema }, async (request, reply) => {
    const id = request.params.companyId;
    const result = await withTransaction(pool, async db => {
      const { rows: [company] } = await db.query('SELECT status FROM dendro.companies WHERE id = $1 FOR UPDATE', [id]);
      if (!company) return { error: 'not_found' };
      const { rows: [member] } = await db.query('SELECT role FROM dendro.company_members WHERE company_id = $1 AND user_id = $2', [id, request.accountId]);
      if (!member) return { error: 'not_found' };
      if (member.role !== 'owner') return { error: 'forbidden' };
      if (company.status !== 'draft') return { error: 'review_conflict' };

      const { rows: [review] } = await db.query(`
        INSERT INTO dendro.company_reviews AS r (company_id, submitted_by) VALUES ($1, $2)
        ON CONFLICT (company_id) WHERE status = 'pending' DO NOTHING RETURNING ${reviews}
      `, [id, request.accountId]);
      return review ? { review } : { error: 'review_conflict' };
    });
    return result.error ? reply.code(codes[result.error]).send(result) : reply.code(201).send(result);
  });

  app.get('/companies/:companyId/review', { schema: companySchema }, async (request, reply) => {
    const { rows: [review] } = await pool.query(`
      SELECT ${reviews} FROM dendro.company_reviews r
      JOIN dendro.company_members a ON a.company_id = r.company_id
      WHERE r.company_id = $1 AND a.user_id = $2 AND a.role IN ('owner', 'manager')
      ORDER BY r.created_at DESC, r.id DESC LIMIT 1
    `, [request.params.companyId, request.accountId]);
    return review ? { review } : reply.code(404).send({ error: 'not_found' });
  });
}

export async function moderationRoutes(app, { pool, origin }) {
  protectSessionRoutes(app, origin);
  app.setErrorHandler((error, request, reply) => {
    if (error.statusCode >= 400 && error.statusCode < 500) return reply.code(error.statusCode).send({ error: 'invalid_request' });
    request.log.error('Moderation request failed');
    return reply.code(500).send({ error: 'internal_error' });
  });

  app.get('/admin/company-reviews', async (request, reply) => {
    const digest = readSession(request.headers.cookie);
    const { rows: [result] } = await pool.query(`
      SELECT a.id, ARRAY(
        SELECT jsonb_build_object('id', r.id, 'companyId', r.company_id, 'profile', r.profile, 'createdAt', r.created_at)
        FROM dendro.company_reviews r JOIN dendro.companies c ON c.id = r.company_id
        WHERE a.id IS NOT NULL AND r.status = 'pending' AND c.status = 'draft' AND NOT EXISTS (
          SELECT 1 FROM dendro.company_members m WHERE m.company_id = r.company_id AND m.user_id = a.id
        ) ORDER BY r.created_at, r.id LIMIT 100
      ) AS queue
      FROM dendro.moderator_for($1) AS a(id)
    `, [digest]);
    return result.id ? { items: result.queue } : reply.code(403).send({ error: 'forbidden' });
  });

  app.post('/admin/company-reviews/:id/decision', {
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: uuidField } },
      ...bodySchema({ decision: { type: 'string', enum: ['approved', 'returned', 'rejected'] },
        reason: { type: 'string', minLength: 1, maxLength: 500 } }),
    },
  }, async (request, reply) => {
    const { rows: [{ result }] } = await pool.query(
      'SELECT dendro.decide_company_review($1, $2, $3, $4) AS result',
      [request.params.id, readSession(request.headers.cookie), request.body.decision, request.body.reason],
    );
    return codes[result] ? reply.code(codes[result]).send({ error: result }) : { status: result };
  });
  registerTelegramModeration(app, { pool });
  registerRequestModeration(app, { pool });
  registerListingModeration(app, { pool });
}
