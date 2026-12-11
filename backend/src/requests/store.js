import { withTransaction } from '../database.js';
import { findMembership } from '../organizations/store.js';

export const requestFields = `q.id, q.company_id AS "companyId", q.version, q.title, q.region_code AS "regionCode",
  q.required_by AS "requiredBy", q.allow_partial AS "allowPartial"`;
export const buyerRoles = ['owner', 'manager', 'buyer'];
export const supplierRoles = ['owner', 'manager', 'supplier'];

export async function lockTradingCompany(db, id, actor, capability, roles) {
  const { rows: [company] } = await db.query('SELECT status, buyer, supplier FROM dendro.companies WHERE id = $1 FOR UPDATE', [id]);
  const member = company && await findMembership(db, id, actor);
  if (!member) return { error: 'not_found' };
  if (!roles.includes(member.role) || !company[capability]) return { error: 'forbidden' };
  if (company.status !== 'verified') return { error: 'request_conflict' };
  return {};
}

async function saveVersion(db, id, version, input) {
  await db.query(`
    INSERT INTO dendro.purchase_request_versions (request_id, version, title, region_code, required_by, allow_partial)
    VALUES ($1, $2, $3, $4, $5, $6)
  `, [id, version, input.title, input.regionCode, input.requiredBy, input.allowPartial]);
  const { rowCount } = await db.query(`
    INSERT INTO dendro.purchase_request_items (request_id, version, line, variant_id, description, quantity, unit_code)
    SELECT $1, $2, i.line, i.variant, i.description, i.quantity, u.code
    FROM jsonb_to_recordset($3) AS i(line integer, variant uuid, description text, quantity numeric, unit text)
    JOIN dendro.units u ON u.code = i.unit
    LEFT JOIN dendro.public_plant_variants v ON v.id = i.variant AND v.unit_code = u.code
    WHERE scale(trim_scale(i.quantity)) <= u.decimal_places AND (i.variant IS NULL OR v.id IS NOT NULL)
  `, [id, version, JSON.stringify(input.items.map((item, index) => ({
    line: index + 1, variant: item.variantId, description: item.description, quantity: item.quantity, unit: item.unitCode,
  })))]);
  if (rowCount !== input.items.length) throw Object.assign(new Error('Invalid request lines'), { code: 'INVALID_REQUEST_ITEMS' });
  return { id, version, status: 'draft' };
}

export function requestError(error) {
  if (error.code === 'INVALID_REQUEST_ITEMS' || error.constraint === 'purchase_request_versions_region_code_fkey') {
    return { error: 'invalid_items' };
  }
  throw error;
}

export function createPurchaseRequest(pool, companyId, actor, input) {
  return withTransaction(pool, async db => {
    const access = await lockTradingCompany(db, companyId, actor, 'buyer', buyerRoles);
    if (access.error) return access;
    const { rows: [{ id }] } = await db.query('INSERT INTO dendro.purchase_requests (company_id) VALUES ($1) RETURNING id', [companyId]);
    return saveVersion(db, id, 1, input);
  }).catch(requestError);
}

export function changePurchaseRequest(pool, id, actor, version, action, input) {
  return withTransaction(pool, async db => {
    const { rows: [target] } = await db.query('SELECT company_id FROM dendro.purchase_requests WHERE id = $1', [id]);
    if (!target) return { error: 'not_found' };
    const access = await lockTradingCompany(db, target.company_id, actor, 'buyer', buyerRoles);
    if (access.error) return access;
    const { rows: [parent] } = await db.query('SELECT closed_at FROM dendro.purchase_requests WHERE id = $1 FOR UPDATE', [id]);
    const { rows: [current] } = await db.query(`
      SELECT v.version, r.status, v.required_by > clock_timestamp() AS unexpired
      FROM dendro.purchase_request_versions v
      LEFT JOIN dendro.purchase_request_reviews r ON r.request_id = v.request_id AND r.version = v.version
      WHERE v.request_id = $1 ORDER BY v.version DESC LIMIT 1
    `, [id]);
    if (parent.closed_at || version !== current.version) return { error: 'request_conflict' };
    if (action === 'close') {
      await db.query('UPDATE dendro.purchase_requests SET closed_at = now() WHERE id = $1', [id]);
      return { status: 'closed' };
    }
    if (current.status === 'pending') return { error: 'request_conflict' };
    if (action === 'submit') {
      if (current.status || !current.unexpired) return { error: 'request_conflict' };
      await db.query('INSERT INTO dendro.purchase_request_reviews (request_id, version) VALUES ($1, $2)', [id, version]);
      return { status: 'pending' };
    }
    return saveVersion(db, id, version + 1, input);
  }).catch(requestError);
}

export const itemFields = `i.line, i.variant_id AS "variantId", i.description, i.quantity::text AS quantity, i.unit_code AS "unitCode"`;
