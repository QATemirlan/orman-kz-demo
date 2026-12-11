import { withTransaction } from '../database.js';
import { findMembership } from './store.js';

async function lockCompany(db, companyId) {
  const { rows: [company] } = await db.query('SELECT status FROM dendro.companies WHERE id = $1 FOR UPDATE', [companyId]);
  return company;
}

async function ownerAccess(db, companyId, actor) {
  const company = await lockCompany(db, companyId);
  const membership = company && await findMembership(db, companyId, actor);
  if (!membership) return { error: 'not_found' };
  if (membership.role !== 'owner') return { error: 'forbidden' };
  return { company };
}

function audit(db, { companyId, actor, memberId, invitationId, action, role }) {
  return db.query(`
    INSERT INTO dendro.company_audit (company_id, actor_id, member_id, invitation_id, action, role)
    VALUES ($1, $2, $3, $4, $5, $6)
  `, [companyId, actor, memberId, invitationId, action, role]);
}

export async function listMembers(pool, companyId, actor) {
  const membership = await findMembership(pool, companyId, actor);
  if (!membership) return { error: 'not_found' };
  if (!['owner', 'manager'].includes(membership.role)) return { error: 'forbidden' };
  const { rows } = await pool.query(`
    SELECT m.user_id AS "userId", m.role, m.joined_at AS "joinedAt", c.address AS email
    FROM dendro.company_members m
    JOIN dendro.company_members actor ON actor.company_id = m.company_id AND actor.user_id = $2
    LEFT JOIN dendro.auth_contacts c ON c.user_id = m.user_id AND c.kind = 'email'
    WHERE m.company_id = $1 AND actor.role IN ('owner', 'manager')
    ORDER BY m.joined_at, m.user_id LIMIT 100
  `, [companyId, actor]);
  return { members: rows };
}

export function issueInvitation(pool, companyId, actor, address, role, digest) {
  return withTransaction(pool, async db => {
    const access = await ownerAccess(db, companyId, actor);
    if (access.error) return access;
    if (access.company.status === 'suspended') return { error: 'company_not_editable' };

    await db.query(`
      UPDATE dendro.company_invitations SET revoked_at = now()
      WHERE company_id = $1 AND address = $2 AND accepted_at IS NULL AND revoked_at IS NULL
    `, [companyId, address]);
    const { rows: [invitation] } = await db.query(`
      INSERT INTO dendro.company_invitations (company_id, created_by, address, role, token_hash, expires_at)
      VALUES ($1, $2, $3, $4, $5, now() + interval '7 days')
      RETURNING id, role, expires_at AS "expiresAt"
    `, [companyId, actor, address, role, digest]);
    await audit(db, { companyId, actor, invitationId: invitation.id, action: 'invited', role });
    return { invitation };
  });
}

export function revokeInvitation(pool, companyId, actor, invitationId) {
  return withTransaction(pool, async db => {
    const access = await ownerAccess(db, companyId, actor);
    if (access.error) return access;
    const result = await db.query(`
      UPDATE dendro.company_invitations SET revoked_at = now()
      WHERE id = $1 AND company_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
      RETURNING id
    `, [invitationId, companyId]);
    if (!result.rowCount) return { error: 'not_found' };
    await audit(db, { companyId, actor, invitationId, action: 'invite_revoked' });
    return {};
  });
}

export function acceptInvitation(pool, actor, digest) {
  return withTransaction(pool, async db => {
    const { rows: [candidate] } = await db.query(
      'SELECT company_id FROM dendro.company_invitations WHERE token_hash = $1', [digest],
    );
    const company = candidate && await lockCompany(db, candidate.company_id);
    if (!company || company.status === 'suspended') return { error: 'invalid_invitation' };

    const { rows: [invitation] } = await db.query(`
      UPDATE dendro.company_invitations i SET accepted_at = now()
      FROM dendro.auth_contacts c, dendro.company_members inviter
      WHERE i.token_hash = $1 AND i.company_id = $3 AND i.accepted_at IS NULL
        AND i.revoked_at IS NULL AND i.expires_at > now()
        AND c.user_id = $2 AND c.kind = 'email' AND c.address = i.address
        AND inviter.company_id = i.company_id AND inviter.user_id = i.created_by AND inviter.role = 'owner'
      RETURNING i.id, i.role
    `, [digest, actor, candidate.company_id]);
    if (!invitation) return { error: 'invalid_invitation' };

    const { rows: [inserted] } = await db.query(`
      INSERT INTO dendro.company_members (company_id, user_id, role) VALUES ($1, $2, $3)
      ON CONFLICT (company_id, user_id) DO NOTHING RETURNING role
    `, [candidate.company_id, actor, invitation.role]);
    const membership = inserted ?? await findMembership(db, candidate.company_id, actor);
    await audit(db, {
      companyId: candidate.company_id, actor, memberId: actor, invitationId: invitation.id,
      action: 'invite_accepted', role: membership.role,
    });
    return { companyId: candidate.company_id, role: membership.role };
  });
}

export function changeMember(pool, companyId, actor, memberId, role) {
  return withTransaction(pool, async db => {
    const access = await ownerAccess(db, companyId, actor);
    if (access.error) return access;
    const membership = await findMembership(db, companyId, memberId);
    if (!membership) return { error: 'not_found' };
    if (membership.role === role) return { role };
    if (membership.role === 'owner' && role !== 'owner') {
      const other = await db.query(`
        SELECT 1 FROM dendro.company_members WHERE company_id = $1 AND user_id <> $2 AND role = 'owner'
        LIMIT 1
      `, [companyId, memberId]);
      if (!other.rowCount) return { error: 'last_owner' };
    }

    if (role === null) {
      await db.query('DELETE FROM dendro.company_members WHERE company_id = $1 AND user_id = $2', [companyId, memberId]);
    } else {
      await db.query('UPDATE dendro.company_members SET role = $3 WHERE company_id = $1 AND user_id = $2', [companyId, memberId, role]);
    }
    await audit(db, { companyId, actor, memberId, action: role === null ? 'member_removed' : 'role_changed', role });
    return { role };
  });
}
