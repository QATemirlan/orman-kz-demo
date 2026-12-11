import { bodySchema, readSession, uuidField } from '../auth/http.js';
import { createAuthStore } from '../auth/store.js';
import { buyerRoles, changePurchaseRequest, createPurchaseRequest, itemFields, requestFields } from './store.js';

const code = { type: 'string', pattern: '^[A-Z][A-Z0-9-]{1,31}$' };
export const quantityField = { type: 'string', pattern: '^(?:0|[1-9][0-9]{0,11})(?:[.][0-9]{1,6})?$' };
export const versionField = { type: 'integer', minimum: 1, maximum: 2147483646 };
const companyParams = { params: { type: 'object', required: ['companyId'], properties: { companyId: uuidField } } };
export const requestParams = { params: { type: 'object', required: ['id'], properties: { id: uuidField } } };
const item = {
  type: 'object',
  properties: { variantId: uuidField, description: { type: 'string', minLength: 2, maxLength: 160 }, quantity: quantityField, unitCode: code },
  required: ['quantity', 'unitCode'],
  oneOf: [{ required: ['variantId'] }, { required: ['description'] }],
  additionalProperties: false,
};
const fields = {
  title: { type: 'string', minLength: 2, maxLength: 120 },
  regionCode: code,
  requiredBy: { type: 'string', pattern: '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$' },
  allowPartial: { type: 'boolean' },
  items: { type: 'array', minItems: 1, maxItems: 40, items: item },
};
const errors = { not_found: 404, forbidden: 403, request_conflict: 409, invalid_items: 422, invalid_request: 400 };

function sanitize(input) {
  const deadline = Date.parse(input.requiredBy);
  const now = Date.now();
  if (input.title.trim().length < 2 || !(deadline > now && deadline <= now + 365 * 86400000) ||
      new Date(deadline).toISOString() !== input.requiredBy) return null;
  const items = input.items.map(row => ({ ...row, description: row.description?.trim() }));
  if (items.some(row => Number(row.quantity) <= 0 || (row.description !== undefined && row.description.length < 2))) return null;
  return { ...input, title: input.title.trim(), items };
}

function send(reply, result, success = 200) {
  return result.error ? reply.code(errors[result.error]).send(result) : reply.code(success).send(result);
}

const requestCategories = `ARRAY(SELECT DISTINCT p.category_code
  FROM dendro.published_purchase_request_items i
  JOIN dendro.public_plant_variants v ON v.id = i.variant_id
  JOIN dendro.public_plants p ON p.id = v.plant_id
  WHERE i.request_id = q.id AND i.version = q.version ORDER BY p.category_code) AS "categoryCodes"`;

function authorized(memberParam) {
  return `EXISTS (
    SELECT 1 FROM dendro.company_members m JOIN dendro.companies c ON c.id = m.company_id
    WHERE m.user_id = ${memberParam} AND c.status = 'verified' AND (
      (q.company_id = c.id AND c.buyer AND m.role IN ('owner', 'manager', 'buyer'))
      OR (q.company_id <> c.id AND c.supplier AND m.role IN ('owner', 'manager', 'supplier'))
    )
  )`;
}

function publicRequest(row) {
  const { id, title, regionCode, requiredBy, categoryCodes } = row;
  return { id, title, regionCode, requiredBy, categoryCodes };
}

export async function publicRequestRoutes(app, { pool, useSessions }) {
  const auth = createAuthStore(pool);
  async function actor(request) {
    const digest = useSessions && readSession(request.headers.cookie);
    const account = digest && await auth.findSession(digest);
    return account?.id ?? null;
  }

  app.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); });

  app.get('/requests', { schema: { querystring: { type: 'object', properties: { cursor: uuidField, regionCode: code }, additionalProperties: false } } },
    async request => {
      const { cursor, regionCode } = request.query;
      const { rows } = await pool.query(`
        SELECT ${requestFields}, ${requestCategories}, ${authorized('$3')} AS allowed
        FROM dendro.published_purchase_requests q
        WHERE ($1::uuid IS NULL OR q.id > $1) AND ($2::text IS NULL OR q.region_code = $2)
        ORDER BY q.id LIMIT 26
      `, [cursor, regionCode, await actor(request)]);
      const items = rows.slice(0, 25).map(({ allowed, ...entry }) => allowed ? entry : publicRequest(entry));
      return { items, nextCursor: rows.length > 25 ? items.at(-1).id : null };
    });

  app.get('/requests/:id', { schema: requestParams }, async (request, reply) => {
    const { rows: [result] } = await pool.query(`
      SELECT ${requestFields}, ${requestCategories}, permitted.allowed,
        CASE WHEN permitted.allowed THEN ARRAY(SELECT row_to_json(line_record) FROM (
          SELECT ${itemFields}, p.name_ru AS "plantNameRu", p.name_kk AS "plantNameKk", v.cultivar
          FROM dendro.published_purchase_request_items i
          LEFT JOIN dendro.public_plant_variants v ON v.id = i.variant_id
          LEFT JOIN dendro.public_plants p ON p.id = v.plant_id
          WHERE i.request_id = q.id AND i.version = q.version ORDER BY i.line
        ) AS line_record) END AS items
      FROM dendro.published_purchase_requests q
      CROSS JOIN LATERAL (SELECT ${authorized('$2')} AS allowed) permitted
      WHERE q.id = $1
    `, [request.params.id, await actor(request)]);
    if (!result) return reply.code(404).send({ error: 'not_found' });
    const { allowed, ...entry } = result;
    return { request: allowed ? entry : publicRequest(entry) };
  });
}

export function registerBuyerRequests(app, { pool }) {
  app.get('/companies/:companyId/requests', { schema: companyParams }, async (request, reply) => {
    const { rows: [result] } = await pool.query(`
      SELECT EXISTS (
        SELECT 1 FROM dendro.company_members a
        JOIN dendro.companies c ON c.id = a.company_id AND c.buyer AND c.status = 'verified'
        WHERE a.company_id = $1 AND a.user_id = $2 AND a.role = ANY($3)
      ) AS member, ARRAY(
        SELECT jsonb_build_object('id', q.id, 'title', v.title, 'version', v.version, 'reason', r.reason,
          'allowPartial', v.allow_partial, 'regionCode', v.region_code, 'requiredBy', v.required_by,
          'items', ARRAY(SELECT row_to_json(line_record) FROM (
            SELECT ${itemFields} FROM dendro.purchase_request_items i WHERE i.request_id = q.id AND i.version = v.version ORDER BY i.line
          ) AS line_record),
          'status', CASE WHEN q.closed_at IS NOT NULL THEN 'closed' ELSE coalesce(r.status, 'draft') END)
        FROM dendro.purchase_requests q
        JOIN dendro.companies c ON c.id = q.company_id AND c.buyer AND c.status = 'verified'
        JOIN dendro.company_members m ON m.company_id = q.company_id AND m.user_id = $2 AND m.role = ANY($3)
        JOIN LATERAL (SELECT * FROM dendro.purchase_request_versions v WHERE v.request_id = q.id ORDER BY v.version DESC LIMIT 1) v ON true
        LEFT JOIN dendro.purchase_request_reviews r ON r.request_id = q.id AND r.version = v.version
        WHERE q.company_id = $1 ORDER BY q.id LIMIT 25
      ) AS entries
    `, [request.params.companyId, request.accountId, buyerRoles]);
    return result.member ? { items: result.entries } : reply.code(404).send({ error: 'not_found' });
  });

  app.post('/companies/:companyId/requests', { schema: { ...companyParams, ...bodySchema(fields) }, bodyLimit: 32768 }, async (request, reply) => {
    const input = sanitize(request.body);
    if (!input) return send(reply, { error: 'invalid_items' });
    return send(reply, await createPurchaseRequest(pool, request.params.companyId, request.accountId, input), 201);
  });

  app.patch('/requests/:id', { schema: { ...requestParams, ...bodySchema({ ...fields, version: versionField }) }, bodyLimit: 32768 },
    async (request, reply) => {
      const input = sanitize(request.body);
      if (!input) return send(reply, { error: 'invalid_items' });
      return send(reply, await changePurchaseRequest(pool, request.params.id, request.accountId, input.version, 'edit', input));
    });

  for (const action of ['submit', 'close']) {
    app.post('/requests/:id/' + action, { schema: { ...requestParams, ...bodySchema({ version: versionField }) } }, async (request, reply) =>
      send(reply, await changePurchaseRequest(pool, request.params.id, request.accountId, request.body.version, action)));
  }
}

export function registerRequestModeration(app, { pool }) {
  app.get('/admin/request-reviews', async (request, reply) => {
    const { rows: [result] } = await pool.query(`
      SELECT a.id, ARRAY(
        SELECT jsonb_build_object('id', q.id, 'companyId', q.company_id, 'version', v.version, 'title', v.title,
          'allowPartial', v.allow_partial, 'regionCode', v.region_code, 'requiredBy', v.required_by,
          'items', ARRAY(SELECT row_to_json(line_record) FROM (
            SELECT ${itemFields} FROM dendro.purchase_request_items i WHERE i.request_id = q.id AND i.version = v.version ORDER BY i.line
          ) AS line_record))
        FROM dendro.purchase_request_reviews r JOIN dendro.purchase_requests q ON q.id = r.request_id
        JOIN dendro.purchase_request_versions v ON v.request_id = r.request_id AND v.version = r.version
        WHERE a.id IS NOT NULL AND r.status = 'pending' AND q.closed_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM dendro.company_members m WHERE m.company_id = q.company_id AND m.user_id = a.id
        ) ORDER BY r.submitted_at, r.request_id LIMIT 25
      ) AS items FROM dendro.moderator_for($1) AS a(id)
    `, [readSession(request.headers.cookie)]);
    return result.id ? { items: result.items } : send(reply, { error: 'forbidden' });
  });

  app.post('/admin/request-reviews/:id/decision', { schema: { ...requestParams, ...bodySchema({
    version: versionField,
    decision: { type: 'string', enum: ['approved', 'returned', 'rejected'] },
    reason: { type: 'string', minLength: 1, maxLength: 500 },
  }) } }, async (request, reply) => {
    const { version, decision, reason } = request.body;
    const { rows: [{ status }] } = await pool.query('SELECT dendro.decide_purchase_request($1, $2, $3, $4, $5) AS status',
      [request.params.id, version, readSession(request.headers.cookie), decision, reason]);
    return send(reply, errors[status] ? { error: status } : { status });
  });
}
