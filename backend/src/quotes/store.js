import { createHash } from 'node:crypto';
import { withTransaction } from '../database.js';
import { buyerRoles, lockTradingCompany, supplierRoles } from '../requests/store.js';

const columns = `q.id, q.request_id AS "requestId", q.request_version AS "requestVersion", q.company_id AS "companyId",
  q.delivery_kzt::text AS "deliveryKzt", q.delivery_by AS "deliveryBy", q.sent_at AS "sentAt", q.note,
  q.withdrawn_at AS "withdrawnAt",
  (SELECT (round(sum(i.quantity * i.price_kzt), 2) + q.delivery_kzt)::text
    FROM dendro.quote_items i WHERE i.quote_id = q.id) AS "totalKzt",
  ARRAY(SELECT jsonb_build_object('line', i.request_line, 'quantity', i.quantity::text, 'priceKzt', i.price_kzt::text)
    FROM dendro.quote_items i WHERE i.quote_id = q.id ORDER BY i.request_line) AS items`;

async function quoteById(db, id) {
  const { rows: [quote] } = await db.query(`SELECT ${columns} FROM dendro.quotes q WHERE q.id = $1`, [id]);
  return quote;
}

export function sendQuote(pool, supplierId, actor, input) {
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest();
  return withTransaction(pool, async db => {
    const access = await lockTradingCompany(db, supplierId, actor, 'supplier', supplierRoles);
    if (access.error) return access;

    const { rows: [prior] } = await db.query('SELECT id, payload_hash FROM dendro.quotes WHERE company_id = $1 AND idempotency_key = $2',
      [supplierId, input.idempotencyKey]);
    if (prior) {
      return prior.payload_hash.equals(fingerprint) ? { quote: await quoteById(db, prior.id), replay: true } : { error: 'quote_conflict' };
    }

    const { rows: [target] } = await db.query('SELECT company_id FROM dendro.purchase_requests WHERE id = $1 FOR UPDATE', [input.requestId]);
    if (!target) return { error: 'not_found' };
    if (target.company_id === supplierId) return { error: 'forbidden' };
    const { rows: [published] } = await db.query(`
      SELECT version, allow_partial, $3::timestamptz BETWEEN clock_timestamp() AND required_by AS delivery_fits
      FROM dendro.published_purchase_requests WHERE id = $1 AND version = $2
    `, [input.requestId, input.requestVersion, input.deliveryBy]);
    if (!published) {
      const { rowCount } = await db.query(`
        SELECT 1 FROM dendro.purchase_request_reviews WHERE request_id = $1 AND status = 'approved' LIMIT 1
      `, [input.requestId]);
      return { error: rowCount ? 'request_conflict' : 'not_found' };
    }
    if (!published.delivery_fits) return { error: 'invalid_quote' };

    if (!published.allow_partial) {
      const { rows: [{ count }] } = await db.query('SELECT count(*)::int AS count FROM dendro.purchase_request_items WHERE request_id = $1 AND version = $2',
        [input.requestId, input.requestVersion]);
      if (count !== input.lines.length) return { error: 'invalid_quote' };
    }

    const { rows: [parent] } = await db.query(`
      INSERT INTO dendro.quotes (request_id, request_version, company_id, idempotency_key, payload_hash, delivery_kzt, delivery_by, note)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (company_id, request_id, request_version) WHERE withdrawn_at IS NULL DO NOTHING
      RETURNING id
    `, [input.requestId, input.requestVersion, supplierId, input.idempotencyKey, fingerprint, input.deliveryKzt, input.deliveryBy, input.note]);
    if (!parent) return { error: 'quote_conflict' };
    const { rowCount } = await db.query(`
      INSERT INTO dendro.quote_items (quote_id, request_id, request_version, request_line, quantity, price_kzt)
      SELECT $1, i.request_id, i.version, i.line, proposed.quantity, proposed."priceKzt"
      FROM jsonb_to_recordset($2) AS proposed(line integer, quantity numeric, "priceKzt" numeric)
      JOIN dendro.purchase_request_items i ON i.request_id = $3 AND i.version = $4 AND i.line = proposed.line
      JOIN dendro.units u ON u.code = i.unit_code
      WHERE scale(trim_scale(proposed.quantity)) <= u.decimal_places
        AND proposed.quantity <= i.quantity AND ($5::boolean OR proposed.quantity = i.quantity)
    `, [parent.id, JSON.stringify(input.lines), input.requestId, input.requestVersion, published.allow_partial]);
    if (rowCount !== input.lines.length) throw Object.assign(new Error('Invalid quote items'), { code: 'INVALID_QUOTE_ITEMS' });
    return { quote: await quoteById(db, parent.id) };
  }).catch(error => {
    if (error.code === 'INVALID_QUOTE_ITEMS') return { error: 'invalid_quote' };
    throw error;
  });
}

export function withdrawQuote(pool, supplierId, actor, quoteId) {
  return withTransaction(pool, async db => {
    const access = await lockTradingCompany(db, supplierId, actor, 'supplier', supplierRoles);
    if (access.error) return access;
    const { rows: [result] } = await db.query(`
      UPDATE dendro.quotes SET withdrawn_at = coalesce(withdrawn_at, now()) WHERE company_id = $1 AND id = $2 RETURNING id
    `, [supplierId, quoteId]);
    return result ? { status: 'withdrawn' } : { error: 'not_found' };
  });
}

export async function listQuotes(pool, companyId, actor, own, cursor, requestId) {
  const roles = own ? supplierRoles : buyerRoles;
  const scope = own ? 'q.company_id = $1' : 'r.company_id = $1 AND r.id = $5';
  const { rows: [result] } = await pool.query(`
    WITH permitted AS (
      SELECT 1 FROM dendro.company_members a
      JOIN dendro.companies c ON c.id = a.company_id AND c.status = 'verified'
      WHERE a.company_id = $1 AND a.user_id = $2 AND a.role = ANY($3)
        AND ${own ? 'c.supplier' : 'c.buyer'}
        AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM dendro.purchase_requests r WHERE r.id = $5 AND r.company_id = $1))
    )
    SELECT EXISTS (SELECT 1 FROM permitted) AS allowed,
      ARRAY(SELECT row_to_json(entry) FROM (
        SELECT ${columns}
        FROM dendro.quotes q JOIN dendro.purchase_requests r ON r.id = q.request_id
        WHERE ${scope} AND ($4::uuid IS NULL OR q.id > $4) AND EXISTS (SELECT 1 FROM permitted)
        ORDER BY q.id LIMIT 26
      ) AS entry) AS items
  `, [companyId, actor, roles, cursor, requestId]);
  if (!result.allowed) return { error: 'not_found' };
  const items = result.items.slice(0, 25);
  return { items, nextCursor: result.items.length > 25 ? items.at(-1).id : null };
}
