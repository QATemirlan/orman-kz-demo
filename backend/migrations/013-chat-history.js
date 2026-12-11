export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.conversations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      quote_id uuid NOT NULL UNIQUE REFERENCES dendro.quotes(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      last_sequence integer NOT NULL DEFAULT 0 CHECK (last_sequence >= 0)
    );
    CREATE TABLE dendro.chat_messages (
      conversation_id uuid NOT NULL REFERENCES dendro.conversations(id),
      sequence integer NOT NULL CHECK (sequence > 0),
      company_id uuid NOT NULL REFERENCES dendro.companies(id),
      author_id uuid NOT NULL REFERENCES dendro.auth_users(id),
      client_id uuid NOT NULL,
      body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (conversation_id, sequence),
      UNIQUE (conversation_id, author_id, client_id)
    );
    GRANT SELECT ON dendro.conversations, dendro.chat_messages TO dendro_app;
    GRANT INSERT (quote_id) ON dendro.conversations TO dendro_app;
    GRANT UPDATE (last_sequence) ON dendro.conversations TO dendro_app;
    GRANT INSERT (conversation_id, sequence, company_id, author_id, client_id, body) ON dendro.chat_messages TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql('DROP TABLE dendro.chat_messages, dendro.conversations');
}
