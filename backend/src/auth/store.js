export function createAuthStore(pool) {
  async function transaction(work) {
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      const value = await work(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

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
        SELECT u.id, p.password_hash
        FROM dendro.auth_contacts AS c
        JOIN dendro.auth_users AS u ON u.id = c.user_id
        JOIN dendro.auth_passwords AS p ON p.user_id = u.id
        WHERE c.kind = $1 AND c.address = $2 AND u.disabled_at IS NULL
      `, [contact.kind, contact.address]);
      return account;
    },

    async createSession(userId, digest, lifetimeSeconds, oldDigest) {
      return transaction(async client => {
        const result = await client.query(`
          INSERT INTO dendro.auth_sessions (token_hash, user_id, expires_at)
          SELECT $1, id, now() + make_interval(secs => $3)
          FROM dendro.auth_users WHERE id = $2 AND disabled_at IS NULL
          RETURNING user_id
        `, [digest, userId, lifetimeSeconds]);
        if (!result.rowCount) return false;
        if (oldDigest) await revoke(client, oldDigest);
        return true;
      });
    },

    async findSession(digest) {
      const { rows: [account] } = await pool.query(`
        SELECT u.id FROM dendro.auth_sessions AS s
        JOIN dendro.auth_users AS u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
          AND u.disabled_at IS NULL
      `, [digest]);
      return account;
    },

    async revokeSession(digest) {
      await revoke(pool, digest);
    },
  };
}

function revoke(db, digest) {
  return db.query(`
    UPDATE dendro.auth_sessions SET revoked_at = now()
    WHERE token_hash = $1 AND revoked_at IS NULL
  `, [digest]);
}
