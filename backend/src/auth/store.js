import { withTransaction } from '../database.js';

export function createAuthStore(pool) {
  const transaction = work => withTransaction(pool, work);

  return {
    async allowAttempt(key, limit, windowSeconds) {
      const result = await pool.query(`
        INSERT INTO dendro.auth_rate_limits AS bucket (key_hash, attempts, expires_at)
        VALUES ($1, 1, now() + make_interval(secs => $3))
        ON CONFLICT (key_hash) DO UPDATE
        SET attempts = CASE WHEN bucket.expires_at <= now() THEN 1 ELSE bucket.attempts + 1 END,
            expires_at = CASE WHEN bucket.expires_at <= now() THEN EXCLUDED.expires_at ELSE bucket.expires_at END
        WHERE bucket.expires_at <= now() OR bucket.attempts < $2
        RETURNING attempts
      `, [key, limit, windowSeconds]);
      return result.rowCount === 1;
    },

    async issueRegistration(contact, digest, lifetimeSeconds) {
      const result = await pool.query(`
        INSERT INTO dendro.auth_challenges (token_hash, purpose, kind, address, expires_at)
        SELECT $1, 'register', $2, $3, now() + make_interval(secs => $4)
        WHERE NOT EXISTS (SELECT 1 FROM dendro.auth_contacts WHERE kind = $2 AND address = $3)
        RETURNING token_hash
      `, [digest, contact.kind, contact.address, lifetimeSeconds]);
      return result.rowCount === 1;
    },

    async hasPendingRegistration(digest) {
      const result = await pool.query(`
        SELECT 1 FROM dendro.auth_challenges
        WHERE token_hash = $1 AND purpose = 'register' AND kind = 'email'
          AND consumed_at IS NULL AND expires_at > now()
      `, [digest]);
      return result.rowCount === 1;
    },

    async completeRegistration(digest, passwordHash) {
      try {
        return await transaction(async client => {
          const { rows: [challenge] } = await client.query(`
            UPDATE dendro.auth_challenges SET consumed_at = now()
            WHERE token_hash = $1 AND purpose = 'register' AND kind = 'email'
              AND consumed_at IS NULL AND expires_at > now()
            RETURNING kind, address
          `, [digest]);
          if (!challenge) return false;
          const { rows: [user] } = await client.query('INSERT INTO dendro.auth_users DEFAULT VALUES RETURNING id');
          await client.query(`
            INSERT INTO dendro.auth_contacts (user_id, kind, address) VALUES ($1, $2, $3)
          `, [user.id, challenge.kind, challenge.address]);
          await client.query(`
            INSERT INTO dendro.auth_passwords (user_id, password_hash) VALUES ($1, $2)
          `, [user.id, passwordHash]);
          return true;
        });
      } catch (error) {
        if (error.code === '23505' && error.constraint === 'auth_contacts_pkey') return false;
        throw error;
      }
    },

    async findCredentials(contact) {
      const { rows: [account] } = await pool.query(`
        SELECT u.id, p.password_hash, u.mfa_required
        FROM dendro.auth_contacts AS c
        JOIN dendro.auth_users AS u ON u.id = c.user_id
        JOIN dendro.auth_passwords AS p ON p.user_id = u.id
        WHERE c.kind = $1 AND c.address = $2 AND u.disabled_at IS NULL
      `, [contact.kind, contact.address]);
      return account;
    },

    async createSession(userId, passwordHash, digest, lifetimeSeconds, oldDigest) {
      return transaction(async client => {
        const lock = await client.query(`
          SELECT 1 FROM dendro.auth_passwords p
          WHERE p.user_id = $1 AND p.password_hash = $2 FOR UPDATE
        `, [userId, passwordHash]);
        if (!lock.rowCount) return false;

        const result = await client.query(`
          INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at)
          SELECT $1, id, now() + make_interval(secs => $3)
          FROM dendro.auth_users WHERE id = $2 AND disabled_at IS NULL AND NOT mfa_required
          RETURNING user_id
        `, [digest, userId, lifetimeSeconds]);
        if (!result.rowCount) return false;
        if (oldDigest) await revoke(client, oldDigest);
        await audit(client, userId, 'login');
        return true;
      });
    },

    async findSession(digest) {
      const { rows: [account] } = await pool.query(`
        SELECT u.id FROM dendro.auth_sessions AS s
        JOIN dendro.auth_users AS u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
          AND u.disabled_at IS NULL AND (NOT u.mfa_required OR s.assurance = 'mfa')
      `, [digest]);
      return account;
    },

    async revokeSession(digest) {
      return transaction(async client => {
        const { rows: [session] } = await revoke(client, digest);
        if (session) await audit(client, session.user_id, 'logout');
      });
    },

    async revokeAllSessions(accountId, currentDigest) {
      return transaction(async client => {
        await lockCredential(client, accountId);
        const result = await client.query(`
          SELECT 1 FROM dendro.auth_sessions s JOIN dendro.auth_users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now()
            AND u.disabled_at IS NULL AND (NOT u.mfa_required OR s.assurance = 'mfa')
        `, [currentDigest, accountId]);
        if (!result.rowCount) return false;
        await revokeAll(client, accountId);
        await audit(client, accountId, 'logout_all');
        return true;
      });
    },

    async issuePasswordReset(contact, digest, lifetimeSeconds) {
      return transaction(async client => {
        const { rows: [account] } = await client.query(`
          SELECT u.id FROM dendro.auth_contacts c
          JOIN dendro.auth_users u ON u.id = c.user_id
          JOIN dendro.auth_passwords p ON p.user_id = u.id
          WHERE c.kind = $1 AND c.address = $2 AND u.disabled_at IS NULL FOR UPDATE OF p
        `, [contact.kind, contact.address]);
        if (!account) return false;
        await client.query(`
          INSERT INTO dendro.auth_challenges (token_hash, purpose, kind, address, user_id, expires_at)
          VALUES ($1, 'reset_password', $2, $3, $4, now() + make_interval(secs => $5))
        `, [digest, contact.kind, contact.address, account.id, lifetimeSeconds]);
        return true;
      });
    },

    async findPasswordReset(digest) {
      const { rows: [challenge] } = await pool.query(`
        SELECT c.user_id FROM dendro.auth_challenges c JOIN dendro.auth_users u ON u.id = c.user_id
        WHERE c.token_hash = $1 AND c.purpose = 'reset_password' AND c.kind = 'email'
          AND c.consumed_at IS NULL AND c.expires_at > now() AND u.disabled_at IS NULL
      `, [digest]);
      return challenge;
    },

    async completePasswordReset(userId, digest, passwordHash) {
      return transaction(async client => {
        if (!(await lockCredential(client, userId)).rowCount) return false;
        const consumed = await client.query(`
          UPDATE dendro.auth_challenges c SET consumed_at = now()
          FROM dendro.auth_users u
          WHERE c.token_hash = $1 AND c.user_id = $2 AND u.id = c.user_id AND u.disabled_at IS NULL
            AND c.purpose = 'reset_password' AND c.kind = 'email' AND c.consumed_at IS NULL AND c.expires_at > now()
          RETURNING c.user_id
        `, [digest, userId]);
        if (!consumed.rowCount) return false;
        await client.query('UPDATE dendro.auth_passwords SET password_hash = $2 WHERE user_id = $1', [userId, passwordHash]);
        await client.query(`
          UPDATE dendro.auth_challenges SET consumed_at = now()
          WHERE user_id = $1 AND purpose = 'reset_password' AND consumed_at IS NULL
        `, [userId]);
        await revokeAll(client, userId);
        await audit(client, userId, 'password_reset');
        return true;
      });
    },
  };
}

function revoke(db, digest) {
  return db.query(`
    UPDATE dendro.auth_sessions SET revoked_at = now()
    WHERE token_hash = $1 AND revoked_at IS NULL
    RETURNING user_id
  `, [digest]);
}

function revokeAll(db, userId) {
  return db.query('UPDATE dendro.auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
}

function lockCredential(db, userId) {
  return db.query('SELECT 1 FROM dendro.auth_passwords WHERE user_id = $1 FOR UPDATE', [userId]);
}

function audit(db, userId, action) {
  return db.query('INSERT INTO dendro.auth_audit (user_id, action) VALUES ($1, $2)', [userId, action]);
}
