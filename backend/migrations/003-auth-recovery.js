export function up(pgm) {
  pgm.sql(`
    ALTER TABLE dendro.auth_users ADD COLUMN mfa_required boolean NOT NULL DEFAULT false;
    ALTER TABLE dendro.auth_sessions
      ADD COLUMN assurance text NOT NULL DEFAULT 'password' CHECK (assurance IN ('password', 'mfa'));
    ALTER TABLE dendro.auth_challenges
      DROP CONSTRAINT auth_challenges_purpose_check,
      ADD COLUMN user_id uuid REFERENCES dendro.auth_users(id) ON DELETE CASCADE,
      ADD CONSTRAINT auth_challenge_scope CHECK (
        (purpose = 'register' AND user_id IS NULL) OR
        (purpose = 'reset_password' AND user_id IS NOT NULL)
      );
    CREATE INDEX auth_reset_user_idx ON dendro.auth_challenges(user_id)
      WHERE purpose = 'reset_password' AND consumed_at IS NULL;

    CREATE TABLE dendro.auth_audit (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid REFERENCES dendro.auth_users(id) ON DELETE SET NULL,
      action text NOT NULL CHECK (action IN ('login', 'logout', 'logout_all', 'password_reset')),
      occurred_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX auth_audit_user_idx ON dendro.auth_audit(user_id, occurred_at);
    GRANT INSERT ON dendro.auth_audit TO dendro_app;
    GRANT UPDATE (password_hash) ON dendro.auth_passwords TO dendro_app;
    REVOKE INSERT ON dendro.auth_sessions FROM dendro_app;
    GRANT INSERT (token_hash, user_id, expires_at) ON dendro.auth_sessions TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql(`
    REVOKE UPDATE (password_hash) ON dendro.auth_passwords FROM dendro_app;
    REVOKE INSERT (token_hash, user_id, expires_at) ON dendro.auth_sessions FROM dendro_app;
    GRANT INSERT ON dendro.auth_sessions TO dendro_app;
    DROP TABLE dendro.auth_audit;
    DELETE FROM dendro.auth_challenges WHERE purpose = 'reset_password';
    ALTER TABLE dendro.auth_challenges DROP COLUMN user_id,
      ADD CONSTRAINT auth_challenges_purpose_check CHECK (purpose = 'register');
    ALTER TABLE dendro.auth_sessions DROP COLUMN assurance;
    ALTER TABLE dendro.auth_users DROP COLUMN mfa_required;
  `);
}
