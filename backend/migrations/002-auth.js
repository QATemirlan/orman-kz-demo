export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.auth_users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at timestamptz NOT NULL DEFAULT now(),
      disabled_at timestamptz
    );

    CREATE TABLE dendro.auth_contacts (
      user_id uuid NOT NULL REFERENCES dendro.auth_users(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('email', 'phone')),
      address text NOT NULL CHECK (char_length(address) BETWEEN 1 AND 254),
      verified_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (kind, address),
      UNIQUE (user_id, kind)
    );

    CREATE TABLE dendro.auth_passwords (
      user_id uuid PRIMARY KEY REFERENCES dendro.auth_users(id) ON DELETE CASCADE,
      password_hash text NOT NULL CHECK (char_length(password_hash) BETWEEN 1 AND 256)
    );

    CREATE TABLE dendro.auth_challenges (
      token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
      purpose text NOT NULL CHECK (purpose = 'register'),
      kind text NOT NULL CHECK (kind IN ('email', 'phone')),
      address text NOT NULL CHECK (char_length(address) BETWEEN 1 AND 254),
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
      consumed_at timestamptz
    );
    CREATE INDEX auth_challenges_expiration_idx ON dendro.auth_challenges (expires_at);

    CREATE TABLE dendro.auth_sessions (
      token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
      user_id uuid NOT NULL REFERENCES dendro.auth_users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
      revoked_at timestamptz
    );
    CREATE INDEX auth_sessions_user_idx ON dendro.auth_sessions (user_id);
    CREATE INDEX auth_sessions_expiration_idx ON dendro.auth_sessions (expires_at);

    CREATE TABLE dendro.auth_rate_limits (
      key_hash bytea PRIMARY KEY CHECK (octet_length(key_hash) = 32),
      attempts integer NOT NULL CHECK (attempts > 0),
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX auth_rate_limits_expiration_idx ON dendro.auth_rate_limits (expires_at);

    GRANT SELECT, INSERT ON dendro.auth_users, dendro.auth_contacts, dendro.auth_passwords,
      dendro.auth_challenges, dendro.auth_sessions, dendro.auth_rate_limits TO dendro_app;
    GRANT UPDATE (consumed_at) ON dendro.auth_challenges TO dendro_app;
    GRANT UPDATE (revoked_at) ON dendro.auth_sessions TO dendro_app;
    GRANT UPDATE (attempts, expires_at) ON dendro.auth_rate_limits TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql(`
    DROP TABLE dendro.auth_rate_limits, dendro.auth_sessions, dendro.auth_challenges,
      dendro.auth_passwords, dendro.auth_contacts, dendro.auth_users;
  `);
}
