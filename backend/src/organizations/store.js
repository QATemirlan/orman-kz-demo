import { withTransaction } from '../database.js';

const projection = 'c.id, c.bin, c.legal_name, c.region_code, c.buyer, c.supplier, c.status';

export function companyView({ id, bin, legal_name, region_code, buyer, supplier, status, role }) {
  return { id, bin, legalName: legal_name, regionCode: region_code, buyer, supplier, status, role };
}

export async function findMembership(db, companyId, userId) {
  const { rows: [membership] } = await db.query(`
    SELECT role FROM dendro.company_members WHERE company_id = $1 AND user_id = $2
  `, [companyId, userId]);
  return membership;
}

export async function createCompany(pool, userId, input) {
  return withTransaction(pool, async client => {
    const { rows: [company] } = await client.query(`
      INSERT INTO dendro.companies AS c (bin, legal_name, region_code, buyer, supplier)
      VALUES ($1, $2, $3, $4, $5) RETURNING ${projection}
    `, [input.bin, input.legalName, input.regionCode, input.buyer, input.supplier]);
    await client.query(`
      INSERT INTO dendro.company_members (company_id, user_id, role) VALUES ($1, $2, 'owner')
    `, [company.id, userId]);
    return { ...company, role: 'owner' };
  });
}

export async function findCompanies(pool, userId) {
  const { rows } = await pool.query(`
    SELECT ${projection}, m.role FROM dendro.companies c
    JOIN dendro.company_members m ON m.company_id = c.id
    WHERE m.user_id = $1 ORDER BY c.created_at DESC, c.id DESC LIMIT 100
  `, [userId]);
  return rows;
}

export async function findCompany(pool, companyId, userId) {
  const { rows: [company] } = await pool.query(`
    SELECT ${projection}, m.role FROM dendro.companies c
    JOIN dendro.company_members m ON m.company_id = c.id
    WHERE c.id = $1 AND m.user_id = $2
  `, [companyId, userId]);
  return company;
}

export async function updateCompany(pool, companyId, userId, input) {
  return withTransaction(pool, async client => {
    const locked = await client.query('SELECT id FROM dendro.companies WHERE id = $1 FOR UPDATE', [companyId]);
    if (!locked.rowCount) return { error: 'not_found' };
    const company = await findCompany(client, companyId, userId);
    if (!company) return { error: 'not_found' };
    if (!['owner', 'manager'].includes(company.role)) return { error: 'forbidden' };
    if (company.status !== 'draft') return { error: 'company_not_editable' };
    const review = await client.query("SELECT 1 FROM dendro.company_reviews WHERE company_id = $1 AND status = 'pending'", [companyId]);
    if (review.rowCount) return { error: 'company_not_editable' };
    if (!(input.buyer ?? company.buyer) && !(input.supplier ?? company.supplier)) return { error: 'invalid_capabilities' };

    const { rows: [result] } = await client.query(`
      UPDATE dendro.companies c SET
        legal_name = coalesce($2, legal_name), region_code = coalesce($3, region_code),
        buyer = coalesce($4, buyer), supplier = coalesce($5, supplier)
      WHERE c.id = $1 RETURNING ${projection}
    `, [companyId, input.legalName, input.regionCode, input.buyer, input.supplier]);
    return { company: { ...result, role: company.role } };
  });
}
