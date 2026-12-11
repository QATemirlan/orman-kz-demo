import { createHash } from 'node:crypto';
import { withTransaction } from '../database.js';

export const maxBytes = 4 * 1024 * 1024;
const companyLimit = 32;

export const allowedTypes = {
  'image/png': { extension: 'png', matches: bytes => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) },
  'image/jpeg': { extension: 'jpg', matches: bytes => bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) },
  'image/webp': { extension: 'webp', matches: bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' },
  'application/pdf': { extension: 'pdf', matches: bytes => /^%PDF-[12]\.\d/.test(bytes.toString('latin1', 0, 8)) },
};

async function lockActiveCompany(db, companyId, uploaderId) {
  const exists = await db.query("SELECT id FROM dendro.companies WHERE id = $1 AND status <> 'suspended' FOR UPDATE", [companyId]);
  if (!exists.rowCount) return false;
  const member = await db.query('SELECT 1 FROM dendro.company_members WHERE company_id = $1 AND user_id = $2', [companyId, uploaderId]);
  return member.rowCount === 1;
}

export function reserveMedia(pool, uploaderId, input) {
  return withTransaction(pool, async db => {
    if (!await lockActiveCompany(db, input.companyId, uploaderId)) return { error: 'not_found' };
    const { rows: [{ count }] } = await db.query('SELECT count(*)::int AS count FROM dendro.media_objects WHERE company_id = $1', [input.companyId]);
    if (count >= companyLimit) return { error: 'media_quota' };

    const { rows: [object] } = await db.query(`
      INSERT INTO dendro.media_objects (company_id, uploader_id, media_type, byte_size, sha256)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id, status, expires_at AS "expiresAt"
    `, [input.companyId, uploaderId, input.mediaType, input.byteSize, Buffer.from(input.sha256, 'hex')]);
    return { object };
  });
}

export function completeMedia(pool, id, uploaderId, bytes) {
  return withTransaction(pool, async db => {
    const { rows: [entry] } = await db.query('SELECT company_id FROM dendro.media_objects WHERE id = $1 AND uploader_id = $2', [id, uploaderId]);
    if (!entry || !await lockActiveCompany(db, entry.company_id, uploaderId)) return { error: 'not_found' };

    const { rows: [object] } = await db.query(`
      SELECT media_type, byte_size, sha256, status, expires_at <= clock_timestamp() AS expired
      FROM dendro.media_objects WHERE id = $1 AND uploader_id = $2
    `, [id, uploaderId]);
    if (!object) return { error: 'not_found' };
    if (object.status === 'rejected' || (object.status === 'pending' && object.expired)) return { error: 'upload_closed' };
    if (bytes.length !== object.byte_size || !createHash('sha256').update(bytes).digest().equals(object.sha256) ||
        !allowedTypes[object.media_type].matches(bytes)) return { error: 'invalid_media' };
    if (object.status !== 'pending') return { status: object.status };

    await db.query('INSERT INTO dendro.media_payloads (media_id, bytes) VALUES ($1, $2)', [id, bytes]);
    const { rows: [{ completed }] } = await db.query('SELECT dendro.quarantine_media($1) AS completed', [id]);
    if (!completed) throw new Error('Could not quarantine a completed upload');
    return { status: 'quarantined' };
  });
}

export async function readMedia(pool, id, uploaderId) {
  const { rows: [result] } = await pool.query(`
    SELECT m.media_type, p.bytes FROM dendro.media_objects m
    JOIN dendro.ready_media_payloads p ON p.media_id = m.id
    JOIN dendro.companies c ON c.id = m.company_id AND c.status <> 'suspended'
    JOIN dendro.company_members a ON a.company_id = m.company_id AND a.user_id = $2
    WHERE m.id = $1 AND m.uploader_id = $2 AND m.status = 'ready'
  `, [id, uploaderId]);
  return result;
}
