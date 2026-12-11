import { bodySchema, readSession, uuidField } from '../auth/http.js';
import { changeListing, publicFields, readCompanyListings, saveListing } from './store.js';

const code = { type: 'string', pattern: '^[A-Z][A-Z0-9-]{1,31}$' };
const version = { type: 'integer', minimum: 1, maximum: 2147483646 };
const companyParams = { params: { type: 'object', required: ['companyId'], properties: { companyId: uuidField } } };
const itemParams = { params: { type: 'object', required: ['id'], properties: { id: uuidField } } };
const fields = {
  variantId: uuidField,
  regionCode: code,
  quantity: { type: 'string', pattern: '^(?:0|[1-9][0-9]{0,11})(?:[.][0-9]{1,6})?$' },
  priceKzt: { type: 'string', pattern: '^(?:0|[1-9][0-9]{0,12})(?:[.][0-9]{1,2})?$' },
  validUntil: { type: 'string', pattern: '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$' },
};
const errors = { not_found: 404, forbidden: 403, listing_conflict: 409, invalid_listing: 422, invalid_request: 400 };

function inputSchema(extra = {}) {
  const schema = bodySchema({ ...fields, ...extra });
  schema.body.properties.mediaId = uuidField;
  return schema;
}

function validateValues(input) {
  const date = Date.parse(input.validUntil);
  const now = Date.now();
  return Number(input.quantity) > 0 && Number(input.priceKzt) > 0 &&
    date > now && date <= now + 365 * 86400000 && new Date(date).toISOString() === input.validUntil;
}

function send(reply, result, success = 200) {
  return result.error
    ? reply.code(errors[result.error]).send({ error: result.error })
    : reply.code(success).send(result);
}

export async function publicListingRoutes(app, { pool }) {
  async function list(request) {
    const { cursor, plantId, regionCode } = request.query;
    const { rows } = await pool.query(`
      SELECT ${publicFields} FROM dendro.published_listings
      WHERE ($1::uuid IS NULL OR id > $1) AND ($2::uuid IS NULL OR plant_id = $2)
        AND ($3::text IS NULL OR region_code = $3)
      ORDER BY id LIMIT 26
    `, [cursor, plantId, regionCode]);
    const items = rows.slice(0, 25);
    return { items, nextCursor: rows.length > 25 ? items.at(-1).id : null };
  }
  app.get('/listings', { schema: { querystring: { type: 'object',
    properties: { cursor: uuidField, plantId: uuidField, regionCode: code }, additionalProperties: false } } }, list);
  app.get('/listings/:id', { schema: itemParams }, async (request, reply) => {
    const { rows: [listing] } = await pool.query(`SELECT ${publicFields} FROM dendro.published_listings WHERE id = $1`, [request.params.id]);
    return listing ? { listing } : reply.code(404).send({ error: 'not_found' });
  });
}

export function registerSupplierListings(app, { pool }) {
  app.get('/companies/:companyId/listings', { schema: companyParams }, async (request, reply) =>
    send(reply, await readCompanyListings(pool, request.params.companyId, request.accountId)));
  app.post('/companies/:companyId/listings', { schema: { ...companyParams, ...inputSchema() } }, async (request, reply) => {
    if (!validateValues(request.body)) return send(reply, { error: 'invalid_listing' });
    return send(reply, await saveListing(pool, request.accountId, request.params.companyId, request.body), 201);
  });
  app.patch('/listings/:id', { schema: { ...itemParams, ...inputSchema({ version }) } }, async (request, reply) => {
    if (!validateValues(request.body)) return send(reply, { error: 'invalid_listing' });
    return send(reply, await changeListing(pool, request.params.id, request.accountId, request.body.version, 'edit', request.body));
  });
  for (const action of ['submit', 'archive']) {
    app.post('/listings/:id/' + action, { schema: { ...itemParams, ...bodySchema({ version }) } }, async (request, reply) =>
      send(reply, await changeListing(pool, request.params.id, request.accountId, request.body.version, action)));
  }
}

export function registerListingModeration(app, { pool }) {
  app.get('/admin/listing-reviews', async (request, reply) => {
    const { rows: [result] } = await pool.query(`
      SELECT a.id, ARRAY(
        SELECT jsonb_build_object('id', r.listing_id, 'version', r.version, 'submittedAt', r.submitted_at,
          'companyId', l.company_id, 'variantId', v.variant_id, 'quantity', v.quantity::text,
          'unitCode', v.unit_code, 'priceKzt', v.price_kzt::text, 'validUntil', v.valid_until, 'mediaId', v.media_id)
        FROM dendro.listing_reviews r JOIN dendro.listings l ON l.id = r.listing_id
        JOIN dendro.listing_versions v ON v.listing_id = r.listing_id AND v.version = r.version
        WHERE a.id IS NOT NULL AND r.status = 'pending' AND l.archived_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM dendro.company_members m WHERE m.company_id = l.company_id AND m.user_id = a.id
        ) ORDER BY r.submitted_at, r.listing_id LIMIT 100
      ) AS items FROM dendro.moderator_for($1) AS a(id)
    `, [readSession(request.headers.cookie)]);
    return result.id ? { items: result.items } : send(reply, { error: 'forbidden' });
  });
  app.post('/admin/listing-reviews/:id/decision', { schema: { ...itemParams, ...bodySchema({
    version,
    decision: { type: 'string', enum: ['approved', 'returned', 'rejected'] },
    reason: { type: 'string', minLength: 1, maxLength: 500 },
  }) } }, async (request, reply) => {
    const { version: expected, decision, reason } = request.body;
    const { rows: [{ status }] } = await pool.query('SELECT dendro.decide_listing_review($1, $2, $3, $4, $5) AS status',
      [request.params.id, expected, readSession(request.headers.cookie), decision, reason]);
    return send(reply, errors[status] ? { error: status } : { status });
  });
}
