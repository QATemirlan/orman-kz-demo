import { withTransaction } from '../database.js';

export const publicFields = `id, company_id AS "companyId", plant_id AS "plantId", version, variant_id AS "variantId",
  unit_code AS "unitCode", region_code AS "regionCode", quantity, price_kzt AS "priceKzt", valid_until AS "validUntil"`;
const contentFields = `v.listing_id AS id, v.version, v.variant_id AS "variantId", v.media_id AS "mediaId",
  v.region_code AS "regionCode", v.unit_code AS "unitCode", v.quantity, v.price_kzt AS "priceKzt", v.valid_until AS "validUntil"`;

async function allow(db, companyId, actor) {
  const { rows: [company] } = await db.query('SELECT id, status, supplier FROM dendro.companies WHERE id = $1 FOR UPDATE', [companyId]);
  if (!company) return { error: 'not_found' };
  const { rows: [member] } = await db.query('SELECT role FROM dendro.company_members WHERE company_id = $1 AND user_id = $2', [companyId, actor]);
  if (!member) return { error: 'not_found' };
  if (!company.supplier || !['owner', 'manager', 'supplier'].includes(member.role)) return { error: 'forbidden' };
  if (company.status !== 'verified') return { error: 'listing_conflict' };
  return { company };
}

async function addVersion(db, id, version, companyId, input) {
  const { rows: [saved] } = await db.query(`
    INSERT INTO dendro.listing_versions AS v
      (listing_id, version, variant_id, media_id, unit_code, region_code, quantity, price_kzt, valid_until)
    SELECT $1, $2, p.id, $4, p.unit_code, r.code, $6, $7, $8
    FROM dendro.public_plant_variants p
    JOIN dendro.units u ON u.code = p.unit_code
    JOIN dendro.regions r ON r.code = $5
    WHERE p.id = $3 AND scale(trim_scale($6::numeric)) <= u.decimal_places
      AND $8::timestamptz > clock_timestamp()
      AND ($4::uuid IS NULL OR EXISTS (
        SELECT 1 FROM dendro.media_objects m WHERE m.id = $4 AND m.company_id = $9 AND m.status = 'ready'
      ))
    RETURNING ${contentFields}
  `, [id, version, input.variantId, input.mediaId, input.regionCode, input.quantity, input.priceKzt, input.validUntil, companyId]);
  return saved;
}

export async function saveListing(pool, actor, companyId, input) {
  return withTransaction(pool, async db => {
    const permitted = await allow(db, companyId, actor);
    if (permitted.error) return permitted;
    const { rows: [{ id }] } = await db.query('INSERT INTO dendro.listings (company_id) VALUES ($1) RETURNING id', [companyId]);
    const listing = await addVersion(db, id, 1, companyId, input);
    if (listing) return { listing };
    // Roll back the parent when validation rejects the first version.
    throw Object.assign(new Error('Invalid listing input'), { code: 'INVALID_LISTING' });
  }).catch(error => {
    if (error.code === 'INVALID_LISTING') return { error: 'invalid_listing' };
    throw error;
  });
}

export function changeListing(pool, id, actor, version, action, input) {
  return withTransaction(pool, async db => {
    const { rows: [target] } = await db.query('SELECT company_id FROM dendro.listings WHERE id = $1', [id]);
    if (!target) return { error: 'not_found' };
    const permitted = await allow(db, target.company_id, actor);
    if (permitted.error) return permitted;
    const { rows: [current] } = await db.query(`
      SELECT l.archived_at, v.version, r.status, v.valid_until > clock_timestamp() AS unexpired
      FROM dendro.listings l JOIN dendro.listing_versions v ON v.listing_id = l.id
      LEFT JOIN dendro.listing_reviews r ON r.listing_id = v.listing_id AND r.version = v.version
      WHERE l.id = $1 ORDER BY v.version DESC LIMIT 1
    `, [id]);
    if (current.archived_at || current.version !== version) return { error: 'listing_conflict' };
    if (action === 'archive') {
      await db.query('UPDATE dendro.listings SET archived_at = now() WHERE id = $1', [id]);
      return { status: 'archived' };
    }
    if (current.status === 'pending') return { error: 'listing_conflict' };
    if (action === 'submit') {
      if (current.status || !current.unexpired) return { error: 'listing_conflict' };
      await db.query('INSERT INTO dendro.listing_reviews (listing_id, version) VALUES ($1, $2)', [id, version]);
      return { status: 'pending' };
    }
    const listing = await addVersion(db, id, version + 1, target.company_id, input);
    return listing ? { listing } : { error: 'invalid_listing' };
  });
}

export async function readCompanyListings(pool, companyId, actor) {
  const { rows: [{ member, entries }] } = await pool.query(`
    SELECT EXISTS (SELECT 1 FROM dendro.company_members WHERE company_id = $1 AND user_id = $2 AND role IN ('owner', 'manager', 'supplier')) AS member,
      ARRAY(SELECT jsonb_build_object('id', l.id, 'version', v.version, 'variantId', v.variant_id,
        'plantId', p.id, 'plantNameRu', p.name_ru, 'plantNameKk', p.name_kk, 'cultivar', pv.cultivar,
        'unitCode', v.unit_code, 'quantity', v.quantity::text, 'priceKzt', v.price_kzt::text,
        'regionCode', v.region_code, 'validUntil', v.valid_until, 'mediaId', v.media_id,
        'status', CASE WHEN l.archived_at IS NOT NULL THEN 'archived' ELSE coalesce(r.status, 'draft') END,
        'reason', r.reason)
      FROM dendro.listings l
      JOIN dendro.company_members m ON m.company_id = l.company_id AND m.user_id = $2 AND m.role IN ('owner', 'manager', 'supplier')
      JOIN LATERAL (SELECT * FROM dendro.listing_versions v WHERE v.listing_id = l.id ORDER BY v.version DESC LIMIT 1) v ON true
      LEFT JOIN dendro.listing_reviews r ON r.listing_id = v.listing_id AND r.version = v.version
      LEFT JOIN dendro.public_plant_variants pv ON pv.id = v.variant_id
      LEFT JOIN dendro.public_plants p ON p.id = pv.plant_id
      WHERE l.company_id = $1 ORDER BY l.id LIMIT 100) AS entries
  `, [companyId, actor]);
  return member ? { items: entries } : { error: 'not_found' };
}
